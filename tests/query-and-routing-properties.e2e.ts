import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import type { WebSearchProvider } from '@deepseek-ai/dsh-web/types';
import { expect, test } from 'e2e';
import { apply, Config } from '../src/index.ts';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const KEENABLE_SEARCH = 'https://api.keenable.ai/v1/search/public';
const ANYSEARCH_SEARCH = 'https://api.anysearch.com/v1/search';
const TAVILY_SEARCH = 'https://api.tavily.com/search';
const RETRY_ENV = 'DSH_E2E_TAVILY_RETRY_AFTER_CAP';

const BASE_CONFIG: Record<string, unknown> = {
  fetchMode: 'fast',
  searchMode: 'fast',
  fastMaxFallbacks: 0,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  httpEnabled: false,
  anysearchEnabled: false,
  keenableEnabled: true,
  keenableSearchEnabled: true,
  keenableNetworkMode: 'host',
  tavilyEnabled: false,
  firecrawlEnabled: false,
  exaEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
};

function registerSearch(config: Record<string, unknown>): WebSearchProvider {
  const searchers = new Map<string, WebSearchProvider>();
  apply(
    {
      credentials: { resolve: async () => undefined },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: (provider: WebSearchProvider) => searchers.set(provider.id, provider),
        registerFetchProvider: () => undefined,
      },
    } as never,
    Config({ ...BASE_CONFIG, ...config } as never),
  );
  const auto = searchers.get('auto');
  assert.ok(auto);
  return auto;
}

async function withKeenableResponses<T>(
  respond: (url: string, body: Record<string, unknown>) => unknown,
  run: (search: WebSearchProvider) => Promise<T>,
): Promise<{ value: T; bodies: Record<string, unknown>[] }> {
  const bodies: Record<string, unknown>[] = [];
  const originalFetch = globalThis.fetch;
  const originalHttp = http.request;
  const originalHttps = https.request;
  const blockSocket = () => {
    throw new Error('Direct socket attempted outside mocked fetch');
  };
  try {
    http.request = blockSocket as never;
    https.request = blockSocket as never;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const parsed = (typeof init?.body === 'string' ? JSON.parse(init.body) : {}) as Record<string, unknown>;
      if (url !== KEENABLE_SEARCH && url !== ANYSEARCH_SEARCH) throw new Error('Unexpected request to ' + url);
      bodies.push({ url, ...parsed });
      return Response.json(respond(url, parsed) as never);
    }) as typeof fetch;
    return { value: await run(registerSearch({})), bodies };
  } finally {
    globalThis.fetch = originalFetch;
    http.request = originalHttp;
    https.request = originalHttps;
  }
}

