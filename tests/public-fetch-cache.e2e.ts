import https from 'node:https';
import { Readable } from 'node:stream';
import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { expect, test } from 'e2e';
import { apply } from '../src/index.ts';
import { isPublicFetchRequest } from '../src/cacheKey.ts';
import { AutoFetchProvider } from '../src/providers/router.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

const PAGE_TEXT =
  'TypeScript compiler option reference details with examples and explanations for public documentation pages and caching behavior.';

function fetchResult(statusCode: number, url = 'https://docs.example.com/guide'): WebFetchResult {
  return {
    url,
    statusCode,
    truncated: false,
    body: { kind: 'html', content: `<html><body><main>${PAGE_TEXT}</main></body></html>` },
  };
}

function routerSettings(fetchEnabled: boolean, fetchOrder = 'http') {
  return {
    ...DEFAULT_SETTINGS,
    fetchOrder: [fetchOrder],
    cleanFetchOrder: [fetchOrder],
    cleanExtractProviders: [],
    fetchCacheTtlMs: 600_000,
    fetchCacheMaxEntries: 100,
    http: { enabled: true },
    cacheEligibility: { search: false, fetch: fetchEnabled },
  };
}

test.describe('纯公共 URL 抓取缓存资格判定', { platforms: ['node'], tags: ['cache'] }, () => {
  test('普通公共 HTTP(S) URL 与普通 query 允许缓存', () => {
    expect(isPublicFetchRequest({ url: 'https://docs.example.com/guide' })).toBe(true);
    expect(isPublicFetchRequest({ url: 'http://docs.example.com/guide' })).toBe(true);
    expect(isPublicFetchRequest({ url: 'https://docs.example.com/search?q=typescript&page=2' })).toBe(true);
    expect(isPublicFetchRequest({ url: 'https://[2606:4700:4700::1111]/guide' })).toBe(true);
    expect(isPublicFetchRequest({ url: 'https://example.com#' })).toBe(true);
  });

  test('非对象、缺失字段与非法协议 URL 拒绝缓存且不抛异常', () => {
    const rejected: unknown[] = [
      undefined,
      null,
      'https://docs.example.com/guide',
      42,
      {},
      { url: 123 },
      {
        get url(): string {
          throw new Error('url getter failed');
        },
      },
      { url: '' },
      { url: 'not a url' },
      { url: 'ftp://docs.example.com/file' },
      { url: 'file:///etc/passwd' },
      { url: 'https://docs.example.com/line\nbreak' },
      { url: 'https://docs.example.com\\path' },
      { url: `https://docs.example.com/${'a'.repeat(8200)}` },
    ];
    for (const request of rejected) {
      expect(isPublicFetchRequest(request)).toBe(false);
    }
  });

  test('私网、localhost 与 userinfo URL 拒绝缓存', () => {
    for (const url of [
      'http://localhost/guide',
      'http://foo.localhost/guide',
      'http://127.0.0.1/guide',
      'http://10.0.0.1/guide',
      'http://192.168.1.2/guide',
      'http://[::1]/guide',
      'https://user@example.com/guide',
      'https://user:pass@example.com/guide',
    ]) {
      expect(isPublicFetchRequest({ url })).toBe(false);
    }
  });

  test('hash、敏感 query 键与敏感 query 值拒绝缓存', () => {
    const urls = [
      'https://docs.example.com/guide#section',
      'https://docs.example.com/?token=abc',
      'https://docs.example.com/?api_key=abc',
      'https://docs.example.com/?apiKey=abc',
      'https://docs.example.com/?X-Amz-Signature=abc',
      'https://docs.example.com/?access_token=abc',
      'https://docs.example.com/?auth=abc',
      'https://docs.example.com/?value=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123',
      'https://docs.example.com/?value=sk_live_abcdefghijk',
      'https://docs.example.com/?value=ghp_1234567890123456789012345',
      'https://docs.example.com/?value=github_pat_12345678901234567890',
      'https://docs.example.com/?value=AKIA1234567890ABCDEF',
      'https://docs.example.com/?value=Bearer%20abcdefgh',
      'https://docs.example.com/?value=Basic%20abcdefgh',
      `https://docs.example.com/?q=${encodeURIComponent('sk_live_abcdefghijk')}`,
      'https://docs.example.com/?q=%E0%A4%A',
    ];
    for (const url of urls) {
      expect(isPublicFetchRequest({ url }), url).toBe(false);
    }
  });

  test('敏感路径与非法编码路径拒绝缓存', () => {
    const urls = [
      'https://example.com/api/token/abc',
      'https://example.com/token=abc',
      'https://example.com/auth/api_key/value',
      'https://example.com/client/secret',
      'https://example.com/reset-password/step',
      'https://example.com/invite/abc',
      'https://example.com/webhooks/hook',
      'https://example.com/docs/%74oken/abc',
      'https://example.com/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123',
      'https://example.com/eyJhbGciOiJIUzI1NiJ9',
      'https://example.com/bad%ZZescape',
      'https://example.com/bad%5Cescape',
      'https://example.com/bad%25escape',
      'https://example.com/%E0%A4%A',
    ];
    for (const url of urls) {
      expect(isPublicFetchRequest({ url })).toBe(false);
    }
    expect(isPublicFetchRequest({ url: 'https://example.com/guide/token-guide' })).toBe(true);
  });
});

