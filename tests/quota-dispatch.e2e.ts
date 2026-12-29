import assert from 'node:assert/strict';
import { test } from 'e2e';
import { register, resultUrl, withNetwork, type Scenario } from './support/quota-host.ts';

function slotCredential(credentials: Readonly<Record<string, string>>) {
  return (reference?: string) => (reference === undefined ? undefined : credentials[reference]);
}

async function withProtocol(reply: (path: string, key: string) => object | undefined, run: (state: Scenario) => Promise<void>) {
  await withNetwork(async (state) => {
    const inherited = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      const key = headers.get('authorization')?.replace(/^Bearer /u, '') ?? headers.get('x-api-key') ?? '';
      const body = reply(path, key);
      if (body === undefined) return inherited(input, init);
      if (path === '/v2/search') state.searches.push(`${path} ${key}`);
      else state.probes.push(`${path} ${key}`);
      return Response.json(body);
    };
    const originalNow = Date.now;
    Date.now = () => state.now;
    try {
      await run(state);
    } finally {
      Date.now = originalNow;
      globalThis.fetch = inherited;
    }
  });
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the search request to fail');
}

test.describe('额度读数与业务请求', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('单个凭据耗尽时改用下一凭据，更新读数后恢复首选凭据', async () => {
    let usage: object = { key: { usage: 10, limit: 10 }, account: { plan_usage: 1, plan_limit: 100 } };
    await withProtocol(
      (path) => (path === '/usage' ? usage : undefined),
      async (state) => {
        const host = await register(
          state,
          slotCredential({
            DSH_E2E_DISPATCH_KEYS: 'fixture-dispatch-a',
            DSH_E2E_DISPATCH_KEYS_2: 'fixture-dispatch-b',
          }),
          { searchProvider: 'tavily', credentialReference: 'DSH_E2E_DISPATCH_KEYS' },
        );
        await host.quota('tavily', 1);
        assert.equal((await host.search('tavily', 'first')).sources[0]?.url, resultUrl);
        assert.deepEqual(state.searches, ['/search fixture-dispatch-b']);
        usage = { key: { usage: 1, limit: 10 } };
        await host.quota('tavily');
        assert.equal((await host.search('tavily', 'second')).sources[0]?.url, resultUrl);
        assert.deepEqual(state.searches, ['/search fixture-dispatch-b', '/search fixture-dispatch-a']);
        assert.deepEqual(state.probes, ['/usage fixture-dispatch-a', '/usage fixture-dispatch-a']);
      },
    );
  });

  test('套餐耗尽仅在明确禁止按量付费时暂停，未知余额不阻止请求', async () => {
    let usage: object = { account: { plan_usage: 10, plan_limit: 10, paygo_enabled: false } };
    await withProtocol(
      (path) => (path === '/usage' ? usage : undefined),
      async (state) => {
        const host = await register(
          state,
          slotCredential({
            DSH_E2E_DISPATCH_KEYS: 'fixture-dispatch-plan',
            DSH_E2E_DISPATCH_KEYS_2: 'fixture-dispatch-other',
          }),
          { searchProvider: 'tavily', credentialReference: 'DSH_E2E_DISPATCH_KEYS' },
        );
        await host.quota('tavily');
        assert.equal((await host.search('tavily', 'one')).sources[0]?.url, resultUrl);
        usage = { account: { plan_usage: 10, plan_limit: 10 } };
        await host.quota('tavily', 1);
        assert.equal((await host.search('tavily', 'two')).sources[0]?.url, resultUrl);
        assert.deepEqual(state.searches, ['/search fixture-dispatch-other', '/search fixture-dispatch-plan']);
        assert.deepEqual(state.probes, ['/usage fixture-dispatch-plan', '/usage fixture-dispatch-plan']);
      },
    );
  });

  test('无积分时不发 Firecrawl 请求，额度刷新后恢复搜索', async () => {
    await withProtocol(
      (path) =>
        path === '/v2/search'
          ? { success: true, data: { web: [{ url: resultUrl, title: 'Quota', description: 'Quota result' }] } }
          : undefined,
      async (state) => {
        state.remaining = 0;
        const credential = 'fixture-dispatch-fc-' + process.pid + '-' + Math.random().toString(36).slice(2);
        const host = await register(state, () => credential, { searchProvider: 'firecrawl' });
        await host.quota('firecrawl');
        const paused = await rejection(host.search('firecrawl', 'empty'));
        assert.match(String(paused), /paused|quota|credit/u);
        assert.deepEqual(state.searches, []);
        state.now += 301_000;
        state.remaining = 100;
        assert.partialDeepStrictEqual(await host.quota('firecrawl'), { ok: true, remaining: 100 });
        assert.equal((await host.search('firecrawl', 'refreshed-balance')).sources[0]?.url, resultUrl);
        assert.deepEqual(state.searches, ['/v2/search ' + credential]);
        assert.deepEqual(state.probes, ['/v2/team/credit-usage ' + credential, '/v2/team/credit-usage ' + credential]);
      },
    );
  });

  test('知乎站内额度用完时，全网搜索仍可用，站内补搜和站点限定查询均不发出', async () => {
    const balance = {
      Data: [
        { APIID: 'global_search', RemainingQuota: 10 },
        { APIID: 'zhihu_search', RemainingQuota: 0 },
      ],
    };
    await withProtocol(
      (path) => (path === '/api/v1/quota' ? balance : undefined),
      async (state) => {
        const host = await register(state, () => 'fixture-dispatch-zh', { searchProvider: 'zhihu' });
        await host.quota('zhihu', 1);
        assert.equal((await host.search('zhihu', '中文查询')).sources[0]?.url, resultUrl);
        assert.deepEqual(state.searches, ['/api/v1/content/global_search fixture-dispatch-zh']);
        assert.match(String(await rejection(host.search('zhihu', 'site:zhihu.com 另一条查询'))), /paused|quota|site/u);
        assert.deepEqual(state.searches, ['/api/v1/content/global_search fixture-dispatch-zh']);
        assert.deepEqual(state.probes, ['/api/v1/quota fixture-dispatch-zh']);
      },
    );
  });

  test('知乎额度按凭据隔离，北京时间跨日后恢复请求', async () => {
    const midnight = Date.UTC(2042, 0, 3, 16);
    await withNetwork(async (state) => {
      state.now = midnight - 1;
      state.remaining = 0;
      const host = await register(state, () => 'fixture-dispatch-yesterday', { searchProvider: 'zhihu' });
      await host.quota('zhihu', 1);
      state.now = midnight;
      state.remaining = 30;
      assert.equal((await host.search('zhihu', 'today')).sources[0]?.url, resultUrl);
      assert.deepEqual(state.searches, ['/api/v1/content/global_search fixture-dispatch-yesterday']);
      assert.deepEqual(state.probes, ['/api/v1/quota fixture-dispatch-yesterday']);
    });
    await withNetwork(async (state) => {
      state.remaining = 0;
      const host = await register(
        state,
        slotCredential({
          DSH_E2E_DISPATCH_KEYS: 'fixture-dispatch-zh1',
          DSH_E2E_DISPATCH_KEYS_2: 'fixture-dispatch-zh2',
        }),
        { searchProvider: 'zhihu', credentialReference: 'DSH_E2E_DISPATCH_KEYS' },
      );
      await host.quota('zhihu');
      state.remaining = 30;
      await host.quota('zhihu', 2);
      assert.equal((await host.search('zhihu', 'today')).sources[0]?.url, resultUrl);
      assert.deepEqual(state.searches, ['/api/v1/content/global_search fixture-dispatch-zh2']);
      assert.deepEqual(state.probes, ['/api/v1/quota fixture-dispatch-zh1', '/api/v1/quota fixture-dispatch-zh2']);
    });
  });

  test('空白凭据不请求余额接口', async () => {
    await withNetwork(async (state) => {
      const host = await register(state, () => '   ', { searchProvider: 'tavily' });
      assert.partialDeepStrictEqual(await host.quota('tavily', 1), {
        ok: false,
        providerId: 'tavily',
        slot: 1,
        status: 'unconfigured',
      });
      assert.deepEqual(state.probes, []);
      assert.deepEqual(state.searches, []);
    });
  });
});
