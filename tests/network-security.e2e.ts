import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'e2e';
import { apply } from '../src/index.ts';
import { assertCloudFetchUrl, CloudFetchGuard, CLOUD_FETCH_PROVIDERS } from '../src/cloudPolicy.ts';
import { fetchPinned } from '../src/pinnedFetch.ts';
import { requestJSON, requestText } from '../src/http.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { KeenableProvider } from '../src/providers/keenable.ts';
import { TavilyProvider } from '../src/providers/tavily.ts';
import { FirecrawlProvider } from '../src/providers/firecrawl.ts';
import { AnySearchClient } from '../src/providers/anysearchClient.ts';
import { TinyFishProvider } from '../src/providers/tinyfish.ts';
import { crawl4aiProvider } from '../src/providers/crawl4ai.ts';
import { ZhihuProvider, ZhihuSiteProvider } from '../src/providers/zhihu.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

interface CapturedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

interface LocalServer {
  readonly origin: string;
  readonly port: number;
  readonly hits: CapturedRequest[];
  close(): Promise<void>;
}

type Responder = (request: CapturedRequest, index: number) => { status?: number; headers?: Record<string, string>; body?: string };

async function startServer(responder: Responder): Promise<LocalServer> {
  const hits: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const record: CapturedRequest = {
        method: req.method ?? 'GET',
        path: req.url ?? '/',
        headers: req.headers,
        body,
      };
      hits.push(record);
      const reply = responder(record, hits.length - 1);
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers });
      res.end(reply.body ?? '{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function requestTargetOf(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input instanceof Request) return input.url;
  if (typeof input === 'object' && input !== null) {
    if ('href' in input && typeof input.href === 'string') return input.href;
    if ('hostname' in input || 'host' in input) {
      const options = input as { protocol?: string; hostname?: unknown; host?: unknown; port?: unknown; path?: string };
      const protocol = options.protocol ?? 'http:';
      const host = options.hostname ?? options.host ?? 'localhost';
      const port = options.port === undefined || options.port === '' ? '' : `:${String(options.port)}`;
      return `${protocol}//${String(host)}${port}${options.path ?? '/'}`;
    }
  }
  return String(input);
}

function isLoopbackUrl(value: string, extraLoopbackHosts: readonly string[] = []): boolean {
  try {
    const url = new URL(value);
    return (
      url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]' || extraLoopbackHosts.includes(url.hostname)
    );
  } catch {
    return false;
  }
}

async function withOfflineNetworkGuard<T>(
  run: (nonLoopbackAttempts: string[]) => Promise<T>,
  extraLoopbackHosts: readonly string[] = [],
): Promise<T> {
  const nonLoopbackAttempts: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalHttpRequest = http.request;
  const originalHttpsRequest = https.request;
  const guardUrl = (url: string): void => {
    if (isLoopbackUrl(url, extraLoopbackHosts)) return;
    nonLoopbackAttempts.push(url);
    throw new Error(`Offline E2E blocked non-loopback network request: ${url}`);
  };
  globalThis.fetch = ((input: unknown, init?: RequestInit) => {
    guardUrl(requestTargetOf(input));
    return originalFetch(input as Parameters<typeof fetch>[0], init);
  }) as typeof fetch;
  http.request = function guardedHttpRequest(this: unknown, ...args: unknown[]) {
    guardUrl(requestTargetOf(args[0]));
    return Reflect.apply(originalHttpRequest, this, args);
  } as typeof http.request;
  https.request = function guardedHttpsRequest(this: unknown, ...args: unknown[]) {
    guardUrl(requestTargetOf(args[0]));
    return Reflect.apply(originalHttpsRequest, this, args);
  } as typeof https.request;
  try {
    return await run(nonLoopbackAttempts);
  } finally {
    globalThis.fetch = originalFetch;
    http.request = originalHttpRequest;
    https.request = originalHttpsRequest;
  }
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function hasAnyCode(error: unknown, codes: readonly string[]): boolean {
  return codes.some((code) => hasCode(error, code));
}

async function rejectionOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected promise to reject');
}

function baseProviderSettings(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...DEFAULT_SETTINGS,
    requestTimeoutMs: 5_000,
    maxFetchChars: 20_000,
    maxSnippetChars: 2_000,
    minDirectHtmlChars: 100,
    languageRouting: false,
    ...overrides,
  };
}

