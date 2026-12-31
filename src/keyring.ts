import type { AsyncLocalStorage } from 'node:async_hooks';
import type { Clock } from './deadline.ts';
import { classifyFailure, failureStatus, retryAfterMilliseconds, webError } from './errors.ts';
import { ProviderSkipError } from './providerRunner.ts';
import { canClearRestOnSuccess, isKeyAvailable, restDurationMs, shouldRotateFailure } from './keyRotation.ts';
import { createSharedCooldownStore } from './sharedCooldown.ts';
const KEYED_METHODS = ['search', 'fetch', 'searchWithDomains'] as const;
type KeyedMethod = (typeof KEYED_METHODS)[number];
export const ENTER_KEY_SLOT: unique symbol = Symbol('dsh-reach.enter-key-slot');
export type KeyPreflightSkipReason = 'paused' | 'unconfirmed';
export type KeyPreflightSkipObserver = (reason: KeyPreflightSkipReason) => void;
export interface KeyPreflightHandle {
  readonly token: unknown;
  commit(token: unknown): void;
  release(token: unknown, error?: unknown): void;
}
export interface KeyFallbackContext {
  readonly attempted: boolean;
  readonly lastError: unknown;
  readonly skipReason?: KeyPreflightSkipReason;
}
interface MultiKeyOptions<Provider extends KeyedProvider> {
  readonly providerId: string;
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
interface KeyedProvider {
  ready(): Promise<boolean>;
  available(): boolean;
}
function callProvider(provider: KeyedProvider, method: KeyedMethod, args: unknown[]): unknown {
  const member: unknown = Reflect.get(provider, method);
  if (typeof member !== 'function') throw new TypeError(`Provider does not support ${method}`);
  return Reflect.apply(member, provider, args);
}
export function shouldRotateKey(error: unknown): boolean {
  return shouldRotateFailure(classifyFailure(error));
}
function restMilliseconds(error: unknown): number {
  const failure = error !== null && typeof error === 'object' ? error : {};
  const cause = 'cause' in failure && failure.cause !== null && typeof failure.cause === 'object' ? failure.cause : {};
  const retryAfterMs =
    ('retryAfterMs' in failure ? failure.retryAfterMs : undefined) ?? ('retryAfterMs' in cause ? cause.retryAfterMs : undefined);
  const status = ('status' in failure ? failure.status : undefined) ?? ('status' in cause ? cause.status : undefined);
  const code =
    status === undefined ? (('code' in failure ? failure.code : undefined) ?? ('code' in cause ? cause.code : undefined)) : undefined;
  return restDurationMs(
    typeof retryAfterMs === 'number' ? retryAfterMs : 0,
    typeof status === 'number' ? status : 0,
    typeof code === 'string' ? code : '',
  );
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
  providerId,
  provider,
  factory,
  resolveKeys,
  slots,
  clock,
  beforeKey,
  fallback,
}: MultiKeyOptions<Provider>): Provider {
  if (typeof providerId !== 'string' || providerId.trim().length === 0) throw new TypeError('providerId is required');
  const sharedCooldowns = createSharedCooldownStore(process.env.DSH_REACH_STATE_DIR?.trim() || undefined);
  const instances = new Map<string, Provider>();
  const restingUntil = new Map<string, { until: number; stamp: number; error: unknown }>();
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
  const invoke = async (method: KeyedMethod, args: unknown[]): Promise<unknown> => {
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
    if (candidates.length === 0) return callProvider(provider, method, args);
    const now = clock();
    const readyCandidates = candidates.filter(
      ({ key }) =>
        isKeyAvailable(restingUntil.get(key)?.until ?? 0, now) && isKeyAvailable(sharedCooldowns.read(providerId, method, key, now), now),
    );
    if (readyCandidates.length === 0) {
      const message = 'All configured keys are temporarily resting after credential or quota failures';
      throw new ProviderSkipError(message, { attempted: false, code: 'WEB_RATE_LIMITED', message });
    }
    const attemptCandidates = readyCandidates;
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
      try {
        attempted = true;
        const result = await callProvider(instanceFor(key), method, args);
        const resting = restingUntil.get(key);
        if (resting !== undefined && canClearRestOnSuccess(resting.stamp, startedStamp)) {
          restStamp += 1;
          restingUntil.set(key, { until: 0, stamp: restStamp, error: undefined });
        }
        answer.slot = slot;
        preflight?.commit(preflight.token);
        return result;
      } catch (error) {
        preflight?.release(preflight.token, error);
        if (!shouldRotateKey(error)) throw error;
        const retryAfterMs = restMilliseconds(error);
        const until = clock() + retryAfterMs;
        const prior = restingUntil.get(key);
        const supersededByNewerState = prior !== undefined && prior.stamp > startedStamp;
        const shortensActiveRest = supersededByNewerState && prior.until > clock() && until < prior.until;
        const followsNewerRecovery = supersededByNewerState && prior.until <= clock() && prior.error === undefined;
        if (!shortensActiveRest && !followsNewerRecovery) {
          const effectiveUntil = supersededByNewerState && until < prior.until ? prior.until : until;
          restStamp += 1;
          restingUntil.set(key, { until: effectiveUntil, stamp: restStamp, error });
          const retryAfter = retryAfterMilliseconds(error);
          if (failureStatus(error) === 429 && retryAfter !== undefined) {
            sharedCooldowns.rest(providerId, method, key, clock(), effectiveUntil);
          }
        }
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
      const method = KEYED_METHODS.find((candidate) => candidate === property);
      if (method !== undefined) {
        const member = Reflect.get(target, property, receiver);
        if (typeof member !== 'function') return member;
        return (...args: unknown[]) => invoke(method, args);
      }
      return Reflect.get(target, property, receiver);
    },
  });
}
