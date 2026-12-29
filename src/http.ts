import { gunzipSync } from 'node:zlib';
import { errorMessage, httpFailureMessage, isSeamError, webError, webErrorCodeForHttpStatus } from './errors.ts';
import { assertPublicHttpUrl } from './host.ts';
import type { LookupEntry } from './host.ts';
import { fetchPinned } from './pinnedFetch.ts';
import { trackSource, trackUsage } from './turn.ts';

interface ProviderRequestErrorOptions {
  provider?: string;
  operation?: string;
  status?: number;
  code?: string;
  cause?: unknown;
  retryAfterMs?: number;
  responseBody?: string;
  responseHeaders?: Record<string, string>;
}

export class ProviderRequestError extends Error {
  declare provider: string | undefined;
  declare operation: string | undefined;
  declare status: number | undefined;
  declare code: string;
  declare retryAfterMs: number | undefined;
  declare responseBody: string | undefined;
  declare responseHeaders: Record<string, string> | undefined;

  constructor(
    message: string,
    {
      provider,
      operation,
      status,
      code = 'WEB_PROVIDER_ERROR',
      cause,
      retryAfterMs,
      responseBody,
      responseHeaders,
    }: ProviderRequestErrorOptions = {},
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ProviderRequestError';
    this.provider = provider;
    this.operation = operation;
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
    this.responseBody = responseBody;
    this.responseHeaders = responseHeaders;
  }
}

export class InvalidNetworkModeError extends ProviderRequestError {
  constructor(provider: string, operation: string) {
    super('invalid networkMode', { provider, operation });
    this.name = 'InvalidNetworkModeError';
  }
}

const SAFE_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_SOCKET_CONNECTION_TIMEOUT',
  'ABORT_ERR',
  'ENOTFOUND',
  'EAI_AGAIN',
]);
const SAFE_NETWORK_NAMES: ReadonlySet<string> = new Set(['AbortError', 'TimeoutError']);
const SAFE_NETWORK_MESSAGES: ReadonlySet<string> = new Set(['socket hang up']);
const SAFE_NETWORK_CODE_PATTERN = new RegExp(`\\b(${[...SAFE_NETWORK_CODES].join('|')})\\b`, 'u');

interface SafeNetworkFacts {
  status?: number;
  retryAfterMs?: number;
  code?: string;
  name?: string;
  message?: string;
}

interface SanitizedRequestFailureOptions {
  readonly provider: string;
  readonly operation: string;
  readonly error: unknown;
  readonly timeoutMs?: number;
  readonly timeoutCode?: string;
  readonly timedOut?: boolean;
  readonly aborted?: boolean;
  readonly readFailure?: boolean;
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function safeGet(value: object, key: string): unknown {
  try {
    return Reflect.get(value, key);
  } catch {
    return undefined;
  }
}

function stringFieldOf(value: object, key: string): string | undefined {
  const field = safeGet(value, key);
  return typeof field === 'string' ? field : undefined;
}

function collectSafeNetworkFacts(error: unknown): SafeNetworkFacts {
  const facts: SafeNetworkFacts = {};
  const seen = new Set<object>();
  const collectCode = (text: string): void => {
    if (facts.code !== undefined) return;
    const match = SAFE_NETWORK_CODE_PATTERN.exec(text.slice(0, 4_096));
    if (match?.[1] !== undefined) facts.code = match[1];
  };
  const visit = (node: unknown, depth: number): void => {
    if (depth > 6) return;
    if (typeof node === 'string') {
      collectCode(node);
      return;
    }
    if (!isObjectLike(node) || seen.has(node)) return;
    seen.add(node);
    if (seen.size > 64) return;
    try {
      if (facts.status === undefined) {
        for (const key of ['status', 'httpStatus']) {
          const candidate = safeGet(node, key);
          if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 100 && candidate <= 599) {
            facts.status = candidate;
            break;
          }
        }
      }
      if (facts.retryAfterMs === undefined) {
        const candidate = safeGet(node, 'retryAfterMs');
        if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) facts.retryAfterMs = candidate;
      }
      if (facts.code === undefined) {
        const code = stringFieldOf(node, 'code');
        if (code !== undefined && SAFE_NETWORK_CODES.has(code)) facts.code = code;
      }
      if (facts.name === undefined) {
        const name = stringFieldOf(node, 'name');
        if (name !== undefined && SAFE_NETWORK_NAMES.has(name)) facts.name = name;
      }
      const message = stringFieldOf(node, 'message');
      if (message !== undefined) {
        if (facts.message === undefined && SAFE_NETWORK_MESSAGES.has(message)) facts.message = message;
        if (facts.name === undefined) {
          if (/\btimed out\b/iu.test(message)) facts.name = 'TimeoutError';
          else if (/\baborted\b/iu.test(message)) facts.name = 'AbortError';
        }
        collectCode(message);
      }
      if ('cause' in node) visit(safeGet(node, 'cause'), depth + 1);
      const nestedErrors = safeGet(node, 'errors');
      if (Array.isArray(nestedErrors)) {
        for (const nested of nestedErrors) visit(nested, depth + 1);
      }
    } catch {
      return;
    }
  };
  visit(error, 0);
  return facts;
}

