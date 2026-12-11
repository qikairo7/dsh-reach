#!/usr/bin/env node

import { readFile } from 'node:fs/promises';

import * as fc from 'fast-check';

import { fetchCacheKey, resultFingerprint, searchCacheKey } from '../src/cacheKey.ts';
import { ResultCache, TtlLruCache } from '../src/cache.ts';
import { SiliconFlowEmbeddings } from '../src/embeddings.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../src/providers/router.ts';
import { QualityEngine } from '../src/quality.ts';
import { ProviderRunner } from '../src/providerRunner.ts';
import { SETTINGS_SPEC, resolveSettings } from '../src/settings.ts';
import { Skipped, equal, ok, same } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

function valueAt(settings, path) {
  return path.split('.').reduce((value, key) => value[key], settings);
}

function setAt(settings, path, value) {
  const parts = path.split('.');
  const leaf = parts.pop();
  let node = settings;
  for (const part of parts) {
    node[part] ??= {};
    node = node[part];
  }
  node[leaf] = value;
}

const CACHE_CONTROL_PATHS = ['searchCacheTtlMs', 'searchCacheMaxEntries', 'fetchCacheTtlMs', 'fetchCacheMaxEntries'];

const PROVIDER_NAMES = ['anysearch', 'keenable', 'exa', 'bing', 'github', 'tavily', 'firecrawl', 'zhihu', 'zhihu-site', 'aihot', 'http'];

function alternateSettingValue(spec, current) {
  if (spec.kind === 'enum') return spec.values.find((value) => value !== current);
  if (spec.kind === 'boolean') return !current;
  if (spec.kind === 'order') {
    if (!Array.isArray(current) || current.length === 0) return ['http'];
    const other = PROVIDER_NAMES.find((name) => !current.includes(name));
    return other === undefined ? [...current].reverse() : [...current, other];
  }
  if (spec.kind === 'number') {
    const next = current + 1;
    if (spec.max !== undefined && next > spec.max) return Math.max(spec.min ?? 1, current - 1);
    return next;
  }
  if (spec.kind === 'failure-classes') return current.length > 0 ? current.slice(0, -1) : ['quota'];
  return `${current}-changed`;
}

function routerSettings(overrides = {}) {
  return {
    searchMode: 'fast',
    fetchMode: 'fast',
    intentRouting: false,
    chineseSearchOrder: [],
    defaultSearchOrder: [],
    fetchOrder: [],
    searchCacheTtlMs: 10_000,
    searchCacheMaxEntries: 10,
    fetchCacheTtlMs: 10_000,
    fetchCacheMaxEntries: 10,
    breakerFailureThreshold: 3,
    breakerCooldownMs: 60_000,
    ...overrides,
  };
}

function searchProvider(calls, result) {
  return {
    id: 'probe',
    available: () => true,
    ready: async () => true,
    async search() {
      calls.push('probe');
      return result;
    },
  };
}

function fetchProvider(calls, body) {
  return {
    id: 'probe',
    available: () => true,
    ready: async () => true,
    async fetch() {
      calls.push('probe');
      return { url: 'https://probe.example/', statusCode: 200, body, truncated: false };
    },
  };
}

