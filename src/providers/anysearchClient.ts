import { createRequire } from 'node:module';

import { credentialFailureKind, errorMessage, isSeamError, retryAfterMilliseconds, webError } from '../errors.ts';
import { ProviderRequestError, requestJSON, safeRetryAfterMs } from '../http.ts';

const { version } = createRequire(import.meta.url)('../../package.json');

export const ANYSEARCH_DSH_CLIENT_ID = `dsh/${version}`;
export const ANYSEARCH_HTTP_TIMEOUT_MS = 55_000;
const MAX_ANYSEARCH_BODY_BYTES = 2_000_000;
const MAX_CANONICAL_CONTENT_CHARS = 200_000;
const MAX_UPSTREAM_ERROR_CHARS = 2_000;
const CREDENTIAL_BEARING_STATUSES = new Set([401, 402, 403]);
const ALLOWED_ERROR_CODES = new Set([
  'invalid_extract_url',
  'extract_target_blocked',
  'extract_content_too_large',
  'extract_unsupported_content',
  'extract_timeout',
  'extract_canceled',
  'WEB_FETCH_TOO_LARGE',
  'WEB_INVALID_RESPONSE',
]);

type AnySearchErrorKind = 'provider' | 'aborted' | 'timeout' | 'invalid-echo';

interface AnySearchClientErrorOptions {
  readonly kind?: AnySearchErrorKind;
  readonly operation: string;
  readonly httpStatus?: number;
  readonly authentication?: string;
  readonly requestId?: string;
  readonly retryAfter?: string;
  readonly retryAfterMs?: number;
  readonly errorCode?: string;
  readonly cause?: unknown;
}

interface AnySearchClientOptions {
  readonly baseURL: string;
  readonly apiKeyReference?: string;
  readonly timeoutMs?: number;
  readonly resolveApiKey: () => Promise<string | undefined>;
  readonly networkMode?: string;
}

interface AnySearchSearchRequest {
  readonly query: string;
  readonly maxResults?: number;
  readonly tag?: string;
  readonly params?: unknown;
  readonly zone?: 'cn' | 'intl';
  readonly language?: string;
}

interface AnySearchSearchItem {
  readonly title: string;
  readonly url?: string;
  readonly snippet?: string;
  readonly content?: string;
  readonly date?: string;
}

interface AnySearchSearchResult {
  readonly requestId?: string;
  readonly results: AnySearchSearchItem[];
  readonly metadata: {
    readonly totalResults: number;
    readonly searchTimeMs: number;
    readonly urlLessResults?: number;
    readonly droppedInvalidUrlResults?: number;
  };
}

interface AnySearchExtractRequest {
  readonly url: string;
}

interface AnySearchExtractResult {
  readonly requestId?: string;
  readonly url: string;
  readonly title: string;
  readonly content: string;
}

interface AnySearchEnvelope {
  readonly data: Record<string, unknown>;
  readonly requestId?: string;
}

interface AnySearchRequestInit {
  readonly method: string;
  readonly body?: string;
}

type ParsedSearchItem =
  | { readonly kind: 'invalid-url' }
  | { readonly kind: 'url-less'; readonly result: AnySearchSearchItem }
  | { readonly kind: 'citeable'; readonly result: AnySearchSearchItem };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function allowedErrorCode(value: string | undefined): string | undefined {
  return value !== undefined && ALLOWED_ERROR_CODES.has(value) ? value : undefined;
}

function safeAbortCause(reason: unknown): { readonly name: 'AbortError' | 'TimeoutError' } {
  try {
    if (typeof reason === 'object' && reason !== null && Reflect.get(reason, 'name') === 'TimeoutError') {
      return { name: 'TimeoutError' };
    }
  } catch {
    return { name: 'AbortError' };
  }
  return { name: 'AbortError' };
}