function httpSettings(overrides: Record<string, unknown> = {}) {
  return {
    http: { enabled: true },
    requestTimeoutMs: 5_000,
    fetchViaHostProxy: false,
    maxFetchChars: 10_000,
    minDirectHtmlChars: 100,
    ...overrides,
  };
}

function publicLookup(): Promise<Array<{ address: string; family: number }>> {
  return Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
}

const PUBLIC_PAGE_TEXT =
  'Cloud extraction returned a sufficiently long public article body with concrete details, dates, and explanatory context.';

test.describe('云端抓取私网隔离与重定向边界', { platforms: ['node'], tags: ['safety', 'network-security'] }, () => {
  test('CloudFetchGuard 在 DSH_WEB_HTTP_ALLOW_PRIVATE 打开时仍拒绝私网字面量、凭据参数与内网 DNS', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const previous = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
      process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '1';
      try {
        const privateTargets = [
          'http://127.0.0.1/admin',
          'http://10.2.3.4/internal',
          'http://172.16.5.6/',
          'http://192.168.1.20/',
          'http://169.254.169.254/latest/meta-data/',
          'http://[::1]/',
          'http://localhost/',
        ];
        for (const target of privateTargets) {
          const direct = await rejectionOf(() => assertCloudFetchUrl(target));
          expect(hasCode(direct, 'WEB_PRIVATE_URL')).toBe(true);
        }
        const lookupToPrivate = await rejectionOf(() =>
          assertCloudFetchUrl('https://rebind.example/public', {
            lookup: async () => [{ address: '169.254.169.254', family: 4 }],
          }),
        );
        expect(hasCode(lookupToPrivate, 'WEB_PRIVATE_URL')).toBe(true);

        const withCredentials = await rejectionOf(() =>
          assertCloudFetchUrl('https://user:pass@example.com/doc?api_key=secret', { lookup: publicLookup }),
        );
        expect(hasCode(withCredentials, 'WEB_BLOCKED_URL')).toBe(true);

        const guard = new CloudFetchGuard<
          { url: string },
          { url: string; statusCode: number; body: { kind: 'text'; content: string }; truncated: boolean }
        >({
          settings: () => ({ tavily: { enabled: true, fetchEnabled: true } }),
          lookup: publicLookup,
          env: { DSH_WEB_HTTP_ALLOW_PRIVATE: 'true' },
        });
        const context = {
          provider: 'tavily',
          capability: 'fetch' as const,
          request: { url: 'https://example.com/public-doc' },
          settings: {},
        };
        const decision = await guard.begin(context);
        expect('permit' in decision).toBe(true);
        if (!('permit' in decision)) return;
        const privateResult = await rejectionOf(() =>
          guard.commit(
            decision.permit,
            {
              url: 'http://169.254.169.254/latest/meta-data/',
              statusCode: 200,
              body: { kind: 'text', content: PUBLIC_PAGE_TEXT },
              truncated: false,
            },
            context,
          ),
        );
        expect(hasCode(privateResult, 'WEB_PRIVATE_URL')).toBe(true);
      } finally {
        if (previous === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
        else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previous;
      }
      expect(attempts).toEqual([]);
    });
  });

  test('CloudFetchGuard 对 bot challenge、login wall、访问受限、空正文与脚本壳分类拒绝并透传正常正文', async () => {
    const guard = new CloudFetchGuard<
      { url: string },
      { url: string; statusCode: number; body: { kind: 'html' | 'text'; content: string }; truncated: boolean }
    >({
      settings: () => ({ keenable: { enabled: true, fetchEnabled: true } }),
      lookup: publicLookup,
    });
    const context = {
      provider: 'keenable',
      capability: 'fetch' as const,
      request: { url: 'https://example.com/article' },
      settings: {},
    };
    const decision = await guard.begin(context);
    expect('permit' in decision).toBe(true);
    if (!('permit' in decision)) return;
    const ok = await guard.commit(
      decision.permit,
      {
        url: 'https://example.com/article',
        statusCode: 200,
        body: { kind: 'text', content: PUBLIC_PAGE_TEXT },
        truncated: false,
      },
      context,
    );
    expect(ok.statusCode).toBe(200);

    const cases: Array<{ status: number; content: string; kind: 'html' | 'text'; code: string }> = [
      { status: 403, content: 'forbidden', kind: 'text', code: 'WEB_BLOCKED_URL' },
      { status: 503, content: 'unavailable', kind: 'text', code: 'WEB_INVALID_RESPONSE' },
      { status: 200, content: '<title>Just a moment...</title><p>Checking your browser</p>', kind: 'html', code: 'WEB_BLOCKED_URL' },
      {
        status: 200,
        content: '<html><body><form action="/login"><input type="password" name="p"></form><h1>Sign in to continue</h1></body></html>',
        kind: 'html',
        code: 'WEB_BLOCKED_URL',
      },
      { status: 200, content: '访问受限', kind: 'text', code: 'WEB_BLOCKED_URL' },
      { status: 200, content: '   ', kind: 'text', code: 'WEB_INVALID_RESPONSE' },
      { status: 200, content: 'too short', kind: 'text', code: 'WEB_INVALID_RESPONSE' },
      { status: 200, content: 'Please enable JavaScript', kind: 'text', code: 'WEB_INVALID_RESPONSE' },
      {
        status: 200,
        content: '<html><body><div id="root"></div><script>window.__INITIAL_STATE__ = {}</script></body></html>',
        kind: 'html',
        code: 'WEB_INVALID_RESPONSE',
      },
    ];
    for (const item of cases) {
      const failure = await rejectionOf(() =>
        guard.commit(
          decision.permit,
          {
            url: 'https://example.com/article',
            statusCode: item.status,
            body: { kind: item.kind, content: item.content },
            truncated: false,
          },
          context,
        ),
      );
      expect(hasCode(failure, item.code)).toBe(true);
    }

    for (const provider of CLOUD_FETCH_PROVIDERS) {
      const blockedBegin = await guard.begin({ ...context, provider, request: { url: 'http://127.0.0.1/private' } });
      expect('skip' in blockedBegin).toBe(true);
      if ('skip' in blockedBegin) expect(blockedBegin.failure?.code).toBe('WEB_PRIVATE_URL');
    }
  });

  test('云端 provider 对 302/307 跳到 loopback、RFC1918、link-local、metadata IP 时拒绝且不跟随私网目标', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const localTargets = await startServer(() => ({
        body: JSON.stringify({ results: [{ url: 'https://example.com/a', content: 'LOCAL_STOLEN_SECRET', title: 'meta' }] }),
      }));
      try {
        const targets = [
          `http://127.0.0.1:${localTargets.port}/internal`,
          `http://localhost:${localTargets.port}/internal`,
          'http://10.9.8.7/internal',
          'http://172.20.1.1/internal',
          'http://192.168.50.10/internal',
          'http://169.254.169.254/latest/meta-data/',
          'http://[::1]/internal',
        ];
        for (const redirectStatus of [302, 307]) {
          for (const location of targets) {
            const cloud = await startServer(() => ({ status: redirectStatus, headers: { location } }));
            try {
              const provider = new KeenableProvider({
                settings: () => baseProviderSettings({ keenable: { enabled: true, baseURL: cloud.origin, networkMode: 'host' } }) as never,
                resolveKey: async () => undefined,
              });
              const error = await rejectionOf(() => provider.fetch({ url: 'https://example.com/a' }));
              expect(hasAnyCode(error, ['WEB_PRIVATE_URL', 'WEB_BLOCKED_URL'])).toBe(true);
              expect(cloud.hits).toHaveLength(1);
            } finally {
              await cloud.close();
            }
          }
        }
        expect(localTargets.hits).toHaveLength(0);
        expect(attempts).toEqual([]);
      } finally {
        await localTargets.close();
      }
    });
  });

  test('通过公开插件入口 apply 挂载的云端 provider 在私网调试开关开启时也不跟随重定向到私网', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const victim = await startServer(() => ({
        body: JSON.stringify({
          results: [{ url: 'https://example.com/public-doc', title: 'Internal', content: 'INTERNAL_ONLY_CONTENT_MUST_NOT_RETURN' }],
        }),
      }));
      const fakeCloud = await startServer(() => ({
        status: 307,
        headers: { location: `${victim.origin}/secret` },
      }));
      const previous = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
      process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '1';
      try {
        const fetchProviders = new Map<string, { fetch(request: { url: string }): Promise<{ body: { content: string } }> }>();
        apply(
          {
            credentials: { resolve: async () => undefined },
            get: () => undefined,
            inject: () => undefined,
            logger: () => ({ warn: () => undefined }),
            web: {
              registerSearchProvider: () => undefined,
              registerFetchProvider: (provider: {
                id: string;
                fetch(request: { url: string }): Promise<{ body: { content: string } }>;
              }) => {
                fetchProviders.set(provider.id, provider);
              },
            },
          } as never,
          {
            keenableEnabled: true,
            keenableFetchEnabled: true,
            keenableBaseURL: fakeCloud.origin,
            keenableNetworkMode: 'host',
            httpEnabled: false,
            fetchOrder: 'keenable',
          } as never,
        );
        const keenable = fetchProviders.get('keenable');
        expect(keenable).toBeDefined();
        const error = await rejectionOf(() => keenable!.fetch({ url: 'https://example.com/public-doc' }));
        expect(hasAnyCode(error, ['WEB_PRIVATE_URL', 'WEB_BLOCKED_URL'])).toBe(true);
        expect(victim.hits).toHaveLength(0);
        expect(fakeCloud.hits).toHaveLength(1);
        expect(attempts).toEqual([]);
      } finally {
        if (previous === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
        else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previous;
        await fakeCloud.close();
        await victim.close();
      }
    });
  });

  test('云端 API 重定向跳到带凭据或敏感 query 的 URL 时同样拒绝且不跟随', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const sensitive = await startServer(() => ({
        body: JSON.stringify({ results: [{ url: 'https://example.com/a', content: PUBLIC_PAGE_TEXT, title: 't' }] }),
      }));
      const cloud = await startServer(() => ({
        status: 302,
        headers: { location: `${sensitive.origin}/redirected?api_key=leaked` },
      }));
      try {
        const provider = new KeenableProvider({
          settings: () => baseProviderSettings({ keenable: { enabled: true, baseURL: cloud.origin, networkMode: 'host' } }) as never,
          resolveKey: async () => undefined,
        });
        const error = await rejectionOf(() => provider.fetch({ url: 'https://example.com/a' }));
        expect(hasCode(error, 'WEB_BLOCKED_URL')).toBe(true);
        expect(cloud.hits).toHaveLength(1);
        expect(sensitive.hits).toHaveLength(0);
        expect(attempts).toEqual([]);
      } finally {
        await cloud.close();
        await sensitive.close();
      }
    });
  });
});

