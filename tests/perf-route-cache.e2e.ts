import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { test } from 'e2e';
import { apply } from '../src/index.ts';

const PAGE = 'https://203.0.113.42/shared';
const PAGE_TEXT = 'Public article text used to verify host-visible fetch routing and account cache isolation.';
const PAGE_HTML = `<html><body><main>${PAGE_TEXT}</main></body></html>`;
const WEAK_HTML = '<html><body><div id="root"></div><script src="app.js"></script></body></html>';

interface RegisteredFetchProvider {
  readonly id: string;
  fetch(request: { url: string }): Promise<{ statusCode: number; url: string; body: { content: string } }>;
}

interface RegisteredSearchProvider {
  readonly id: string;
  search(request: { query: string; maxResults?: number }): Promise<{ sources: Array<{ url: string }> }>;
}

interface Network {
  readonly direct: string[];
  readonly cloud: string[];
  readonly requests: Array<{ url: string; body: unknown }>;
}

interface NetworkOptions {
  readonly directHtml?: string;
  readonly fetch?: (url: string, init: RequestInit | undefined, network: Network) => Promise<Response>;
}

async function withNetwork(options: NetworkOptions, run: (network: Network) => Promise<void>) {
  const previousPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  const previousAnySearch = process.env.ANYSEARCH_API_KEY;
  const previousExa = process.env.EXA_API_KEY;
  const originalFetch = globalThis.fetch;
  const originalHttp = http.request;
  const originalHttps = https.request;
  const network: Network = { direct: [], cloud: [], requests: [] };
  const html = options.directHtml ?? WEAK_HTML;
  const directResponse = () =>
    Object.assign(Readable.from([Buffer.from(html)]), {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  try {
    delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    delete process.env.ANYSEARCH_API_KEY;
    delete process.env.EXA_API_KEY;
    http.request = ((_options: http.RequestOptions, callback: (message: unknown) => void) => {
      network.direct.push('http');
      queueMicrotask(() => callback(directResponse()));
      const request = {
        on() {
          return request;
        },
        end: () => undefined,
      };
      return request;
    }) as unknown as typeof http.request;
    https.request = ((_options: https.RequestOptions, callback: (message: unknown) => void) => {
      network.direct.push('http');
      queueMicrotask(() => callback(directResponse()));
      const request = {
        on() {
          return request;
        },
        end: () => undefined,
      };
      return request;
    }) as unknown as typeof https.request;
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      network.cloud.push(url);
      network.requests.push({ url, body });
      if (options.fetch === undefined) throw new Error('Unexpected outbound request: ' + url);
      return options.fetch(url, init, network);
    };
    await run(network);
  } finally {
    globalThis.fetch = originalFetch;
    http.request = originalHttp;
    https.request = originalHttps;
    if (previousPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousPrivate;
    if (previousAnySearch === undefined) delete process.env.ANYSEARCH_API_KEY;
    else process.env.ANYSEARCH_API_KEY = previousAnySearch;
    if (previousExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = previousExa;
  }
}

function registerHost(
  config: object,
  resolve: () => Promise<{ value: string } | undefined>,
): { fetch?: RegisteredFetchProvider; search?: RegisteredSearchProvider } {
  const fetchers = new Map<string, RegisteredFetchProvider>();
  const searchers = new Map<string, RegisteredSearchProvider>();
  apply(
    {
      credentials: { resolve },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerFetchProvider: (provider: RegisteredFetchProvider) => fetchers.set(provider.id, provider),
        registerSearchProvider: (provider: RegisteredSearchProvider) => searchers.set(provider.id, provider),
      },
    } as never,
    config as never,
  );
  return { fetch: fetchers.get('auto'), search: searchers.get('auto') };
}

const disabledProviders = {
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
} as const;

const fetchConfig = {
  ...disabledProviders,
  httpEnabled: true,
  anysearchEnabled: true,
  anysearchFetchEnabled: true,
  anysearchSearchEnabled: false,
  anysearchNetworkMode: 'host',
  fetchOrder: 'http,anysearch',
  cleanFetchOrder: 'http,anysearch',
  fetchMode: 'fast',
  fetchViaHostProxy: false,
  minDirectHtmlChars: 10,
  fetchCacheTtlMs: 600_000,
  fetchCacheMaxEntries: 100,
  enrichEnabled: false,
  officialDocsEnabled: false,
  languageRouting: false,
} as const;

test.describe('路由缓存前置凭据扇出削减', { platforms: ['node'], tags: ['perf-route-cache'] }, () => {
  test('fetch 缓存绕过时零凭据解析且返回非弱结果，含凭据服务故障', { tags: ['smoke', 'good'] }, async () => {
    let credentialCalls = 0;
    const resolve = async () => {
      credentialCalls += 1;
      throw new Error('credential service disconnected');
    };
    await withNetwork({ directHtml: PAGE_HTML }, async (network) => {
      const { fetch } = registerHost(fetchConfig, resolve);
      if (fetch === undefined) throw new Error('apply did not register auto fetch provider');
      for (const url of [PAGE + '#section', PAGE + '?token=abc']) {
        const result = await fetch.fetch({ url });
        assert.equal(result.statusCode, 200);
        assert.match(result.body.content, /Public article text/u);
      }
      assert.deepEqual(network.direct, ['http', 'http']);
      assert.deepEqual(network.cloud, []);
      assert.equal(credentialCalls, 0);
    });
  });

  test('fetch 缓存启用时跨账号缓存隔离且同账号命中缓存', async () => {
    let account = 'account-A';
    let credentialCalls = 0;
    const upstream: string[] = [];
    const resolve = async () => {
      credentialCalls += 1;
      return { value: `${account}-fixture-key` };
    };
    await withNetwork(
      {
        fetch: async (url, init) => {
          if (url !== 'https://api.anysearch.com/v1/extract') throw new Error('Unexpected outbound request: ' + url);
          const payload = JSON.parse(String(init?.body)) as { url?: string };
          if (typeof payload.url !== 'string') throw new Error('missing extract URL');
          const authorization = new Headers(init?.headers).get('authorization');
          const label =
            authorization === 'Bearer account-A-fixture-key'
              ? 'account-A'
              : authorization === 'Bearer account-B-fixture-key'
                ? 'account-B'
                : 'unknown';
          upstream.push(label);
          return Response.json({
            code: 0,
            data: { url: payload.url, title: 'Account page', content: `${label}-body ${PAGE_TEXT}` },
          });
        },
      },
      async (network) => {
        const { fetch } = registerHost(
          {
            ...fetchConfig,
            httpEnabled: false,
            fetchOrder: 'anysearch',
            cleanFetchOrder: 'anysearch',
          },
          resolve,
        );
        if (fetch === undefined) throw new Error('apply did not register auto fetch provider');
        const firstA = await fetch.fetch({ url: PAGE });
        const secondA = await fetch.fetch({ url: PAGE });
        assert.match(firstA.body.content, /account-A-body/u);
        assert.equal(secondA.body.content, firstA.body.content);
        assert.equal(network.cloud.length, 1);
        account = 'account-B';
        const firstB = await fetch.fetch({ url: PAGE });
        const secondB = await fetch.fetch({ url: PAGE });
        assert.match(firstB.body.content, /account-B-body/u);
        assert.notEqual(firstB.body.content, firstA.body.content);
        assert.equal(secondB.body.content, firstB.body.content);
        assert.deepEqual(upstream, ['account-A', 'account-B']);
        assert.equal(network.cloud.length, 2);
        assert.ok(credentialCalls > 0);
      },
    );
  });

  test('search 在公共缓存与敏感查询下保持 Exa 优先路由且敏感查询不复用缓存', async () => {
    const upstream: string[] = [];
    const resolve = async () => ({ value: 'fixture-route-key' });
    await withNetwork(
      {
        fetch: async (url) => {
          if (url === 'https://api.exa.ai/search') {
            upstream.push('exa');
            return Response.json({
              results: [
                {
                  url: 'https://exa.example/result',
                  title: 'Exa result',
                  text: 'TypeScript compiler architecture result from Exa.',
                },
              ],
            });
          }
          if (url === 'https://api.anysearch.com/v1/search') {
            upstream.push('anysearch');
            return Response.json({
              code: 0,
              data: {
                results: [
                  {
                    url: 'https://anysearch.example/result',
                    title: 'AnySearch result',
                    snippet: 'TypeScript compiler architecture result from AnySearch.',
                  },
                ],
              },
            });
          }
          throw new Error('Unexpected outbound request: ' + url);
        },
      },
      async (network) => {
        const { search } = registerHost(
          {
            ...disabledProviders,
            exaEnabled: true,
            exaSearchEnabled: true,
            exaFetchEnabled: false,
            exaNetworkMode: 'host',
            anysearchEnabled: true,
            anysearchSearchEnabled: true,
            anysearchFetchEnabled: false,
            anysearchNetworkMode: 'host',
            httpEnabled: false,
            searchMode: 'auto',
            intentRouting: true,
            languageRouting: false,
            officialDocsEnabled: false,
            newsFreshnessEnabled: false,
            enrichEnabled: false,
            searchCacheTtlMs: 600_000,
            searchCacheMaxEntries: 100,
          },
          resolve,
        );
        if (search === undefined) throw new Error('apply did not register auto search provider');
        const publicQuery = 'typescript compiler architecture';
        const sensitiveQuery = 'typescript compiler api_key=fixture-sensitive';
        const firstPublic = await search.search({ query: publicQuery, maxResults: 1 });
        const secondPublic = await search.search({ query: publicQuery, maxResults: 1 });
        assert.deepEqual(
          firstPublic.sources.map((source) => source.url),
          ['https://exa.example/result'],
        );
        assert.deepEqual(secondPublic.sources, firstPublic.sources);
        assert.deepEqual(upstream, ['exa']);
        const firstSensitive = await search.search({ query: sensitiveQuery, maxResults: 1 });
        const secondSensitive = await search.search({ query: sensitiveQuery, maxResults: 1 });
        assert.deepEqual(
          firstSensitive.sources.map((source) => source.url),
          ['https://exa.example/result'],
        );
        assert.deepEqual(
          secondSensitive.sources.map((source) => source.url),
          ['https://exa.example/result'],
        );
        assert.deepEqual(upstream, ['exa', 'exa', 'exa']);
        assert.deepEqual(network.cloud, ['https://api.exa.ai/search', 'https://api.exa.ai/search', 'https://api.exa.ai/search']);
      },
    );
  });
});
