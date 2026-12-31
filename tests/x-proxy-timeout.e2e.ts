import assert from 'node:assert/strict';
import dns from 'node:dns';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { Context } from '@deepseek-ai/cordis';
import { WebRuntime } from '@deepseek-ai/dsh-web';
import { applyWebFetchTool } from '@deepseek-ai/dsh-tool-web';
import { test } from 'e2e';
import { apply, Config, inject, name } from '../src/index.ts';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const postUrl = 'https://x.com/jack/status/20';

const PROXY_TEST_CONFIG = {
  httpEnabled: false,
  fastMaxFallbacks: 0,
  anysearchEnabled: false,
  keenableEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  crawl4aiEnabled: false,
};

async function runPluginFetch(
  pluginConfig: Record<string, unknown>,
  url: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<string> {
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
        signal,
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

test.describe('X 代理隧道超时与搜索流边界', { platforms: ['node'], tags: ['smoke', 'x-site'] }, () => {
  test('代理模式下预取消信号立即中止且触发不了未捕获异常', { timeout: 10_000 }, async () => {
    process.env.X_COOKIE = 'auth_token=tunnel-secret-token; ct0=tunnel-csrf-token';
    delete process.env.DSH_REACH_X_COOKIE;
    const proxyServer = net.createServer((socket) => socket.resume());
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyPort = (proxyServer.address() as { port: number }).port;
    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => {
      uncaught.push(err);
    };
    process.on('uncaughtException', onUncaught);
    const ac = new AbortController();
    ac.abort(new Error('cancelled before fetch'));
    try {
      const out = await runPluginFetch(
        {
          xSessionEnabled: true,
          fxEmbedEnabled: false,
          ...PROXY_TEST_CONFIG,
          xProxyUrl: `http://127.0.0.1:${proxyPort}`,
        },
        postUrl,
        ac.signal,
      );
      assert.doesNotMatch(out, /just setting up/u, out);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.deepEqual(uncaught, []);
    } finally {
      process.off('uncaughtException', onUncaught);
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
      delete process.env.X_COOKIE;
    }
  });

  test('代理建立后静默挂起时不超出请求超时，取消后立即关闭隧道连接', { timeout: 15_000 }, async () => {
    process.env.X_COOKIE = 'auth_token=tunnel-secret-token; ct0=tunnel-csrf-token';
    delete process.env.DSH_REACH_X_COOKIE;
    for (const respondConnect of [false, true]) {
      const sockets = new Set<net.Socket>();
      const proxyServer = net.createServer((socket) => {
        sockets.add(socket);
        socket.on('data', (chunk) => {
          if (respondConnect && String(chunk).startsWith('CONNECT ')) {
            socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          }
        });
        socket.on('close', () => {
          sockets.delete(socket);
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
            requestTimeoutMs: 800,
            ...PROXY_TEST_CONFIG,
            xProxyUrl: `http://127.0.0.1:${proxyPort}`,
          },
          postUrl,
        );
        const elapsed = Date.now() - started;
        assert.match(result, /Unable to read the X page|timeout|timed out|aborted/iu, result);
        assert.ok(elapsed < 4_000, `expected request timeout to cancel tunnel within 4s, got ${elapsed}ms`);
        await new Promise((resolve) => setTimeout(resolve, 300));
        assert.equal(
          sockets.size,
          0,
          `expected all proxy sockets closed after timeout (respondConnect=${respondConnect}), got ${sockets.size}`,
        );
      } finally {
        await new Promise<void>((resolve) => {
          proxyServer.close(() => resolve());
        });
        for (const socket of sockets) socket.destroy();
        dns.promises.lookup = originalLookup;
        syncBuiltinESMExports();
      }
    }
    delete process.env.X_COOKIE;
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
