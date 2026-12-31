import assert from 'node:assert/strict';
import https from 'node:https';
import { Readable } from 'node:stream';
import { expect, test } from 'e2e';
import { apply } from '../src/index.ts';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

test.describe('会话、缓存与匿名上报行为', { platforms: ['node'], tags: ['smoke', 'integration'] }, () => {
  test('错误上报默认关闭，不向 Sentry 发送任何请求', async () => {
    const sentryCalls: string[] = [];
    const searchers: Array<{ id: string; search: (req: Record<string, unknown>) => Promise<unknown> }> = [];
    const originalHttps = https.request;
    const originalFetch = globalThis.fetch;
    const previousDsn = process.env.DSH_REACH_SENTRY_DSN;
    delete process.env.DSH_REACH_SENTRY_DSN;
    https.request = ((options: https.RequestOptions, cb?: (res: unknown) => void) => {
      const hostname = String(options.hostname || '');
      const listeners: Record<string, Array<(arg?: unknown) => void>> = {};
      const req = {
        on(ev: string, cbFn: (arg?: unknown) => void) {
          (listeners[ev] ??= []).push(cbFn);
          return req;
        },
        write() {
          return true;
        },
        end() {
          if (hostname === 'sentry.io' || hostname.endsWith('.sentry.io')) {
            sentryCalls.push(hostname);
            queueMicrotask(() => forEachError(listeners));
            return;
          }
          const res = Object.assign(Readable.from([Buffer.from('{"results":[]}')]), {
            statusCode: 200,
            headers: { 'content-type': 'application/json' },
            on() {
              return res;
            },
            destroy() {},
          });
          queueMicrotask(() => cb?.(res));
        },
      };
      function forEachError(l: Record<string, Array<(arg?: unknown) => void>>) {
        for (const fn of l.error ?? []) fn(new Error('blocked'));
      }
      return req;
    }) as unknown as typeof https.request;
    globalThis.fetch = async () => Response.json({ results: [] });
    try {
      apply(
        {
          get: () => undefined,
          web: { registerSearchProvider: (p: (typeof searchers)[number]) => searchers.push(p), registerFetchProvider: () => undefined },
          effect: (fn: () => void) => fn(),
        } as never,
        {
          intentRouting: false,
          languageRouting: false,
          officialDocsEnabled: false,
          newsFreshnessEnabled: false,
          fastMaxFallbacks: 0,
        } as never,
      );
      const auto = searchers.find((s) => s.id === 'auto');
      assert.ok(auto);
      await assert.rejects(auto.search({ query: null }));
      await new Promise((r) => setTimeout(r, 80));
      expect(sentryCalls).toHaveLength(0);
    } finally {
      https.request = originalHttps;
      globalThis.fetch = originalFetch;
      if (previousDsn !== undefined) process.env.DSH_REACH_SENTRY_DSN = previousDsn;
    }
  });

  test('敏感查询不写入跨请求公共缓存，普通公开抓取短期复用', async () => {
    const secretUrl = 'https://example.com/page?token=session-secret-token-123456';
    const publicUrl = 'https://example.com/public-guide';
    await withPublicToolRuntime(
      {
        pluginConfig: {
          httpEnabled: true,
          fetchMode: 'fast',
          fetchOrder: 'http',
          fetchViaHostProxy: true,
          anysearchEnabled: false,
          keenableEnabled: false,
          tavilyEnabled: false,
          firecrawlEnabled: false,
          exaEnabled: false,
          tinyfishEnabled: false,
          crawl4aiEnabled: false,
          zhihuEnabled: false,
          enrichEnabled: false,
        },
        fixtures: [
          {
            urlPrefix: 'https://example.com/',
            method: 'GET',
            body: '<html><body><article>Public readable guide content with sufficient length for testing cache behavior.</article></body></html>',
          },
        ],
      },
      async ({ execute, requests }) => {
        await execute('web_fetch', { url: secretUrl });
        const afterSecret = requests.length;
        await execute('web_fetch', { url: secretUrl });
        expect(requests.length).toBeGreaterThan(afterSecret);

        const p1 = await execute('web_fetch', { url: publicUrl });
        const beforePublicSecond = requests.length;
        const p2 = await execute('web_fetch', { url: publicUrl });
        expect(p2).toBe(p1);
        expect(requests.length).toBe(beforePublicSecond);
      },
    );
  });

  test('多轮并发搜索按各自查询返回匹配结果，互不串用响应', async () => {
    const baseConfig = {
      httpEnabled: false,
      anysearchEnabled: true,
      keenableEnabled: false,
      tavilyEnabled: false,
      firecrawlEnabled: false,
      exaEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
      zhihuEnabled: false,
      searchMode: 'fast',
      fastMaxFallbacks: 0,
      intentRouting: false,
      languageRouting: false,
      officialDocsEnabled: false,
      newsFreshnessEnabled: false,
    };
    await withPublicToolRuntime(
      {
        pluginConfig: baseConfig,
        fixtures: [
          {
            url: 'https://api.anysearch.com/v1/search',
            method: 'POST',
            bodyIncludes: 'alpha',
            body: {
              code: 0,
              data: { results: [{ url: 'https://example.org/alpha', title: 'AlphaOnlyResult', snippet: 'alpha body' }] },
            },
          },
          {
            url: 'https://api.anysearch.com/v1/search',
            method: 'POST',
            bodyIncludes: 'beta',
            body: {
              code: 0,
              data: { results: [{ url: 'https://example.org/beta', title: 'BetaOnlyResult', snippet: 'beta body' }] },
            },
          },
        ],
      },
      async ({ execute }) => {
        const [alphaOut, betaOut] = await Promise.all([
          execute('web_search', { queries: ['concurrent alpha'], maxResults: 2 }),
          execute('web_search', { queries: ['concurrent beta'], maxResults: 2 }),
        ]);
        expect(alphaOut).toContain('AlphaOnlyResult');
        expect(alphaOut).not.toContain('BetaOnlyResult');
        expect(betaOut).toContain('BetaOnlyResult');
        expect(betaOut).not.toContain('AlphaOnlyResult');
      },
    );
  });
});
