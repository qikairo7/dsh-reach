import assert from 'node:assert/strict';
import https from 'node:https';
import { Readable } from 'node:stream';
import { test } from 'e2e';
import { apply } from '../src/index.ts';

const PAGE_TEXT =
  'TypeScript compiler option reference details with examples and explanations for public documentation pages and caching behavior.';

interface RegisteredFetch {
  readonly id: string;
  fetch(request: { url: string }): Promise<{ statusCode: number; url: string; body: { content: string } }>;
}

function installHttps() {
  const original = https.request;
  const paths: string[] = [];
  https.request = ((options: https.RequestOptions, callback: (message: unknown) => void) => {
    const path = String(options.path ?? '');
    paths.push(path);
    const status = path.endsWith('/missing') || path.endsWith('/token/abc') ? 404 : 200;
    const content = `<html><body><main>${PAGE_TEXT} ${status} ${path}</main></body></html>`;
    const stream = Object.assign(Readable.from([Buffer.from(content)]), {
      statusCode: status,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    queueMicrotask(() => callback(stream));
    const req = {
      on() {
        return req;
      },
      end: () => undefined,
    };
    return req;
  }) as unknown as typeof https.request;
  return {
    paths,
    restore() {
      https.request = original;
    },
  };
}

function registerAutoFetch() {
  const fetchProviders = new Map<string, RegisteredFetch>();
  apply(
    {
      credentials: { resolve: async () => undefined },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: () => undefined,
        registerFetchProvider: (provider: RegisteredFetch) => fetchProviders.set(provider.id, provider),
      },
    } as never,
    {
      httpEnabled: true,
      fetchOrder: 'http',
      fetchMode: 'fast',
      minDirectHtmlChars: 10,
      fetchCacheTtlMs: 600_000,
      fetchCacheMaxEntries: 100,
      anysearchEnabled: false,
      keenableEnabled: false,
      tavilyEnabled: false,
      firecrawlEnabled: false,
      exaEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
    } as never,
  );
  const auto = fetchProviders.get('auto');
  assert.ok(auto);
  return auto;
}

test('请求不具备缓存资格时，公开插件对普通 200 页面每次重新请求上游', { platforms: ['node'], tags: ['cache'] }, async () => {
  const network = installHttps();
  try {
    const auto = registerAutoFetch();
    const url = 'https://93.184.216.34/guide?token=abc';
    const first = await auto.fetch({ url });
    const second = await auto.fetch({ url });
    assert.equal(first.statusCode, 200);
    assert.deepEqual(second, first);
    assert.equal(network.paths.length, 2);
  } finally {
    network.restore();
  }
});

test('apply 注册的自动抓取入口仅对纯公共 URL 启用缓存', { platforms: ['node'], tags: ['cache'] }, async () => {
  const network = installHttps();
  try {
    const auto = registerAutoFetch();
    const base = 'https://93.184.216.34';
    const cases: Array<[string, number]> = [
      [`${base}/public-cache-ok?q=typescript&page=2`, 1],
      [`${base}/missing`, 2],
      [`${base}/guide?token=abc`, 2],
      [`${base}/guide#section`, 2],
      [`${base}/token/abc`, 2],
    ];
    for (const [url, expectedRequests] of cases) {
      const before = network.paths.length;
      if (url.endsWith('/missing') || url.endsWith('/token/abc')) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          let caught: unknown;
          try {
            await auto.fetch({ url });
          } catch (error) {
            caught = error;
          }
          assert.notEqual(caught, undefined);
          assert.match(String(caught), /404/u);
        }
      } else {
        const first = await auto.fetch({ url });
        const second = await auto.fetch({ url });
        assert.equal(first.statusCode, 200);
        assert.deepEqual(second, first);
      }
      assert.equal(network.paths.length - before, expectedRequests, `${url} ${expectedRequests}`);
    }
  } finally {
    network.restore();
  }
});