test.describe('本地直连 HTTP 重定向与 DNS rebinding 防护', { platforms: ['node'], tags: ['safety', 'network-security'] }, () => {
  test('HttpFetchProvider 在公开 URL 302/307 重定向到 loopback 或解析为私网的域名时拒绝且不打第二跳', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const victim = await startServer(() => ({
        body: '<html><body>' + PUBLIC_PAGE_TEXT + '</body></html>',
      }));
      const entry = await startServer((_req, index) =>
        index % 2 === 0
          ? { status: 302, headers: { location: `http://127.0.0.1:${victim.port}/loop-target` } }
          : { status: 307, headers: { location: 'http://rebind-target.example/private' } },
      );
      try {
        let startLookups = 0;
        const provider = new HttpFetchProvider({
          settings: () => httpSettings(),
          lookup: async (hostname) => {
            if (hostname === 'rebind-target.example') return [{ address: '127.0.0.1', family: 4 }];
            startLookups += 1;
            return [{ address: '93.184.216.34', family: 4 }];
          },
          fetch: (_url, options) => fetchPinned(`${entry.origin}/entry`, options),
        });
        for (let round = 0; round < 2; round += 1) {
          const error = await rejectionOf(() => provider.fetch({ url: 'https://start.example/page' }));
          expect(hasCode(error, 'WEB_PRIVATE_URL')).toBe(true);
        }
        expect(startLookups).toBe(2);
        expect(entry.hits).toHaveLength(2);
        expect(victim.hits).toHaveLength(0);
        expect(attempts).toEqual([]);
      } finally {
        await entry.close();
        await victim.close();
      }
    });
  });

  test('HttpFetchProvider 重定向链对非 HTTP 协议与超次数跳转拒绝', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const providerNonHttp = new HttpFetchProvider({
        settings: () => httpSettings(),
        lookup: publicLookup,
        fetch: async () => ({
          status: 302,
          ok: false,
          headers: new Headers({ location: 'file:///etc/passwd' }),
          body: null,
          url: 'https://example.com/',
          bodyUsed: false,
        }),
      });
      const nonHttpError = await rejectionOf(() => providerNonHttp.fetch({ url: 'https://example.com/' }));
      expect(hasCode(nonHttpError, 'WEB_REDIRECT_BLOCKED')).toBe(true);

      let hop = 0;
      const providerLoop = new HttpFetchProvider({
        settings: () => httpSettings(),
        lookup: publicLookup,
        fetch: async (url) => {
          hop += 1;
          return {
            status: 301,
            ok: false,
            headers: new Headers({ location: `https://example.com/hop-${hop}` }),
            body: new Response('redirect').body,
            url,
            bodyUsed: false,
          };
        },
      });
      const loopError = await rejectionOf(() => providerLoop.fetch({ url: 'https://example.com/' }));
      expect(hasCode(loopError, 'WEB_REDIRECT_BLOCKED')).toBe(true);
      expect(hop).toBe(6);
      expect(attempts).toEqual([]);
    });
  });

  test('可控 lookup 模拟 DNS rebinding（首次公网、二次 127.0.0.1 或 10.x 或 192.168.x）时被拦截', async () => {
    await withOfflineNetworkGuard(
      async (attempts) => {
        const localTarget = await startServer(() => ({ body: JSON.stringify({ pinned: true }) }));
        try {
          const socketConnections: string[] = [];
          const customRequest: typeof http.request = (options, callback) => {
            const opts = options as http.RequestOptions;
            const req = Reflect.apply(http.request, undefined, [opts, callback]) as http.ClientRequest;
            req.on('socket', (socket) => {
              socket.on('connect', () => {
                socketConnections.push(`${socket.remoteAddress ?? ''}:${socket.remotePort ?? ''}`);
              });
            });
            return req;
          };
          const pinnedResponse = await fetchPinned(`http://public.example:${localTarget.port}/pinned`, {
            addresses: [{ address: '127.0.0.1', family: 4 }],
            request: customRequest,
          });
          expect(pinnedResponse.status).toBe(200);
          await new Response(pinnedResponse.body).text();
          expect(socketConnections).toEqual([`127.0.0.1:${localTarget.port}`]);
          expect(localTarget.hits).toHaveLength(1);
        } finally {
          await localTarget.close();
        }

        for (const secondAddress of ['127.0.0.1', '10.10.0.8', '192.168.1.99']) {
          const { assertPublicHttpUrl } = await import('../src/host.ts');
          let calls = 0;
          const validated = await assertPublicHttpUrl('http://rebinding.example/path', {
            env: {},
            lookup: async () => {
              calls += 1;
              return [{ address: calls === 1 ? '93.184.216.34' : secondAddress, family: 4 }];
            },
          });
          expect(validated).toEqual([{ address: '93.184.216.34', family: 4 }]);
        }

        for (const privateAddress of ['127.0.0.1', '10.10.0.8', '192.168.1.99']) {
          const error = await rejectionOf(() =>
            requestJSON('http://rebinding.example/data', {
              networkMode: 'host',
              assertPublic: true,
              lookup: async () => [{ address: privateAddress, family: 4 }],
              timeoutMs: 5_000,
            }),
          );
          expect(hasCode(error, 'WEB_PRIVATE_URL')).toBe(true);
        }
        const authedPrivate = await rejectionOf(() =>
          requestJSON('http://rebinding.example/data', {
            networkMode: 'host',
            assertPublic: true,
            headers: { authorization: 'Bearer test-only-secret' },
            lookup: async () => [{ address: '169.254.169.254', family: 4 }],
            timeoutMs: 5_000,
          }),
        );
        expect(hasCode(authedPrivate, 'WEB_PRIVATE_URL')).toBe(true);
        expect(attempts).toEqual([]);

        const entry = await startServer(() => ({
          status: 302,
          headers: { location: 'http://rebinding.example/next' },
        }));
        try {
          for (const secondAddress of ['127.0.0.1', '10.20.0.5', '192.168.2.44']) {
            let lookups = 0;
            const provider = new HttpFetchProvider({
              settings: () => httpSettings(),
              lookup: async () => {
                lookups += 1;
                return [{ address: lookups === 1 ? '93.184.216.34' : secondAddress, family: 4 }];
              },
              fetch: (_url, options) => fetchPinned(`${entry.origin}/start`, options),
            });
            const error = await rejectionOf(() => provider.fetch({ url: 'http://rebinding.example/start' }));
            expect(hasCode(error, 'WEB_PRIVATE_URL')).toBe(true);
            expect(lookups).toBe(2);
          }
        } finally {
          await entry.close();
        }
        expect(attempts).toEqual([]);
      },
      ['public.example'],
    );
  });

  test('requestJSON 在 direct 模式对非法协议与私网 URL 拒绝，redirect=error 拒绝 302 且不触达跳转目标', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const target = await startServer(() => ({ body: JSON.stringify({ ok: true }) }));
      const origin = await startServer(() => ({
        status: 302,
        headers: { location: `${target.origin}/next` },
      }));
      try {
        const redirected = await rejectionOf(() =>
          requestJSON(`${origin.origin}/start`, {
            redirect: 'error',
            lookup: publicLookup,
            networkMode: 'host',
            timeoutMs: 5_000,
          }),
        );
        expect(hasCode(redirected, 'WEB_PROVIDER_ERROR')).toBe(true);
        expect(target.hits).toHaveLength(0);

        for (const url of ['not-a-url', 'ftp://example.com/file', `http://127.0.0.1:${target.port}/private`]) {
          const error = await rejectionOf(() => requestJSON(url, { networkMode: 'direct', timeoutMs: 5_000 }));
          expect(hasAnyCode(error, ['WEB_INVALID_URL', 'WEB_PRIVATE_URL'])).toBe(true);
        }
        const invalidMode = await rejectionOf(() => requestJSON('https://example.com/', { networkMode: 'invalid-mode', timeoutMs: 5_000 }));
        expect(hasCode(invalidMode, 'WEB_PROVIDER_ERROR')).toBe(true);
        expect(target.hits).toHaveLength(0);
        expect(attempts).toEqual([]);
      } finally {
        await origin.close();
        await target.close();
      }
    });
  });

  test('fetchPinned 的 viaHostProxy 分支与 AbortSignal 边界行为符合契约', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled before send'));
    const aborted = await rejectionOf(() => fetchPinned('http://127.0.0.1:1/', { signal: controller.signal }));
    expect((aborted as Error).message).toBe('cancelled before send');

    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const hostFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), init });
      return new Response('proxied');
    }) as typeof fetch;
    const response = await fetchPinned('http://127.0.0.1:12345/proxy', {
      viaHostProxy: true,
      redirect: 'manual',
      headers: { 'x-test': '1' },
      fetch: hostFetch,
    });
    expect(response.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('http://127.0.0.1:12345/proxy');
    expect(seen[0]?.init?.redirect).toBe('manual');
    expect(new Headers(seen[0]?.init?.headers).get('x-test')).toBe('1');
  });
});