test.describe('查询语法与融合排序边界属性', { platforms: ['node'], tags: ['providers', 'safety'] }, () => {
  test('site: 约束只匹配目标域本身与真实子域，不匹配前缀粘连或后缀伪造域名', { tags: ['good'] }, async () => {
    const auto = registerSearch({});
    const captured: Record<string, unknown>[] = [];
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        assert.equal(url, KEENABLE_SEARCH);
        captured.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json({
          results: [
            { url: 'https://eviltavily.com/phish', title: 'Prefix lookalike', snippet: 'not a subdomain' },
            { url: 'https://tavily.com.evil.example/phish', title: 'Suffix lookalike', snippet: 'not tavily' },
            { url: 'https://docs.tavily.com/guide', title: 'Real subdomain', snippet: 'official guide' },
            { url: 'https://tavily.com/', title: 'Apex', snippet: 'apex domain' },
          ],
        });
      }) as typeof fetch;
      const out = await auto.search({ query: 'site:tavily.com docs', maxResults: 10 });
      assert.equal(captured.length, 1);
      assert.equal(captured[0]?.site, 'tavily.com');
      assert.deepEqual(out.sources.map((source) => source.url).sort(), ['https://docs.tavily.com/guide', 'https://tavily.com/']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('非法历法日期 after:2023-02-29 不被当作日期下界下发或过滤结果，合法日期对照生效', { tags: ['good'] }, async () => {
    const captured: Record<string, unknown>[] = [];
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        captured.push(body);
        const published = 'published_after' in body ? { published_at: '2024-03-01T00:00:00.000Z' } : {};
        return Response.json({
          results: [{ url: 'https://climate.example.net/report', title: 'Report', snippet: 'undated summary', ...published }],
        });
      }) as typeof fetch;
      const auto = registerSearch({});
      const invalid = await auto.search({ query: 'climate report after:2023-02-29', maxResults: 5 });
      const valid = await auto.search({ query: 'climate report after:2024-02-29', maxResults: 5 });
      assert.equal(captured.length, 2);
      assert.equal('published_after' in (captured[0] ?? {}), false, `2023-02-29 is not a real date: ${JSON.stringify(captured[0])}`);
      assert.equal(invalid.sources.length, 1, 'invalid after: must not filter out undated sources');
      assert.equal(captured[1]?.published_after, '2024-02-29');
      assert.equal(valid.sources.length, 1, 'valid after: must only keep matching sources');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('site: 含非法字符时不解析为域名约束，不污染上游 site 参数也不误删来源', { tags: ['good'] }, async () => {
    const captured: Record<string, unknown>[] = [];
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        captured.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json({ results: [{ url: 'https://real.example.net/page', title: 'Page', snippet: 'content' }] });
      }) as typeof fetch;
      const auto = registerSearch({});
      const invalid = await auto.search({ query: 'docs site:evil<script>', maxResults: 5 });
      const valid = await auto.search({ query: 'docs site:example.org', maxResults: 5 });
      assert.equal(
        'site' in (captured[0] ?? {}),
        false,
        `illegal site operator must not reach provider body: ${JSON.stringify(captured[0])}`,
      );
      assert.equal(invalid.sources.length, 1);
      assert.equal(captured[1]?.site, 'example.org');
      assert.equal(valid.sources.length, 0, 'valid site constraint still filters non-matching origins');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('质量模式 RRF 融合按真实 60 常数分母排序，而非相邻索引偏移的分母', { tags: ['good'] }, async () => {
    const l1Urls = [
      'l1-1',
      'target-b',
      'l1-2',
      'l1-3',
      'l1-4',
      'l1-5',
      'l1-6',
      'l1-7',
      'target-a',
      'l1-8',
      'l1-9',
      'l1-10',
      'l1-11',
      'l1-12',
    ];
    const l2Urls = [
      'l2-1',
      'l2-2',
      'l2-3',
      'l2-4',
      'l2-5',
      'target-a',
      'l2-6',
      'l2-7',
      'l2-8',
      'l2-9',
      'l2-10',
      'l2-11',
      'l2-12',
      'target-b',
    ];
    const score60 = (lists: readonly string[][]): Map<string, number> => {
      const totals = new Map<string, number>();
      for (const list of lists) list.forEach((id, index) => totals.set(id, (totals.get(id) ?? 0) + 1 / (60 + index + 1)));
      return totals;
    };
    const score59 = (lists: readonly string[][]): Map<string, number> => {
      const totals = new Map<string, number>();
      for (const list of lists) list.forEach((id, index) => totals.set(id, (totals.get(id) ?? 0) + 1 / (59 + index + 1)));
      return totals;
    };
    const fixtureLists = [l1Urls, l2Urls];
    const order60 = [...score60(fixtureLists)].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const order59 = [...score59(fixtureLists)].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    assert.notDeepEqual(order60, order59, 'fixture must distinguish k=60 from k=59');
    assert.equal(order60[0], 'target-a');

    const { value, bodies } = await withKeenableResponses(
      (url) => {
        if (url === ANYSEARCH_SEARCH) {
          return {
            code: 0,
            data: { results: l1Urls.map((id) => ({ url: `https://fusion-${id}.example.net/doc`, title: id, content: 'body' })) },
          };
        }
        return { results: l2Urls.map((id) => ({ url: `https://fusion-${id}.example.net/doc`, title: id, snippet: 'body' })) };
      },
      async (search) => {
        const qualitySearch = registerSearch({
          searchMode: 'quality',
          qualityMaxEngines: 2,
          anysearchEnabled: true,
          anysearchNetworkMode: 'host',
          enrichEnabled: false,
          officialDocsEnabled: false,
        });
        void search;
        return qualitySearch.search({ query: 'orchard harvesting report', maxResults: 5 });
      },
    );
    expect(bodies.map((body) => body.url).sort()).toEqual([ANYSEARCH_SEARCH, KEENABLE_SEARCH]);
    expect(value.sources[0]?.url).toBe('https://fusion-target-a.example.net/doc');
  });
});

test('HTTP 429 携带超长 Retry-After 时 Key 休息仍受 30 分钟上限约束', { platforms: ['node'], tags: ['keyring', 'good'] }, async () => {
  const limitedKey = 'tvly-retry-cap-limited';
  const healthyKey = 'tvly-retry-cap-healthy';
  const originalNow = Date.now;
  let now = 1_700_000_000_000;
  Date.now = () => now;
  const names = Array.from({ length: 8 }, (_, index) => (index === 0 ? RETRY_ENV : `${RETRY_ENV}_${index + 1}`));
  const previous = names.map((name) => process.env[name]);
  for (const [index, name] of names.entries()) {
    const value = index === 0 ? limitedKey : index === 1 ? healthyKey : undefined;
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    await withPublicToolRuntime(
      {
        pluginConfig: {
          ...BASE_CONFIG,
          keenableEnabled: false,
          tavilyEnabled: true,
          tavilyApiKeyEnv: RETRY_ENV,
          tavilyBaseURL: 'https://api.tavily.com',
          tavilyNetworkMode: 'host',
          tavilyIncludeAnswer: false,
        },
        fixtures: [
          {
            url: TAVILY_SEARCH,
            method: 'POST',
            status: 429,
            maxUses: 1,
            headers: { 'retry-after': '3600' },
            body: { error: 'rate limit exceeded' },
          },
          {
            url: TAVILY_SEARCH,
            method: 'POST',
            body: { results: [{ url: 'https://example.com/reference', title: 'Reference', content: 'body text' }] },
          },
        ],
      },
      async ({ execute, requests, runtime }) => {
        const first = await execute('web_search', { queries: ['first retry cap check'] });
        expect(first).toContain('Reference');
        const limitedCallsAfterFirst = requests.filter((call) => call.headers.get('authorization') === 'Bearer ' + limitedKey).length;
        now += 30 * 60_000 + 1_000;
        const second = await execute('web_search', { queries: ['second retry cap check after thirty minutes'] });
        expect(second).toContain('Reference');
        const auths = requests.map((call) => call.headers.get('authorization'));
        expect(auths.slice(0, 2)).toEqual(['Bearer ' + limitedKey, 'Bearer ' + healthyKey]);
        expect(requests.filter((call) => call.headers.get('authorization') === 'Bearer ' + limitedKey).length).toBeGreaterThan(
          limitedCallsAfterFirst,
        );
        assert.equal(runtime.outbound.length, requests.length);
      },
    );
  } finally {
    Date.now = originalNow;
    for (const [index, name] of names.entries()) {
      const value = previous[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