async function withFakeFetch(impl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function embeddingSettings() {
  return {
    requestTimeoutMs: 5_000,
    siliconflow: {
      enabled: true,
      apiKeyEnv: 'GATE_FAKE_SILICONFLOW_KEY',
      baseURL: 'https://api.siliconflow.invalid/v1',
      embeddingsEnabled: true,
      embeddingModel: 'BAAI/bge-m3',
    },
  };
}

function vectorResponse(vectors) {
  return async () =>
    new Response(JSON.stringify({ object: 'list', data: vectors.map((embedding, index) => ({ index, embedding })) }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
}

function tilted(similarity) {
  return [similarity, Math.sqrt(Math.max(0, 1 - similarity * similarity))];
}

async function c6ResultAffectingSettingsInFingerprint() {
  const base = resolveSettings();
  const baseFingerprint = resultFingerprint(base);
  const missing = [];
  const noops = [];
  for (const spec of SETTINGS_SPEC) {
    if (CACHE_CONTROL_PATHS.includes(spec.path)) continue;
    const changed = structuredClone(base);
    const next = alternateSettingValue(spec, valueAt(base, spec.path));
    setAt(changed, spec.path, next);
    if (JSON.stringify(valueAt(changed, spec.path)) === JSON.stringify(valueAt(base, spec.path))) noops.push(spec.path);
    if (resultFingerprint(changed) === baseFingerprint) missing.push(spec.path);
  }
  ok(noops.length === 0, `the table never flipped ${noops.join(', ')}; the check would pass without testing them`);
  ok(
    missing.length === 0,
    `${missing.join(', ')} do not change the result fingerprint, so two different configurations share one cache entry`,
  );
}

async function c7CacheControlFieldsStayOut() {
  const base = resolveSettings();
  const baseFingerprint = resultFingerprint(base);
  const leaking = [];
  for (const path of CACHE_CONTROL_PATHS) {
    const spec = SETTINGS_SPEC.find((entry) => entry.path === path);
    if (spec === undefined) throw new Error(`${path} is a cache-control field but no longer declared in SETTINGS_SPEC`);
    const changed = structuredClone(base);
    setAt(changed, path, alternateSettingValue(spec, valueAt(base, path)));
    if (resultFingerprint(changed) !== baseFingerprint) leaking.push(path);
  }
  ok(
    leaking.length === 0,
    `${leaking.join(', ')} changed the result fingerprint; a TTL or capacity bump would invalidate every cached result`,
  );
  const listed = SETTINGS_SPEC.filter((spec) => /Cache(?:TtlMs|MaxEntries)$/u.test(spec.key)).map((spec) => spec.path);
  same(listed.sort(), [...CACHE_CONTROL_PATHS].sort(), 'the declared cache-control fields and the excluded set disagree');
  ok(searchCacheKey({ query: 'a' }, { query: 'q' }) !== fetchCacheKey({ query: 'a' }, { query: 'q' }), 'search and fetch keys collide');
  const ordered = fetchCacheKey(base, { url: 'https://a.example/' }, ['http', 'tavily']);
  ok(
    ordered !== fetchCacheKey(base, { url: 'https://a.example/' }, ['tavily', 'http']),
    'the fetch cache key ignores the effective provider order',
  );
  equal(
    ordered,
    fetchCacheKey(base, { url: 'https://a.example/' }, ['http', 'tavily']),
    'the fetch cache key is not stable across identical calls',
  );
}

async function c26WeakResultsAreNotCached() {
  const searchCalls = [];
  const searchRouter = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['probe'], probe: { enabled: true } }),
    providers: { probe: searchProvider(searchCalls, { sources: [], truncated: false }) },
  });
  await searchRouter.search({ query: 'quiet harbor' });
  await searchRouter.search({ query: 'quiet harbor' });
  equal(searchCalls.length, 2, 'an all-weak search result was served from the cache instead of re-running the chain');

  const strongCalls = [];
  const strongRouter = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['probe'], probe: { enabled: true } }),
    providers: { probe: searchProvider(strongCalls, { sources: [{ url: 'https://probe.example/hit' }], truncated: false }) },
  });
  await strongRouter.search({ query: 'quiet harbor' });
  await strongRouter.search({ query: 'quiet harbor' });
  equal(strongCalls.length, 1, 'a strong search result was not cached, so the fingerprint gate proves nothing about the weak path');

  const fetchCalls = [];
  const fetchRouter = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['probe'], probe: { enabled: true } }),
    providers: { probe: fetchProvider(fetchCalls, { kind: 'text', content: '' }) },
  });
  await fetchRouter.fetch({ url: 'https://probe.example/page' });
  await fetchRouter.fetch({ url: 'https://probe.example/page' });
  equal(fetchCalls.length, 2, 'an all-weak fetch result was cached, so the next call never retried the chain');

  const shellCalls = [];
  const shellRouter = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['probe'], probe: { enabled: true } }),
    providers: { probe: fetchProvider(shellCalls, { kind: 'html', content: '<div id="root"></div>' }) },
  });
  await shellRouter.fetch({ url: 'https://probe.example/shell' });
  await shellRouter.fetch({ url: 'https://probe.example/shell' });
  equal(shellCalls.length, 2, 'a blank HTML shell was cached as a good page');

  const bodyCalls = [];
  const bodyRouter = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['probe'], probe: { enabled: true } }),
    providers: { probe: fetchProvider(bodyCalls, { kind: 'text', content: 'real body' }) },
  });
  await bodyRouter.fetch({ url: 'https://probe.example/page' });
  await bodyRouter.fetch({ url: 'https://probe.example/page' });
  equal(bodyCalls.length, 1, 'a strong fetch result was not cached, so the weak path check proves nothing');
}

