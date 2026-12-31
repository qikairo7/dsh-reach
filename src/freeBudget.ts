import { isInternalDeadline, type Clock } from './deadline.ts';
import type { KeyPreflightHandle, KeyPreflightSkipObserver } from './keyring.ts';
import { classifyFailure, webError } from './errors.ts';
import { invalidateQuotaCaches, readQuotaReading, readZhihuBucketByIdentity } from './quotaStore.ts';
import { isZhihuHost, parseQuerySyntax } from './query.ts';
import { quotaFamily, quotaIdentityFor } from './quotaIdentity.ts';
import type { HealthSettings } from './probe.ts';
import { isOfficialEndpoint, providerSettings } from './settings.ts';
const INDETERMINATE_FAILURE_CODES: ReadonlySet<string> = new Set([
  'WEB_ABORTED',
  'ABORT_ERR',
  'WEB_FETCH_TIMEOUT',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_SOCKET_CONNECTION_TIMEOUT',
]);
const DEFAULT_FAILURE_COOLDOWN_MS = 300_000;
export const PREFLIGHT_COOLDOWN_PEEK: unique symbol = Symbol('dsh-reach.preflight-cooldown-peek');
function errorCodeOf(error: object): string | undefined {
  if (!('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}
function errorNameOf(error: object): string | undefined {
  if (!('name' in error)) return undefined;
  return typeof error.name === 'string' ? error.name : undefined;
}
function errorMessageOf(error: object): string {
  if (error instanceof Error) return error.message;
  if ('message' in error && typeof error.message === 'string') return error.message;
  return '';
}
function walkErrorChain(error: unknown, visit: (error: object) => boolean, visited: Set<object> = new Set<object>()): boolean {
  if (error === null || typeof error !== 'object') return false;
  if (visited.has(error)) return false;
  visited.add(error);
  if (visit(error)) return true;
  if ('cause' in error && walkErrorChain(error.cause, visit, visited)) return true;
  if ('errors' in error && Array.isArray(error.errors)) {
    for (const nested of error.errors) {
      if (walkErrorChain(nested, visit, visited)) return true;
    }
  }
  return false;
}
function signalOf(args: readonly unknown[]): AbortSignal | undefined {
  for (const candidate of args) {
    if (
      candidate !== null &&
      typeof candidate === 'object' &&
      'aborted' in candidate &&
      typeof (candidate as AbortSignal).addEventListener === 'function'
    ) {
      return candidate as AbortSignal;
    }
  }
  return undefined;
}
function isIndeterminateOutcome(error: unknown): boolean {
  return walkErrorChain(error, (node) => {
    const code = errorCodeOf(node);
    if (code !== undefined && INDETERMINATE_FAILURE_CODES.has(code)) return true;
    const name = errorNameOf(node);
    if (name === 'AbortError' || name === 'TimeoutError') return true;
    const message = errorMessageOf(node);
    return /timed out/iu.test(message) || /aborted/iu.test(message);
  });
}
function accountGuardAbortError(providerId: string, method: string, signal: AbortSignal): Error {
  if (isInternalDeadline(signal)) {
    const code = method === 'fetch' ? 'WEB_FETCH_TIMEOUT' : 'WEB_PROVIDER_ERROR';
    return webError(`${providerId} ${method} timed out`, code, { cause: { name: 'TimeoutError' } });
  }
  return webError(`${providerId} ${method} aborted`, 'WEB_ABORTED', { cause: { name: 'AbortError' } });
}
function exhausted(providerId: string, identity: string, request: unknown, now: number): boolean {
  if (providerId === 'zhihu' || providerId === 'zhihu-site') {
    const query = request !== null && typeof request === 'object' && 'query' in request ? request.query : undefined;
    const bucket = providerId === 'zhihu-site' || isZhihuHost(parseQuerySyntax(query).site) ? 'site' : 'global';
    return readZhihuBucketByIdentity(bucket, now, identity)?.remaining === 0;
  }
  return readQuotaReading(identity, now, 60_000) === true;
}
export function createAccountGuard(providerId: string, settings: () => HealthSettings, clock: Clock) {
  let blockedUntil = 0;
  const cooldownUntil = new Map<string, number>();
  return async (
    key: string,
    method: string,
    args: readonly unknown[],
    onSkip?: KeyPreflightSkipObserver,
  ): Promise<KeyPreflightHandle | null> => {
    const signal = signalOf(args);
    if (signal?.aborted === true) throw accountGuardAbortError(providerId, method, signal);
    const config = providerSettings(settings(), providerId);
    if (!key.trim() || !config || config.enabled === false || !isOfficialEndpoint(providerId, config)) return null;
    if (typeof config.baseURL !== 'string') return null;
    const identity = quotaIdentityFor(quotaFamily(providerId), config.baseURL, key);
    const now = clock();
    if (now < blockedUntil || now < (cooldownUntil.get(key) ?? 0) || exhausted(providerId, identity, args[0], now)) {
      onSkip?.('paused');
      return null;
    }
    const invalidate = () => {
      invalidateQuotaCaches({ providerId, identity }, clock());
    };
    const isCooling = () =>
      clock() < blockedUntil || clock() < (cooldownUntil.get(key) ?? 0) || exhausted(providerId, identity, args[0], clock());
    return {
      token: undefined,
      commit: invalidate,
      [PREFLIGHT_COOLDOWN_PEEK]: isCooling,
      release: (_token, error) => {
        invalidate();
        if (classifyFailure(error) === 'quota') cooldownUntil.set(key, clock() + DEFAULT_FAILURE_COOLDOWN_MS);
        const callerCancelled = signal?.aborted === true && !isInternalDeadline(signal);
        if (providerId === 'tinyfish' && !callerCancelled && isIndeterminateOutcome(error)) {
          blockedUntil = clock() + DEFAULT_FAILURE_COOLDOWN_MS;
        }
      },
    };
  };
}
