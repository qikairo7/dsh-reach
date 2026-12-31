import assert from 'node:assert/strict';
import { test } from 'e2e';
import { withDnsPromisesLookup } from './support/network-security-runtime.ts';
import { register, withNetwork } from './support/quota-host.ts';

test.describe('设置页来源连接检查', { platforms: ['node'], tags: ['providers', 'smoke'] }, () => {
  test('有效凭据能搜索，抓取使用公开探测页，响应不含凭据', async () => {
    await withNetwork(async (state) => {
      const secret = 'fixture-health-check';
      const host = await register(state, () => secret, { mode: 'host' });
      const search = await host.health({ providerId: 'tavily', capability: 'search' });
      assert.equal(search.status, 200);
      assert.partialDeepStrictEqual(JSON.parse(search.body), { ok: true, providerId: 'tavily', capability: 'search', count: 1 });
      assert.deepEqual(state.searches, ['/search ' + secret]);
      assert.ok(!search.body.includes(secret));
      const previous = globalThis.fetch;
      const calls: string[] = [];
      globalThis.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        calls.push(url.origin + url.pathname);
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(body.urls, ['https://example.com/']);
        return Response.json({ results: [{ url: 'https://example.com/', raw_content: 'Public example for reachability. '.repeat(10) }] });
      };
      try {
        const fetchResult = await withDnsPromisesLookup(
          (hostname) => {
            assert.equal(hostname, 'example.com');
            return [{ address: '203.0.113.10', family: 4 }];
          },
          () => host.health({ providerId: 'tavily', capability: 'fetch' }),
        );
        assert.equal(fetchResult.status, 200);
        assert.deepEqual(calls, ['https://api.tavily.com/extract']);
        assert.partialDeepStrictEqual(JSON.parse(fetchResult.body), { ok: true, providerId: 'tavily', capability: 'fetch' });
        assert.ok(!fetchResult.body.includes(secret));
      } finally {
        globalThis.fetch = previous;
      }
    });
  });
  test('错误来源、停用来源和非法能力均不发出请求，连续探测受限', async () => {
    await withNetwork(async (state) => {
      const host = await register(state, () => 'fixture-health-negative', { mode: 'host' });
      for (const [providerId, capability] of [
        ['absent', 'search'],
        ['exa', 'search'],
        ['tavily', 'unknown'],
      ]) {
        const response = await host.health({ providerId, capability });
        assert.equal(response.status, 200);
        assert.partialDeepStrictEqual(JSON.parse(response.body), { providerId, ok: false });
        assert.ok(!response.body.includes('fixture-health-negative'));
      }
      const blocked = await host.health({ providerId: 'tavily', capability: 'search' });
      assert.equal(blocked.status, 429);
      assert.partialDeepStrictEqual(JSON.parse(blocked.body), { ok: false, code: 'WEB_RATE_LIMITED' });
      assert.deepEqual(state.searches, []);
      assert.deepEqual(state.probes, []);
    });
  });
});