async function c53SemanticDedupeStaysInsideOneDomain() {
  const embeddings = new SiliconFlowEmbeddings({ settings: embeddingSettings, resolveKey: async () => 'gate-fake-key' });

  const samePage = [
    { url: 'https://a.example.com/page', title: 'A', summary: 'same text' },
    { url: 'https://b.example.com/page', title: 'B', summary: 'same text' },
  ];
  const merged = await withFakeFetch(vectorResponse([[1, 0], tilted(0.99)]), () => embeddings.dedupe(samePage, 0.95));
  equal(merged.length, 1, 'two near-identical pages on one registrable domain were not deduped');
  equal(merged[0].url, 'https://a.example.com/page', 'the shorter-hostname rule kept the wrong page when both hosts are equal');

  const crossSite = [
    { url: 'https://www.rfi.fr/cn/20251129-anthropic', title: 'Anthropic', summary: 'same text' },
    { url: 'https://news.qq.com/rain/a/20251129A01', title: 'AI', summary: 'same text' },
  ];
  const kept = await withFakeFetch(vectorResponse([[1, 0], tilted(0.96)]), () => embeddings.dedupe(crossSite, 0.95));
  equal(kept.length, 2, 'two different sites were merged because their vectors are close; dedupe must stay inside one domain');

  const version = [
    { url: 'https://19.react.dev/reference/react/useEffect', title: 'useEffect', summary: 'same page' },
    { url: 'https://react.dev/reference/react/useEffect', title: 'useEffect', summary: 'same page' },
  ];
  const shorter = await withFakeFetch(
    vectorResponse([
      [1, 0],
      [1, 0],
    ]),
    () => embeddings.dedupe(version, 0.95),
  );
  same(
    shorter.map((source) => source.url),
    ['https://react.dev/reference/react/useEffect'],
    'a version subdomain was not folded into the shorter hostname',
  );

  for (const [similarity, expected] of [
    [0.94, 2],
    [0.96, 1],
  ]) {
    const pair = [
      { url: 'https://x.example.com/1', title: 'X', summary: 'text' },
      { url: 'https://y.example.com/2', title: 'Y', summary: 'text' },
    ];
    const outcome = await withFakeFetch(vectorResponse([[1, 0], tilted(similarity)]), () => embeddings.dedupe(pair, 0.95));
    equal(outcome.length, expected, `cosine ${similarity} against the 0.95 threshold produced the wrong survivor count`);
  }

  const noKey = new SiliconFlowEmbeddings({ settings: embeddingSettings, resolveKey: async () => undefined });
  const untouched = await noKey.dedupe(samePage, 0.95);
  equal(untouched.length, 2, 'dedupe dropped sources while no embedding key resolved');

  const page = { title: 'TypeScript generics', summary: 'the same reference page' };
  const mergeSettings = () =>
    routerSettings({ officialDocsEnabled: false, enrichEnabled: false, keenable: { enabled: true }, anysearch: { enabled: true } });
  const mergeProviders = {
    keenable: searchProvider([], {
      sources: [{ url: 'https://www.typescriptlang.org/docs/reference/2/generics.html', ...page }],
      truncated: false,
    }),
    anysearch: searchProvider([], {
      sources: [{ url: 'https://typescriptlang.org/docs/reference/2/generics.html?utm_source=x&spm=1#top', ...page }],
      truncated: false,
    }),
  };
  const normalized = new QualityEngine({
    settings: mergeSettings,
    providers: mergeProviders,
    runner: new ProviderRunner({ settings: mergeSettings, providers: mergeProviders, clock: Date.now }),
    clock: Date.now,
  });
  const outcome = await normalized.search({ query: 'quiet harbor', maxResults: 10 });
  equal(outcome.sources.length, 1, 'a www / tracking-parameter / fragment variant of one page was not merged into one source');
}