test.describe('抓取路由缓存写入与公开入口接线', { platforms: ['node'], tags: ['cache'] }, () => {
  test('开启缓存资格后普通 200 公共页面只请求上游一次', async () => {
    let calls = 0;
    const auto = new AutoFetchProvider({
      settings: () => routerSettings(true) as never,
      providers: {
        http: {
          id: 'http',
          available: () => true,
          ready: async () => true,
          fetch: async () => {
            calls += 1;
            return fetchResult(200);
          },
        },
      },
    });

    const first = await auto.fetch({ url: 'https://docs.example.com/guide' });
    const second = await auto.fetch({ url: 'https://docs.example.com/guide' });
    expect(first.statusCode).toBe(200);
    expect(second).toEqual(first);
    expect(calls).toBe(1);

    await auto.fetch({ url: 'https://docs.example.com/other' });
    expect(calls).toBe(2);
  });

  test('非 2xx 结果不写入抓取缓存，连续两次 404 都调用上游', async () => {
    for (const statusCode of [404, 500]) {
      let calls = 0;
      const auto = new AutoFetchProvider({
        settings: () => routerSettings(true) as never,
        providers: {
          http: {
            id: 'http',
            available: () => true,
            ready: async () => true,
            fetch: async () => {
              calls += 1;
              return fetchResult(statusCode, `https://docs.example.com/missing-${statusCode}`);
            },
          },
        },
      });

      const first = await auto.fetch({ url: `https://docs.example.com/missing-${statusCode}` });
      const second = await auto.fetch({ url: `https://docs.example.com/missing-${statusCode}` });
      expect(first.statusCode).toBe(statusCode);
      expect(second).toEqual(first);
      expect(calls).toBe(2);
    }
  });

  test('关闭缓存资格时普通 200 页面每次重新调用上游', async () => {
    let calls = 0;
    const auto = new AutoFetchProvider({
      settings: () => routerSettings(false) as never,
      providers: {
        http: {
          id: 'http',
          available: () => true,
          ready: async () => true,
          fetch: async () => {
            calls += 1;
            return fetchResult(200);
          },
        },
      },
    });

    await auto.fetch({ url: 'https://docs.example.com/guide' });
    await auto.fetch({ url: 'https://docs.example.com/guide' });
    expect(calls).toBe(2);
  });

  test('云抓取成功分支同样只缓存 2xx 结果', async () => {
    for (const [statusCode, expectedCalls] of [
      [200, 1],
      [404, 2],
    ] as const) {
      let calls = 0;
      const auto = new AutoFetchProvider({
        settings: () => routerSettings(true, 'keenable') as never,
        providers: {
          keenable: {
            id: 'keenable',
            available: () => true,
            ready: async () => true,
            fetch: async () => {
              calls += 1;
              return fetchResult(statusCode, 'https://docs.example.com/cloud-guide');
            },
          },
        },
      });

      const first = await auto.fetch({ url: 'https://docs.example.com/cloud-guide' });
      const second = await auto.fetch({ url: 'https://docs.example.com/cloud-guide' });
      expect(first.statusCode).toBe(statusCode);
      expect(second).toEqual(first);
      expect(calls).toBe(expectedCalls);
    }
  });

  test('apply 注册的自动抓取入口仅对纯公共 URL 启用缓存', async () => {
    const fetchProviders = new Map<string, { fetch(request: { url: string }): Promise<WebFetchResult> }>();
    const originalRequest = https.request;
    let sockets = 0;
    https.request = ((options: https.RequestOptions, callback: (message: unknown) => void) => {
      sockets += 1;
      const path = String(options.path ?? '');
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

    try {
      apply(
        {
          credentials: { resolve: async () => undefined },
          get: () => undefined,
          inject: () => undefined,
          logger: () => ({ warn: () => undefined, debug: () => undefined }),
          web: {
            registerSearchProvider: () => undefined,
            registerFetchProvider: (provider: { id: string; fetch(request: { url: string }): Promise<WebFetchResult> }) => {
              fetchProviders.set(provider.id, provider);
            },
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
      expect(auto).toBeDefined();
      const base = 'https://93.184.216.34';
      const cases: Array<[string, number]> = [
        [`${base}/public-cache-ok?q=typescript&page=2`, 1],
        [`${base}/missing`, 2],
        [`${base}/guide?token=abc`, 2],
        [`${base}/guide#section`, 2],
        [`${base}/token/abc`, 2],
      ];
      for (const [url, expectedRequests] of cases) {
        const before = sockets;
        if (url.endsWith('/missing') || url.endsWith('/token/abc')) {
          for (let attempt = 0; attempt < 2; attempt += 1) {
            let caught: unknown;
            try {
              await auto!.fetch({ url });
            } catch (error) {
              caught = error;
            }
            expect(caught).toBeDefined();
            expect(String(caught)).toContain('404');
          }
        } else {
          const first = await auto!.fetch({ url });
          const second = await auto!.fetch({ url });
          expect(first.statusCode).toBe(200);
          expect(second).toEqual(first);
        }
        expect(sockets - before, `${url} ${expectedRequests}`).toBe(expectedRequests);
      }
    } finally {
      https.request = originalRequest;
    }
  });
});