function safeCauseOf(facts: SafeNetworkFacts): Record<string, string> | undefined {
  const cause: Record<string, string> = {};
  if (facts.code !== undefined) cause.code = facts.code;
  if (facts.name !== undefined) cause.name = facts.name;
  if (facts.message !== undefined) cause.message = facts.message;
  return Object.keys(cause).length === 0 ? undefined : cause;
}

function sanitizedRequestError({
  provider,
  operation,
  error,
  timeoutMs,
  timeoutCode,
  timedOut = false,
  aborted = false,
  readFailure = false,
}: SanitizedRequestFailureOptions): ProviderRequestError {
  const facts = collectSafeNetworkFacts(error);
  const cause = safeCauseOf(facts);
  const causeOption = cause === undefined ? {} : { cause };
  if (aborted) {
    return new ProviderRequestError(`${provider} ${operation} aborted`, {
      provider,
      operation,
      code: 'WEB_ABORTED',
      ...causeOption,
    });
  }
  if (timedOut) {
    const suffix = timeoutMs === undefined ? '' : ` after ${timeoutMs} ms`;
    return new ProviderRequestError(`${provider} ${operation} timed out${suffix}`, {
      provider,
      operation,
      code: timeoutCode ?? 'WEB_PROVIDER_ERROR',
      ...causeOption,
    });
  }
  if (facts.status !== undefined && facts.status >= 300) {
    return new ProviderRequestError(httpFailureMessage(provider, operation, facts.status), {
      provider,
      operation,
      status: facts.status,
      code: webErrorCodeForHttpStatus(facts.status),
      ...(facts.retryAfterMs === undefined ? {} : { retryAfterMs: facts.retryAfterMs }),
      ...causeOption,
    });
  }
  const message = readFailure
    ? `${provider} ${operation} response read failed. Check the service URL and network, then try again.`
    : `${provider} ${operation} request failed. Check the service URL and network, then try again.`;
  return new ProviderRequestError(message, {
    provider,
    operation,
    ...(facts.retryAfterMs === undefined ? {} : { retryAfterMs: facts.retryAfterMs }),
    ...causeOption,
  });
}

const SAFE_VALIDATION_CODES: ReadonlySet<string> = new Set(['WEB_INVALID_URL', 'WEB_PRIVATE_URL', 'WEB_BLOCKED_URL']);

function sanitizedValidationError(provider: string, operation: string, error: unknown): Error {
  let code = 'WEB_PRIVATE_URL';
  if (isSeamError(error) && SAFE_VALIDATION_CODES.has(error.code)) code = error.code;
  else if (error instanceof TypeError) code = 'WEB_INVALID_URL';
  const cause = safeCauseOf(collectSafeNetworkFacts(error));
  let reason = 'URL is not public';
  if (code === 'WEB_INVALID_URL') reason = 'URL is invalid';
  if (code === 'WEB_BLOCKED_URL') reason = 'URL is blocked by safety policy';
  const message = `${provider} ${operation} blocked: ${reason}`;
  return cause === undefined ? webError(message, code) : webError(message, code, { cause });
}

export function isHTTPURL(value: unknown): boolean {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export const MAX_RESPONSE_BODY_BYTES = 10_000_000;

function charsetFromContentType(contentType: string): string | undefined {
  const match = /(?:^|;)\s*charset\s*=\s*"?([^";\s]+)"?/iu.exec(contentType);
  return match?.[1]?.trim().toLowerCase();
}

function decodeBody(bytes: Uint8Array, contentType: string, htmlCharset?: (prefix: string) => string | undefined): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  const charset = charsetFromContentType(contentType);
  try {
    if (charset) return new TextDecoder(charset).decode(bytes);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  const declared = htmlCharset?.(Buffer.from(bytes.subarray(0, 1024)).toString('latin1'));
  return new TextDecoder(declared).decode(bytes);
}