async function d16CacheRules() {
  const cache = new ResultCache('search', Date.now);
  const writable = { searchCacheTtlMs: 60_000, searchCacheMaxEntries: 5 };
  cache.write('k', 'value', writable);
  equal(cache.read('k', writable), 'value', 'a fresh entry was not readable');
  for (const ttl of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
    equal(cache.read('k', { ...writable, searchCacheTtlMs: ttl }), undefined, `a TTL of ${String(ttl)} still served a cached entry`);
  }

  for (const capacity of [0, -1, 1.5, Number.NaN, undefined]) {
    const bounded = new ResultCache('search', Date.now);
    bounded.write('k', 'value', { searchCacheTtlMs: 60_000, searchCacheMaxEntries: capacity });
    equal(
      bounded.read('k', { searchCacheTtlMs: 60_000, searchCacheMaxEntries: 5 }),
      undefined,
      `a capacity of ${String(capacity)} still wrote an entry`,
    );
  }

  const evicting = new ResultCache('search', Date.now);
  for (const key of ['a', 'b', 'c']) evicting.write(key, key, { searchCacheTtlMs: 60_000, searchCacheMaxEntries: 2 });
  equal(evicting.read('a', { searchCacheTtlMs: 60_000, searchCacheMaxEntries: 2 }), undefined, 'the oldest entry was not evicted');
  equal(evicting.read('c', { searchCacheTtlMs: 60_000, searchCacheMaxEntries: 2 }), 'c', 'the newest entry was lost');

  const raw = new TtlLruCache(Date.now);
  raw.set('a', 1, 1);
  equal(raw.get('a', 0), undefined, 'the raw TTL cache served an entry under a zero TTL');

  let threw = undefined;
  try {
    new ResultCache('realtime', Date.now);
  } catch (error) {
    threw = error;
  }
  ok(threw instanceof TypeError, 'an unknown cache capability did not throw a TypeError at construction');
  ok(/unknown cache capability/u.test(threw.message), `the unknown-capability error lost its message: ${threw.message}`);

  const scoped = new ResultCache('fetch', Date.now);
  scoped.write('k', 'fetch-first', { fetchCacheTtlMs: 60_000, fetchCacheMaxEntries: 5, searchCacheMaxEntries: 0 });
  equal(
    scoped.read('k', { fetchCacheTtlMs: 60_000, fetchCacheMaxEntries: 5 }),
    'fetch-first',
    'the fetch capability read through the wrong capacity field',
  );
}

async function d16CacheFieldMapIsDeclaredOnce() {
  const source = await readFile(new URL('../src/cache.ts', import.meta.url), 'utf8');
  const occurrences = [...source.matchAll(/searchCacheTtlMs/gu)].length;
  ok(occurrences === 1, `searchCacheTtlMs is named ${occurrences} times in src/cache.ts; the capability map must own it once`);
  for (const field of ['fetchCacheTtlMs', 'searchCacheMaxEntries', 'fetchCacheMaxEntries']) {
    const count = [...source.matchAll(new RegExp(field, 'gu'))].length;
    ok(count === 1, `${field} is named ${count} times in src/cache.ts; the capability map must own it once`);
  }
}

function cacheStep(cache, model, op, state) {
  if (op.type === 'tick') {
    state.now += op.amount;
    return;
  }
  if (op.type === 'clear') {
    cache.clear();
    model.clear();
  } else if (op.type === 'set') {
    cache.set(op.key, op.value, op.maxEntries);
    if (Number.isInteger(op.maxEntries) && op.maxEntries >= 1) {
      model.delete(op.key);
      model.set(op.key, { at: state.now, value: op.value });
      while (model.size > op.maxEntries) model.delete(model.keys().next().value);
    }
  } else {
    let expected;
    const entry = model.get(op.key);
    if (Number.isFinite(op.ttl) && op.ttl > 0 && entry !== undefined) {
      if (state.now - entry.at > op.ttl) {
        model.delete(op.key);
      } else {
        model.delete(op.key);
        model.set(op.key, entry);
        expected = entry.value;
      }
    }
    equal(cache.get(op.key, op.ttl), expected, `get(${op.key}, ${op.ttl}) must answer what the ttl/lru model expects`);
  }
  equal(cache.entries.size, model.size, `after ${op.type} the store must hold exactly the model entries`);
}

const FILL_PREFIX = ['a', 'b', 'c', 'd'].map((key) => ({ type: 'set', key, value: 0, maxEntries: 4 }));

