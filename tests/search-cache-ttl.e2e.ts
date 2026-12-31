import assert from 'node:assert/strict';
import type { WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { test } from 'e2e';
import { apply, Config } from '../src/index.ts';

const referenceSnippet = 'TypeScript compiler option reference details with examples and explanations.';

interface RegisteredSearch {
  readonly id: string;
  search?(request: { query: string; maxResults?: number }): Promise<WebSearchResult>;
}

interface HostOptions {
  readonly urlsFor?: (query: string) => readonly string[];
}

interface Host {
  readonly config: ReturnType<typeof Config>;
  readonly requests: string[];
  readonly destinations: string[];
  search(request: { query: string; maxResults?: number }): Promise<WebSearchResult>;
}

function tavilyBody(urls: readonly string[]) {
  return {
    results: urls.map((url) => ({
      url,
      title: url,
      raw_content: referenceSnippet,
    })),
  };
}

function writeVolatileNumber(field: unknown, value: number) {
  if (field === null || typeof field !== 'object') throw new Error('config field is not volatile');
  const write = Object.getOwnPropertySymbols(field).find((symbol) => String(symbol).includes('volatile.write'));
  if (write === undefined) throw new Error('config field has no volatile writer');
  const writer = Reflect.get(field, write);
  if (typeof writer !== 'function') throw new Error('config field volatile writer is not callable');
  Reflect.apply(writer, field, [value]);
}

async function withHost(run: (host: Host) => Promise<void>, options: HostOptions = {}) {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  const destinations: string[] = [];
  const searchers: RegisteredSearch[] = [];
  const urlsFor = options.urlsFor ?? (() => ['https://example.org/reference']);
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    destinations.push(url);
    assert.equal(url, 'https://api.tavily.com/search');
    const payload = JSON.parse(String(init?.body)) as { query?: unknown };
    if (typeof payload.query !== 'string') throw new Error('Tavily request is missing query');
    requests.push(payload.query);
    return Response.json(tavilyBody(urlsFor(payload.query)));
  };
  const config = Config({
    searchMode: 'auto',
    fetchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    enrichEnabled: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    httpEnabled: false,
    anysearchEnabled: false,
    keenableEnabled: false,
    exaEnabled: false,
    tavilyEnabled: true,
    tavilyNetworkMode: 'host',
    firecrawlEnabled: false,
    tinyfishEnabled: false,
    crawl4aiEnabled: false,
    zhihuEnabled: false,
    defaultSearchOrder: 'tavily',
    chineseSearchOrder: 'tavily',
    fallbackFailureClasses: [],
    breakerFailureThreshold: 100,
    searchCacheTtlMs: 300_000,
  });
  try {
    apply(
      {
        credentials: { resolve: async () => ({ value: 'fixture-key' }) },
        get: () => undefined,
        inject: () => undefined,
        logger: () => ({ warn: () => undefined, debug: () => undefined }),
        web: {
          registerSearchProvider: (provider: RegisteredSearch) => {
            searchers.push(provider);
          },
          registerFetchProvider: () => undefined,
        },
      } as never,
      config,
    );
    const auto = searchers.find((provider) => provider.id === 'auto');
    const registeredSearch = auto?.search;
    if (auto === undefined || registeredSearch === undefined) throw new Error('apply did not register auto search');
    await run({
      config,
      requests,
      destinations,
      search: (request) => registeredSearch.call(auto, request),
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test.describe('搜索路由与缓存 TTL', { platforms: ['node'], tags: ['cache'] }, () => {
  test('普通搜索原样传递查询，跨过 30 秒仍命中，超过五分钟才过期', { tags: ['smoke', 'good'] }, async () => {
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    try {
      await withHost(async ({ search, requests, destinations }) => {
        const query = 'TypeScript 5.8 编译器选项';
        const read = () => search({ query, maxResults: 10 });
        const first = await read();
        assert.equal(first.sources[0]?.url, 'https://example.org/reference');
        now += 31_000;
        assert.deepEqual(await read(), first);
        now += 269_000;
        assert.deepEqual(await read(), first);
        assert.deepEqual(requests, [query]);
        now += 1;
        await read();
        assert.deepEqual(requests, [query, query]);
        assert.deepEqual(destinations, ['https://api.tavily.com/search', 'https://api.tavily.com/search']);
      });
    } finally {
      Date.now = originalNow;
    }
  });

  test('敏感查询不读写公开缓存，缩短时限后重新抓取，空结果不复用', async () => {
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    const urls = ['https://example.org/search/reference', 'https://example.org/search/guide'];
    try {
      await withHost(
        async ({ search, requests, config }) => {
          const read = () => search({ query: '公开数据参考', maxResults: 10 });
          const first = await read();
          assert.deepEqual(first.sources.map((source) => source.url).sort(), [...urls].sort());
          const sensitive = '公开数据参考 api_key=fixture-secret';
          await search({ query: sensitive, maxResults: 10 });
          await search({ query: sensitive, maxResults: 10 });
          assert.deepEqual(requests, ['公开数据参考', sensitive, sensitive]);
          assert.deepEqual(await read(), first);
          assert.equal(requests.length, 3);
          writeVolatileNumber(config.searchCacheTtlMs, 1);
          now += 2;
          await read();
          assert.equal(requests.length, 4);
          now += 2;
          await read();
          assert.equal(requests.length, 5);
          writeVolatileNumber(config.searchCacheTtlMs, 300_000);
          for (let index = 0; index < 2; index += 1) {
            assert.deepEqual((await search({ query: 'empty', maxResults: 10 })).sources, []);
          }
          assert.deepEqual(requests.slice(5), ['empty', 'empty']);
        },
        { urlsFor: (query) => (query === 'empty' ? [] : urls) },
      );
    } finally {
      Date.now = originalNow;
    }
  });
});
