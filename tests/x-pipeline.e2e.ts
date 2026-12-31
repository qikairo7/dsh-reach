import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { Context } from '@deepseek-ai/cordis';
import { WebRuntime } from '@deepseek-ai/dsh-web';
import { test } from 'e2e';
import { apply, Config, inject, name } from '../src/index.ts';
import { executePublicTool, openPublicToolRuntime, withPublicToolRuntime } from './support/plugin-tool-runtime.ts';
import type { PublicToolRuntimeOptions } from './support/plugin-tool-runtime.ts';
import type { EvalRuntime } from './agent-eval/runtime.ts';
import { startNetworkFixtureServer } from './agent-eval/network.ts';
import type { OutboundRecord } from './agent-eval/network.ts';

const postUrl = 'https://x.com/sample/status/777';
const fxEndpoint = 'https://api.fxtwitter.com/status/777';
const fxBody = { code: 200, tweet: { id: '777', text: 'Public fallback body from FxEmbed' } };
const sessionHtml =
  '<article data-testid="tweet"><a href="/sample/status/777"><time datetime="2026-01-01T00:00:00Z"></time></a><div data-testid="tweetText">Session private post body</div></article>';

async function withCookieCapture(
  options: PublicToolRuntimeOptions,
  run: (context: {
    runtime: EvalRuntime;
    execute: (name: 'web_search' | 'web_fetch', input: Record<string, unknown>) => Promise<string>;
    cookies: Array<{ host: string; cookie: string }>;
  }) => Promise<void>,
) {
  const runtime = await openPublicToolRuntime(options);
  const originalRequest = https.request;
  const cookies: Array<{ host: string; cookie: string }> = [];
  https.request = function (this: unknown, ...args: unknown[]) {
    const opts = (args[0] && typeof args[0] === 'object' ? args[0] : args[1]) as Record<string, unknown>;
    const headers = (opts?.headers ?? {}) as Record<string, string>;
    const cookieEntry = Object.entries(headers).find(([name]) => name.toLowerCase() === 'cookie');
    if (cookieEntry !== undefined) cookies.push({ host: String(opts.hostname ?? opts.host ?? ''), cookie: cookieEntry[1] });
    return Reflect.apply(originalRequest, this, args);
  } as typeof https.request;
  syncBuiltinESMExports();
  try {
    await run({ runtime, execute: (name, input) => executePublicTool(runtime, name, input), cookies });
  } finally {
    https.request = originalRequest;
    syncBuiltinESMExports();
    await runtime.dispose();
  }
}

