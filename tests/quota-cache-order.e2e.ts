import assert from 'node:assert/strict';
import { test } from 'e2e';
import { fresh, quotaBody, register, resultUrl, withNetwork, type Provider, type QuotaHost, type Scenario } from './support/quota-host.ts';

async function withPendingQuota(
  state: Scenario,
  provider: Provider,
  slot: number | undefined,
  key: string,
  old: number,
  run: (host: QuotaHost, reply: () => Promise<void>) => Promise<void>,
) {
  const host = await register(state, () => key, { searchProvider: provider });
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  state.hold = { started: started.resolve, reply: response.promise };
  const early = host.quota(provider, slot);
  const release = () => response.resolve(Response.json(quotaBody(provider, old)));
  try {
    await Promise.race([started.promise, early.then(() => assert.fail('首个配额请求未发出'))]);
    await run(host, async () => {
      release();
      fresh(await early, old);
    });
  } finally {
    release();
    await early;
  }
}

test.describe('配额管理与实际搜索的请求顺序', { platforms: ['node'], tags: ['smoke'] }, () => {
  for (const slot of [undefined, 1]) {
    const scope = slot === undefined ? '默认凭据' : '槽位 1';
    for (const provider of ['tavily', 'firecrawl', 'tinyfish'] as const) {
      test(`${provider} ${scope} 的旧响应保留原值，后续读取均保留新余额`, async () => {
        await withNetwork(async (state) => {
          const key = 'fixture-order-' + provider + '-' + (slot ?? 'default');
          await withPendingQuota(state, provider, slot, key, 0, async (host, reply) => {
            state.remaining = 10;
            fresh(await host.quota(provider, slot), 10);
            state.now += 1_000;
            await reply();
            fresh(await host.quota(provider, slot), 10);
            state.now += 2_000;
            assert.partialDeepStrictEqual(await host.quota(provider, slot), { remaining: 10, cached: true });
            assert.equal(state.probes.length, 2);
          });
        });
      });
    }

    test(scope + ' 的旧响应在余额过期后返回，下一次查询重新取数', async () => {
      await withNetwork(async (state) => {
        const key = 'fixture-expiry-' + (slot ?? 'default');
        await withPendingQuota(state, 'tavily', slot, key, 0, async (host, reply) => {
          state.remaining = 10;
          fresh(await host.quota('tavily', slot), 10);
          state.now += 61_000;
          await reply();
          state.remaining = 12;
          fresh(await host.quota('tavily', slot), 12);
          state.now += 4_000;
          assert.partialDeepStrictEqual(await host.quota('tavily', slot), { remaining: 12, cached: true });
          assert.equal(state.probes.length, 3);
        });
      });
    });

    test(scope + ' 的查询期间搜索成功，旧余额不得写回', async () => {
      await withNetwork(async (state) => {
        const key = 'fixture-consume-' + (slot ?? 'default');
        await withPendingQuota(state, 'tavily', slot, key, 80, async (host, reply) => {
          assert.equal((await host.search('tavily')).sources[0]?.url, resultUrl);
          assert.deepEqual(state.searches, ['/search ' + key]);
          await reply();
          state.remaining = 7;
          fresh(await host.quota('tavily', slot), 7);
          state.now += 3_000;
          const cached = await host.quota('tavily', slot);
          assert.partialDeepStrictEqual(cached, { remaining: 7, cached: true });
          assert.deepEqual(state.probes, ['/usage ' + key, '/usage ' + key]);
        });
      });
    });
  }

  test('失效后的新余额先返回，旧在途响应随后返回也不得写回', async () => {
    await withNetwork(async (state) => {
      const key = 'fixture-invalidate-order-default';
      await withPendingQuota(state, 'tavily', undefined, key, 80, async (host, reply) => {
        assert.equal((await host.search('tavily')).sources[0]?.url, resultUrl);
        assert.deepEqual(state.searches, ['/search ' + key]);
        state.remaining = 7;
        fresh(await host.quota('tavily'), 7);
        await reply();
        const outer = await host.quota('tavily');
        assert.partialDeepStrictEqual(outer, { ok: true, remaining: 7 });
        assert.equal(Reflect.get(outer, 'cached'), undefined);
        assert.deepEqual(state.probes, ['/usage ' + key, '/usage ' + key]);
        state.now += 3_000;
        assert.partialDeepStrictEqual(await host.quota('tavily'), { remaining: 7, cached: true });
        assert.deepEqual(state.probes, ['/usage ' + key, '/usage ' + key]);
      });
    });
  });
});
