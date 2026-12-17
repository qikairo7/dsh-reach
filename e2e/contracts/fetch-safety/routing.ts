import assert from 'node:assert/strict';

import { createProbe } from '../../../src/probe.ts';
import { AutoSearchProvider } from '../../../src/providers/router.ts';
import { fakeProvider } from './harness.ts';

type AutoSearchSettings = ReturnType<ConstructorParameters<typeof AutoSearchProvider>[0]['settings']>;

const searchSettings = (overrides: Record<string, unknown> = {}): AutoSearchSettings =>
  ({
    searchMode: 'fast',
    fetchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    defaultSearchOrder: ['anysearch', 'keenable'],
    chineseSearchOrder: ['anysearch', 'keenable'],
    fastMaxFallbacks: 1,
    requestTimeoutMs: 5_000,
    searchCacheTtlMs: 0,
    fetchCacheTtlMs: 0,
    searchCacheMaxEntries: 8,
    fetchCacheMaxEntries: 8,
    ...overrides,
  }) as unknown as AutoSearchSettings;

export async function c341ProbeFetchCapability() {
  const settings = () => ({ requestTimeoutMs: 5_000 });
  const seen: Array<{ readonly url: string; readonly maxFetchChars?: number }> = [];
  const probe = createProbe({
    providers: {
      f: {
        available: () => true,
        ready: async () => true,
        probeUrl: 'https://probe.example/',
        fetch: async (request) => {
          seen.push(request);
          return { statusCode: 201 };
        },
        lastKeySlot: () => 2,
      },
    },
    settings,
  });
  const outcome = await probe('f', 'fetch');
  assert.deepEqual([...seen], [{ url: 'https://probe.example/', maxFetchChars: 2_000 }], 'fetch 探测用 probeUrl 与 2000 字上限');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.capability, 'fetch');
  assert.equal(outcome.statusCode, 201, '探测结果要带状态码');
  assert.equal(outcome.keySlot, 2, '探测结果要带 Key 槽位');
  assert.equal(typeof outcome.latencyMs, 'number', '探测结果必须带延迟');

  const fallback = createProbe({
    providers: {
      f: {
        available: () => true,
        ready: async () => true,
        fetch: async (request) => {
          seen.push(request);
          return undefined;
        },
      },
    },
    settings,
  });
  const outcome2 = await fallback('f', 'fetch');
  assert.deepEqual(seen[1], { url: 'https://example.com/', maxFetchChars: 2_000 }, '没有 probeUrl 时探测地址必须回落到 example.com');
  assert.equal(outcome2.statusCode, 0, '探测结果缺失时状态码必须回落到 0');

  const empty = createProbe({
    providers: {
      f: {
        available: () => true,
        ready: async () => true,
        fetch: async (request) => {
          seen.push(request);
          return {};
        },
      },
    },
    settings,
  });
  const outcome3 = await empty('f', 'fetch');
  assert.equal(outcome3.statusCode, 0, '探测结果缺 statusCode 时状态码必须回落到 0');
}

export async function c342AutoSearchOrderAndRealtimeShortcuts() {
  const calls: string[] = [];
  const providers = {
    anysearch: fakeProvider('anysearch', { calls }),
    keenable: fakeProvider('keenable', { calls, failOnce: true }),
  };
  const settings = () =>
    searchSettings({
      fastPrimaryProvider: 'keenable',
      anysearch: { enabled: true },
      keenable: { enabled: true },
    });
  const router = new AutoSearchProvider({ settings, providers });
  assert.equal(router.available(), true, 'available 是 runner 的兜底转发');
  assert.equal(router.title, '自动路由', 'search 路由的 title 要交代能力');
  assert.equal(await router.ready(), true, 'ready 是 runner 的兜底转发');
  assert.match(router.description.zh, /自动模式渐进补充/, '描述要交代自动、快速与深度模式');

  const result = await router.search({ query: 'plain query without realtime intents' });
  assert.deepEqual(calls, ['keenable', 'anysearch'], 'fastPrimaryProvider 必须插到队首，失败后按序回退');
  assert.equal(result.sources[0].url, 'https://anysearch.example/result');
}
