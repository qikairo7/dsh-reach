import type { Clock } from './deadline.ts';

interface CacheEntry<T> {
  at: number;
  value: T;
}

export class TtlLruCache<T = unknown> {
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
    if (this.clock() - entry.at > ttlMs) {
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

type CacheCapability = keyof typeof CAPABILITY_CACHE_FIELDS;

type CapabilityCacheFields = (typeof CAPABILITY_CACHE_FIELDS)[CacheCapability];

type CacheField = CapabilityCacheFields['ttlMs'] | CapabilityCacheFields['maxEntries'];

export type CacheSettings = Record<CacheField, number>;

export class ResultCache<T = unknown> {
  declare fields: CapabilityCacheFields;
  declare store: TtlLruCache<T>;

  constructor(capability: CacheCapability, clock: Clock) {
    this.fields = CAPABILITY_CACHE_FIELDS[capability];
    if (this.fields === undefined) throw new TypeError(`unknown cache capability: ${capability}`);
    this.store = new TtlLruCache(clock);
  }

  read(key: string, settings: CacheSettings): T | undefined {
    return this.store.get(key, settings[this.fields.ttlMs]);
  }

  write(key: string, value: T, settings: CacheSettings): void {
    this.store.set(key, value, settings[this.fields.maxEntries]);
  }
}
