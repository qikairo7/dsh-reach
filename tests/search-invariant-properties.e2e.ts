import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import type { WebFetchProvider, WebSearchProvider } from '@deepseek-ai/dsh-web/types';
import { test } from 'e2e';
import * as fc from 'fast-check';
import { apply, Config } from '../src/index.ts';

const KEENABLE_SEARCH = 'https://api.keenable.ai/v1/search/public';
const KEENABLE_EXTRACT = 'https://api.keenable.ai/v1/fetch/public';
const ARTICLE_URL = 'https://203.0.113.42/article';
const BASE_TEXT =
  'Compiler options control strict type checking, module resolution and declaration output across TypeScript projects of any size. ';

function registerKeenable(config: Record<string, unknown> = {}) {
  const fetchers = new Map<string, WebFetchProvider>();
  const searchers = new Map<string, WebSearchProvider>();
  apply(
    {
      credentials: { resolve: async () => undefined },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: (provider: WebSearchProvider) => searchers.set(provider.id, provider),
        registerFetchProvider: (provider: WebFetchProvider) => fetchers.set(provider.id, provider),
      },
    } as never,
    Config({
      fetchMode: 'fast',
      fetchOrder: 'keenable',
      fetchViaHostProxy: true,
      httpEnabled: true,
      searchMode: 'quality',
      qualityMaxEngines: 1,
      officialDocsEnabled: true,
      newsFreshnessEnabled: false,
      enrichEnabled: true,
      enrichTopN: 1,
      keenableEnabled: true,
      keenableFetchEnabled: true,
      keenableSearchEnabled: true,
      keenableNetworkMode: 'host',
      anysearchEnabled: false,
      tavilyEnabled: false,
      firecrawlEnabled: false,
      exaEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
      zhihuEnabled: false,
      fetchCacheTtlMs: 600_000,
      fetchCacheMaxEntries: 100,
      searchCacheTtlMs: 1,
      searchCacheMaxEntries: 100,
      ...config,
    } as never),
  );
  const auto = fetchers.get('auto');
  const autoSearch = searchers.get('auto');
  assert.ok(auto && autoSearch);
  return { auto, autoSearch, cloud: fetchers.get('keenable') };
}

async function withMockNetwork(
  respond: (url: string, body: unknown, headers: Headers) => Response | Promise<Response>,
  run: (urls: string[]) => Promise<void>,
) {
  const urls: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalHttp = http.request;
  const originalHttps = https.request;
  const originalAllowPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  const blockSocket = () => {
    throw new Error('Direct socket attempted outside mocked fetch');
  };
  try {
    delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    http.request = blockSocket as never;
    https.request = blockSocket as never;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      urls.push(method + ' ' + url);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      return respond(url, body, new Headers(init?.headers));
    }) as typeof fetch;
    await run(urls);
  } finally {
    globalThis.fetch = originalFetch;
    http.request = originalHttp;
    https.request = originalHttps;
    if (originalAllowPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = originalAllowPrivate;
  }
}

