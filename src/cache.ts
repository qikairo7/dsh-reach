import type { Clock } from './deadline.ts';
import { currentTurn } from './turn.ts';
import { sharedCallAnnotations, type CallAnnotationTracker } from './callAnnotations.ts';

interface CacheEntry<T> {
  at: number;
  expiresAt: number;
  value: T;
  providers?: string[];
}

export class CacheWaitInterrupted extends Error {
  constructor(cause: unknown) {
    super('cache wait interrupted', { cause });
    this.name = 'CacheWaitInterrupted';
  }
}

interface CacheInflight<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

class TtlLruCache<T = unknown> {
  declare entries: Map<string, CacheEntry<T>>;
  declare clock: Clock;

  constructor(clock: Clock) {
    this.entries = new Map();
    this.clock = clock;
  }

  get(key: string, ttlMs: number): T | undefined {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) return undefined;
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    const now = this.clock();
    if (now < entry.at || now - entry.at > ttlMs || now >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, maxEntries: number, expiresAt: number): void {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) return;
    if (this.entries.has(key)) this.entries.delete(key);
    const at = this.clock();
    if (!(expiresAt > at)) return;
    this.entries.set(key, { at, value, expiresAt });
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= maxEntries) break;
      this.entries.delete(oldest);
    }
  }
}

const CAPABILITY_CACHE_FIELDS = {
  search: { ttlMs: 'searchCacheTtlMs', maxEntries: 'searchCacheMaxEntries' },
  fetch: { ttlMs: 'fetchCacheTtlMs', maxEntries: 'fetchCacheMaxEntries' },
} as const;

type CacheCapability = keyof typeof CAPABILITY_CACHE_FIELDS;

type CapabilityCacheFields = (typeof CAPABILITY_CACHE_FIELDS)[CacheCapability];

type CacheField = CapabilityCacheFields['ttlMs'] | CapabilityCacheFields['maxEntries'];

export interface CacheEligibility {
  readonly scope?: 'request';
  readonly search: boolean;
  readonly fetch: boolean;
}

export type CacheSettings = Record<CacheField, number> & {
  readonly cacheEligibility?: boolean | CacheEligibility;
};

function cacheAllowed(capability: CacheCapability, settings: CacheSettings): boolean {
  const eligibility = settings.cacheEligibility;
  if (eligibility === undefined) return true;
  if (typeof eligibility === 'boolean') return eligibility;
  return eligibility?.[capability] === true;
}

export class ResultCache<T = unknown> {
  declare fields: CapabilityCacheFields;
  declare store: TtlLruCache<T>;
  declare inflight: Map<string, CacheInflight<T>>;
  annotations: CallAnnotationTracker | undefined;
  origins: Map<string, string[]>;

  constructor(capability: CacheCapability, clock: Clock, annotations: CallAnnotationTracker | undefined = sharedCallAnnotations.current) {
    this.fields = CAPABILITY_CACHE_FIELDS[capability];
    this.annotations = annotations;
    this.origins = new Map();
    if (this.fields === undefined) throw new TypeError(`unknown cache capability: ${capability}`);
    this.store = new TtlLruCache(clock);
    this.inflight = new Map();
  }

  read(key: string, settings: CacheSettings): T | undefined {
    const capability = this.fields === CAPABILITY_CACHE_FIELDS.search ? 'search' : 'fetch';
    if (!cacheAllowed(capability, settings)) return undefined;
    return this.store.get(key, settings[this.fields.ttlMs]);
  }

  write(key: string, value: T, settings: CacheSettings, expiresAt = Infinity): void {
    if (!cacheAllowed(this.fields === CAPABILITY_CACHE_FIELDS.search ? 'search' : 'fetch', settings)) return;
    const used = this.annotations?.lastUsed() ?? [];
    this.rememberOrigin(key, used, settings[this.fields.maxEntries]);
    this.store.set(key, value, settings[this.fields.maxEntries], expiresAt);
  }

  private rememberOrigin(key: string, used: string[], maxEntries: number): void {
    this.origins.delete(key);
    if (used.length > 0) this.origins.set(key, used);
    const limit = Math.max(1, Math.min(512, maxEntries));
    while (this.origins.size > limit) this.origins.delete(this.origins.keys().next().value as string);
  }

  async run(
    key: string,
    settings: CacheSettings,
    signal: AbortSignal | undefined,
    load: () => Promise<T>,
    expiry?: (value: T) => number,
  ): Promise<T> {
    if (!cacheAllowed(this.fields === CAPABILITY_CACHE_FIELDS.search ? 'search' : 'fetch', settings)) return load();
    const cached = this.read(key, settings);
    if (cached !== undefined) {
      this.annotations?.noteCache(this.origins.get(key));
      const turn = currentTurn();
      if (turn) turn.stats.cacheHits++;
      return cached;
    }
    const inflight = this.inflight.get(key);
    if (inflight !== undefined) return this.follow(inflight, load, signal, expiry);
    return this.lead(key, load);
  }

  private lead(key: string, load: () => Promise<T>): Promise<T> {
    const entry = Promise.withResolvers<T>();
    entry.promise.catch(() => {});
    this.inflight.set(key, entry);
    return (async () => {
      try {
        const value = await load();
        const used = this.annotations?.lastUsed() ?? [];
        this.rememberOrigin(key, used, 512);
        entry.resolve(value);
        return value;
      } catch (error) {
        entry.reject(error);
        throw error;
      } finally {
        if (this.inflight.get(key) === entry) this.inflight.delete(key);
      }
    })();
  }

  private async follow(
    inflight: CacheInflight<T>,
    load: () => Promise<T>,
    signal?: AbortSignal,
    expiry?: (value: T) => number,
  ): Promise<T> {
    let onAbort = () => {};
    const race =
      signal === undefined
        ? inflight.promise
        : Promise.race([
            inflight.promise,
            new Promise<never>((_resolve, reject) => {
              onAbort = () => reject(new CacheWaitInterrupted(signal.reason));
              if (signal.aborted === true) onAbort();
              else signal.addEventListener('abort', onAbort, { once: true });
            }),
          ]);
    try {
      const value = await race;
      if (expiry && !(expiry(value) > this.store.clock())) return load();
      const turn = currentTurn();
      if (turn) turn.stats.joinedRequests++;
      return value;
    } catch {
      if (signal?.aborted === true) {
        throw new CacheWaitInterrupted(signal.reason);
      }
      return load();
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }
}
