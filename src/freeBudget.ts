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
function signalOf(args: readonly unknown[]): AbortSignal | undefined {
  return args.find(
    (candidate): candidate is AbortSignal =>
      candidate !== null &&
      typeof candidate === 'object' &&
      'aborted' in candidate &&
      typeof Reflect.get(candidate, 'addEventListener') === 'function',
  );
}
function isIndeterminateOutcome(root: unknown): boolean {
  const pending = [root];
  const visited = new Set<object>();
  while (pending.length > 0) {
    const error = pending.pop();
    if (error === null || typeof error !== 'object' || visited.has(error)) continue;
    visited.add(error);
    const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    const name = 'name' in error && typeof error.name === 'string' ? error.name : undefined;
    const message = error instanceof Error ? error.message : 'message' in error && typeof error.message === 'string' ? error.message : '';
    if (
      (code !== undefined && INDETERMINATE_FAILURE_CODES.has(code)) ||
      name === 'AbortError' ||
      name === 'TimeoutError' ||
      /timed out|aborted/iu.test(message)
    ) {
      return true;
    }
    if ('cause' in error) pending.push(error.cause);
    if ('errors' in error && Array.isArray(error.errors)) pending.push(...error.errors);
  }
  return false;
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
    if (!key.trim() || !config || config.enabled === false || typeof config.baseURL !== 'string' || !isOfficialEndpoint(providerId, config))
      return null;
    const identity = quotaIdentityFor(quotaFamily(providerId), config.baseURL, key);
    const now = clock();
    const isCooling = (at: number) =>
      at < blockedUntil || at < (cooldownUntil.get(key) ?? 0) || exhausted(providerId, identity, args[0], at);
    if (isCooling(now)) {
      onSkip?.('paused');
      return null;
    }
    const invalidate = () => {
      invalidateQuotaCaches({ providerId, identity }, clock());
    };
    return {
      token: undefined,
      commit: invalidate,
      [PREFLIGHT_COOLDOWN_PEEK]: () => isCooling(clock()),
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
