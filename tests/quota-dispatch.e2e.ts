import { expect, test } from 'e2e';
import { createProviders } from '../src/index.ts';
import { fetchProviderQuota } from '../src/quota.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

async function exercise(
  provider: 'tavily' | 'firecrawl' | 'zhihu',
  keys: string[],
  run: (context: {
    probes: string[];
    requests: string[];
    credentials: string[];
    quota(body: object, slot?: number, now?: number): Promise<unknown>;
    search(query: string): Promise<unknown>;
  }) => Promise<void>,
) {
  const settings = () => ({
    ...DEFAULT_SETTINGS,
    fetchOrder: [...DEFAULT_SETTINGS.fetchOrder],
    cleanFetchOrder: [...DEFAULT_SETTINGS.cleanFetchOrder],
    [provider]: { ...DEFAULT_SETTINGS[provider], enabled: true, apiKeyEnv: 'DISPATCH_KEY' },
  });
  const resolveKey = Object.assign(
    async (name: string | undefined) => (name === 'DISPATCH_KEY' ? keys[0] : name === 'DISPATCH_KEY_2' ? keys[1] : undefined),
    { all: async () => keys },
  );
  const origin = globalThis.fetch;
  const probes: string[] = [];
  const requests: string[] = [];
  const credentials: string[] = [];
  let response: object = {};
  globalThis.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (/\/(?:usage|quota|credit-usage)$/u.test(path)) {
      probes.push(path);
      return Response.json(response);
    }
    const credential = new Headers(init?.headers).get('authorization') ?? '';
    credentials.push(credential);
    requests.push(provider === 'zhihu' ? path : credential);
    const result = { url: 'https://example.org/', title: 'test', content: 'sample' };
    return Response.json({ Code: 0, Data: { Items: [] }, results: [result], success: true, data: { web: [result] } });
  };
  try {
    const providers = createProviders({ settings, resolveKey });
    await run({
      probes,
      requests,
      credentials,
      quota: async (body, slot, now = Date.now()) => {
        response = body;
        return fetchProviderQuota(provider, { settings, resolveKey, providers: undefined, slot, cacheTtlMs: 0, now: () => now });
      },
      search: async (query) => {
        const entry = providers[provider];
        if (!entry.search) throw new Error('Expected search provider');
        return entry.search({ query });
      },
    });
  } finally {
    globalThis.fetch = origin;
  }
}

test.describe('额度读数与业务请求', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('单个凭据耗尽时改用下一凭据，更新读数后恢复首选凭据', async () => {
    await exercise('tavily', ['dispatch-a', 'dispatch-b'], async ({ probes, requests, quota, search }) => {
      await quota({ key: { usage: 10, limit: 10 }, account: { plan_usage: 1, plan_limit: 100 } }, 1);
      await search('first');
      expect(requests).toEqual(['Bearer dispatch-b']);
      await quota({ key: { usage: 1, limit: 10 } });
      await search('second');
      expect(requests).toEqual(['Bearer dispatch-b', 'Bearer dispatch-a']);
      expect(probes).toHaveLength(2);
    });
  });

  test('套餐耗尽仅在明确禁止按量付费时暂停，未知余额不阻止请求', async () => {
    await exercise('tavily', ['dispatch-plan', 'dispatch-other'], async ({ requests, quota, search }) => {
      const plan = { plan_usage: 10, plan_limit: 10 };
      await quota({ account: { ...plan, paygo_enabled: false } });
      await search('one');
      await quota({ account: plan }, 1);
      await search('two');
      expect(requests).toEqual(['Bearer dispatch-other', 'Bearer dispatch-plan']);
    });
  });

  test('不向已无积分的 Firecrawl 发送请求，过期读数不阻止恢复', async () => {
    await exercise('firecrawl', ['dispatch-fc'], async ({ requests, quota, search }) => {
      const empty = { data: { remainingCredits: 0 } };
      await quota(empty);
      const refused = await search('empty').catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: 'WEB_RATE_LIMITED' });
      expect(requests).toHaveLength(0);
      await quota(empty, 1, Date.now() - 61_000);
      await search('expired');
      expect(requests).toEqual(['Bearer dispatch-fc']);
    });
  });

  test('知乎站内额度用完时，全网搜索仍可用，站内补搜和站点限定查询均不发出', async () => {
    await exercise('zhihu', ['dispatch-zh'], async ({ requests, quota, search }) => {
      await quota(
        {
          Data: [
            { APIID: 'global_search', RemainingQuota: 10 },
            { APIID: 'zhihu_search', RemainingQuota: 0 },
          ],
        },
        1,
      );
      await search('中文查询');
      const refused = await search('site:zhihu.com 另一条查询').catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: 'WEB_RATE_LIMITED' });
      expect(requests).toEqual(['/api/v1/content/global_search']);
    });
  });

  test('知乎额度按凭据隔离，北京时间跨日后恢复请求', async () => {
    const yesterday = Date.now() - 86_400_000;
    const exhausted = { Data: [{ APIID: 'global_search', RemainingQuota: 0 }] };
    await exercise('zhihu', ['dispatch-yesterday'], async ({ requests, quota, search }) => {
      await quota(exhausted, 1, yesterday);
      await search('today');
      expect(requests).toEqual(['/api/v1/content/global_search']);
    });
    await exercise('zhihu', ['dispatch-zh1', 'dispatch-zh2'], async ({ requests, credentials, quota, search }) => {
      await quota(exhausted);
      await quota({ Data: [{ APIID: 'global_search', RemainingQuota: 30 }] }, 2);
      await search('today');
      expect(requests).toEqual(['/api/v1/content/global_search']);
      expect(credentials).toEqual(['Bearer dispatch-zh2']);
    });
  });

  test('空白凭据不请求余额接口', async () => {
    await exercise('tavily', ['   '], async ({ probes, quota }) => {
      const result = await quota({}, 1);
      expect(result).toMatchObject({ status: 'unconfigured' });
      expect(probes).toHaveLength(0);
    });
  });
});
