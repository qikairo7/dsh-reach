interface SeamError extends Error {
  readonly code: string;
}

interface ProviderErrorOptions {
  readonly cause?: unknown;
}

interface WebErrorConstructor {
  new (message: string, code: string, options?: ProviderErrorOptions): SeamError;
}

export class ProviderError extends Error {
  declare code: string;

  constructor(message: string, code: string = 'WEB_PROVIDER_ERROR', options: ProviderErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'WebError';
    this.code = code;
  }
}

let WebErrorClass: WebErrorConstructor = ProviderError;
export type InternalErrorMark =
  | { readonly source: 'fetch-target-access' }
  | { readonly source: 'upstream-network-restriction' }
  | { readonly source: 'cloud-safety'; readonly code: string; readonly message: string };
const internalErrorMarks = new WeakMap<object, InternalErrorMark>();

export function setWebErrorClass(ctor: WebErrorConstructor | undefined): void {
  WebErrorClass = typeof ctor === 'function' ? ctor : ProviderError;
}

export function webError(message: string, code: string = 'WEB_PROVIDER_ERROR', options: ProviderErrorOptions = {}): SeamError {
  return new WebErrorClass(message, code, options);
}

function isErrorLike(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function isFirecrawlProvider(provider: string): boolean {
  return provider.trim().toLowerCase() === 'firecrawl';
}

function hasFirecrawlVpnProxyRestriction(error: unknown): boolean {
  if (!isErrorLike(error) || typeof error.responseBody !== 'string') return false;
  let payload: unknown;
  try {
    payload = JSON.parse(error.responseBody);
  } catch {
    return false;
  }
  if (!isErrorLike(payload) || Array.isArray(payload) || payload.success !== false || typeof payload.error !== 'string') {
    return false;
  }
  return /\byour ip address looks like a vpn or proxy\b/iu.test(payload.error.replace(/\s+/gu, ' '));
}

export function isSeamError(error: unknown): error is SeamError {
  return isErrorLike(error) && error.name === 'WebError' && typeof error.code === 'string';
}

export function isAbortLike(error: unknown): boolean {
  return isErrorLike(error) && (error.code === 'WEB_ABORTED' || error.name === 'AbortError');
}

export function hasErrorCode(error: unknown, code: string): boolean {
  return (typeof error === 'object' || typeof error === 'function') && error !== null && 'code' in error && error.code === code;
}

export function markInternalError<T extends object>(error: T, mark: InternalErrorMark): T {
  internalErrorMarks.set(error, mark);
  return error;
}

export function internalErrorMark(error: unknown): InternalErrorMark | undefined {
  return typeof error === 'object' && error !== null ? internalErrorMarks.get(error) : undefined;
}

export type WebErrorCode =
  | 'WEB_ABORTED'
  | 'WEB_BLOCKED_URL'
  | 'WEB_FETCH_TIMEOUT'
  | 'WEB_FETCH_TOO_LARGE'
  | 'WEB_INVALID_RESPONSE'
  | 'WEB_INVALID_URL'
  | 'WEB_PRIVATE_URL'
  | 'WEB_PROVIDER_CREDENTIAL_MISSING'
  | 'WEB_PROVIDER_ERROR'
  | 'WEB_RATE_LIMITED'
  | 'WEB_UNSUPPORTED_CONTENT_TYPE';

type TerminalCode = Extract<WebErrorCode, 'WEB_ABORTED' | 'WEB_INVALID_URL' | 'WEB_PRIVATE_URL'>;

const TERMINAL_CODES: ReadonlySet<string> = new Set<TerminalCode>(['WEB_ABORTED', 'WEB_INVALID_URL', 'WEB_PRIVATE_URL']);

export function isRecoverable(error: unknown): boolean {
  if (isAbortLike(error)) return false;
  return !(isErrorLike(error) && typeof error.code === 'string' && TERMINAL_CODES.has(error.code));
}

export type FailureClass = 'quota' | 'auth' | 'bot-wall' | 'transient' | 'invalid-response' | 'unknown';

export const FAILURE_CLASSES: readonly FailureClass[] = Object.freeze([
  'quota',
  'auth',
  'bot-wall',
  'transient',
  'invalid-response',
  'unknown',
]);

const FAILURE_CLASS_BY_CODE: ReadonlyMap<string, FailureClass> = new Map([
  ['WEB_RATE_LIMITED', 'quota'],
  ['WEB_PROVIDER_CREDENTIAL_MISSING', 'auth'],
  ['WEB_BLOCKED_URL', 'bot-wall'],
  ['WEB_FETCH_TIMEOUT', 'transient'],
  ['WEB_FETCH_TOO_LARGE', 'invalid-response'],
  ['WEB_INVALID_RESPONSE', 'invalid-response'],
  ['WEB_UNSUPPORTED_CONTENT_TYPE', 'invalid-response'],
]);

export function failureStatus(error: unknown): number | undefined {
  if (!isErrorLike(error)) return undefined;
  const cause = isErrorLike(error.cause) ? error.cause : undefined;
  const status = error.status ?? cause?.status ?? cause?.httpStatus;
  return typeof status === 'number' ? status : undefined;
}

export function webErrorCodeForHttpStatus(status: number): WebErrorCode {
  return status === 429 ? 'WEB_RATE_LIMITED' : 'WEB_PROVIDER_ERROR';
}

export function safeServiceFailureReason(service: string, operation: string, status?: number): string {
  const prefix = operation.length > 0 ? `${service} ${operation}` : service;
  if (status === 401 || status === 403) {
    return `${prefix} failed (HTTP ${status}). Check the API key and permissions, then try again.`;
  }
  if (status === 429) return `${prefix} rate limited (HTTP ${status}). Try again later.`;
  if (status !== undefined && status >= 500 && status <= 599) {
    return `${prefix} failed (HTTP ${status}). The service is temporarily unavailable. Try again later.`;
  }
  return `${prefix} endpoint unavailable. Try again later.`;
}

export function httpFailureMessage(service: string, operation: string, status: number): string {
  const prefix = operation.length > 0 ? `${service} ${operation}` : service;
  if (status === 401 || status === 403) {
    return `${prefix} failed (HTTP ${status}). Check the API key and permissions, then try again.`;
  }
  if (status === 402) return `${prefix} failed (HTTP 402). Check the account credits or quota, then try again.`;
  if (status === 408) return `${prefix} timed out (HTTP 408). Try again later.`;
  if (status === 429) return `${prefix} rate limited (HTTP 429). Try again later.`;
  if (status >= 500 && status <= 599) {
    return `${prefix} failed (HTTP ${status}). The service is temporarily unavailable. Try again later.`;
  }
  if (status >= 300 && status <= 599) return `${prefix} failed (HTTP ${status}). Check the service configuration and try again.`;
  return `${service} request failed. Check the service configuration and try again.`;
}

export function serviceLabel(providerId: unknown, detail: { readonly provider?: string } | undefined): string {
  const id = typeof providerId === 'string' ? providerId.trim().toLowerCase() : '';
  const candidate = id.length > 0 ? id : (detail?.provider ?? '').trim().toLowerCase();
  switch (candidate) {
    case 'zhihu':
      return 'Zhihu';
    case 'zhihu-site':
      return 'Zhihu site';
    case 'tinyfish':
      return 'TinyFish';
    case 'tavily':
      return 'Tavily';
    case 'firecrawl':
      return 'Firecrawl';
    case 'keenable':
      return 'Keenable';
    default:
      return 'Provider';
  }
}

export function serviceRequestFailureMessage(service: string): string {
  return `${service} request failed. Check the service URL and network, then try again.`;
}

export function classifyFailure(error: unknown): FailureClass {
  const code = isErrorLike(error) ? error.code : undefined;
  if (typeof code === 'string') {
    const byCode = FAILURE_CLASS_BY_CODE.get(code);
    if (byCode !== undefined) return byCode;
  }
  const status = failureStatus(error);
  if (status === 402 || status === 429) return 'quota';
  if (status === 401 || status === 403) return 'auth';
  if (status === 408 || (status ?? 0) >= 500) return 'transient';
  return 'unknown';
}

export function canFallbackFailure(error: unknown, allowedClasses: ReadonlySet<string>): boolean {
  return isRecoverable(error) && allowedClasses.has(classifyFailure(error));
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function toWebError(
  error: unknown,
  provider: string,
  operation: string,
  options: { readonly fetch?: boolean; readonly anonymous?: boolean } = {},
): SeamError {
  if (isSeamError(error)) return error;
  if (isAbortLike(error)) {
    return webError(`${provider} ${operation} aborted`, 'WEB_ABORTED', { cause: error });
  }
  const code = isErrorLike(error) && typeof error.code === 'string' && /^WEB_/u.test(error.code) ? error.code : undefined;
  if (options.anonymous === true && code === 'WEB_PROVIDER_ERROR' && failureStatus(error) === 403) {
    const vpnProxyRestriction = isFirecrawlProvider(provider) && hasFirecrawlVpnProxyRestriction(error);
    const detail = vpnProxyRestriction
      ? 'the upstream service rejected the anonymous request from a suspected VPN or proxy exit (HTTP 403)'
      : 'the upstream service rejected the anonymous request (HTTP 403)';
    const failure = webError(`${provider} ${operation} failed: ${detail}`, code, { cause: error });
    if (vpnProxyRestriction) markInternalError(failure, { source: 'upstream-network-restriction' });
    return failure;
  }
  if (code === 'WEB_RATE_LIMITED') {
    const status = failureStatus(error);
    const message =
      options.anonymous === true && isFirecrawlProvider(provider) && status === 429
        ? `${provider} ${operation} rate limited (HTTP ${status})`
        : `${provider} ${operation} rate limited: ${errorMessage(error)}`;
    return webError(message, 'WEB_RATE_LIMITED', { cause: error });
  }
  if (code === 'WEB_FETCH_TIMEOUT') {
    return webError(`${provider} ${operation} timed out: ${errorMessage(error)}`, 'WEB_FETCH_TIMEOUT', {
      cause: error,
    });
  }
  if (code !== undefined) {
    return webError(`${provider} ${operation} failed: ${errorMessage(error)}`, code, { cause: error });
  }
  if (options.fetch === true && isErrorLike(error) && error.name === 'TimeoutError') {
    return webError(`${provider} ${operation} timed out: ${errorMessage(error)}`, 'WEB_FETCH_TIMEOUT', {
      cause: error,
    });
  }
  return webError(`${provider} ${operation} failed: ${errorMessage(error)}`, 'WEB_PROVIDER_ERROR', {
    cause: error,
  });
}

export const PROBE_PAUSED_LOCALLY_MESSAGE =
  'DSH-Reach paused verification after an earlier request failed. No new search or fetch request was sent. Try again later.';
export const ZHIHU_FREE_QUOTA_UNCONFIRMED_MESSAGE =
  'DSH-Reach could not confirm available free quota for Zhihu. No search request was sent. Check your quota or try again later.';
export const TINYFISH_BALANCE_UNCONFIRMED_MESSAGE =
  'DSH-Reach could not confirm an available TinyFish balance. No search or fetch request was sent. Check your balance or try again later.';
