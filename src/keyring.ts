import type { AsyncLocalStorage } from 'node:async_hooks';
import type { Clock } from './deadline.ts';
import { classifyFailure, webError } from './errors.ts';

const KEYED_METHODS = new Set(['search', 'fetch', 'searchAdvanced', 'extractMany', 'searchWithDomains']);

const MAX_REST_MS = 30 * 60_000;

export const ENTER_KEY_SLOT: unique symbol = Symbol('dsh-reach.enter-key-slot');

export type KeyPreflightSkipReason = 'paused' | 'unconfirmed';

export type KeyPreflightSkipObserver = (reason: KeyPreflightSkipReason) => void;

export interface KeyPreflightHandle {
  readonly token: unknown;
  commit(token: unknown): void;
  release(token: unknown, error?: unknown): void;
  usable?(): boolean;
  discard?(token: unknown): void;
}

export interface KeyFallbackContext {
  readonly attempted: boolean;
  readonly lastError: unknown;
  readonly skipReason?: KeyPreflightSkipReason;
}

interface MultiKeyOptions<Provider extends KeyedProvider> {
  readonly provider: Provider;
  readonly factory: (key: string) => Provider;
  readonly resolveKeys: () => Promise<readonly (string | ResolvedKey)[]>;
  readonly slots: AsyncLocalStorage<{ slot: number | undefined }>;
  readonly clock: Clock;
  readonly beforeKey?: (
    key: string,
    method: string,
    args: readonly unknown[],
    onSkip?: KeyPreflightSkipObserver,
  ) => Promise<KeyPreflightHandle | null>;
  readonly fallback?: (method: string, args: readonly unknown[], context: KeyFallbackContext) => Promise<unknown>;
}

interface ResolvedKey {
  readonly key: string;
  readonly slot: number;
}

type KeyedCall = (...args: unknown[]) => unknown;

interface KeyedProvider {
  ready(): Promise<boolean>;
  available(): boolean;
  [member: string]: KeyedCall;
}

interface KeyedResolver {
  (reference: string | undefined): Promise<string | undefined>;
  all?: (reference: string | undefined) => Promise<string[]>;
}

export function shouldRotateKey(error: unknown): boolean {
  const failureClass = classifyFailure(error);
  return failureClass === 'quota' || failureClass === 'auth';
}

function restMilliseconds(error: unknown): number {
  const failure = error !== null && typeof error === 'object' ? error : {};
  const cause = 'cause' in failure && failure.cause !== null && typeof failure.cause === 'object' ? failure.cause : {};
  const retryAfterMs =
    ('retryAfterMs' in failure ? failure.retryAfterMs : undefined) ?? ('retryAfterMs' in cause ? cause.retryAfterMs : undefined);
  if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(retryAfterMs, MAX_REST_MS);
  }
  const status = ('status' in failure ? failure.status : undefined) ?? ('status' in cause ? cause.status : undefined);
  if (status === 429) return 30_000;
  if (status === 402) return 20 * 60_000;
  if (status === undefined) {
    const code = ('code' in failure ? failure.code : undefined) ?? ('code' in cause ? cause.code : undefined);
    if (code === 'WEB_RATE_LIMITED') return 30_000;
  }
  return MAX_REST_MS;
}

export async function resolveKeyCandidates(resolveKey: KeyedResolver | undefined, reference: string | undefined): Promise<string[]> {
  if (typeof resolveKey?.all === 'function') {
    return (await resolveKey.all(reference)).filter((value) => value.trim().length > 0);
  }
  const value = await resolveKey?.(reference);
  return typeof value === 'string' && value.trim().length > 0 ? [value] : [];
}

