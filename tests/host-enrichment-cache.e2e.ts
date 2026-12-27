import https from 'node:https';
import { Readable } from 'node:stream';
import type { WebFetchProvider, WebSearchProvider } from '@deepseek-ai/dsh-web/types';
import { expect, test } from 'e2e';
import { apply, Config } from '../src/index.ts';

const PAGE_URL = 'https://203.0.113.42/enrichment-cache';
const ENRICHMENT_MARKER = 'enrichment-marker';
const PAGE_TEXT =
  `TypeScript compiler options guide. ${ENRICHMENT_MARKER} TypeScript module resolution reference. ` +
  'Compiler options configure strict checking, module targets, libraries, and declaration output. '.repeat(8) +
  'Module resolution determines how TypeScript connects imports to source files and package declarations. '.repeat(8) +
  'The guide explains configuration inheritance and path mapping. The reference documents node and bundler resolution strategies. '.repeat(
    2,
  ) +
  'Public documentation remains deterministic for enrichment and cache verification.';

const CONFIG = {
  searchMode: 'quality',
  qualityMaxEngines: 1,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  anysearchEnabled: true,
  anysearchApiKeyEnv: 'DSH_E2E_HOST_ENRICHMENT_ANYSEARCH_API_KEY',
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  httpEnabled: true,
  fetchOrder: 'http',
  cleanFetchOrder: 'http',
  fetchMode: 'fast',
  enrichEnabled: true,
  enrichTopN: 1,
  enrichSummaryMinChars: 800,
  enrichSummaryMaxChars: 1_500,
  searchCacheTtlMs: 600_000,
  fetchCacheTtlMs: 600_000,
  fetchCacheMaxEntries: 100,
} as const;

async function withHost(run: (host: { search: WebSearchProvider; fetch: WebFetchProvider }) => Promise<void>) {
  const searchProviders: WebSearchProvider[] = [];
  const fetchProviders: WebFetchProvider[] = [];
  apply(
    {
      credentials: { resolve: async () => undefined },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: (provider: WebSearchProvider) => searchProviders.push(provider),
        registerFetchProvider: (provider: WebFetchProvider) => fetchProviders.push(provider),
      },
    } as never,
    Config(CONFIG) as never,
  );
  const search = searchProviders.findLast((provider) => provider.id === 'auto');
  const fetch = fetchProviders.findLast((provider) => provider.id === 'auto');
  if (search === undefined || fetch === undefined) throw new Error('apply did not register auto search and fetch providers');
  await run({ search, fetch });
}

function installNetworkFixture(pageUrl = PAGE_URL) {
  const originalFetch = globalThis.fetch;
  const originalRequest = https.request;
  const requestedUrls: string[] = [];
  let searchRequests = 0;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== 'https://api.anysearch.com/v1/search') throw new Error(`Unexpected mocked request: ${url}`);
    if (new Headers(init?.headers).has('authorization')) throw new Error('Search request unexpectedly carried authorization');
    searchRequests += 1;
    return Response.json({
      code: 0,
      data: { results: [{ url: pageUrl, title: 'TypeScript documentation', snippet: 'Short search excerpt.' }] },
    });
  };
  https.request = ((options: https.RequestOptions, callback: (message: unknown) => void) => {
    requestedUrls.push(String(options.path));
    const stream = Object.assign(Readable.from([Buffer.from(`<html><body><main>${PAGE_TEXT}</main></body></html>`)]), {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    queueMicrotask(() => callback(stream));
    const request = {
      on() {
        return request;
      },
      end: () => undefined,
    };
    return request;
  }) as unknown as typeof https.request;
  return {
    requestedUrls,
    get searchRequests() {
      return searchRequests;
    },
    restore() {
      globalThis.fetch = originalFetch;
      https.request = originalRequest;
    },
  };
}

test.describe('公开入口的增强抓取缓存', { platforms: ['node'], tags: ['cache', 'search'] }, () => {
  test('两个公开查询并行增强同一页面后，显式读取该页只抓取一次', async () => {
    const network = installNetworkFixture();
    try {
      await withHost(async ({ search, fetch }) => {
        const queries = ['TypeScript compiler options guide', 'TypeScript module resolution reference'];
        const results = await Promise.all(queries.map((query) => search.search({ query, maxResults: 1 })));
        for (const result of results) {
          expect(result.sources.map((source) => source.url)).toEqual([PAGE_URL]);
          expect(result.sources[0]?.summary).toContain(ENRICHMENT_MARKER);
          expect(result.sources[0]?.summary?.length).toBeGreaterThanOrEqual(800);
        }
        const result = await fetch.fetch({ url: PAGE_URL });
        expect(result.statusCode).toBe(200);
        expect(result.body.content).toContain(ENRICHMENT_MARKER);
        expect(network.searchRequests).toBe(2);
        expect(network.requestedUrls).toEqual(['/enrichment-cache']);
      });
    } finally {
      network.restore();
    }
  });

  test('敏感查询不为后续的公开抓取预热缓存', async () => {
    const network = installNetworkFixture();
    try {
      await withHost(async ({ search, fetch }) => {
        const result = await search.search({ query: 'TypeScript compiler options api_key=private-value', maxResults: 1 });
        expect(result.sources[0]?.summary).toContain(ENRICHMENT_MARKER);
        await fetch.fetch({ url: PAGE_URL });
        expect(network.requestedUrls).toEqual(['/enrichment-cache', '/enrichment-cache']);
      });
    } finally {
      network.restore();
    }
  });

  test('公开查询返回含令牌的网址时，每次增强都独立读取', async () => {
    const network = installNetworkFixture(`${PAGE_URL}?token=private-value`);
    try {
      await withHost(async ({ search }) => {
        for (const query of ['TypeScript compiler options', 'TypeScript module resolution']) {
          const result = await search.search({ query, maxResults: 1 });
          expect(result.sources[0]?.summary).toContain(ENRICHMENT_MARKER);
        }
        expect(network.requestedUrls).toEqual(['/enrichment-cache?token=private-value', '/enrichment-cache?token=private-value']);
      });
    } finally {
      network.restore();
    }
  });
});