async function c329CacheExpiryAndRealtimeWrite() {
  const opArb = fc.oneof(
    fc.record({
      type: fc.constant('set'),
      key: fc.constantFrom('a', 'b', 'c', 'd', 'e'),
      value: fc.integer({ min: 0, max: 999 }),
      maxEntries: fc.oneof(fc.integer({ min: 1, max: 4 }), fc.constant(0), fc.constant(-1), fc.constant(2.5)),
    }),
    fc.record({
      type: fc.constant('get'),
      key: fc.constantFrom('a', 'b', 'c', 'd', 'e'),
      ttl: fc.oneof(fc.integer({ min: 1, max: 3_000 }), fc.constant(0), fc.constant(-1), fc.constant(NaN), fc.constant(Infinity)),
    }),
    fc.record({ type: fc.constant('clear') }),
    fc.record({ type: fc.constant('tick'), amount: fc.integer({ min: 1, max: 3_000 }) }),
  );
  await fc.assert(
    fc.property(fc.array(opArb, { minLength: 12, maxLength: 40 }), fc.integer({ min: 0, max: 999 }), (ops, probeValue) => {
      const state = { now: 0 };
      const cache = new TtlLruCache(() => state.now);
      const model = new Map();
      for (const op of [...FILL_PREFIX, ...ops]) cacheStep(cache, model, op, state);
      cacheStep(cache, model, { type: 'set', key: 'probe', value: probeValue, maxEntries: 4 }, state);
      cacheStep(cache, model, { type: 'get', key: 'probe', ttl: 60_000 }, state);
      state.now += 3_001;
      cacheStep(cache, model, { type: 'get', key: 'probe', ttl: 1_000 }, state);
    }),
    { numRuns: 200 },
  );

  const state = { now: 0 };
  const evictionCache = new TtlLruCache(() => state.now);
  const evictionModel = new Map();
  for (const op of FILL_PREFIX) cacheStep(evictionCache, evictionModel, op, state);
  cacheStep(evictionCache, evictionModel, { type: 'get', key: 'a', ttl: 60_000 }, state);
  cacheStep(evictionCache, evictionModel, { type: 'set', key: 'e', value: 7, maxEntries: 4 }, state);
  same([...evictionModel.keys()], ['c', 'd', 'a', 'e'], 'the refreshed a must survive and the untouched b must be the eviction victim');
  equal(evictionCache.get('a', 60_000), 0, 'the refreshed entry must stay readable');
  equal(evictionCache.get('b', 60_000), undefined, 'the least recently used entry must be evicted first');

  const settings = routerSettings();
  const router = new AutoSearchProvider({ settings: () => settings, providers: {} });
  const body = { rates: { CNY: 7.12 }, time_last_update_utc: 'Wed, 10 Dec 2026 00:00:00 +0000' };
  const rate = new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const realtime = await withFakeFetch(
    async () => rate,
    () => router.search({ query: '美元兑人民币汇率' }),
  );
  ok(realtime !== undefined && realtime.sources.length === 1, 'the realtime rate was not returned as a source');
  equal(
    await router.search({ query: '美元兑人民币汇率' }),
    realtime,
    'a repeated realtime query was not served from the cache just written',
  );
}

async function c450FakeClockCacheExpiry() {
  let now = 1_000_000;
  const cache = new TtlLruCache(() => now);
  cache.set('hit', 'value', 5);
  equal(cache.get('hit', 60_000), 'value', 'an entry written at the fake now was not readable while the fake clock stood still');
  now += 60_001;
  equal(cache.get('hit', 60_000), undefined, 'an entry stayed readable after the fake clock walked past its TTL');
  equal(cache.entries.size, 0, 'the expired entry survived on the fake clock');
  now = 1_000_000;
  cache.set('hit', 'again', 5);
  equal(cache.get('hit', 60_000), 'again', 'a fresh entry written at the reset fake now was not readable');
}

const CHECKS = [
  ['C6', c6ResultAffectingSettingsInFingerprint],
  ['C7', c7CacheControlFieldsStayOut],
  ['C26', c26WeakResultsAreNotCached],
  ['C53', c53SemanticDedupeStaysInsideOneDomain],
  ['D16', d16CacheRules],
  ['D16b', d16CacheFieldMapIsDeclaredOnce],
  ['C329', c329CacheExpiryAndRealtimeWrite],
  ['C450', c450FakeClockCacheExpiry],
];

let passed = 0;
let failed = 0;
let skipped = 0;
for (const [id, run] of CHECKS) {
  try {
    await run();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    if (error instanceof Skipped) {
      skipped += 1;
      console.log(`${id} SKIP: ${error.message}`);
      continue;
    }
    failed += 1;
    console.log(`${id} FAIL: ${error.message}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