interface ReadableResponse {
  headers: Headers;
  status: number;
  body: ReadableStream<Uint8Array> | null;
  text?: () => Promise<string>;
}

interface ReadResponseTextOptions {
  onBodyRead?: (bytes: number) => void;
  htmlCharset?: (prefix: string) => string | undefined;
  maxBytes?: number;
  signal?: AbortSignal;
  timeoutSignal?: AbortSignal;
  provider?: string;
  operation?: string;
  timeoutMs?: number;
  timeoutCode?: string;
  tooLargeCode?: string;
  redact?: boolean;
}

export async function readResponseText(response: ReadableResponse, options: ReadResponseTextOptions = {}): Promise<string> {
  const {
    maxBytes = MAX_RESPONSE_BODY_BYTES,
    signal,
    timeoutSignal,
    provider = 'provider',
    operation = 'request',
    timeoutMs,
    timeoutCode = 'WEB_PROVIDER_ERROR',
    tooLargeCode = 'WEB_PROVIDER_ERROR',
    redact = false,
  } = options;

  let contentLength = NaN;
  try {
    contentLength = Number(response.headers?.get?.('content-length') ?? NaN);
  } catch (error) {
    if (!redact) throw error;
    throw sanitizedRequestError({ provider, operation, error, timeoutMs, timeoutCode, readFailure: true });
  }
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ProviderRequestError(`${provider} ${operation} response exceeded ${maxBytes} bytes`, {
      provider,
      operation,
      status: response.status,
      code: tooLargeCode,
    });
  }
  if (response.body === null || response.body === undefined) {
    if (typeof response.text !== 'function') return '';
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      if (!redact) throw error;
      if (signal?.aborted === true) {
        throw sanitizedRequestError({ provider, operation, error: signal.reason ?? error, aborted: true });
      }
      if (timeoutSignal?.aborted === true) {
        throw sanitizedRequestError({ provider, operation, error, timedOut: true, timeoutMs, timeoutCode });
      }
      throw sanitizedRequestError({ provider, operation, error, readFailure: true });
    }
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new ProviderRequestError(`${provider} ${operation} response exceeded ${maxBytes} bytes`, {
        provider,
        operation,
        status: response.status,
        code: tooLargeCode,
      });
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ProviderRequestError(`${provider} ${operation} response exceeded ${maxBytes} bytes`, {
          provider,
          operation,
          status: response.status,
          code: tooLargeCode,
        });
      }
      chunks.push(value);
    }
  } catch (error) {
    if (signal?.aborted === true) {
      const reason = signal.reason ?? error;
      if (redact) throw sanitizedRequestError({ provider, operation, error: reason, aborted: true });
      throw new ProviderRequestError(`${provider} ${operation} aborted`, {
        provider,
        operation,
        code: 'WEB_ABORTED',
        cause: reason,
      });
    }
    if (timeoutSignal?.aborted === true) {
      if (redact) throw sanitizedRequestError({ provider, operation, error, timedOut: true, timeoutMs, timeoutCode });
      const suffix = timeoutMs === undefined ? '' : ` after ${timeoutMs} ms`;
      throw new ProviderRequestError(`${provider} ${operation} timed out${suffix}`, {
        provider,
        operation,
        code: timeoutCode,
        cause: error,
      });
    }
    if (error instanceof ProviderRequestError) throw error;
    if (redact) throw sanitizedRequestError({ provider, operation, error, readFailure: true });
    throw new ProviderRequestError(`${provider} ${operation} response read failed: ${errorMessage(error)}`, {
      provider,
      operation,
      cause: error,
    });
  }

  options.onBodyRead?.(total);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let contentType = '';
  try {
    contentType = response.headers.get('content-type') ?? '';
  } catch (error) {
    if (!redact) throw error;
    throw sanitizedRequestError({ provider, operation, error, readFailure: true });
  }
  if (bytes[0] === 0x1f && bytes[1] === 0x8b && /^(?:x-)?gzip$/iu.test(response.headers.get('content-encoding')?.trim() ?? '')) {
    let decoded;
    try {
      decoded = gunzipSync(bytes, { maxOutputLength: maxBytes });
    } catch (error) {
      const tooLarge = error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE';
      throw new ProviderRequestError(tooLarge ? `${provider} ${operation} response exceeded ${maxBytes} bytes` : 'Invalid gzip response', {
        provider,
        operation,
        status: response.status,
        code: tooLarge ? tooLargeCode : 'WEB_INVALID_RESPONSE',
      });
    }
    return decodeBody(decoded, contentType, options.htmlCharset);
  }
  return decodeBody(bytes, contentType, options.htmlCharset);
}

