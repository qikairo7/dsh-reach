import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

test.describe('Key 休息期全量拦截', { platforms: ['node'], tags: ['keyring'] }, () => {
  test('Tavily 全部槽位 Key 401 后连续调用第二次零新增 HTTP 并返回可回退错误', async () => {
    const baseEnv = 'DSH_E2E_TAVILY';
    const secondEnv = baseEnv + '_2';
    const previousBase = process.env[baseEnv];
    const previousSecond = process.env[secondEnv];
    process.env[baseEnv] = 'tvly-slot-one';
    process.env[secondEnv] = 'tvly-slot-two';
    try {
      await withPublicToolRuntime(
        {
          pluginConfig: {
            httpEnabled: false,
            anysearchEnabled: false,
            keenableEnabled: false,
            exaEnabled: false,
            tavilyEnabled: true,
            firecrawlEnabled: false,
            tinyfishEnabled: false,
            crawl4aiEnabled: false,
            zhihuEnabled: false,
            tavilyApiKeyEnv: baseEnv,
            tavilyBaseURL: 'https://api.tavily.com',
            tavilyNetworkMode: 'host',
            searchMode: 'fast',
            fastMaxFallbacks: 0,
          },
          fixtures: [
            {
              urlPrefix: 'https://api.tavily.com/',
              method: 'POST',
              status: 401,
              body: { error: 'unauthorized' },
            },
          ],
        },
        async ({ execute, requests }) => {
          const first = await execute('web_search', { queries: ['tavily-first'] });
          expect(requests.map((request) => request.headers.get('authorization')).sort()).toEqual([
            'Bearer tvly-slot-one',
            'Bearer tvly-slot-two',
          ]);
          const countAfterFirst = requests.length;
          expect(first.includes('unauthorized')).toBe(false);

          const second = await execute('web_search', { queries: ['tavily-second'] });
          expect(requests.length).toBe(countAfterFirst);
          expect(second.includes('official endpoint required')).toBe(false);
          expect(second.includes('All search providers failed')).toBe(true);
        },
      );
    } finally {
      if (previousBase === undefined) delete process.env[baseEnv];
      else process.env[baseEnv] = previousBase;
      if (previousSecond === undefined) delete process.env[secondEnv];
      else process.env[secondEnv] = previousSecond;
    }
  });
});
