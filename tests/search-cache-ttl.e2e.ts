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
  test('普通搜索在配置的 5 分钟内命中缓存且过期后重新请求上游', async () => {
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    const urls = [
      'https://example.com/typescript-config-1',
      'https://example.com/typescript-config-2',
      'https://example.com/typescript-config-3',
    ];
    try {
      await withHost(
        async ({ search, requests }) => {
          const first = await search({ query: 'typescript 5.8 compiler options guide', maxResults: 10 });
          now += 31_000;
          const second = await search({ query: 'typescript 5.8 compiler options guide', maxResults: 10 });
          now += 31_000;
          const third = await search({ query: 'typescript 5.8 compiler options guide', maxResults: 10 });
          assert.equal(requests.length, 1);
          assert.deepEqual(second, first);
          assert.deepEqual(third, first);

          now += 240_000;
          await search({ query: 'typescript 5.8 compiler options guide', maxResults: 10 });
          assert.equal(requests.length, 2);
        },
        { urlsFor: () => urls },
      );
    } finally {
      Date.now = originalNow;
    }
  });

  test('天气与汇率按普通搜索路由处理，原样传递查询且不向专用接口发请求', { tags: ['smoke'] }, async () => {
    const inputs = ['济南明天天气', '济南周末天气', '美元兑人民币汇率', '2024年1月美元兑人民币历史汇率'];
    await withHost(
      async ({ search, requests, destinations }) => {
        for (const query of inputs) {
          const result = await search({ query });
          assert.equal(result.sources[0]?.url, 'https://example.org/reference');
        }
        assert.deepEqual(requests, inputs);
        assert.deepEqual(
          destinations,
          inputs.map(() => 'https://api.tavily.com/search'),
        );
      },
      { urlsFor: () => ['https://example.org/reference'] },
    );
  });

  test('天气和汇率结果按统一时限复用，禁用缓存与空结果不会阻断下一次查询', async () => {
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    const urls = [
      'https://open-meteo.com/',
      'https://www.exchangerate-api.com/',
      'https://www.frankfurter.app/',
      'https://api.open-meteo.com/v1/forecast',
    ];
    try {
      await withHost(
        async ({ search, requests, config }) => {
          const read = () => search({ query: '公开数据参考', maxResults: 10 });
          const first = await read();
          assert.deepEqual(first.sources.map((source) => source.url).sort(), [...urls].sort());
          now += 31_000;
          assert.deepEqual(await read(), first);
          assert.equal(requests.length, 1);
          now += 269_001;
          await read();
          assert.equal(requests.length, 2);

          const sensitive = '公开数据参考 api_key=fixture-secret';
          await search({ query: sensitive, maxResults: 10 });
          await search({ query: sensitive, maxResults: 10 });
          assert.equal(requests.length, 4);
          await read();
          assert.equal(requests.length, 4);

          writeVolatileNumber(config.searchCacheTtlMs, 1);
          now += 2;
          await read();
          assert.equal(requests.length, 5);
          now += 2;
          await read();
          assert.equal(requests.length, 6);
          writeVolatileNumber(config.searchCacheTtlMs, 300_000);

          for (let index = 0; index < 2; index += 1) {
            assert.deepEqual((await search({ query: 'empty', maxResults: 10 })).sources, []);
          }
          assert.equal(requests.length, 8);
        },
        { urlsFor: (query) => (query === 'empty' ? [] : urls) },
      );
    } finally {
      Date.now = originalNow;
    }
  });
});