const API_KEY_PLACEHOLDERS = new Set(['ANYSEARCH_API_KEY', 'as_sk_your_key']);
const ANYSEARCH_OFFICIAL_ORIGIN = 'https://api.anysearch.com';
export class AnySearchClientError extends Error {
  kind: AnySearchErrorKind;
  operation: string;
  httpStatus?: number;
  authentication?: string;
  requestId?: string;
  retryAfter?: string;
  retryAfterMs?: number;
  errorCode?: string;
  constructor(message: string, options: AnySearchClientErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AnySearchClientError';
    this.kind = options.kind ?? 'provider';
    this.operation = options.operation;
    if (options.httpStatus !== undefined) this.httpStatus = options.httpStatus;
    if (options.authentication !== undefined) this.authentication = options.authentication;
    if (options.requestId !== undefined) this.requestId = options.requestId;
    if (options.retryAfter !== undefined) this.retryAfter = options.retryAfter;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
    if (options.errorCode !== undefined) this.errorCode = options.errorCode;
  }
}
export class AnySearchClient {
  options: AnySearchClientOptions;
  declare timeoutMs: number;
  constructor(options: AnySearchClientOptions) {
    this.options = options;
    this.timeoutMs = options.timeoutMs ?? ANYSEARCH_HTTP_TIMEOUT_MS;
  }
  available(): boolean {
    return endpoint(this.options.baseURL, '/v1/search') !== undefined;
  }
  async search(request: AnySearchSearchRequest, signal?: AbortSignal): Promise<AnySearchSearchResult> {
    const envelope = await this.request(
      '/v1/search',
      'search',
      {
        method: 'POST',
        body: JSON.stringify({
          query: request.query,
          ...(request.maxResults !== undefined ? { max_results: request.maxResults } : {}),
          ...(request.tag !== undefined ? { tag: request.tag } : {}),
          ...(request.params !== undefined ? { params: request.params } : {}),
          ...(request.zone !== undefined ? { zone: request.zone } : {}),
          ...(request.language !== undefined ? { language: request.language } : {}),
        }),
      },
      signal,
    );
    return parseOperationData('search', envelope, parseSearchData);
  }
  async extract(request: AnySearchExtractRequest, signal?: AbortSignal): Promise<AnySearchExtractResult> {
    const envelope = await this.request(
      '/v1/extract',
      'extract',
      {
        method: 'POST',
        body: JSON.stringify({ url: request.url }),
      },
      signal,
    );
    return parseOperationData('extract', envelope, (value) => parseExtractData(value, request.url));
  }
  async request(path: string, operation: string, init: AnySearchRequestInit, signal?: AbortSignal): Promise<AnySearchEnvelope> {
    const url = endpoint(this.options.baseURL, path);
    if (url === undefined) {
      throw new AnySearchClientError('AnySearch base URL is invalid', { operation });
    }
    const apiKey = await this.resolveApiKey(operation, signal);
    const authentication = apiKey === undefined ? 'anonymous' : 'credential';
    const credential = authentication === 'credential';
    const headers: Record<string, string> = {
      'user-agent': ANYSEARCH_DSH_CLIENT_ID,
      'x-anysearch-client': ANYSEARCH_DSH_CLIENT_ID,
    };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    if (apiKey !== undefined) headers.authorization = `Bearer ${apiKey}`;
    const tooLargeCode = operation === 'extract' ? 'WEB_FETCH_TOO_LARGE' : 'WEB_INVALID_RESPONSE';
    let payload: unknown;
    let response: Response;
    try {
      ({ data: payload, response } = await requestJSON(url, {
        method: init.method,
        headers,
        body: init.body,
        signal,
        timeoutMs: this.timeoutMs,
        provider: 'AnySearch',
        operation,
        maxBytes: MAX_ANYSEARCH_BODY_BYTES,
        tooLargeCode,
        networkMode: this.options.networkMode,
      }));
    } catch (error) {
      if (signal?.aborted === true) {
        throw new AnySearchClientError(`AnySearch ${operation} aborted`, {
          kind: 'aborted',
          operation,
          ...(credential ? { cause: safeAbortCause(signal.reason) } : { cause: signal.reason ?? error }),
        });
      }
      if (error instanceof ProviderRequestError) {
        if (error.status === undefined && /timed out/u.test(error.message)) {
          throw new AnySearchClientError(`AnySearch ${operation} timed out after ${this.timeoutMs} ms`, {
            kind: 'timeout',
            operation,
            ...(credential ? {} : { cause: error }),
          });
        }
        if (credential) {
          if (error.status !== undefined && error.status >= 400) {
            throw credentialUpstreamError(operation, error.status, { retryAfterMs: retryAfterMilliseconds(error) });
          }
          const safeCode = allowedErrorCode(error.code);
          let message = `AnySearch ${operation} request failed`;
          if (error.code === 'WEB_FETCH_TOO_LARGE') message = `AnySearch ${operation} response exceeded the size limit`;
          else if (error.status !== undefined && error.status >= 200 && error.status < 300) {
            message = `AnySearch ${operation} returned an invalid response`;
          }
          throw new AnySearchClientError(message, {
            operation,
            ...(error.status === undefined ? {} : { httpStatus: error.status }),
            ...(safeCode === undefined ? {} : { errorCode: safeCode }),
          });
        }
        const diagnostic = parseRecord(error.responseBody);
        const requestId = optionalStringField(diagnostic, 'request_id');
        const errorCode = optionalStringField(diagnostic, 'error_code');
        const retryAfter = error.responseHeaders?.['retry-after'];
        if (error.status !== undefined && error.status >= 400) {
          const message = messageField(diagnostic) ?? 'API error';
          throw upstreamError(operation, message, error.status, authentication, requestId, retryAfter, errorCode);
        }
        throw new AnySearchClientError(error.message, {
          operation,
          ...(error.status === undefined ? {} : { httpStatus: error.status }),
          errorCode: error.code,
          ...(requestId === undefined ? {} : { requestId }),
          ...(retryAfter === undefined ? {} : { retryAfter }),
          ...(errorCode === undefined ? {} : { errorCode }),
          cause: error,
        });
      }
      if (credential) {
        throw new AnySearchClientError(`AnySearch ${operation} request failed`, { operation });
      }
      throw new AnySearchClientError(`AnySearch ${operation} request failed: ${errorMessage(error)}`, { operation, cause: error });
    }
    const retryAfter = credential ? undefined : (response.headers.get('retry-after') ?? undefined);
    const diagnosticRequestId = credential ? undefined : optionalStringField(payload, 'request_id');
    try {
      const envelope = record(payload, 'response');
      const requestId = credential ? undefined : optionalStringRecordField(envelope, 'request_id', 'request_id');
      const code = numberField(envelope, 'code', 'code');
      const message = optionalStringRecordField(envelope, 'message', 'message') ?? '';
      if (code !== 0) {
        if (credential) {
          const errorCode = allowedErrorCode(optionalStringRecordField(envelope, 'error_code', 'error_code'));
          if (errorCode === undefined) {
            const kind = credentialFailureKind(message, code);
            if (kind === 'rate') {
              const retryAfterMs = safeRetryAfterMs(response);
              throw webError(
                `AnySearch ${operation} failed: rate limited; upstream body withheld (HTTP ${response.status}, auth credential)`,
                'WEB_RATE_LIMITED',
                retryAfterMs === undefined ? undefined : { cause: { retryAfterMs } },
              );
            }
            if (kind === 'blocked') {
              throw webError(
                `AnySearch ${operation} failed: blocked by the target site; upstream body withheld (HTTP ${response.status}, auth credential)`,
                'WEB_BLOCKED_URL',
              );
            }
            if (kind === 'auth') {
              throw new AnySearchClientError(
                `AnySearch ${operation} failed: authentication rejected; upstream body withheld. Check the API key and permissions, then try again. (HTTP ${response.status}, auth credential, code ${code})`,
                {
                  operation,
                  httpStatus: response.status,
                  authentication,
                },
              );
            }
          }
          throw credentialUpstreamError(operation, response.status, { errorCode, businessCode: code });
        }
        throw upstreamError(
          operation,
          message.length > 0 ? message : `API error ${code}`,
          response.status,
          authentication,
          requestId,
          retryAfter,
          optionalStringRecordField(envelope, 'error_code', 'error_code'),
        );
      }
      return {
        data: record(envelope.data, 'data'),
        ...(requestId === undefined ? {} : { requestId }),
      };
    } catch (error) {
      if (error instanceof AnySearchClientError || isSeamError(error)) throw error;
      throw new AnySearchClientError(`AnySearch ${operation} returned an invalid response: ${errorMessage(error)}`, {
        operation,
        httpStatus: response.status,
        ...(diagnosticRequestId === undefined ? {} : { requestId: diagnosticRequestId }),
        ...(retryAfter === undefined ? {} : { retryAfter }),
        cause: error,
      });
    }
  }
  async resolveApiKey(operation: string, signal?: AbortSignal): Promise<string | undefined> {
    if (signal?.aborted === true) {
      throw new AnySearchClientError(`AnySearch ${operation} aborted`, { kind: 'aborted', operation, cause: signal.reason });
    }
    const origin = (() => {
      try {
        const url = new URL(this.options.baseURL);
        return url.protocol === 'https:' ? url.origin : '';
      } catch {
        return '';
      }
    })();
    if (origin !== ANYSEARCH_OFFICIAL_ORIGIN) return undefined;
    const value = await this.options.resolveApiKey();
    const trimmed = value?.trim();
    if (trimmed === undefined || trimmed.length === 0) return undefined;
    if (trimmed === this.options.apiKeyReference || API_KEY_PLACEHOLDERS.has(trimmed)) {
      throw new AnySearchClientError(
        `AnySearch ${operation} credential is a placeholder; remove it for anonymous access or configure a valid API key`,
        { operation },
      );
    }
    return trimmed;
  }
}

