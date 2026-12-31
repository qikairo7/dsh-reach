import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { Context } from '@deepseek-ai/cordis';
import { WebRuntime } from '@deepseek-ai/dsh-web';
import { applyWebFetchTool } from '@deepseek-ai/dsh-tool-web';
import { test } from 'e2e';
import { apply, Config, inject, name } from '../src/index.ts';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const postUrl = 'https://x.com/jack/status/20';

async function runPluginFetch(pluginConfig: Record<string, unknown>, url: string): Promise<string> {
  const tools: Array<{ name: string; execute(input: Record<string, unknown>, ctx: unknown): Promise<unknown> }> = [];
  const ctx = new Context();
  try {
    await ctx.plugin(
      {
        name: 'proxy-boundary-harness',
        apply(c: { provide(key: string, value: unknown): void }) {
          c.provide('tools', {
            include: (registry: { getAll(): typeof tools }) => {
              for (const item of registry.getAll()) tools.push(item);
            },
            get: () => undefined,
          });
          c.provide('systemPrompt', { getSectionOrder: () => 100, section: () => {} });
          c.provide('credentials', { resolve: async (ref: string) => process.env[ref] });
          c.provide('agents', { list: () => [], on: () => () => {} });
          c.provide('webServer', { register: () => () => {} });
        },
      } as never,
      {} as never,
    );
    await ctx.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
    await ctx.plugin({ name, Config, inject, apply } as never, pluginConfig as never);
    applyWebFetchTool(ctx as never, 30_000, 40_000);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const fetchTool = tools.find((tool) => tool.name === 'web_fetch');
    assert.ok(fetchTool, 'web_fetch tool must be registered');
    const result = await fetchTool.execute(
      { url },
      {
        agent: { session: { requestContext: () => ({ provider: 'proxy-check' }) } },
        signal: new AbortController().signal,
        toolCallId: 'proxy-check',
      },
    );
    return typeof result === 'string' ? result : JSON.stringify(result);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await ctx.fiber.dispose();
  }
}

const postBodyResult = {
  __typename: 'Tweet',
  rest_id: '20',
  core: { user_results: { result: { __typename: 'User', core: { name: 'jack', screen_name: 'jack' } } } },
  details: { created_at_ms: 1192988529000 },
  legacy: { full_text: 'just setting up my twttr from multi-packet stream' },
};

const multiPacketHtml =
  '<html><body><script type="application/json" data-graphql-request-stream>' +
  JSON.stringify([
    { kind: 0, requestId: 1, key: 'meta', result: { kind: 0, value: { data: { viewer: {} } } } },
    {
      kind: 0,
      requestId: 2,
      key: 'tweet',
      result: { kind: 0, value: { data: { tweet_result_by_rest_id: { rest_id: '20', result: postBodyResult } } } },
    },
  ]) +
  '</script></body></html>';

