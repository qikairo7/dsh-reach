import assert from 'node:assert/strict';
import { test } from 'e2e';
import { fresh, register, resultUrl, start, withNetwork } from './support/quota-host.ts';

function zhihuBalance(reading: object, remaining: number) {
  assert.partialDeepStrictEqual(reading, {
    ok: true,
    global: { remaining },
    site: { remaining: 100 },
    freeEligible: { global: remaining > 0, site: true },
    timeZone: 'Asia/Shanghai',
  });
}

test.describe('知乎共享配额与搜索凭据', { platforms: ['node'], tags: ['smoke', 'audit-quota'] }, () => {
  test('同一凭据的全网余额从 50 降至 10 后，滞后上报 100 不增加可用额度', { tags: ['good'] }, async () => {
    await withNetwork(async (state) => {
      const host = await register(state, () => 'fixture-lag', { searchProvider: 'zhihu' });
      for (const [offset, reported, expected] of [
        [0, 50, 50],
        [60_000, 10, 10],
        [120_000, 100, 10],
      ]) {
        state.now = start + offset;
        state.remaining = reported;
        zhihuBalance(await host.quota('zhihu'), expected);
      }
      state.now += 1_000;
      const cached = await host.quota('zhihu');
      zhihuBalance(cached, 10);
      assert.partialDeepStrictEqual(cached, { cached: true });
      assert.deepEqual(state.probes, Array(3).fill('/api/v1/quota fixture-lag'));
    });
  });

  test('另一凭据降低共享额度后，缓存命中与双方重新查询都保留较低值', { tags: ['good'] }, async () => {
    await withNetwork(async (state) => {
      state.now += 86_400_000;
      const a = await register(state, () => 'fixture-shared-a', { searchProvider: 'zhihu' });
      const b = await register(state, () => 'fixture-shared-b', { searchProvider: 'zhihu' });
      zhihuBalance(await a.quota('zhihu'), 100);
      state.now += 1_000;
      state.remaining = 50;
      zhihuBalance(await b.quota('zhihu'), 50);
      state.remaining = 100;
      const cached = await a.quota('zhihu');
      zhihuBalance(cached, 50);
      assert.partialDeepStrictEqual(cached, { cached: true });
      assert.equal(state.probes.length, 2);
      state.now += 60_000;
      zhihuBalance(await a.quota('zhihu'), 50);
      zhihuBalance(await b.quota('zhihu'), 50);
      assert.deepEqual(
        state.probes,
        ['a', 'b', 'a', 'b'].map((id) => '/api/v1/quota fixture-shared-' + id),
      );
    });
  });

  test('全网额度按较低值更新，站内额度独立，北京时间零点后恢复，非官方地址不出网', async () => {
    await withNetwork(async (state) => {
      const midnight = Date.UTC(2042, 0, 3, 16);
      state.now = midnight - 180_000;
      const key = () => 'fixture-period-a';
      const a = await register(state, key, { searchProvider: 'zhihu' });
      const b = await register(state, () => 'fixture-period-b', { searchProvider: 'zhihu' });
      state.remaining = 50;
      zhihuBalance(await a.quota('zhihu'), 50);
      state.now += 60_000;
      state.remaining = 20;
      zhihuBalance(await a.quota('zhihu'), 20);
      state.now += 60_000;
      state.remaining = 10;
      zhihuBalance(await b.quota('zhihu'), 10);
      state.remaining = 100;
      zhihuBalance(await a.quota('zhihu'), 10);
      state.remaining = 100;
      zhihuBalance(await a.quota('zhihu'), 10);
      const other = await register(state, key, { searchProvider: 'zhihu', zhihuBaseURL: 'https://other.example' });
      assert.partialDeepStrictEqual(await other.quota('zhihu'), { ok: false, status: 'rejected' });
      assert.deepEqual(state.probes, [
        '/api/v1/quota fixture-period-a',
        '/api/v1/quota fixture-period-a',
        '/api/v1/quota fixture-period-b',
        '/api/v1/quota fixture-period-a',
      ]);
      state.now = midnight - 1;
      zhihuBalance(await a.quota('zhihu'), 10);
      state.now = midnight;
      zhihuBalance(await a.quota('zhihu'), 100);
      assert.equal(state.probes.length, 5);
      const isolated = await register(state, key, {
        searchProvider: 'zhihu',
        zhihuBaseURL: 'https://developer.zhihu.com///',
      });
      state.now += 60_000;
      state.remaining = 50;
      zhihuBalance(await isolated.quota('zhihu'), 50);
      state.remaining = 100;
      zhihuBalance(await isolated.quota('zhihu'), 50);
      assert.partialDeepStrictEqual(await isolated.quota('zhihu'), { cached: true });
      assert.equal(state.probes.length, 6);
      assert.deepEqual(state.probes.slice(5), ['/api/v1/quota fixture-period-a']);
    });
  });

  test('知乎搜索成功后全网与站内槽位都重新查询，其他来源仍命中缓存', async () => {
    await withNetwork(async (state) => {
      state.now = Date.UTC(2042, 0, 5, 4);
      const host = await register(state, () => 'fixture-family', { searchProvider: 'zhihu' });
      for (const id of ['zhihu', 'zhihu-site'] as const) zhihuBalance(await host.quota(id, 1), 100);
      fresh(await host.quota('firecrawl', 1), 100);
      assert.equal((await host.search('zhihu')).sources[0]?.url, resultUrl);
      assert.deepEqual(state.searches, ['/api/v1/content/global_search fixture-family']);
      state.remaining = 75;
      for (const id of ['zhihu', 'zhihu-site'] as const) {
        state.now += 1_000;
        zhihuBalance(await host.quota(id, 1), 75);
      }
      state.now += 1_000;
      assert.partialDeepStrictEqual(await host.quota('firecrawl', 1), { remaining: 100, cached: true });
      assert.equal(state.probes.length, 5);
    });
  });

  test('公开余额响应在服务商超额上报用量时保持非负', async () => {
    await withNetwork(async (state) => {
      state.now = Date.UTC(2042, 0, 6, 4);
      state.remaining = -20;
      const host = await register(state, () => 'fixture-nonnegative', { searchProvider: 'tavily' });
      fresh(await host.quota('tavily'), 0);
      assert.deepEqual(state.probes, ['/usage fixture-nonnegative']);
      state.now += 3_000;
      const cached = await host.quota('tavily');
      assert.partialDeepStrictEqual(cached, { remaining: 0, cached: true });
      assert.deepEqual(state.probes, ['/usage fixture-nonnegative']);
      assert.deepEqual(state.searches, []);
    });
  });
});
