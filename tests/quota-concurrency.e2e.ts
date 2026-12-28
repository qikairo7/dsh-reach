import assert from 'node:assert/strict';
import { test } from 'e2e';
import { register, withNetwork } from './support/quota-host.ts';

test('知乎额度后发请求先返回时，迟到的旧低值不能覆盖管理路由余额或缓存', { platforms: ['node'], tags: ['smoke'] }, async () => {
  await withNetwork(async (state) => {
    const started = Promise.withResolvers<void>();
    const oldResponse = Promise.withResolvers<Response>();
    state.hold = { started: () => started.resolve(), reply: oldResponse.promise };
    const host = await register(state, () => 'fixture-quota-out-of-order', { searchProvider: 'zhihu' });
    const early = host.quota('zhihu');
    try {
      await Promise.race([started.promise, early.then(() => assert.fail('首个配额请求未发出'))]);
      state.remaining = 10;
      const latest = await host.quota('zhihu');
      oldResponse.resolve(Response.json({ Data: [{ APIID: 'global_search', RemainingQuota: 0, TotalQuota: 100, TotalUsed: 100 }] }));
      const late = await early;
      assert.partialDeepStrictEqual(latest, { ok: true, global: { remaining: 10 } });
      assert.partialDeepStrictEqual(late, { ok: true, global: { remaining: 10 } });
      const cached = await host.quota('zhihu');
      assert.partialDeepStrictEqual(cached, { ok: true, global: { remaining: 10 } });
      assert.equal(Reflect.get(cached, 'cached'), true);
      assert.equal(state.probes.length, 2);
      assert.deepEqual(state.searches, []);
    } finally {
      oldResponse.resolve(Response.json({ Data: [{ APIID: 'global_search', RemainingQuota: 0 }] }));
      await early.catch(() => undefined);
    }
  });
});
