import type { Clock } from './deadline.ts';

interface CacheEntry<T> {
  at: number;
  value: T;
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

export class TtlLruCache<T = unknown> {
  declare entries: Map<string, CacheEntry<T>>;
  declare clock: Clock;

  constructor(clock: Clock) {
    this.entries = new Map();
    this.clock = clock;
  }

  get(key: string, ttlMs: number, ttlCap?: (value: T) => number): T | undefined {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) return undefined;
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    const cap = ttlCap?.(entry.value);
    const effectiveTtl = cap !== undefined && Number.isFinite(cap) ? Math.min(ttlMs, cap) : ttlMs;
    if (this.clock() - entry.at > effectiveTtl) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, maxEntries: number): void {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) return;
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, { at: this.clock(), value });
    while (this.entries.size > maxEntries) {
      const oldest = this.entries.keys().next().value!;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

const CAPABILITY_CACHE_FIELDS = {
  search: { ttlMs: 'searchCacheTtlMs', maxEntries: 'searchCacheMaxEntries' },
  fetch: { ttlMs: 'fetchCacheTtlMs', maxEntries: 'fetchCacheMaxEntries' },
} as const;

const MAX_SEARCH_CACHE_TTL_MS = 30_000;

const REALTIME_SOURCE_HOSTS: ReadonlySet<string> = new Set(['www.exchangerate-api.com', 'www.frankfurter.app']);

function isRealtimeSearchResult(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || !('sources' in value)) return false;
  const sources = (value as { sources?: unknown }).sources;
  if (!Array.isArray(sources) || sources.length !== 1) return false;
  const first = sources[0] as { url?: unknown } | undefined;
  if (typeof first !== 'object' || first === null || typeof first.url !== 'string') return false;
  try {
    const host = new URL(first.url).hostname;
    return host === 'open-meteo.com' || host.endsWith('.open-meteo.com') || REALTIME_SOURCE_HOSTS.has(host);
  } catch {
    return false;
  }
}

type CacheCapability = keyof typeof CAPABILITY_CACHE_FIELDS;

type CapabilityCacheFields = (typeof CAPABILITY_CACHE_FIELDS)[CacheCapability];

type CacheField = CapabilityCacheFields['ttlMs'] | CapabilityCacheFields['maxEntries'];

export interface CacheEligibility {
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

  constructor(capability: CacheCapability, clock: Clock) {
    this.fields = CAPABILITY_CACHE_FIELDS[capability];
    if (this.fields === undefined) throw new TypeError(`unknown cache capability: ${capability}`);
    this.store = new TtlLruCache(clock);
    this.inflight = new Map();
  }

  read(key: string, settings: CacheSettings): T | undefined {
    const capability = this.fields === CAPABILITY_CACHE_FIELDS.search ? 'search' : 'fetch';
    if (!cacheAllowed(capability, settings)) return undefined;
    const configuredTtl = settings[this.fields.ttlMs];
    if (!Number.isFinite(configuredTtl) || configuredTtl <= 0) return undefined;
    const realtimeCap = (value: T) => (isRealtimeSearchResult(value) ? MAX_SEARCH_CACHE_TTL_MS : configuredTtl);
    return this.store.get(key, configuredTtl, capability === 'search' ? realtimeCap : undefined);
  }

  write(key: string, value: T, settings: CacheSettings): void {
    if (!cacheAllowed(this.fields === CAPABILITY_CACHE_FIELDS.search ? 'search' : 'fetch', settings)) return;
    this.store.set(key, value, settings[this.fields.maxEntries]);
  }

  async run(key: string, settings: CacheSettings, signal: AbortSignal | undefined, load: () => Promise<T>): Promise<T> {
    if (!cacheAllowed(this.fields === CAPABILITY_CACHE_FIELDS.search ? 'search' : 'fetch', settings)) return load();
    const cached = this.read(key, settings);
    if (cached !== undefined) return cached;
    const inflight = this.inflight.get(key);
    if (inflight !== undefined) return this.follow(inflight, load, signal);
    return this.lead(key, load);
  }

  private lead(key: string, load: () => Promise<T>): Promise<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((set, fail) => {
      resolve = set;
      reject = fail;
    });
    promise.catch(() => {});
    const entry = { promise, resolve, reject };
    this.inflight.set(key, entry);
    return (async () => {
      try {
        const value = await load();
        resolve(value);
        return value;
      } catch (error) {
        reject(error);
        throw error;
      } finally {
        if (this.inflight.get(key) === entry) this.inflight.delete(key);
      }
    })();
  }

  private async follow(inflight: CacheInflight<T>, load: () => Promise<T>, signal?: AbortSignal): Promise<T> {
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
      return await race;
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
