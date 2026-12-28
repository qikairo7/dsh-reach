import assert from 'node:assert/strict';
import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const BASE_ENV = 'DSH_E2E_TAVILY_ROTATION';
const SEARCH_URL = 'https://api.tavily.com/search';
const RESPONSE = {
  answer: 'Current reference',
  results: [{ url: 'https://example.com/reference', title: 'Reference', content: 'The authoritative reference text.' }],
};
const TAVILY_CONFIG = {
  httpEnabled: false,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: true,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  tavilyApiKeyEnv: BASE_ENV,
  tavilyBaseURL: 'https://api.tavily.com',
  tavilyNetworkMode: 'host',
  tavilyIncludeAnswer: false,
  searchMode: 'fast',
  fastMaxFallbacks: 0,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
};

async function withSlots(keys: readonly string[], run: () => Promise<void>): Promise<void> {
  const names = Array.from({ length: 8 }, (_, index) => (index === 0 ? BASE_ENV : BASE_ENV + '_' + (index + 1)));
  const previous = names.map((name) => process.env[name]);
  for (const [index, name] of names.entries()) {
    const key = keys[index];
    if (key === undefined) delete process.env[name];
    else process.env[name] = key;
  }
  try {
    await run();
  } finally {
    for (const [index, name] of names.entries()) {
      const value = previous[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test.describe('Key 休息期公开行为', { platforms: ['node'], tags: ['keyring', 'providers'] }, () => {
  test('HTTP 429 只冷却失败 Key，健康 Key 持续完成搜索且冷却结束后恢复轮换', async () => {
    const limitedKey = 'tvly-limited-key-1';
    const healthyKey = 'tvly-healthy-key-2';
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    try {
      await withSlots([limitedKey, healthyKey], async () => {
        await withPublicToolRuntime(
          {
            pluginConfig: TAVILY_CONFIG,
            fixtures: [
              { url: SEARCH_URL, method: 'POST', status: 429, maxUses: 1, body: { error: 'rate limit exceeded' } },
              { url: SEARCH_URL, method: 'POST', body: RESPONSE },
            ],
          },
          async ({ execute, requests, runtime }) => {
            const first = await execute('web_search', { queries: ['limited first attempt'] });
            expect(first).toContain('Reference');
            expect(requests.map((call) => call.headers.get('authorization'))).toEqual(['Bearer ' + limitedKey, 'Bearer ' + healthyKey]);

            now += 30_001;
            const second = await execute('web_search', { queries: ['healthy during key cooldown'] });
            expect(second).toContain('authoritative reference text');
            expect(requests.map((call) => call.headers.get('authorization'))).toEqual([
              'Bearer ' + limitedKey,
              'Bearer ' + healthyKey,
              'Bearer ' + healthyKey,
            ]);

            now += 269_998;
            const third = await execute('web_search', { queries: ['healthy before cooldown expiry'] });
            expect(third).toContain('Reference');
            expect(requests.map((call) => call.headers.get('authorization'))).toEqual([
              'Bearer ' + limitedKey,
              'Bearer ' + healthyKey,
              'Bearer ' + healthyKey,
              'Bearer ' + healthyKey,
            ]);

            now += 2;
            const recovered = await execute('web_search', { queries: ['limited key recovered'] });
            expect(recovered).toContain('authoritative reference text');
            expect(requests.map((call) => call.headers.get('authorization'))).toEqual([
              'Bearer ' + limitedKey,
              'Bearer ' + healthyKey,
              'Bearer ' + healthyKey,
              'Bearer ' + healthyKey,
              'Bearer ' + limitedKey,
            ]);
            for (const call of requests) {
              assert.equal(call.url, SEARCH_URL);
              assert.equal(call.method, 'POST');
              assert.equal(call.body.includes(limitedKey), false);
              assert.equal(call.body.includes(healthyKey), false);
            }
            assert.equal(runtime.outbound.length, 5);
            for (const record of runtime.outbound) {
              assert.equal(record.target, SEARCH_URL);
              assert.equal(record.matched, true);
            }
          },
        );
      });
    } finally {
      Date.now = originalNow;
    }
  });

  test('HTTP 401 只暂停失败凭据，随后 web_search 使用健康槽位继续返回结果', async () => {
    const firstKey = 'tvly-rotation-one';
    const secondKey = 'tvly-rotation-two';
    await withSlots([firstKey, secondKey], async () => {
      await withPublicToolRuntime(
        {
          pluginConfig: TAVILY_CONFIG,
          fixtures: [
            { url: SEARCH_URL, method: 'POST', status: 401, maxUses: 1, body: { error: 'unauthorized' } },
            { url: SEARCH_URL, method: 'POST', body: RESPONSE },
          ],
        },
        async ({ execute, requests }) => {
          const first = await execute('web_search', { queries: ['first attempt'] });
          expect(first).toContain('Reference');
          expect(requests.map((call) => call.headers.get('authorization'))).toEqual(['Bearer ' + firstKey, 'Bearer ' + secondKey]);
          const next = await execute('web_search', { queries: ['next attempt'] });
          expect(next).toContain('authoritative reference text');
          expect(requests.map((call) => call.headers.get('authorization'))).toEqual([
            'Bearer ' + firstKey,
            'Bearer ' + secondKey,
            'Bearer ' + secondKey,
          ]);
        },
      );
    });
  });

  test('HTTP 500 returns a visible error without rotating to the next credential', async () => {
    const firstKey = 'tvly-server-error-one';
    const secondKey = 'tvly-server-error-two';
    await withSlots([firstKey, secondKey], async () => {
      await withPublicToolRuntime(
        {
          pluginConfig: TAVILY_CONFIG,
          fixtures: [{ url: SEARCH_URL, method: 'POST', status: 500, body: { error: 'temporary upstream failure' } }],
        },
        async ({ execute, requests }) => {
          const result = await execute('web_search', { queries: ['server failure'] });
          expect(result.startsWith('Error:')).toBe(true);
          expect(result.includes(firstKey)).toBe(false);
          expect(result.includes(secondKey)).toBe(false);
          expect(requests.map((call) => call.headers.get('authorization'))).toEqual(['Bearer ' + firstKey]);
        },
      );
    });
  });

  test('全部 Key 收到 HTTP 401 后，冷却期间重复 web_search 不再派发请求', async () => {
    const firstKey = 'tvly-paused-one';
    const secondKey = 'tvly-paused-two';
    await withSlots([firstKey, secondKey], async () => {
      await withPublicToolRuntime(
        {
          pluginConfig: TAVILY_CONFIG,
          fixtures: [{ url: SEARCH_URL, method: 'POST', status: 401, body: { error: 'unauthorized' } }],
        },
        async ({ execute, requests }) => {
          const first = await execute('web_search', { queries: ['first question'] });
          expect(first.startsWith('Error:')).toBe(true);
          expect(requests).toHaveLength(2);
          const count = requests.length;
          const second = await execute('web_search', { queries: ['second question'] });
          expect(second.startsWith('Error:')).toBe(true);
          expect(requests).toHaveLength(count);
        },
      );
    });
  });
});