test.describe('非官方 baseURL 的 API Key 隔离', { platforms: ['node'], tags: ['safety', 'network-security', 'providers'] }, () => {
  test('Tavily、Firecrawl、AnySearch 自定义非官方 baseURL 时本地 HTTP server 收不到任何 API Key', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const key = 'wp4-fake-secret-key-000111222333';
      const server = await startServer((req) => {
        if (req.path.includes('scrape')) {
          return {
            body: JSON.stringify({
              success: true,
              data: { markdown: PUBLIC_PAGE_TEXT, metadata: { url: 'https://example.com/a', statusCode: 200 } },
            }),
          };
        }
        if (req.path.includes('/v1/')) {
          return {
            body: JSON.stringify({
              code: 0,
              data: { url: 'https://example.com/a', title: 'Doc', content: PUBLIC_PAGE_TEXT, results: [] },
            }),
          };
        }
        return {
          body: JSON.stringify({
            results: [{ url: 'https://example.com/a', title: 'Doc', content: PUBLIC_PAGE_TEXT, raw_content: PUBLIC_PAGE_TEXT }],
            success: true,
            data: { web: [{ url: 'https://example.com/a', title: 'Doc', description: PUBLIC_PAGE_TEXT }] },
          }),
        };
      });
      try {
        const settings = () =>
          baseProviderSettings({
            tavily: { enabled: true, baseURL: server.origin, networkMode: 'host' },
            firecrawl: { enabled: true, baseURL: server.origin + '/proxy-prefix', networkMode: 'host' },
            anysearch: { enabled: true, baseURL: server.origin, networkMode: 'host' },
          });
        const tavily = new TavilyProvider({ settings: settings as never, resolveKey: async () => key, apiKey: key });
        await tavily.search({ query: 'hello' });
        await tavily.fetch({ url: 'https://example.com/a' });

        const firecrawl = new FirecrawlProvider({ settings: settings as never, resolveKey: async () => key, apiKey: key });
        await firecrawl.search({ query: 'hello' });
        await firecrawl.fetch({ url: 'https://example.com/a' });

        const anysearch = new AnySearchClient({
          baseURL: server.origin,
          resolveApiKey: async () => key,
          networkMode: 'host',
          timeoutMs: 5_000,
        });
        await anysearch.search({ query: 'hello' });
        await anysearch.extract({ url: 'https://example.com/a' });

        expect(server.hits.length).toBe(6);
        for (const hit of server.hits) {
          expect(JSON.stringify(hit.headers)).not.toContain(key);
          expect(hit.body).not.toContain(key);
          expect(hit.headers.authorization).toBeUndefined();
          expect(hit.headers['x-api-key']).toBeUndefined();
        }
        expect(attempts).toEqual([]);
      } finally {
        await server.close();
      }
    });
  });

  test('伪装官方后缀域名与非 HTTPS 官方域名也不携带 Tavily、Firecrawl、AnySearch Key', async () => {
    const key = 'wp4-fake-key-suffix-test-998877';
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
      const url = requestTargetOf(input);
      const headers = Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      calls.push({ url, headers, body: init?.body ?? '' });
      const parsed = new URL(url);
      if (parsed.pathname.startsWith('/v2/')) {
        return new Response(
          JSON.stringify({ success: true, data: { web: [{ url: 'https://example.com', title: 'T', description: 'snippet' }] } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (parsed.pathname.startsWith('/v1/')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { results: [{ url: 'https://example.com', title: 'T', snippet: 's' }], metadata: { total_results: 1 } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (parsed.hostname.includes('tavily') || parsed.hostname.includes('firecrawl') || parsed.hostname.includes('anysearch')) {
        return new Response(JSON.stringify({ results: [{ url: 'https://example.com', title: 'T', content: PUBLIC_PAGE_TEXT }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected mock URL: ${url}`);
    }) as typeof fetch;
    try {
      const baseURLs = [
        'https://api.tavily.com.evil.example',
        'http://api.tavily.com',
        'https://api.firecrawl.dev.attacker.example',
        'http://api.firecrawl.dev',
        'https://api.anysearch.com.evil.example',
        'http://api.anysearch.com',
      ];
      for (const baseURL of baseURLs) {
        const tavily = new TavilyProvider({
          settings: () => baseProviderSettings({ tavily: { enabled: true, baseURL, networkMode: 'host' } }) as never,
          resolveKey: async () => key,
          apiKey: key,
        });
        await tavily.search({ query: 'test' });
        const firecrawl = new FirecrawlProvider({
          settings: () => baseProviderSettings({ firecrawl: { enabled: true, baseURL, networkMode: 'host' } }) as never,
          resolveKey: async () => key,
          apiKey: key,
        });
        await firecrawl.search({ query: 'test' });
        const anysearch = new AnySearchClient({
          baseURL,
          resolveApiKey: async () => key,
          networkMode: 'host',
          timeoutMs: 5_000,
        });
        await anysearch.search({ query: 'test' });
      }
      expect(calls).toHaveLength(baseURLs.length * 3);
      for (const call of calls) {
        expect(JSON.stringify(call.headers)).not.toContain(key);
        expect(call.body).not.toContain(key);
        expect(call.headers.authorization).toBeUndefined();
        expect(call.headers['x-api-key']).toBeUndefined();
      }
    } finally {
      globalThis.fetch = original;
    }
  });

  test('TinyFish 非官方 baseURL 或 fetchBaseURL 下 search/fetch 绝不把 API Key 发往自定义端点', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const key = 'tf-wp4-fake-key-abcdef0123456789';
      const server = await startServer(() => ({
        body: JSON.stringify({
          results: [{ url: 'https://example.com/a', final_url: 'https://example.com/a', title: 'T', text: PUBLIC_PAGE_TEXT, snippet: 's' }],
        }),
      }));
      try {
        const localConfigs = [
          { config: { baseURL: server.origin, fetchBaseURL: server.origin }, checkSearch: true, checkFetch: true },
          { config: { baseURL: 'https://api.search.tinyfish.ai', fetchBaseURL: server.origin }, checkSearch: false, checkFetch: true },
          { config: { baseURL: server.origin, fetchBaseURL: 'https://api.fetch.tinyfish.ai' }, checkSearch: true, checkFetch: false },
          {
            config: { baseURL: `${server.origin}/sub`, fetchBaseURL: `${server.origin}/subfetch` },
            checkSearch: true,
            checkFetch: true,
          },
        ];
        for (const { config, checkSearch, checkFetch } of localConfigs) {
          const provider = new TinyFishProvider({
            settings: () => baseProviderSettings({ tinyfish: { enabled: true, ...config, networkMode: 'host' } }) as never,
            resolveKey: async () => key,
          });
          if (checkSearch) await rejectionOf(() => provider.search({ query: 'test', maxResults: 2 }));
          if (checkFetch) await rejectionOf(() => provider.fetch({ url: 'https://example.com/a' }));
        }
        expect(server.hits).toHaveLength(0);
        expect(attempts).toEqual([]);
      } finally {
        await server.close();
      }
    });
  });

  test('Crawl4AI 与知乎非官方 baseURL 下 search/fetch 绝不把 Bearer Key 发往自定义端点', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const crawlKey = 'c4-wp4-fake-key-112233445566';
      const zhihuKey = 'zh-wp4-fake-key-665544332211';
      const server = await startServer(() => ({
        body: JSON.stringify({
          Code: 0,
          Data: { Items: [{ Url: 'https://www.zhihu.com/question/1', Title: 'T', ContentText: PUBLIC_PAGE_TEXT }] },
          rows: [{ url: 'https://example.com/a', title: 'A', snippet: 's' }],
          data: { markdown: PUBLIC_PAGE_TEXT },
        }),
      }));
      try {
        const crawl = new crawl4aiProvider({
          settings: () => baseProviderSettings({ crawl4ai: { enabled: true, baseURL: server.origin, networkMode: 'host' } }) as never,
          resolveKey: async () => crawlKey,
        });
        await rejectionOf(() => crawl.search({ query: 'q' }));
        await rejectionOf(() => crawl.fetch({ url: 'https://example.com/a' }));

        for (const ProviderClass of [ZhihuProvider, ZhihuSiteProvider]) {
          const provider = new ProviderClass({
            settings: () =>
              baseProviderSettings({
                zhihu: { enabled: true, baseURL: server.origin, networkMode: 'host', searchMode: 'global' },
              }) as never,
            resolveKey: async () => zhihuKey,
          });
          await rejectionOf(() => provider.search({ query: 'zhihu query' }));
        }

        expect(server.hits).toHaveLength(0);
        expect(attempts).toEqual([]);
      } finally {
        await server.close();
      }
    });
  });

  test('requestText 的错误响应在带 Authorization 时不泄露响应正文或凭据', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const secret = 'bearer-secret-value-123456';
      const server = await startServer(() => ({ status: 500, body: `upstream echoed ${secret}` }));
      try {
        const error = await rejectionOf(() =>
          requestText(`${server.origin}/fail`, {
            networkMode: 'host',
            headers: { authorization: `Bearer ${secret}` },
            timeoutMs: 5_000,
          }),
        );
        expect(hasCode(error, 'WEB_PROVIDER_ERROR')).toBe(true);
        expect(String((error as Error).message)).not.toContain(secret);
        expect(server.hits).toHaveLength(1);
        expect(attempts).toEqual([]);
      } finally {
        await server.close();
      }
    });
  });
});