function parseRetryAfterMs(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(String(value));
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

export function safeRetryAfterMs(response: Response): number | undefined {
  try {
    const ms = parseRetryAfterMs(response.headers.get('retry-after'));
    return ms !== undefined && Number.isFinite(ms) && ms > 0 ? ms : undefined;
  } catch {
    return undefined;
  }
}

function responseHeadersOf(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  return headers;
}

export function joinURL(baseURL: string, path: string): string {
  if (!isHTTPURL(baseURL)) {
    throw new ProviderRequestError(`invalid base URL "${String(baseURL)}"`, {
      provider: 'web-search-router',
      operation: 'request',
    });
  }
  const base = baseURL.trim().replace(/\/+$/u, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base}${suffix}`;
}

interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  timeoutCode?: string;
  provider?: string;
  operation?: string;
  redirect?: 'error' | 'follow' | 'manual';
  parse?: 'json' | 'text';
  assertPublic?: boolean;
  maxBytes?: number;
  tooLargeCode?: string;
  lookup?: (hostname: string) => Promise<readonly LookupEntry[]>;
  networkMode?: string | undefined;
}

const MAX_REQUEST_REDIRECTS = 5;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_REDIRECT_QUERY_KEY =
  /^(?:token|access[_-]?token|refresh[_-]?token|auth|authorization|api[_-]?key|apikey|key|secret|password|passwd|sig|signature|credential|session)$/iu;

function redirectFailure(message: string, code: 'WEB_PRIVATE_URL' | 'WEB_BLOCKED_URL' | 'WEB_INVALID_URL', cause?: unknown): Error {
  return webError(message, code, cause === undefined ? undefined : { cause });
}

function stripCredentialHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (/^(?:authorization|proxy-authorization|x-api-key|cookie)$/iu.test(name)) continue;
    out[name] = value;
  }
  return out;
}

function stripEntityHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (/^(?:content-type|content-length)$/iu.test(name)) continue;
    out[name] = value;
  }
  return out;
}

function isCrossOrigin(fromUrl: string, toUrl: string): boolean {
  try {
    return new URL(fromUrl).origin !== new URL(toUrl).origin;
  } catch {
    return true;
  }
}

function withAbortSignal<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    let pending: Promise<T>;
    try {
      pending = run();
    } catch (error) {
      signal.removeEventListener('abort', onAbort);
      reject(error);
      return;
    }
    pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export async function requestJSON<T = unknown>(
  url: string,
  options: RequestOptions = {},
): Promise<{ data: T | undefined; response: Response }> {
  const {
    method = 'GET',
    headers = {},
    body,
    signal,
    timeoutMs = 60_000,
    timeoutCode = 'WEB_PROVIDER_ERROR',
    provider = 'provider',
    operation = 'request',
    redirect = 'error',
    parse = 'json',
    assertPublic = false,
    maxBytes,
    tooLargeCode,
    lookup,
    networkMode,
  } = options;

  if (networkMode !== undefined && networkMode !== 'auto' && networkMode !== 'direct' && networkMode !== 'host') {
    throw new InvalidNetworkModeError(provider, operation);
  }
  const transport = networkMode ?? 'auto';
  const authenticated = Object.keys(headers).some((name) => /^(?:authorization|x-api-key)$/iu.test(name));

  const timeoutController = new AbortController();
  const deadlineError = (error: unknown): ProviderRequestError | undefined => {
    if (signal?.aborted === true) {
      const reason = signal.reason ?? error;
      if (authenticated) return sanitizedRequestError({ provider, operation, error: reason, aborted: true });
      return new ProviderRequestError(`${provider} ${operation} aborted`, {
        provider,
        operation,
        code: 'WEB_ABORTED',
        cause: reason,
      });
    }
    if (timeoutController.signal.aborted) {
      if (authenticated) return sanitizedRequestError({ provider, operation, error, timedOut: true, timeoutMs, timeoutCode });
      return new ProviderRequestError(`${provider} ${operation} timed out after ${timeoutMs} ms`, {
        provider,
        operation,
        code: timeoutCode,
        cause: error,
      });
    }
    return undefined;
  };

  let addresses: Array<{ address: string; family: number }> | undefined;
  if ((assertPublic || transport === 'direct') && !isHTTPURL(url)) {
    throw new ProviderRequestError(`${provider} ${operation} requires an absolute HTTP(S) URL`, {
      provider,
      operation,
      code: 'WEB_INVALID_URL',
    });
  }
  if (assertPublic && transport !== 'direct') {
    try {
      addresses = await assertPublicHttpUrl(url, lookup === undefined ? {} : { lookup });
    } catch (error) {
      if (authenticated) throw sanitizedValidationError(provider, operation, error);
      throw error;
    }
  }

  const timer = setTimeout(() => {
    timeoutController.abort(new DOMException(`${provider} ${operation} timed out after ${timeoutMs} ms`, 'TimeoutError'));
  }, timeoutMs);
  const requestSignal = signal === undefined ? timeoutController.signal : AbortSignal.any([signal, timeoutController.signal]);

  if (transport === 'direct') {
    try {
      addresses = await withAbortSignal(
        () =>
          assertPublicHttpUrl(url, {
            ...(lookup === undefined ? {} : { lookup }),
            env: {},
          }),
        requestSignal,
      );
    } catch (error) {
      clearTimeout(timer);
      const failure = deadlineError(error);
      if (failure !== undefined) throw failure;
      if (authenticated) throw sanitizedValidationError(provider, operation, error);
      throw error;
    }
  }

  let response: Response;
  try {
    let currentUrl = url;
    let currentMethod = method;
    const initialBody = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    let currentBody = initialBody;
    let currentHeaders: Record<string, string> = { accept: 'application/json', ...headers };
    let currentAddresses = addresses;
    let usePinned = transport === 'direct' || (transport === 'auto' && currentAddresses !== undefined && currentAddresses.length > 0);
    for (let hop = 0; ; hop += 1) {
      trackSource(provider, hop > 0);
      if (usePinned) {
        const pinned = await fetchPinned(currentUrl, {
          addresses: currentAddresses,
          headers: currentHeaders,
          ...(currentBody === undefined ? {} : { body: currentBody }),
          method: currentMethod,
          redirect: redirect === 'follow' ? 'manual' : redirect,
          signal: requestSignal,
        });
        const nullBodyStatus =
          pinned.status === 204 || pinned.status === 205 || pinned.status === 304 || currentMethod.toUpperCase() === 'HEAD';
        response = new Response(nullBodyStatus ? null : pinned.body, { status: pinned.status, headers: pinned.headers });
      } else {
        response = await fetch(currentUrl, {
          method: currentMethod,
          redirect: redirect === 'follow' ? 'manual' : redirect,
          headers: currentHeaders,
          ...(currentBody === undefined ? {} : { body: currentBody }),
          signal: requestSignal,
        });
      }
      if (redirect !== 'follow' || !REDIRECT_STATUSES.has(response.status)) break;
      const location = response.headers.get('location');
      if (location === null) break;
      await response.body?.cancel().catch(() => {});
      if (hop === MAX_REQUEST_REDIRECTS) {
        throw redirectFailure(`${provider} ${operation} exceeded ${MAX_REQUEST_REDIRECTS} redirects`, 'WEB_BLOCKED_URL');
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch (cause) {
        throw redirectFailure(`${provider} ${operation} redirect target is not a valid URL`, 'WEB_INVALID_URL', cause);
      }
      if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
        throw redirectFailure(`${provider} ${operation} redirect target is not HTTP(S)`, 'WEB_BLOCKED_URL');
      }
      if (nextUrl.username.length > 0 || nextUrl.password.length > 0 || nextUrl.hash.length > 0) {
        throw redirectFailure(`${provider} ${operation} redirect target contains credentials or fragment`, 'WEB_BLOCKED_URL');
      }
      let sensitiveQuery = false;
      for (const [key] of nextUrl.searchParams) {
        if (SENSITIVE_REDIRECT_QUERY_KEY.test(key)) {
          sensitiveQuery = true;
          break;
        }
      }
      if (sensitiveQuery) {
        throw redirectFailure(`${provider} ${operation} redirect target contains sensitive query parameters`, 'WEB_BLOCKED_URL');
      }
      const resolvedNext = await assertPublicHttpUrl(nextUrl.href, {
        ...(lookup === undefined ? {} : { lookup }),
        env: {},
      });
      const rewriteToGet =
        response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod.toUpperCase() === 'POST');
      if (isCrossOrigin(currentUrl, nextUrl.href)) {
        currentHeaders = stripCredentialHeaders(currentHeaders);
      }
      if (rewriteToGet) {
        currentMethod = 'GET';
        currentBody = undefined;
        currentHeaders = stripEntityHeaders(currentHeaders);
      }
      currentUrl = nextUrl.href;
      currentAddresses = resolvedNext;
      usePinned = transport === 'direct' || (transport === 'auto' && currentAddresses !== undefined && currentAddresses.length > 0);
    }
  } catch (error) {
    clearTimeout(timer);
    const failure = deadlineError(error);
    if (failure !== undefined) throw failure;
    if (error instanceof ProviderRequestError) throw error;
    if (isSeamError(error) || (error instanceof Error && error.name === 'WebError')) {
      if (!authenticated) throw error;
      throw sanitizedValidationError(provider, operation, error);
    }
    if (authenticated) throw sanitizedRequestError({ provider, operation, error });
    throw new ProviderRequestError(`${provider} ${operation} request failed: ${errorMessage(error)}`, {
      provider,
      operation,
      cause: error,
    });
  }

  let text: string;
  try {
    text = await readResponseText(response, {
      signal,
      timeoutSignal: timeoutController.signal,
      provider,
      operation,
      timeoutMs,
      timeoutCode,
      tooLargeCode: tooLargeCode ?? 'WEB_PROVIDER_ERROR',
      redact: authenticated,
      ...(maxBytes === undefined ? {} : { maxBytes }),
    });
  } catch (error) {
    if (!authenticated) throw error;
    if (error instanceof ProviderRequestError) throw error;
    const failure = deadlineError(error);
    if (failure !== undefined) throw failure;
    throw sanitizedRequestError({ provider, operation, error, readFailure: true });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    if (authenticated) {
      throw new ProviderRequestError(httpFailureMessage(provider, operation, response.status), {
        provider,
        operation,
        status: response.status,
        code: webErrorCodeForHttpStatus(response.status),
        retryAfterMs: safeRetryAfterMs(response),
      });
    }
    let detail = '';
    if (text.length > 0) {
      try {
        detail = extractErrorDetail(JSON.parse(text));
      } catch {
        detail = text;
      }
    }
    detail = detail.replace(/\s+/gu, ' ').trim().slice(0, 2_000);
    throw new ProviderRequestError(`${provider} ${operation} failed (HTTP ${response.status})${detail.length > 0 ? `: ${detail}` : ''}`, {
      provider,
      operation,
      status: response.status,
      code: webErrorCodeForHttpStatus(response.status),
      retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
      responseBody: text,
      responseHeaders: responseHeadersOf(response),
    });
  }

  let data: unknown;
  if (parse === 'text') {
    data = text;
  } else if (text.length > 0) {
    try {
      data = JSON.parse(text);
    } catch (error) {
      if (authenticated) {
        throw new ProviderRequestError(`${provider} ${operation} returned invalid JSON`, { provider, operation, status: response.status });
      }
      throw new ProviderRequestError(`${provider} ${operation} returned invalid JSON: ${errorMessage(error)}`, {
        provider,
        operation,
        status: response.status,
        cause: error,
        responseBody: text,
        responseHeaders: responseHeadersOf(response),
      });
    }
  }

  trackUsage(provider, data);
  return { data: data as T | undefined, response };
}

function extractErrorDetail(data: Record<string, unknown> | string | null | undefined): string {
  if (typeof data === 'string') return data;
  if (data === null || typeof data !== 'object') return '';
  if (typeof data.error === 'string') return data.error;
  if (data.error !== null && typeof data.error === 'object') {
    if ('message' in data.error && typeof data.error.message === 'string') return data.error.message;
    if ('error' in data.error && typeof data.error.error === 'string') return data.error.error;
  }
  if (typeof data.message === 'string') return data.message;
  if (typeof data.detail === 'string') return data.detail;
  if (data.detail !== null && typeof data.detail === 'object') {
    if ('error' in data.detail && typeof data.detail.error === 'string') return data.detail.error;
  }
  if (Array.isArray(data.detail)) {
    return data.detail
      .map((item) => (item !== null && typeof item === 'object' && typeof item.msg === 'string' ? item.msg : ''))
      .filter((item) => item.length > 0)
      .join('; ');
  }
  return '';
}

export function requestText(url: string, options: RequestOptions = {}): Promise<{ data: string | undefined; response: Response }> {
  return requestJSON<string>(url, { ...options, parse: 'text' });
}