test.describe('搜索与缓存不变量属性', { platforms: ['node'] }, () => {
  test('任意常见凭据键构造的敏感搜索都不会把补抓正文写入跨请求公开缓存', { tags: ['good'] }, async () => {
    const sensitiveKeys = [
      'api_key',
      'apikey',
      'token',
      'access_token',
      'refresh_token',
      'secret',
      'client_secret',
      'password',
      'passwd',
      'session',
      'auth',
      'credential',
      'ticket',
      'sig',
      'authorization',
    ];
    const probeKey = async (keyName: string, separator: string, prefix: string) => {
      let pageFetches = 0;
      let edition = 'First';
      const query = `${prefix}${keyName}${separator}fixture-secret-value`;
      await withMockNetwork(
        (url, body) => {
          if (url === KEENABLE_SEARCH) {
            assert.ok(typeof body === 'object' && body !== null);
            return Response.json({ results: [{ title: 'TS options', url: ARTICLE_URL, snippet: 'short' }] });
          }
          if (url === KEENABLE_EXTRACT || url === ARTICLE_URL) {
            pageFetches += 1;
            const content = edition + ' edition. ' + BASE_TEXT.repeat(8);
            if (url === KEENABLE_EXTRACT) return Response.json({ results: [{ content }] });
            return new Response(`<html><body><main>${content}</main></body></html>`, { status: 200 });
          }
          throw new Error('Unexpected URL: ' + url);
        },
        async () => {
          const { autoSearch } = registerKeenable({ fetchViaHostProxy: true, searchCacheTtlMs: 60000 });
          edition = 'First';
          await autoSearch.search({ query, maxResults: 1 });
          edition = 'Second';
          const second = await autoSearch.search({ query, maxResults: 1 });
          assert.ok(
            (second.sources[0]?.summary ?? '').includes('Second edition'),
            `sensitive search (${keyName}) reused cached page summary: ${JSON.stringify(second.sources)}`,
          );
        },
      );
      assert.ok(pageFetches >= 2, `sensitive search (${keyName}) did not refetch page content, pageFetches=${pageFetches}`);
    };
    for (const keyName of sensitiveKeys) {
      await probeKey(keyName, '=', '');
      await probeKey(keyName.toUpperCase(), '=', '');
    }
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...sensitiveKeys),
        fc.oneof(fc.constant('='), fc.constant(' = ')),
        fc.constantFrom('50% discount ', '100% ', '%zz ', 'plain '),
        async (keyName, separator, prefix) => {
          await probeKey(keyName, separator, prefix);
        },
      ),
      { numRuns: 24 },
    );
  });

  test('带普通百分号文本与编码敏感赋值的混合查询不会把补抓正文写入公开缓存，自然语言冒号不误伤', async () => {
    await withMockNetwork(
      (url) => {
        if (url === KEENABLE_SEARCH) {
          return Response.json({ results: [{ title: 'TS options', url: ARTICLE_URL, snippet: 'short' }] });
        }
        if (url === KEENABLE_EXTRACT || url === ARTICLE_URL) {
          return new Response(`<html><body><main>${BASE_TEXT.repeat(8)}</main></body></html>`, { status: 200 });
        }
        throw new Error('Unexpected URL: ' + url);
      },
      async (urls) => {
        const { autoSearch, auto } = registerKeenable({ fetchViaHostProxy: true, searchCacheTtlMs: 60_000 });
        await autoSearch.search({ query: '50% discount token%3Dsupersecretvalue', maxResults: 1 });
        const afterSensitiveCount = urls.length;
        await auto.fetch({ url: ARTICLE_URL });
        assert.ok(
          urls.length > afterSensitiveCount,
          'public fetch after mixed sensitive query must not hit shared page cache: ' + JSON.stringify(urls),
        );
        for (const benign of ['primary key: sql tutorial', 'session: best practices in nodejs', 'key: value']) {
          urls.length = 0;
          await autoSearch.search({ query: benign, maxResults: 1 });
          const afterFirst = urls.length;
          assert.ok(afterFirst > 0, 'first benign query must issue outbound requests');
          await autoSearch.search({ query: benign, maxResults: 1 });
          assert.equal(urls.length, afterFirst, `benign query should hit cache on repeat: ${benign}`);
        }
      },
    );
  });

  test('等价域名写法（尾点、www、大小写）在官方文档优先级与站点匹配上保持一致', async () => {
    const officialUrls = [
      'https://nodejs.org/api/fs.html',
      'https://nodejs.org./api/fs.html',
      'https://www.nodejs.org/api/fs.html',
      'https://NODEJS.ORG./API/FS.HTML',
    ];
    for (const official of officialUrls) {
      await withMockNetwork(
        (url) => {
          if (url === KEENABLE_SEARCH) {
            return Response.json({
              results: [
                { url: 'https://blog.example.com/node-fs', title: 'Community article' },
                { url: official, title: 'Official fs documentation' },
              ],
            });
          }
          if (url === KEENABLE_EXTRACT) return Response.json({ results: [] });
          return new Response('<html><body><main>ok</main></body></html>');
        },
        async () => {
          const { autoSearch } = registerKeenable({
            enrichEnabled: false,
            fetchCacheTtlMs: 1,
          });
          const out = await autoSearch.search({ query: 'node fs api official docs', maxResults: 5 });
          assert.equal(out.sources[0]?.url, official, `official domain variant not prioritized first: ${official}`);
        },
      );
    }
  });

  test('官方域名上的登录墙与拒绝访问页不会排在可读的正常文档前面', async () => {
    await withMockNetwork(
      (url) => {
        if (url === KEENABLE_SEARCH) {
          return Response.json({
            results: [
              { url: 'https://nodejs.org/en/about/', title: 'Sign in to continue' },
              { url: 'https://nodejs.org/api/fs.html', title: 'Access denied' },
              { url: 'https://blog.example.com/node-fs-guide', title: 'Node fs practical guide' },
            ],
          });
        }
        if (url === KEENABLE_EXTRACT) return Response.json({ results: [] });
        return new Response('<html><body><main>ok</main></body></html>');
      },
      async () => {
        const { autoSearch } = registerKeenable({ enrichEnabled: false });
        const out = await autoSearch.search({ query: 'node fs api', maxResults: 5 });
        assert.deepEqual(
          out.sources.map((source) => source.title),
          ['Node fs practical guide', 'Sign in to continue', 'Access denied'],
        );
      },
    );
  });

  test('同一 URL 的路径百分号编码大小写与多层 www 前缀不会分裂为重复来源', async () => {
    const pairs: Array<[string, string]> = [
      ['https://example.com/%7Euser', 'https://example.com/%7euser'],
      ['https://example.com/%7Euser', 'https://example.com/~user'],
      ['https://www.www.example.com/page', 'https://www.example.com/page'],
      ['https://www.nodejs.org./api/fs.html', 'https://nodejs.org/api/fs.html'],
    ];
    for (const [firstUrl, secondUrl] of pairs) {
      await withMockNetwork(
        (url) => {
          if (url === KEENABLE_SEARCH) {
            return Response.json({
              results: [
                { url: firstUrl, title: 'Primary title', snippet: 'short' },
                { url: secondUrl, title: 'Duplicate alias title', snippet: 'another short snippet' },
              ],
            });
          }
          if (url === KEENABLE_EXTRACT) return Response.json({ results: [] });
          return new Response('<html><body><main>ok</main></body></html>');
        },
        async () => {
          const { autoSearch } = registerKeenable({ enrichEnabled: false, officialDocsEnabled: false });
          const out = await autoSearch.search({ query: 'unique url deduplication probe', maxResults: 10 });
          assert.equal(
            out.sources.length,
            1,
            `expected 1 deduplicated source for ${firstUrl} vs ${secondUrl}, got ${JSON.stringify(out.sources.map((s) => s.url))}`,
          );
        },
      );
    }
  });

  test('省略 maxResults 时公开搜索不擅自截断为 10 条', async () => {
    await withMockNetwork(
      (url) => {
        if (url === KEENABLE_SEARCH) {
          return Response.json({
            results: Array.from({ length: 14 }, (_, index) => ({
              url: `https://docs${index}.example.org/page`,
              title: `Doc ${index}`,
              snippet: `Snippet ${index}`,
            })),
          });
        }
        if (url === KEENABLE_EXTRACT) return Response.json({ results: [] });
        return new Response('<html><body><main>ok</main></body></html>');
      },
      async () => {
        const { autoSearch } = registerKeenable({ enrichEnabled: false, officialDocsEnabled: false });
        const out = await autoSearch.search({ query: 'plain query without bound' });
        assert.equal(out.sources.length, 14);
        assert.equal(out.truncated, false);
      },
    );
  });
});
