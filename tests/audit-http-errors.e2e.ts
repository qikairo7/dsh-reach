import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const anysearchEnv = 'DSH_E2E_HTTP_ERRORS_ANYSEARCH';
const anysearchKey = 'fixture-key';

const disabledProviders = {
  httpEnabled: false,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  searchMode: 'fast',
  fetchMode: 'fast',
  fastMaxFallbacks: 0,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
};

async function withKey(run: () => Promise<void>): Promise<void> {
  const previous = process.env[anysearchEnv];
  process.env[anysearchEnv] = anysearchKey;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env[anysearchEnv];
    else process.env[anysearchEnv] = previous;
  }
}

function anysearchConfig() {
  return {
    ...disabledProviders,
    anysearchEnabled: true,
    anysearchApiKeyEnv: anysearchEnv,
    anysearchBaseURL: 'https://api.anysearch.com',
    anysearchNetworkMode: 'host',
  };
}

function httpConfig() {
  return {
    ...disabledProviders,
    httpEnabled: true,
    fetchMode: 'fast',
    fetchOrder: 'http',
    cleanFetchOrder: 'http',
    fetchViaHostProxy: true,
  };
}

test.describe('服务商凭据与响应处理', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('公开搜索错误区分鉴权、站点拦截与限流并隐藏上游响应内容', { tags: ['good'] }, async () => {
    const scenarios = [
      [1, 'forbidden: invalid api key', 'authentication rejected'],
      [401, '403 forbidden: invalid api key', 'authentication rejected'],
      [403, '403 Forbidden', 'authentication rejected'],
      [1, 'Access denied: unauthorized', 'authentication rejected'],
      [1, 'Cloudflare challenge', 'blocked by the target site'],
      [1, 'Just a moment... checking your browser', 'blocked by the target site'],
      [1, 'Authentication required - please log in', 'blocked by the target site'],
      [1, 'login wall', 'blocked by the target site'],
      [1, 'too many requests', 'rate limited'],
    ] as const;
    await withKey(async () => {
      for (const [code, message, hint] of scenarios) {
        await withPublicToolRuntime(
          {
            pluginConfig: anysearchConfig(),
            fixtures: [
              {
                url: 'https://api.anysearch.com/v1/search',
                method: 'POST',
                body: { code, message: message + ' secret-detail' },
              },
            ],
          },
          async ({ execute, requests }) => {
            const result = await execute('web_search', { queries: ['official reference'] });
            expect(requests).toHaveLength(1);
            expect(result).toContain(hint);
            expect(result.includes('secret-detail')).toBe(false);
            expect(result.includes(anysearchKey)).toBe(false);
          },
        );
      }
    });
  });

  test('抓取超限返回可见失败，正常文本保留原样', async () => {
    const url = 'https://example.org/sample';
    await withPublicToolRuntime(
      {
        pluginConfig: httpConfig(),
        fixtures: [
          {
            url,
            method: 'GET',
            headers: { 'content-type': 'text/plain' },
            bodyBytes: new Uint8Array(5_000_001).fill(97),
          },
        ],
      },
      async ({ execute, runtime }) => {
        const result = await execute('web_fetch', { url });
        expect(result.startsWith('Error:')).toBe(true);
        expect(result).toContain('response exceeded 5000000 bytes');
        expect(runtime.outbound).toHaveLength(1);
        expect(runtime.outbound[0]?.target).toBe(url);
      },
    );
    await withPublicToolRuntime(
      {
        pluginConfig: httpConfig(),
        fixtures: [{ url, method: 'GET', headers: { 'content-type': 'text/plain' }, body: 'ok' }],
      },
      async ({ execute }) => {
        expect(await execute('web_fetch', { url })).toContain('ok');
      },
    );
  });

  test('direct fetch 接受 204 和 205 响应而不产生运行时 TypeError', { tags: ['good'] }, async () => {
    for (const status of [204, 205]) {
      const url = `https://example.org/empty-${status}`;
      await withPublicToolRuntime(
        {
          pluginConfig: httpConfig(),
          fixtures: [{ url, method: 'GET', status, headers: { 'content-type': 'text/plain' }, body: '' }],
        },
        async ({ execute, runtime }) => {
          const result = await execute('web_fetch', { url });
          expect(result.includes('TypeError')).toBe(false);
          expect(result.includes(String(status))).toBe(true);
          expect(runtime.outbound.map((entry) => entry.target)).toEqual([url]);
        },
      );
    }
  });
});

test.describe('宿主代理请求', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('抓取通过代理发送无请求体 GET，搜索通过代理发送查询 POST', { tags: ['good'] }, async () => {
    const pageURL = 'https://example.com/default';
    await withKey(async () => {
      await withPublicToolRuntime(
        {
          pluginConfig: { ...httpConfig(), anysearchEnabled: true, anysearchApiKeyEnv: anysearchEnv, anysearchNetworkMode: 'host' },
          fixtures: [
            { url: pageURL, method: 'GET', headers: { 'content-type': 'text/plain' }, body: 'Documentation body for the proxied page' },
            {
              url: 'https://api.anysearch.com/v1/search',
              method: 'POST',
              body: { code: 0, data: { results: [] } },
            },
          ],
        },
        async ({ execute, requests, runtime }) => {
          expect(await execute('web_fetch', { url: pageURL })).toContain('Documentation body');
          await execute('web_search', { queries: ['network fixture'] });
          expect(requests).toHaveLength(2);
          const pageCall = requests.find((call) => call.url === pageURL);
          expect(pageCall?.method).toBe('GET');
          expect(pageCall?.body).toBe('');
          expect(pageCall?.headers.get('authorization')).toBe(null);
          const searchCall = requests.find((call) => call.url === 'https://api.anysearch.com/v1/search');
          expect(searchCall?.method).toBe('POST');
          expect(searchCall?.body).toContain('network fixture');
          expect(searchCall?.headers.get('authorization')).toContain(anysearchKey);
          expect(runtime.outbound).toHaveLength(2);
          const targets = runtime.outbound.map((entry) => entry.target).sort();
          expect(targets[0]).toBe('https://api.anysearch.com/v1/search');
          expect(targets[1]).toBe(pageURL);
        },
      );
    });
  });

  test('HTTP 200、重定向、鉴权失败、限流和服务错误均从宿主工具返回可见状态', async () => {
    const cases = [
      [200, 'HTTP 200'],
      [301, 'HTTP 301'],
      [401, 'challenge or login page'],
      [403, 'challenge or login page'],
      [429, 'HTTP 429'],
      [500, 'HTTP 500'],
    ] as const;
    for (const [status, expected] of cases) {
      const url = `https://example.org/status-${status}`;
      await withPublicToolRuntime(
        {
          pluginConfig: httpConfig(),
          fixtures: [{ url, method: 'GET', status, headers: { 'content-type': 'text/plain' }, body: 'status fixture' }],
        },
        async ({ execute, runtime }) => {
          const result = await execute('web_fetch', { url });
          expect(result.includes('TypeError')).toBe(false);
          expect(result).toContain(expected);
          expect(runtime.outbound).toHaveLength(1);
          expect(runtime.outbound[0]?.target).toBe(url);
        },
      );
    }
  });
});
