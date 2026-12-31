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
  | { readonly source: 'fetch-target-access' | 'fetch-target-raster' | 'fetch-target-content' }
  | { readonly source: 'fetch-target-dynamic'; readonly renderDelayMs?: number }
  | { readonly source: 'upstream-network-restriction' | 'anonymous-rejection' }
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
  if (isAbortLike(error) || internalErrorMark(error)?.source === 'fetch-target-raster') return false;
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

const RATE_LIMIT_PATTERN =
  /(?:rate[\s_-]?limit|too many requests|throttl|quota (?:exceeded|exhausted)|allowance (?:exceeded|exhausted|used))/iu;
const TARGET_CHALLENGE_PATTERN =
  /(?:bot[_ -]?blocked|bot[_ -]?wall|challenge|captcha|verify (?:that )?you are (?:a )?human|just a moment|enable javascript and cookies|checking your browser|cf-chl|challenge-platform|请先登录|登录后(?:继续|查看)|请登录|账号登录|人机验证|验证码|安全验证|访问被拒绝|拒绝访问|访问受限)/iu;
const SITE_DENIAL_PATTERN =
  /(?:robots|access denied|forbidden|login (?:required|wall)|sign in to continue|log in to continue|please (?:sign|log) in|authentication required)/iu;
const AUTH_PATTERN = /(?:invalid (?:api )?key|unauthorized|expired key|revoked key|authentication (?:failed|rejected)|permission denied)/iu;

function errorTextOf(value: unknown, depth = 0): string {
  if (typeof value === 'string') return value;
  if (depth > 3 || !isErrorLike(value)) return '';
  if (Array.isArray(value)) return value.map((entry) => errorTextOf(entry, depth + 1)).join(' ');
  return ['message', 'error', 'code', 'detail', 'reason', 'cause']
    .map((key) => (key in value ? errorTextOf(value[key], depth + 1) : ''))
    .join(' ');
}

export function credentialFailureKind(error: unknown, code?: number): 'blocked' | 'auth' | 'rate' | 'unknown' {
  const text = errorTextOf(error);
  if (TARGET_CHALLENGE_PATTERN.test(text)) return 'blocked';
  if (code === 401 || code === 403) return 'auth';
  if (code === 429) return 'rate';
  if (AUTH_PATTERN.test(text)) return 'auth';
  if (SITE_DENIAL_PATTERN.test(text)) return 'blocked';
  if (RATE_LIMIT_PATTERN.test(text)) return 'rate';
  return 'unknown';
}

export function credentialBusinessFailure(
  service: string,
  operation: string,
  error: unknown,
  fallback: WebErrorCode = 'WEB_PROVIDER_ERROR',
): Error {
  const prefix = `${service} ${operation}`;
  const kind = credentialFailureKind(error);
  if (kind === 'blocked') return webError(`${prefix} failed: the target site blocked the request`, 'WEB_BLOCKED_URL');
  if (kind === 'auth')
    return webError(`${prefix} failed: authentication rejected. Check the API key and permissions, then try again.`, 'WEB_PROVIDER_ERROR');
  if (kind === 'rate') return webError(`${prefix} rate limited. Try again later.`, 'WEB_RATE_LIMITED');
  return webError(`${prefix} failed: the upstream service returned an error`, fallback);
}

export function retryAfterMilliseconds(error: unknown): number | undefined {
  if (!isErrorLike(error)) return undefined;
  const direct = error.retryAfterMs;
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) return direct;
  const nested = isErrorLike(error.cause) ? error.cause.retryAfterMs : undefined;
  if (typeof nested === 'number' && Number.isFinite(nested) && nested > 0) return nested;
  return undefined;
}

function credentialFailureMessage(service: string, operation: string, status: number | undefined, code: string): string {
  if (status !== undefined && status >= 400) return httpFailureMessage(service, operation, status);
  const prefix = `${service} ${operation}`;
  if (code === 'WEB_ABORTED') return `${prefix} aborted`;
  if (code === 'WEB_FETCH_TIMEOUT') return `${prefix} timed out`;
  if (code === 'WEB_RATE_LIMITED') return `${prefix} rate limited. Try again later.`;
  if (code === 'WEB_FETCH_TOO_LARGE') return `${prefix} response exceeded the size limit`;
  if (code === 'WEB_INVALID_RESPONSE') return `${prefix} returned an invalid response`;
  if (code === 'WEB_INVALID_URL' || code === 'WEB_PRIVATE_URL' || code === 'WEB_BLOCKED_URL') {
    return `${prefix} request URL is not allowed`;
  }
  return serviceRequestFailureMessage(service);
}

export function safeCredentialError(service: string, operation: string, error: unknown): Error {
  if (isSeamError(error) && error.cause === undefined) return error;
  const status = failureStatus(error);
  const retryAfterMs = retryAfterMilliseconds(error);
  let code = isErrorLike(error) && typeof error.code === 'string' && error.code.startsWith('WEB_') ? error.code : 'WEB_PROVIDER_ERROR';
  const timedOutText =
    isErrorLike(error) && typeof error.message === 'string' && /\btimed out\b/iu.test(error.message) && code !== 'WEB_ABORTED';
  if (timedOutText || code === 'WEB_FETCH_TIMEOUT' || code === 'ETIMEDOUT') {
    code = 'WEB_FETCH_TIMEOUT';
  }
  const message = credentialFailureMessage(service, operation, status, code);
  if (status === undefined && retryAfterMs === undefined) return webError(message, code);
  const cause = {
    ...(status === undefined ? {} : { status }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  };
  return webError(message, code, { cause });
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
    return markInternalError(failure, { source: vpnProxyRestriction ? 'upstream-network-restriction' : 'anonymous-rejection' });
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
