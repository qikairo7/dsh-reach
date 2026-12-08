import { classifyFailure } from './errors.ts';

const KEYED_METHODS = new Set(['search', 'fetch', 'searchAdvanced', 'extractMany', 'searchWithDomains']);

const MAX_REST_MS = 30 * 60_000;

interface MultiKeyOptions<Provider extends KeyedProvider> {
  readonly provider: Provider;
  readonly factory: (key: string) => Provider;
  readonly resolveKeys: () => Promise<string[]>;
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
  if (typeof resolveKey?.all === 'function') return resolveKey.all(reference);
  const value = await resolveKey?.(reference);
  return typeof value === 'string' && value.length > 0 ? [value] : [];
}

export function createMultiKeyProvider<Provider extends KeyedProvider>({
  provider,
  factory,
  resolveKeys,
}: MultiKeyOptions<Provider>): Provider {
  const instances = new Map<string, Provider>();
  const restingUntil = new Map<string, number>();
  let answeringSlot: number | undefined;
  const instanceFor = (key: string): Provider => {
    let instance = instances.get(key);
    if (instance === undefined) {
      instance = factory(key);
      instances.set(key, instance);
    }
    return instance;
  };

  const invoke = async (method: string, args: unknown[]): Promise<unknown> => {
    const keys = [...new Set(await resolveKeys())];
    answeringSlot = undefined;
    if (keys.length === 0) return provider[method](...args);
    if (keys.length === 1) {
      const result = await instanceFor(keys[0])[method](...args);
      answeringSlot = 1;
      return result;
    }
    const now = Date.now();
    const readyKeys = keys.filter((key) => (restingUntil.get(key) ?? 0) <= now);
    const candidates = readyKeys.length === 0 ? keys : readyKeys;
    let lastError: unknown;
    for (const key of candidates) {
      try {
        const result = await instanceFor(key)[method](...args);
        restingUntil.delete(key);
        answeringSlot = keys.indexOf(key) + 1;
        return result;
      } catch (error) {
        if (!shouldRotateKey(error)) throw error;
        restingUntil.set(key, Date.now() + restMilliseconds(error));
        lastError = error;
      }
    }
    throw lastError;
  };

  return new Proxy(provider, {
    get(target, property, receiver) {
      if (property === 'lastKeySlot') return () => answeringSlot;
      if (property === 'ready') {
        return async () => {
          const keys = await resolveKeys();
          if (keys.length > 0) return true;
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