function keyCandidates(values: readonly (string | ResolvedKey)[]): ResolvedKey[] {
  const seen = new Set<string>();
  const candidates: ResolvedKey[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const entry = values[index];
    const key = (typeof entry === 'string' ? entry : entry.key).trim();
    const slot = typeof entry === 'string' ? index + 1 : entry.slot;
    if (!Number.isSafeInteger(slot) || slot < 1 || key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    candidates.push({ key, slot });
  }
  return candidates;
}

export function createMultiKeyProvider<Provider extends KeyedProvider>({
  provider,
  factory,
  resolveKeys,
  slots,
  clock,
  beforeKey,
  fallback,
}: MultiKeyOptions<Provider>): Provider {
  const instances = new Map<string, Provider>();
  const restingUntil = new Map<string, { until: number; stamp: number }>();
  const preparedSlots = new WeakSet<{ slot: number | undefined }>();
  let restStamp = 0;
  const instanceFor = (key: string): Provider => {
    let instance = instances.get(key);
    if (instance === undefined) {
      instance = factory(key);
      instances.set(key, instance);
    }
    return instance;
  };

  const invoke = async (method: string, args: unknown[]): Promise<unknown> => {
    const inherited = slots.getStore();
    let answer: { slot: number | undefined };
    if (inherited !== undefined && preparedSlots.has(inherited)) {
      preparedSlots.delete(inherited);
      answer = inherited;
      answer.slot = undefined;
    } else {
      answer = { slot: undefined };
      slots.enterWith(answer);
    }
    const startedStamp = restStamp;
    const candidates = keyCandidates(await resolveKeys());
    if (candidates.length === 0) return provider[method](...args);
    const now = clock();
    const readyCandidates = candidates.filter(({ key }) => (restingUntil.get(key)?.until ?? 0) <= now);
    const attemptCandidates = readyCandidates.length === 0 ? candidates : readyCandidates;
    let attempted = false;
    let lastError: unknown;
    let allPaused = attemptCandidates.length > 0;
    let allUnconfirmed = attemptCandidates.length > 0;
    for (const { key, slot } of attemptCandidates) {
      let skipReason: KeyPreflightSkipReason | undefined;
      const preflight =
        beforeKey === undefined
          ? undefined
          : await beforeKey(key, method, args, (reason) => {
              skipReason = reason;
            });
      if (preflight === null) {
        allPaused = allPaused && skipReason === 'paused';
        allUnconfirmed = allUnconfirmed && skipReason === 'unconfirmed';
        continue;
      }
      allPaused = false;
      allUnconfirmed = false;
      if (preflight !== undefined && preflight.usable !== undefined && !preflight.usable()) {
        if (preflight.discard === undefined) preflight.release(preflight.token);
        else preflight.discard(preflight.token);
        continue;
      }
      try {
        attempted = true;
        const result = await instanceFor(key)[method](...args);
        const resting = restingUntil.get(key);
        if (resting === undefined || resting.stamp <= startedStamp) restingUntil.delete(key);
        answer.slot = slot;
        preflight?.commit(preflight.token);
        return result;
      } catch (error) {
        preflight?.release(preflight.token, error);
        if (!shouldRotateKey(error)) throw error;
        restStamp += 1;
        restingUntil.set(key, { until: clock() + restMilliseconds(error), stamp: restStamp });
        lastError = error;
      }
    }
    const skipReason = attempted ? undefined : allPaused ? 'paused' : allUnconfirmed ? 'unconfirmed' : undefined;
    if (fallback !== undefined) {
      return fallback(method, args, { attempted, lastError, ...(skipReason === undefined ? {} : { skipReason }) });
    }
    throw lastError ?? webError('no configured credential is currently available', 'WEB_RATE_LIMITED');
  };

  return new Proxy(provider, {
    get(target, property, receiver) {
      if (property === 'lastKeySlot') return () => slots.getStore()?.slot;
      if (property === ENTER_KEY_SLOT) {
        return () => {
          const state = { slot: undefined };
          preparedSlots.add(state);
          slots.enterWith(state);
        };
      }
      if (property === 'ready') {
        return async () => {
          if (keyCandidates(await resolveKeys()).length > 0) return true;
          return target.ready();
        };
      }
      if (property === 'available') {
        return () =>
          instances.size === 0 ? target.available() : [...instances.values()].some((instance) => instance.available?.() ?? true);
      }
      if (typeof property === 'string' && KEYED_METHODS.has(property)) {
        const member = Reflect.get(target, property, receiver);
        if (typeof member !== 'function') return member;
        return (...args: unknown[]) => invoke(property, args);
      }
      return Reflect.get(target, property, receiver);
    },
  });
}