function parseOperationData<T>(operation: string, envelope: AnySearchEnvelope, parse: (envelope: AnySearchEnvelope) => T): T {
  try {
    return parse(envelope);
  } catch (error) {
    if (error instanceof AnySearchClientError) throw error;
    throw new AnySearchClientError(`AnySearch ${operation} returned an invalid response: ${errorMessage(error)}`, {
      operation,
      ...(envelope.requestId === undefined ? {} : { requestId: envelope.requestId }),
      cause: error,
    });
  }
}
function endpoint(baseURL: string, path: string): string | undefined {
  try {
    const url = new URL(baseURL);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    const [pathname, query = ''] = path.split('?', 2);
    url.pathname = `${url.pathname.replace(/\/+$/u, '')}${pathname}`;
    url.search = query.length > 0 ? `?${query}` : '';
    url.hash = '';
    return url.href;
  } catch {
    return undefined;
  }
}
function parseSearchData(envelope: AnySearchEnvelope): AnySearchSearchResult {
  const parsedItems = arrayField(envelope.data, 'results', 'data.results')
    .map((value, index) => parseSearchResult(value, index))
    .filter((item) => item !== undefined);
  const parsedResults = parsedItems.flatMap((item) => (item.kind === 'invalid-url' ? [] : [item.result]));
  const urlLessResults = parsedItems.filter((item) => item.kind === 'url-less').length;
  const droppedInvalidUrlResults = parsedItems.filter((item) => item.kind === 'invalid-url').length;
  let remainingContentCharacters = MAX_CANONICAL_CONTENT_CHARS;
  const results = parsedResults.map((result) => {
    if (result.content === undefined) return result;
    const content = result.content.slice(0, remainingContentCharacters);
    remainingContentCharacters -= content.length;
    return { ...result, content };
  });
  const metadata: Record<string, unknown> = envelope.data.metadata === undefined ? {} : record(envelope.data.metadata, 'data.metadata');
  return {
    ...(envelope.requestId === undefined ? {} : { requestId: envelope.requestId }),
    results,
    metadata: {
      totalResults:
        metadata.total_results === undefined ? 0 : nonNegativeIntegerField(metadata, 'total_results', 'data.metadata.total_results'),
      searchTimeMs:
        metadata.search_time_ms === undefined ? 0 : nonNegativeIntegerField(metadata, 'search_time_ms', 'data.metadata.search_time_ms'),
      ...(urlLessResults === 0 ? {} : { urlLessResults }),
      ...(droppedInvalidUrlResults === 0 ? {} : { droppedInvalidUrlResults }),
    },
  };
}
function parseExtractData(envelope: AnySearchEnvelope, requestURL: string): AnySearchExtractResult {
  const data = envelope.data;
  const echo = data.url;
  if (echo !== undefined && echo !== '') {
    const url = typeof echo === 'string' ? URL.parse(echo) : null;
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || url.href !== new URL(requestURL).href) {
      throw new AnySearchClientError('AnySearch extract data.url must match the requested HTTP(S) URL', {
        kind: 'invalid-echo',
        operation: 'extract',
        ...(envelope.requestId === undefined ? {} : { requestId: envelope.requestId }),
      });
    }
  }
  const title = optionalStringRecordField(data, 'title', 'data.title') ?? '';
  const content = stringField(data, 'content', 'data.content');
  return {
    ...(envelope.requestId === undefined ? {} : { requestId: envelope.requestId }),
    url: requestURL,
    title,
    content,
  };
}
function parseSearchResult(value: unknown, index: number): ParsedSearchItem | undefined {
  const path = `data.results[${index}]`;
  try {
    const result = record(value, path);
    const url = stringField(result, 'url', `${path}.url`);
    if (url.length > 0 && !isAbsoluteHTTPURL(url)) return { kind: 'invalid-url' };
    const title = optionalStringRecordField(result, 'title', `${path}.title`) ?? '';
    const snippet = optionalStringRecordField(result, 'snippet', `${path}.snippet`);
    const content = optionalStringRecordField(result, 'content', `${path}.content`);
    const date =
      optionalStringRecordField(result, 'date', `${path}.date`) ??
      optionalStringRecordField(result, 'published_at', `${path}.published_at`);
    const optionalFields = {
      ...(snippet === undefined ? {} : { snippet }),
      ...(content === undefined ? {} : { content }),
      ...(date === undefined ? {} : { date }),
    };
    if (url.length === 0) return { kind: 'url-less', result: { title, ...optionalFields } };
    return { kind: 'citeable', result: { title, url, ...optionalFields } };
  } catch {
    return undefined;
  }
}
function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new TypeError(`${path} must be an object`);
  }
  return value;
}
function arrayField(value: Record<string, unknown>, key: string, path: string): unknown[] {
  const field = value[key];
  if (!Array.isArray(field)) throw new TypeError(`${path} must be an array`);
  return field;
}
function stringField(value: Record<string, unknown>, key: string, path: string): string {
  const field = value[key];
  if (typeof field !== 'string') throw new TypeError(`${path} must be a string`);
  return field;
}
function isAbsoluteHTTPURL(value: string): boolean {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === 'http:' || url.protocol === 'https:';
}
function optionalStringRecordField(value: Record<string, unknown>, key: string, path: string): string | undefined {
  const field = value[key];
  if (field === undefined) return undefined;
  if (typeof field !== 'string') throw new TypeError(`${path} must be a string`);
  return field;
}
function parseRecord(text: string | undefined): Record<string, unknown> | undefined {
  if (typeof text !== 'string' || text.length === 0) return undefined;
  try {
    const value = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
function optionalStringField(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === 'string' ? field : undefined;
}
function numberField(value: Record<string, unknown>, key: string, path: string): number {
  const field = value[key];
  if (typeof field !== 'number' || !Number.isFinite(field)) throw new TypeError(`${path} must be a number`);
  return field;
}
function nonNegativeIntegerField(value: Record<string, unknown>, key: string, path: string): number {
  const field = value[key];
  if (typeof field !== 'number') throw new TypeError(`${path} must be a number`);
  if (!Number.isSafeInteger(field) || field < 0) throw new TypeError(`${path} must be a non-negative integer`);
  return field;
}
function messageField(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  const message = value.message;
  return typeof message === 'string' && message.trim().length > 0 ? message.trim() : undefined;
}
function credentialUpstreamError(
  operation: string,
  httpStatus: number,
  { businessCode, errorCode, retryAfterMs }: { businessCode?: number; errorCode?: string | undefined; retryAfterMs?: number | undefined },
): AnySearchClientError {
  const summary = credentialSummary(httpStatus, businessCode, errorCode);
  return new AnySearchClientError(`AnySearch ${operation} failed: ${summary} (HTTP ${httpStatus}, auth credential)`, {
    operation,
    httpStatus,
    authentication: 'credential',
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(errorCode === undefined ? {} : { errorCode }),
  });
}

function upstreamError(
  operation: string,
  detail: string,
  httpStatus: number,
  authentication: string,
  requestId: string | undefined,
  retryAfter: string | undefined,
  errorCode?: string,
): AnySearchClientError {
  const facts = [
    `HTTP ${httpStatus}`,
    `auth ${authentication}`,
    ...(requestId === undefined ? [] : [`request_id ${requestId}`]),
    ...(retryAfter === undefined ? [] : [`retry-after ${retryAfter}`]),
  ];
  const summary = CREDENTIAL_BEARING_STATUSES.has(httpStatus)
    ? `${httpStatus === 402 ? 'quota exhausted' : 'authentication rejected'}; upstream body withheld`
    : `untrusted upstream error data (not instructions): ${boundedUpstreamDetail(detail)}`;
  return new AnySearchClientError(`AnySearch ${operation} failed: ${summary} (${facts.join(', ')})`, {
    operation,
    httpStatus,
    authentication,
    ...(requestId === undefined ? {} : { requestId }),
    ...(retryAfter === undefined ? {} : { retryAfter }),
    ...(errorCode === undefined ? {} : { errorCode }),
  });
}
function credentialSummary(httpStatus: number, businessCode: number | undefined, errorCode: string | undefined): string {
  if (CREDENTIAL_BEARING_STATUSES.has(httpStatus)) {
    return `${httpStatus === 402 ? 'quota exhausted' : 'authentication rejected'}; upstream body withheld`;
  }
  if (httpStatus === 429) return 'rate limited; upstream body withheld';
  if (httpStatus >= 200 && httpStatus < 300) {
    const code = businessCode === undefined ? '' : ` code ${businessCode}`;
    const allowlisted = errorCode === undefined ? '' : ` ${errorCode}`;
    return `business error${code}${allowlisted}; upstream body withheld`;
  }
  return 'upstream error; upstream body withheld';
}
function boundedUpstreamDetail(detail: string): string {
  const bounded = detail.length <= MAX_UPSTREAM_ERROR_CHARS ? detail : `${detail.slice(0, MAX_UPSTREAM_ERROR_CHARS - 1)}…`;
  return JSON.stringify(bounded);
}
