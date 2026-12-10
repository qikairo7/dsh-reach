import assert from 'node:assert/strict';

import { createProbe, fetchSiliconFlowModels } from '../../src/probe.ts';
import { AutoSearchProvider } from '../../src/providers/router.ts';
import { webError } from '../../src/errors.ts';
import { SITE_BACKENDS } from '../../src/query.ts';
import { loopbackFetch, startLoopback, STUBBED_FETCH } from './harness.mjs';

function searchProvider(name, calls, { failOnce = false } = {}) {
  return {
    id: name,
    available: () => true,
    ready: async () => true,
    async search() {
      calls.push(name);
      if (failOnce === true) {
        failOnce = false;
        throw webError(`${name} transient failure`, 'WEB_PROVIDER_ERROR');
      }
      return { sources: [{ url: `https://${name}.example/result` }], truncated: false };
    },
  };
}
const searchSettings = (overrides = {}) => ({
  searchMode: 'fast',
  fetchMode: 'fast',
  intentRouting: false,
  languageRouting: false,
  defaultSearchOrder: ['alpha', 'beta'],
  chineseSearchOrder: ['alpha', 'beta'],
  fastMaxFallbacks: 1,
  requestTimeoutMs: 5_000,
  searchCacheTtlMs: 0,
  fetchCacheTtlMs: 0,
  searchCacheMaxEntries: 8,
  fetchCacheMaxEntries: 8,
  ...overrides,
});

export async function c341ProbeFetchCapabilityAndModelUrl() {
  globalThis.fetch = loopbackFetch;
  const hits = [];
  const server = await startLoopback((request, response) => {
    hits.push(`${request.method} ${request.url}`);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ id: ' BAAI/bge-m3 ' }, { id: 'text-embedding-v4' }, { id: '' }, 42] }));
  });
  const settings = () => ({
    requestTimeoutMs: 5_000,
    siliconflow: { enabled: true, apiKeyEnv: 'SILICONFLOW_API_KEY', baseURL: server.origin },
  });
  try {
    const models = await fetchSiliconFlowModels('embedding', { settings, resolveKey: async () => 'key-material' });
    assert.deepEqual(hits, [`GET /models?sub_type=${encodeURIComponent('embedding')}`], '探测 URL 必须拼在 baseURL 后并带 sub_type');
    assert.deepEqual(
      models,
      { ok: true, kind: 'embedding', models: ['BAAI/bge-m3', 'text-embedding-v4'] },
      '模型列表要去空白、去空、去非字符串、去重并排序',
    );

    hits.length = 0;
    await assert.rejects(
      () => fetchSiliconFlowModels('completion', { settings, resolveKey: async () => 'key' }),
      (error) => error.code === 'bad-request',
    );
    await assert.rejects(
      () => fetchSiliconFlowModels('embedding', { settings, resolveKey: async () => undefined }),
      (error) => error.code === 'WEB_PROVIDER_UNAVAILABLE',
      '没配 Key 的模型探测必须按不可用拒',
    );
    assert.deepEqual(hits, [], '这两种拒绝都不许发出请求');

    const seen = [];
    const probe = createProbe({
      providers: {
        f: {
          available: () => true,
          ready: async () => true,
          probeUrl: `${server.origin}/probe`,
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
    assert.deepEqual(seen, [{ url: `${server.origin}/probe`, maxFetchChars: 2_000 }], 'fetch 探测用 probeUrl 与 2000 字上限');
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
  } finally {
    globalThis.fetch = STUBBED_FETCH;
    await server.close();
  }
}

export async function c342AutoSearchOrderAndRealtimeShortcuts() {
  const calls = [];
  const providers = { alpha: searchProvider('alpha', calls), beta: searchProvider('beta', calls, { failOnce: true }) };
  const settings = () => searchSettings({ fastPrimaryProvider: 'beta' });
  const router = new AutoSearchProvider({ settings, providers });
  assert.equal(router.available(), true, 'available 是 runner 的兜底转发');
  assert.equal(router.title, '自动路由', 'search 路由的 title 要交代能力');
  assert.equal(await router.ready(), true, 'ready 是 runner 的兜底转发');
  assert.match(router.description.zh, /质量模式/, '描述要交代质量模式');

  const result = await router.search({ query: 'plain query without realtime intents' });
  assert.deepEqual(calls, ['beta', 'alpha'], 'fastPrimaryProvider 必须插到队首，失败后按序回退');
  assert.equal(result.sources[0].url, 'https://alpha.example/result');

  const biliKey = SITE_BACKENDS.find((site) => site.id === 'bilibili').settingsKey;
  calls.length = 0;
  const bili = searchProvider('bilibili', calls);
  const siteRouter = new AutoSearchProvider({
    settings: () => searchSettings({ [biliKey]: { enabled: true } }),
    providers: { alpha: providers.alpha, bilibili: bili },
  });
  const siteResult = await siteRouter.search({ query: 'site:bilibili.com some video' });
  assert.deepEqual(calls, ['bilibili'], '站点后端匹配时必须插到队首');
  assert.equal(siteResult.sources[0].url, 'https://bilibili.example/result');
}
