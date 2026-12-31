import { errorMessage, httpFailureMessage, isSeamError, webError, webErrorCodeForHttpStatus } from './errors.ts';
import { assertPublicHttpUrl } from './host.ts';
import type { LookupEntry } from './host.ts';
import { InvalidNetworkModeError, ProviderRequestError, sanitizedRequestError, sanitizedValidationError } from './httpErrors.ts';
import { isHTTPURL, parseRetryAfterMs, readResponseText, responseHeadersOf, safeRetryAfterMs } from './httpResponse.ts';
import { fetchPinned } from './pinnedFetch.ts';
import { trackSource, trackUsage } from './turn.ts';
import { sharedCallAnnotations } from './callAnnotations.ts';
import { registerInternalDeadline } from './deadline.ts';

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
  request?: typeof import('node:https').request;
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
    request,
  } = options;

  if (networkMode !== undefined && networkMode !== 'auto' && networkMode !== 'direct' && networkMode !== 'host') {
    throw new InvalidNetworkModeError(provider, operation);
  }
  const transport = networkMode ?? 'auto';
  const authenticated = Object.keys(headers).some((name) => /^(?:authorization|x-api-key)$/iu.test(name));

  const timeoutController = new AbortController();
  registerInternalDeadline(timeoutController.signal);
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
  registerInternalDeadline(requestSignal, timeoutController.signal);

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
    let usePinned =
      request !== undefined ||
      transport === 'direct' ||
      (transport === 'auto' && currentAddresses !== undefined && currentAddresses.length > 0);
    for (let hop = 0; ; hop += 1) {
      trackSource(provider, hop > 0);
      sharedCallAnnotations.current?.noteSource(provider === 'web-search-router' ? 'direct' : provider);
      if (usePinned) {
        const pinned = await fetchPinned(currentUrl, {
          addresses: currentAddresses,
          ...(request === undefined ? {} : { request }),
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
      usePinned =
        request !== undefined ||
        transport === 'direct' ||
        (transport === 'auto' && currentAddresses !== undefined && currentAddresses.length > 0);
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

export { InvalidNetworkModeError, ProviderRequestError } from './httpErrors.ts';
export { isHTTPURL, MAX_RESPONSE_BODY_BYTES, readResponseText, safeRetryAfterMs } from './httpResponse.ts';
