import assert from 'node:assert/strict';
import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const BASE_ENV = 'DSH_E2E_TAVILY_ROTATION';
const SEARCH_URL = 'https://api.tavily.com/search';
const RESPONSE = {
  answer: 'Current reference',
  results: [{ url: 'https://example.com/reference', title: 'Reference', content: 'The authoritative reference text.' }],
};
const EARLIER_RESPONSE = {
  answer: 'Earlier reference',
  results: [{ url: 'https://example.com/earlier', title: 'Earlier Reference', content: 'Earlier success arrived after later failure.' }],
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
  test('HTTP 429 只冷却失败 Key，健康 Key 持续完成搜索且冷却结束后恢复轮换', { tags: ['good'] }, async () => {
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

  test('全部 Key 收到 HTTP 401 后，冷却期间重复 web_search 不再派发请求', { tags: ['good'] }, async () => {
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
          expect(first).not.toContain('unauthorized');
          expect(requests.map((request) => request.headers.get('authorization')).sort()).toEqual(
            ['Bearer ' + firstKey, 'Bearer ' + secondKey].sort(),
          );
          const second = await execute('web_search', { queries: ['second question'] });
          expect(second.startsWith('Error:')).toBe(true);
          expect(second).toContain('All search providers failed');
          expect(second).not.toContain('official endpoint required');
          expect(requests).toHaveLength(2);
        },
      );
    });
  });

  for (const failureStatus of [401, 429] as const) {
    test(`HTTP ${failureStatus} 后发冷却不被先前请求的迟到成功清除，后续搜索继续使用健康 Key`, async () => {
      const cooledKey = 'tvly-delayed-success-one';
      const healthyKey = 'tvly-delayed-success-two';
      const earlierQuery = 'delayed earlier request alpha';
      const laterQuery = 'cooldown recording request beta';
      const followUpQuery = 'follow up after delayed success gamma';
      const originalNow = Date.now;
      const fixedNow = 1_700_000_000_000;
      let now = fixedNow;
      Date.now = () => now;
      try {
        await withSlots([cooledKey, healthyKey], async () => {
          await withPublicToolRuntime(
            {
              pluginConfig: TAVILY_CONFIG,
              fixtures: [
                { url: SEARCH_URL, method: 'POST', bodyIncludes: earlierQuery, body: EARLIER_RESPONSE },
                {
                  url: SEARCH_URL,
                  method: 'POST',
                  bodyIncludes: laterQuery,
                  status: failureStatus,
                  maxUses: 1,
                  body: { error: failureStatus === 401 ? 'unauthorized' : 'rate limit exceeded' },
                },
                { url: SEARCH_URL, method: 'POST', body: RESPONSE },
              ],
            },
            async ({ execute, requests, runtime }) => {
              const runtimeFetch = globalThis.fetch;
              const earlierResponseReady = Promise.withResolvers<void>();
              const releaseEarlier = Promise.withResolvers<void>();
              const pendingSearches: Promise<string>[] = [];
              let fetchCount = 0;
              globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
                const callNumber = ++fetchCount;
                const response = await runtimeFetch(input, init);
                if (callNumber === 1) {
                  earlierResponseReady.resolve();
                  await releaseEarlier.promise;
                }
                return response;
              }) as typeof fetch;
              try {
                const earlierSearch = execute('web_search', { queries: [earlierQuery] });
                pendingSearches.push(earlierSearch);
                await Promise.race([earlierResponseReady.promise, earlierSearch.then(() => assert.fail('较早的搜索在释放响应前已完成'))]);
                expect(requests.map((call) => call.headers.get('authorization'))).toEqual(['Bearer ' + cooledKey]);

                const laterSearch = execute('web_search', { queries: [laterQuery] });
                pendingSearches.push(laterSearch);
                const laterResult = await laterSearch;
                expect(laterResult).toContain('authoritative reference text');
                expect(requests.map((call) => call.headers.get('authorization'))).toEqual([
                  'Bearer ' + cooledKey,
                  'Bearer ' + cooledKey,
                  'Bearer ' + healthyKey,
                ]);

                releaseEarlier.resolve();
                const earlierResult = await earlierSearch;
                expect(earlierResult).toContain('Earlier Reference');

                const followUp = await execute('web_search', { queries: [followUpQuery] });
                expect(followUp).toContain('authoritative reference text');
                expect(requests.map((call) => call.headers.get('authorization'))).toEqual([
                  'Bearer ' + cooledKey,
                  'Bearer ' + cooledKey,
                  'Bearer ' + healthyKey,
                  'Bearer ' + healthyKey,
                ]);
                assert.equal(fetchCount, 4);
                assert.equal(runtime.outbound.length, 4);
                const deadline = fixedNow + (failureStatus === 401 ? 1_800_000 : 300_000);
                for (const time of [deadline - 1, deadline]) {
                  now = time;
                  const count = requests.length;
                  const result = await execute('web_search', { queries: ['after delayed success ' + time] });
                  expect(result).toContain('authoritative reference text');
                  assert.equal(requests.length, count + 1);
                  assert.equal(requests.at(-1)?.headers.get('authorization'), 'Bearer ' + (time < deadline ? healthyKey : cooledKey));
                }
                assert.equal(runtime.outbound.length, 6);
                for (const call of requests) {
                  assert.equal(call.url, SEARCH_URL);
                  assert.equal(call.method, 'POST');
                  assert.equal(call.body.includes(cooledKey), false);
                  assert.equal(call.body.includes(healthyKey), false);
                }
                for (const record of runtime.outbound) {
                  assert.equal(record.target, SEARCH_URL);
                  assert.equal(record.matched, true);
                }
              } finally {
                releaseEarlier.resolve();
                globalThis.fetch = runtimeFetch;
                await Promise.allSettled(pendingSearches);
              }
            },
          );
        });
      } finally {
        Date.now = originalNow;
      }
    });
  }
});
