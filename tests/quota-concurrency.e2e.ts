import { expect, test } from 'e2e';
import { fetchProviderQuota } from '../src/quota.ts';

test.describe('并发查询配额', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('后发请求先返回，迟到的旧低值不能覆盖当前余额或缓存', async () => {
    const original = globalThis.fetch;
    const started = Promise.withResolvers<void>();
    const first = Promise.withResolvers<Response>();
    const reply = (remaining: number) =>
      Response.json({
        Data: [{ APIID: 'global_search', RemainingQuota: remaining, TotalQuota: 100, TotalUsed: 100 - remaining }],
      });
    let requests = 0;
    globalThis.fetch = async () => {
      requests += 1;
      if (requests === 1) {
        started.resolve();
        return first.promise;
      }
      return reply(10);
    };
    const key = 'quota-out-of-order';
    const query = () =>
      fetchProviderQuota('zhihu', {
        settings: () => ({
          requestTimeoutMs: 30_000,
          zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL: 'https://developer.zhihu.com' },
        }),
        resolveKey: Object.assign(async () => key, { all: async () => [key] }),
        providers: undefined,
        now: () => Date.UTC(2025, 6, 14),
      });
    try {
      const early = query();
      await Promise.race([started.promise, early]);
      const latest = await query();
      first.resolve(reply(0));
      const expected = { global: { remaining: 10 } };
      expect(latest).toMatchObject(expected);
      expect(await early).toMatchObject(expected);
      expect(await query()).toMatchObject({ ...expected, cached: true });
      expect(requests).toBe(2);
    } finally {
      first.resolve(reply(0));
      globalThis.fetch = original;
    }
  });
});