const streamedSearchHtml =
  '<html><body><script data-graphql-request-stream>' +
  JSON.stringify([
    {
      kind: 0,
      requestId: 3,
      result: {
        kind: 0,
        value: {
          data: {
            search_by_raw_query: {
              search_timeline: {
                timeline: {
                  instructions: [
                    {
                      type: 'TimelineAddEntries',
                      entries: [
                        {
                          content: {
                            __typename: 'TimelineTimelineItem',
                            itemContent: {
                              __typename: 'TimelineTweet',
                              tweet_results: {
                                rest_id: '2138651463387959776',
                                result: {
                                  __typename: 'Tweet',
                                  rest_id: '2138651463387959776',
                                  core: { user_results: { result: { core: { screen_name: 'nodejs' } } } },
                                  details: { created_at_ms: 1798730000000 },
                                  legacy: { full_text: 'Real streamed nodejs release body from X' },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
      },
    },
  ]) +
  '</script></body></html>';

test.describe('X Cookie 回退与代理隧道边界', { platforms: ['node'], tags: ['smoke', 'x-site'] }, () => {
  test('未设 DSH_REACH_X_COOKIE 时回退读取 X_COOKIE，并解析多 packet 流数据与无引号 stream 搜索数据', async () => {
    process.env.X_COOKIE = 'auth_token=fallback-auth; ct0=fallback-csrf';
    delete process.env.DSH_REACH_X_COOKIE;
    try {
      await withPublicToolRuntime(
        {
          pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: false, httpEnabled: false },
          fixtures: [
            { url: postUrl, body: multiPacketHtml },
            { urlPrefix: 'https://x.com/search?', body: streamedSearchHtml },
          ],
        },
        async ({ execute }) => {
          const post = await execute('web_fetch', { url: postUrl });
          assert.match(post, /just setting up my twttr from multi-packet stream/u, post);
          assert.doesNotMatch(post, /fallback-auth/u);

          const search = await execute('web_search', { queries: ['site:x.com nodejs release'] });
          assert.match(search, /Real streamed nodejs release body from X|x\.com\/nodejs\/status\/2138651463387959776/u, search);
        },
      );
    } finally {
      delete process.env.X_COOKIE;
    }
  });

  test('非法代理地址拒绝连接且不发直连请求，合法代理地址只向代理发起 CONNECT 隧道', async () => {
    process.env.DSH_REACH_X_COOKIE = 'auth_token=secret-token; ct0=csrf';
    const connectTargets: string[] = [];
    const proxyServer = http.createServer();
    proxyServer.on('connect', (req, socket) => {
      connectTargets.push(req.url ?? '');
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.end();
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyPort = (proxyServer.address() as { port: number }).port;
    const originalLookup = dns.promises.lookup;
    dns.promises.lookup = (async (hostname: string, options?: unknown) => {
      if (hostname === 'x.com' || hostname === 'api.fxtwitter.com') {
        return typeof options === 'object' && options !== null && (options as { all?: boolean }).all
          ? [{ address: '203.0.113.10', family: 4 }]
          : { address: '203.0.113.10', family: 4 };
      }
      return originalLookup(hostname, options as never);
    }) as typeof dns.promises.lookup;
    syncBuiltinESMExports();
    try {
      const badProxy = await runPluginFetch(
        {
          xSessionEnabled: false,
          fxEmbedEnabled: true,
          httpEnabled: false,
          fastMaxFallbacks: 0,
          anysearchEnabled: false,
          keenableEnabled: false,
          tavilyEnabled: false,
          firecrawlEnabled: false,
          crawl4aiEnabled: false,
          xProxyUrl: 'http://user:password@127.0.0.1:7890',
        },
        postUrl,
      ).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
      assert.match(badProxy, /without credentials/u, badProxy);
      assert.doesNotMatch(badProxy, /Fetched https/u, badProxy);
      assert.equal(connectTargets.length, 0);

      const goodProxy = await runPluginFetch(
        {
          xSessionEnabled: false,
          fxEmbedEnabled: true,
          httpEnabled: false,
          fastMaxFallbacks: 0,
          anysearchEnabled: false,
          keenableEnabled: false,
          tavilyEnabled: false,
          firecrawlEnabled: false,
          crawl4aiEnabled: false,
          xProxyUrl: `http://127.0.0.1:${proxyPort}`,
        },
        postUrl,
      );
      assert.doesNotMatch(goodProxy, /Fetched https/u, goodProxy);
      assert.ok(
        connectTargets.includes('api.fxtwitter.com:443'),
        `expected proxy CONNECT to api.fxtwitter.com:443, got ${JSON.stringify(connectTargets)}`,
      );
    } finally {
      await new Promise<void>((resolve) => {
        proxyServer.close(() => resolve());
        proxyServer.closeAllConnections();
      });
      delete process.env.DSH_REACH_X_COOKIE;
      dns.promises.lookup = originalLookup;
      syncBuiltinESMExports();
    }
  });

  test('配置代理时登录态请求经自定义隧道传输透传目标路径与 Cookie', { timeout: 15_000 }, async () => {
    process.env.X_COOKIE = 'auth_token=tunnel-secret-token; ct0=tunnel-csrf-token';
    delete process.env.DSH_REACH_X_COOKIE;
    const captured: Array<{ hostname?: string; path?: string; cookie?: string; servername?: string }> = [];
    const localServer = http.createServer((_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(multiPacketHtml);
    });
    await new Promise<void>((resolve) => localServer.listen(0, '127.0.0.1', resolve));
    const localPort = (localServer.address() as { port: number }).port;

    const originalHttpRequest = http.request;
    const originalHttpsRequest = https.request;
    http.request = ((options: http.RequestOptions, callback?: (res: http.IncomingMessage) => void) => {
      if (options.method === 'CONNECT') {
        const socket = new PassThrough();
        const req = new EventEmitter() as unknown as http.ClientRequest & { end: () => void; setTimeout: () => void };
        req.end = () => {
          queueMicrotask(() => {
            req.emit('connect', { statusCode: 200 }, socket);
          });
          return req;
        };
        return req;
      }
      return (originalHttpRequest as (...a: unknown[]) => http.ClientRequest)(options, callback);
    }) as typeof http.request;
    https.request = ((options: http.RequestOptions, callback?: (res: http.IncomingMessage) => void) => {
      captured.push({
        ...(options.hostname === undefined ? {} : { hostname: String(options.hostname) }),
        ...(options.path === undefined ? {} : { path: String(options.path) }),
        ...(options.headers && Reflect.get(options.headers, 'cookie') !== undefined
          ? { cookie: String(Reflect.get(options.headers, 'cookie')) }
          : {}),
        ...(Reflect.get(options, 'servername') === undefined ? {} : { servername: String(Reflect.get(options, 'servername')) }),
      });
      return originalHttpRequest(
        { host: '127.0.0.1', port: localPort, method: options.method, path: options.path, headers: options.headers },
        callback,
      );
    }) as typeof https.request;
    const originalLookup = dns.promises.lookup;
    dns.promises.lookup = (async (hostname: string, options?: unknown) => {
      if (hostname === 'x.com') {
        return typeof options === 'object' && options !== null && (options as { all?: boolean }).all
          ? [{ address: '203.0.113.10', family: 4 }]
          : { address: '203.0.113.10', family: 4 };
      }
      return originalLookup(hostname, options as never);
    }) as typeof dns.promises.lookup;
    syncBuiltinESMExports();

    try {
      const result = await runPluginFetch(
        {
          xSessionEnabled: true,
          fxEmbedEnabled: false,
          httpEnabled: false,
          fastMaxFallbacks: 0,
          anysearchEnabled: false,
          keenableEnabled: false,
          tavilyEnabled: false,
          firecrawlEnabled: false,
          crawl4aiEnabled: false,
          xProxyUrl: 'http://127.0.0.1:7890',
        },
        postUrl,
      );
      assert.match(result, /just setting up my twttr from multi-packet stream/u, result);
      assert.doesNotMatch(result, /tunnel-secret-token/u);
      assert.equal(captured.length, 1);
      assert.equal(captured[0]?.hostname, 'x.com');
      assert.equal(captured[0]?.path, '/jack/status/20');
      assert.match(captured[0]?.cookie ?? '', /auth_token=tunnel-secret-token/u);
    } finally {
      http.request = originalHttpRequest;
      https.request = originalHttpsRequest;
      dns.promises.lookup = originalLookup;
      syncBuiltinESMExports();
      await new Promise<void>((resolve) => {
        localServer.close(() => resolve());
        localServer.closeAllConnections();
      });
      delete process.env.X_COOKIE;
    }
  });

  test('代理接受连接但滴流挂起时不超出请求超时，取消后立即关闭隧道连接', { timeout: 15_000 }, async () => {
    process.env.X_COOKIE = 'auth_token=tunnel-secret-token; ct0=tunnel-csrf-token';
    delete process.env.DSH_REACH_X_COOKIE;
    const sockets = new Set<net.Socket>();
    const proxyServer = net.createServer((socket) => {
      sockets.add(socket);
      const drip = setInterval(() => socket.write('x'), 200);
      socket.on('data', () => {});
      socket.on('close', () => {
        sockets.delete(socket);
        clearInterval(drip);
      });
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyPort = (proxyServer.address() as { port: number }).port;
    const originalLookup = dns.promises.lookup;
    dns.promises.lookup = (async (hostname: string, options?: unknown) => {
      if (hostname === 'x.com') {
        return typeof options === 'object' && options !== null && (options as { all?: boolean }).all
          ? [{ address: '203.0.113.10', family: 4 }]
          : { address: '203.0.113.10', family: 4 };
      }
      return originalLookup(hostname, options as never);
    }) as typeof dns.promises.lookup;
    syncBuiltinESMExports();

    try {
      const started = Date.now();
      const result = await runPluginFetch(
        {
          xSessionEnabled: true,
          fxEmbedEnabled: false,
          httpEnabled: false,
          requestTimeoutMs: 800,
          fastMaxFallbacks: 0,
          anysearchEnabled: false,
          keenableEnabled: false,
          tavilyEnabled: false,
          firecrawlEnabled: false,
          crawl4aiEnabled: false,
          xProxyUrl: `http://127.0.0.1:${proxyPort}`,
        },
        postUrl,
      );
      const elapsed = Date.now() - started;
      assert.match(result, /Unable to read the X page|timeout|timed out|aborted|Fetch failed|fetch failed/iu, result);
      assert.ok(elapsed < 4_000, `expected request timeout to cancel tunnel within 4s, got ${elapsed}ms`);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(sockets.size, 0, `expected all proxy sockets closed after timeout, got ${sockets.size}`);
    } finally {
      await new Promise<void>((resolve) => {
        proxyServer.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      });
      dns.promises.lookup = originalLookup;
      syncBuiltinESMExports();
      delete process.env.X_COOKIE;
    }
  });

  test('搜索流只提取时间线条目，排除同包推广或兄弟数据节点，并在字段异常时回退页面正文', async () => {
    process.env.X_COOKIE = 'auth_token=timeline-auth; ct0=timeline-csrf';
    delete process.env.DSH_REACH_X_COOKIE;
    const tweet = (id: string, author: string, body: string) => ({
      __typename: 'Tweet',
      rest_id: id,
      core: { user_results: { result: { core: { screen_name: author } } } },
      legacy: { full_text: body },
    });
    const mixedHtml =
      '<html><body><script data-graphql-request-stream>' +
      JSON.stringify([
        {
          kind: 0,
          result: {
            kind: 0,
            value: {
              data: {
                promoted: { tweet_results: { result: tweet('888888888', 'promotedacct', 'PROMOTED SIBLING MUST NOT APPEAR') } },
                search_by_raw_query: {
                  search_timeline: {
                    timeline: {
                      instructions: [
                        {
                          entries: [
                            {
                              content: {
                                itemContent: {
                                  tweet_results: { result: tweet('2138651463387959776', 'nodejs', 'Real timeline result body') },
                                },
                              },
                            },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      ]) +
      '</script></body></html>';

    const brokenFieldHtml =
      '<html><body>' +
      '<script data-graphql-request-stream>' +
      JSON.stringify([
        {
          result: {
            value: {
              data: {
                search_by_raw_query: {
                  search_timeline: {
                    timeline: {
                      instructions: [
                        {
                          entries: [
                            {
                              content: {
                                itemContent: { tweet_results: { result: { __typename: 'Tweet', rest_id: '2138651463387959776' } } },
                              },
                            },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        },
      ]) +
      '</script><article data-testid="tweet"><a href="/nodejs/status/2138651463387959776"><time datetime="2026-12-31T15:00:00Z"></time></a><div data-testid="tweetText">Fallback DOM timeline body</div></article>' +
      '</body></html>';

    try {
      for (const [body, check] of [
        [
          mixedHtml,
          (text: string) => {
            assert.match(text, /Real timeline result body|2138651463387959776/u, text);
            assert.doesNotMatch(text, /PROMOTED SIBLING MUST NOT APPEAR|promotedacct/u);
          },
        ],
        [
          brokenFieldHtml,
          (text: string) => {
            assert.match(text, /Fallback DOM timeline body|2138651463387959776/u, text);
          },
        ],
      ] as const) {
        await withPublicToolRuntime(
          {
            pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: false, httpEnabled: false, fastMaxFallbacks: 0 },
            fixtures: [{ urlPrefix: 'https://x.com/search', body }],
          },
          async ({ execute }) => {
            check(await execute('web_search', { queries: ['site:x.com nodejs'] }));
          },
        );
      }
    } finally {
      delete process.env.X_COOKIE;
    }
  });
});
