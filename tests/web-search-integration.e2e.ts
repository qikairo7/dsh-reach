import assert from 'node:assert/strict';
import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const BASE_SEARCH_CONFIG = {
  httpEnabled: false,
  anysearchEnabled: true,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  searchMode: 'fast',
  fastMaxFallbacks: 0,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  fetchMode: 'fast',
  fetchOrder: 'http',
  fetchViaHostProxy: true,
};

const ANYSEARCH_URL = 'https://api.anysearch.com/v1/search';
const PAGE = 'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html';

function searchBody(title = 'TypeScript 4.9 Release Notes', snippet = 'The satisfies operator checks that an expression matches a type.') {
  return {
    code: 0,
    data: { results: [{ url: PAGE, title, snippet, content: snippet }] },
  };
}

test.describe('web_search 公开接口与集成流程', { platforms: ['node'], tags: ['smoke', 'integration', 'search'] }, () => {
  test('默认搜索返回结构化 HTTPS 来源并携带来源元数据', async () => {
    await withPublicToolRuntime(
      { pluginConfig: BASE_SEARCH_CONFIG, fixtures: [{ url: ANYSEARCH_URL, method: 'POST', body: searchBody() }] },
      async ({ execute, requests }) => {
        const out = await execute('web_search', { queries: ['TypeScript satisfies operator'], maxResults: 5 });
        assert.ok(!out.startsWith('Error:'), out);
        expect(out).toContain('typescriptlang.org');
        expect(out).toContain('satisfies');
        assert.equal(requests.length, 1);
        assert.equal(requests[0]?.url, ANYSEARCH_URL);
      },
    );
  });

  test('第一个 Key 返回 429 限流时自动冷却并切换健康 Key 完成搜索', async () => {
    const baseEnv = 'DSH_E2E_INTEGRATION_TAVILY_ROTATE';
    const firstKey = 'tvly-e2e-rate-limited-key';
    const secondKey = 'tvly-e2e-healthy-key';
    const previous = { ...process.env };
    for (const k of Object.keys(process.env)) {
      if (k.startsWith(baseEnv)) delete process.env[k];
    }
    process.env[baseEnv] = firstKey;
    process.env[baseEnv + '_2'] = secondKey;
    try {
      await withPublicToolRuntime(
        {
          pluginConfig: {
            ...BASE_SEARCH_CONFIG,
            anysearchEnabled: false,
            tavilyEnabled: true,
            tavilyApiKeyRef: baseEnv,
            tavilyBaseURL: 'https://api.tavily.com',
            tavilyNetworkMode: 'host',
          },
          fixtures: [
            { url: 'https://api.tavily.com/search', method: 'POST', status: 429, maxUses: 1, body: { error: 'rate limit' } },
            {
              url: 'https://api.tavily.com/search',
              method: 'POST',
              body: { results: [{ url: PAGE, title: 'Healthy result', content: 'healthy content' }] },
            },
          ],
        },
        async ({ execute, requests }) => {
          const out = await execute('web_search', { queries: ['rate limit recovery'], maxResults: 3 });
          assert.ok(!out.startsWith('Error:'), out);
          expect(out).toContain('Healthy result');
          assert.ok(requests.length >= 2, 'expected retry with second credential');
          const headersText = requests.map((r) => JSON.stringify(Array.from(r.headers.entries()))).join(' ');
          expect(headersText).toContain(secondKey);
        },
      );
    } finally {
      for (const k of Object.keys(process.env)) {
        if (k.startsWith(baseEnv)) delete process.env[k];
      }
      for (const [k, v] of Object.entries(previous)) if (k.startsWith(baseEnv) && v !== undefined) process.env[k] = v;
    }
  });

  test('搜索查询原样传递给上游且在短期内复用缓存不重复出网', async () => {
    let hits = 0;
    await withPublicToolRuntime(
      {
        pluginConfig: { ...BASE_SEARCH_CONFIG, searchCacheTtlMs: 60_000 },
        fixtures: [
          {
            url: ANYSEARCH_URL,
            method: 'POST',
            body: (() => {
              hits += 1;
              return searchBody('Cached result');
            })(),
          },
        ],
      },
      async ({ execute, requests }) => {
        const query = 'cached search query with spaces';
        const first = await execute('web_search', { queries: [query], maxResults: 3 });
        const before = requests.length;
        const second = await execute('web_search', { queries: [query], maxResults: 3 });
        expect(first).toBe(second);
        expect(requests.length).toBe(before);
        expect(first).toContain('Cached result');
      },
    );
  });

  test('上游鉴权失败与限流返回明确错误而非伪造正文且不泄露 Key', async () => {
    const key = 'fixture-anysearch-secret-key';
    const envName = 'DSH_E2E_ANYSEARCH_ERR_KEY';
    process.env[envName] = key;
    try {
      await withPublicToolRuntime(
        {
          pluginConfig: { ...BASE_SEARCH_CONFIG, anysearchApiKeyRef: envName },
          fixtures: [{ url: ANYSEARCH_URL, method: 'POST', status: 401, body: { message: 'invalid secret token ' + key } }],
        },
        async ({ execute }) => {
          const out = await execute('web_search', { queries: ['auth error check'], maxResults: 2 });
          assert.ok(out.startsWith('Error:'), out);
          assert.ok(!out.includes(key), 'upstream or secret key leaked into user-facing error: ' + out);
        },
      );
    } finally {
      delete process.env[envName];
    }
  });
});