test.describe('X 接入统一搜索与抓取管道', { platforms: ['node'], tags: ['smoke', 'x-site'] }, () => {
  test('登录态优先成功时不访问 FxEmbed，也不把 Cookie 发出 x.com', async () => {
    process.env.DSH_REACH_X_COOKIE = 'auth_token=secret-token; ct0=csrf';
    try {
      await withCookieCapture(
        {
          pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: true, httpEnabled: true },
          fixtures: [{ url: postUrl, body: sessionHtml }],
        },
        async ({ runtime, execute, cookies }) => {
          const text = await execute('web_fetch', { url: postUrl });
          assert.match(text, /Session private post body/u, text);
          assert.deepEqual(
            runtime.outbound.map((entry) => entry.target),
            [postUrl],
          );
          assert.ok(cookies.length > 0 && cookies.every((entry) => entry.host === 'x.com'), JSON.stringify(cookies));
        },
      );
    } finally {
      delete process.env.DSH_REACH_X_COOKIE;
    }
  });

  test('登录态上游故障时按序退 FxEmbed 再退普通来源，Cookie 绝不发往第三方', async () => {
    process.env.DSH_REACH_X_COOKIE = 'auth_token=secret-token; ct0=csrf';
    try {
      await withCookieCapture(
        {
          pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: true, httpEnabled: true },
          fixtures: [
            { url: postUrl, status: 503, body: 'x session unavailable', maxUses: 1 },
            { url: fxEndpoint, body: fxBody },
          ],
        },
        async ({ runtime, execute, cookies }) => {
          const text = await execute('web_fetch', { url: postUrl });
          assert.match(text, /Public fallback body from FxEmbed/u, text);
          assert.deepEqual(
            runtime.outbound.map((entry) => entry.target),
            [postUrl, fxEndpoint],
          );
          assert.ok(
            cookies.some((entry) => entry.host === 'x.com'),
            'expected session request with cookie',
          );
          assert.ok(
            cookies.every((entry) => entry.host === 'x.com'),
            JSON.stringify(cookies),
          );
        },
      );

      await withCookieCapture(
        {
          pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: true, httpEnabled: true, fastMaxFallbacks: 4 },
          fixtures: [
            { url: postUrl, status: 503, body: 'x session unavailable', maxUses: 1 },
            { url: fxEndpoint, status: 502, body: 'fxembed unavailable', maxUses: 1 },
            {
              url: postUrl,
              status: 200,
              headers: { 'content-type': 'text/plain' },
              body: 'plain direct fallback page content for verification',
            },
          ],
        },
        async ({ runtime, execute, cookies }) => {
          const text = await execute('web_fetch', { url: postUrl });
          assert.ok(text.length > 0);
          assert.deepEqual(
            runtime.outbound.map((entry) => entry.target),
            [postUrl, fxEndpoint, postUrl],
            'expected session -> fxembed -> public direct fallback chain',
          );
          assert.ok(
            cookies.every((entry) => entry.host === 'x.com'),
            JSON.stringify(cookies),
          );
        },
      );
    } finally {
      delete process.env.DSH_REACH_X_COOKIE;
    }
  });

  test('缺有效登录态时不外发也不计入熔断', async () => {
    await withPublicToolRuntime(
      { pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: true, httpEnabled: true } },
      async ({ execute, runtime }) => {
        for (let i = 0; i < 5; i += 1) {
          const text = await execute('web_fetch', { url: postUrl });
          assert.match(text, /DSH_REACH_X_COOKIE/u, text);
        }
        assert.deepEqual(runtime.outbound, []);
      },
    );
  });

  test('X 服务健康探测走公开健康接口验证 FxEmbed 读取，未开启开关时拒绝探测且不发请求', async () => {
    for (const [fxEnabled, ok] of [
      [false, false],
      [true, true],
    ] as const) {
      const httpRoutes = new Map<string, (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> | void>();
      const server = http.createServer((req, res) => {
        const isHealthPost = (req.url ?? '').split('?')[0] === '/dsh-reach/health';
        const healthHandler = isHealthPost ? httpRoutes.get('/dsh-reach/health') : undefined;
        if (healthHandler === undefined) {
          res.writeHead(404);
          res.end();
          return;
        }
        void Promise.resolve(healthHandler(req, res)).catch(() => {
          res.writeHead(500);
          res.end('error');
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      const origin = `http://127.0.0.1:${port}`;
      const fixture = await startNetworkFixtureServer([
        {
          url: 'https://api.fxtwitter.com/status/20',
          body: { code: 200, tweet: { id: '20', text: 'Jack public post for probe verification' } },
        },
      ]);
      const root = new Context();
      try {
        await root.plugin(
          {
            name: 'health-host-harness',
            apply(ctx: unknown) {
              const provide = (ctx as { provide(key: string, value: unknown): void }).provide.bind(ctx);
              provide('webServer', {
                register(route: { path: string; handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> | void }) {
                  httpRoutes.set(route.path, route.handler);
                  return () => httpRoutes.delete(route.path);
                },
              });
              provide('tools', { include: () => {}, get: () => undefined });
              provide('systemPrompt', { getSectionOrder: () => 100, section: () => {} });
              provide('credentials', { resolve: async () => undefined });
              provide('agents', { list: () => [], on: () => () => {} });
            },
          } as never,
          {} as never,
        );
        await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
        await root.plugin(
          { name, Config, inject, apply } as never,
          {
            xSessionEnabled: false,
            fxEmbedEnabled: fxEnabled,
            httpEnabled: false,
          } as never,
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const payload = JSON.stringify({ providerId: 'x', capability: 'fetch' });
          const req = http.request(
            {
              hostname: '127.0.0.1',
              port,
              path: '/dsh-reach/health',
              method: 'POST',
              headers: {
                host: `127.0.0.1:${port}`,
                origin,
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload),
              },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (chunk: Buffer) => chunks.push(chunk));
              res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
            },
          );
          req.on('error', reject);
          req.end(payload);
        });
        const parsed = JSON.parse(result.body) as { ok: boolean; providerId: string; capability?: string };
        assert.equal(result.status, 200, result.body);
        assert.equal(parsed.ok, ok, result.body);
        assert.equal(parsed.providerId, 'x');
        const targets: OutboundRecord[] = fixture.records;
        assert.deepEqual(
          targets.map((entry) => entry.target),
          ok ? ['https://api.fxtwitter.com/status/20'] : [],
        );
      } finally {
        await root.fiber.dispose();
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
        await fixture.close();
      }
    }
  });

  test('开启 X 来源后非 X 链接仍走普通抓取来源，不被 X 旁路截断', async () => {
    await withPublicToolRuntime(
      {
        pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: true, httpEnabled: true },
        fixtures: [{ url: 'https://example.com/guide', body: '<main>Ordinary non-X content</main>' }],
      },
      async ({ execute, runtime }) => {
        const text = await execute('web_fetch', { url: 'https://example.com/guide' });
        assert.match(text, /Ordinary non-X content/u, text);
        assert.deepEqual(
          runtime.outbound.map((entry) => entry.target),
          ['https://example.com/guide'],
        );
      },
    );
  });

  test('显式指定不含 x 的抓取来源顺序时不劫持请求，显式包含 x 时优先走 x 来源', async () => {
    await withPublicToolRuntime(
      {
        pluginConfig: { fxEmbedEnabled: true, httpEnabled: true, fetchMode: 'clean' },
        fixtures: [{ url: fxEndpoint, body: fxBody }],
      },
      async ({ execute, runtime }) => {
        const text = await execute('web_fetch', { url: postUrl });
        assert.match(text, /Public fallback body from FxEmbed/u, text);
        assert.deepEqual(
          runtime.outbound.map((entry) => entry.target),
          [fxEndpoint],
        );
      },
    );

    await withPublicToolRuntime(
      {
        pluginConfig: { fxEmbedEnabled: true, httpEnabled: true, fetchOrder: 'http' },
        fixtures: [
          {
            url: postUrl,
            body: '<html><body><main><p>Explicit ordinary direct page response content that is longer than the minimum extraction threshold for verification.</p></main></body></html>',
          },
        ],
      },
      async ({ execute, runtime }) => {
        const direct = await execute('web_fetch', { url: postUrl });
        assert.match(direct, /Explicit ordinary direct page response content/u, direct);
        assert.deepEqual(
          runtime.outbound.map((entry) => entry.target),
          [postUrl],
        );
      },
    );

    await withPublicToolRuntime(
      {
        pluginConfig: { fxEmbedEnabled: true, httpEnabled: true, fetchOrder: 'x,http' },
        fixtures: [{ url: fxEndpoint, body: fxBody }],
      },
      async ({ execute, runtime }) => {
        const autoExplicit = await execute('web_fetch', { url: postUrl });
        assert.match(autoExplicit, /Public fallback body from FxEmbed/u, autoExplicit);
        assert.deepEqual(
          runtime.outbound.map((entry) => entry.target),
          [fxEndpoint],
        );
      },
    );
  });

  test('开启登录态时 site:x.com 走 x 搜索来源，未开启登录态时仍走普通搜索引擎做站点过滤', async () => {
    process.env.DSH_REACH_X_COOKIE = 'auth_token=secret-token; ct0=csrf';
    try {
      await withPublicToolRuntime(
        {
          pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: false, anysearchEnabled: true, httpEnabled: false },
          fixtures: [
            {
              urlPrefix: 'https://x.com/search?',
              body: '<article data-testid="tweet"><a href="/sample/status/888"><time datetime="2026-01-01T00:00:00Z"></time></a><div data-testid="tweetText">Session search hit</div></article>',
            },
          ],
        },
        async ({ execute, runtime }) => {
          const text = await execute('web_search', { queries: ['site:x.com release notes'] });
          assert.match(text, /Session search hit|x\.com\/sample\/status\/888/u, text);
          assert.ok(
            runtime.outbound.every((entry) => entry.target.startsWith('https://x.com/')),
            JSON.stringify(runtime.outbound),
          );
        },
      );
    } finally {
      delete process.env.DSH_REACH_X_COOKIE;
    }

    const { route } = await import('./support/host-search-routing.ts');
    const { calls, result } = await route('site:x.com release notes', {
      settings: { xSessionEnabled: false, fxEmbedEnabled: true, searchMode: 'fast', fastPrimaryProvider: 'exa', fastMaxFallbacks: 0 },
      sources: () => [
        { url: 'https://example.org/offsite', title: 'offsite', snippet: 'offsite snippet' },
        { url: 'https://x.com/sample/status/888', title: 'onsite', snippet: 'onsite snippet' },
      ],
    });
    assert.deepEqual(calls, ['exa']);
    assert.deepEqual(
      result.sources.map((source) => source.url),
      ['https://x.com/sample/status/888'],
    );
  });

  test('连续非法搜索查询与多次不匹配正文不会把 X 来源熔断冷却', async () => {
    process.env.DSH_REACH_X_COOKIE = 'auth_token=secret-token; ct0=csrf';
    try {
      await withPublicToolRuntime(
        {
          pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: true, httpEnabled: false, breakerFailureThreshold: 2 },
          fixtures: [
            { urlPrefix: 'https://x.com/search?', body: sessionHtml },
            {
              urlPrefix: 'https://x.com/',
              body: '<html><body><article data-testid="tweet"><a href="/other/status/1"><time datetime="2026-01-01T00:00:00Z"></time></a><div data-testid="tweetText">Different post on page</div></article></body></html>',
            },
          ],
        },
        async ({ execute, runtime }) => {
          for (let i = 0; i < 5; i += 1) {
            const invalid = await execute('web_search', { queries: ['site:example.org topic site:x.com'] });
            assert.match(invalid, /one public site query/u, invalid);
          }
          const valid = await execute('web_search', { queries: ['site:x.com healthy topic'] });
          assert.match(valid, /Session private post body/u, valid);

          const beforeMisses = runtime.outbound.filter((entry) => entry.target.startsWith('https://x.com/sample/status/70')).length;
          for (let i = 0; i < 3; i += 1) {
            const miss = await execute('web_fetch', { url: `https://x.com/sample/status/70${i}` });
            assert.doesNotMatch(miss, /Fetched https|cooling down/u, miss);
          }
          const sessionMisses =
            runtime.outbound.filter((entry) => entry.target.startsWith('https://x.com/sample/status/70')).length - beforeMisses;
          assert.equal(sessionMisses, 3, 'session mismatches must reach x.com each time without source cooldown');
        },
      );

      await withPublicToolRuntime(
        {
          pluginConfig: { xSessionEnabled: false, fxEmbedEnabled: true, httpEnabled: false, breakerFailureThreshold: 2 },
          fixtures: [
            {
              urlPrefix: 'https://api.fxtwitter.com/status/',
              body: { code: 200, tweet: { id: 'different', text: 'mismatched' } },
              maxUses: 3,
            },
            {
              url: 'https://api.fxtwitter.com/status/702',
              body: { code: 200, tweet: { id: '702', text: 'Healthy post after three mismatches' } },
            },
          ],
        },
        async ({ execute, runtime }) => {
          for (let i = 0; i < 3; i += 1) {
            const miss = await execute('web_fetch', { url: 'https://x.com/sample/status/701' });
            assert.doesNotMatch(miss, /cooling down/u, miss);
          }
          assert.equal(
            runtime.outbound.filter((entry) => entry.target === 'https://api.fxtwitter.com/status/701').length,
            3,
            'no cooldown: ' + JSON.stringify(runtime.outbound),
          );
          const healthy = await execute('web_fetch', { url: 'https://x.com/sample/status/702' });
          assert.match(healthy, /Healthy post after three mismatches/u, healthy);
        },
      );
    } finally {
      delete process.env.DSH_REACH_X_COOKIE;
    }
  });
});
