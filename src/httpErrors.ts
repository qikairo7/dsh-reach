import { httpFailureMessage, isSeamError, webError, webErrorCodeForHttpStatus } from './errors.ts';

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

export function sanitizedRequestError({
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

export function sanitizedValidationError(provider: string, operation: string, error: unknown): Error {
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
