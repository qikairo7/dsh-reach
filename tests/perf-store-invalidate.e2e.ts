import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { Readable } from 'node:stream';
import { test } from 'e2e';
import { endpoints, fresh, quotaBody, register, resultUrl, withNetwork, type QuotaHost, type Scenario } from './support/quota-host.ts';

async function withDirectQuota(state: Scenario, run: () => Promise<QuotaHost>) {
  const lookup = dns.lookup;
  const request = https.request;
  const direct: string[] = [];
  const approved = new Map([
    ['api.tavily.com', ['203.0.113.42', '203.0.113.43']],
    ['api.firecrawl.dev', ['203.0.113.54', '203.0.113.55']],
  ]);
  try {
    Object.assign(dns, {
      async lookup(hostname: string) {
        const addresses = approved.get(hostname);
        assert.ok(addresses);
        return addresses.map((address) => ({ address, family: 4 }));
      },
    });
    syncBuiltinESMExports();
    Object.assign(https, {
      request(options: https.RequestOptions, callback: (message: Readable) => void) {
        const path = String(options.path);
        direct.push(path);
        const provider = endpoints.get(path);
        assert.ok(provider === 'tavily' || provider === 'firecrawl');
        const hostname = provider === 'tavily' ? 'api.tavily.com' : 'api.firecrawl.dev';
        assert.equal(options.hostname, hostname);
        const connect = options.lookup;
        assert.ok(connect, '直连必须复用已检查的地址');
        const addresses = approved.get(hostname);
        assert.ok(addresses);
        const all = direct.length % 2 === 1;
        assert.ok(options.headers && 'authorization' in options.headers);
        assert.equal(options.headers.authorization, 'Bearer fixture-matrix');
        state.probes.push(path + ' fixture-matrix');
        const message = Object.assign(Readable.from([Buffer.from(JSON.stringify(quotaBody(provider, state.remaining)))]), {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
        });
        return {
          on: () => undefined,
          end: () =>
            connect(hostname, { all }, (error, address, family) => {
              assert.ifError(error);
              if (all)
                assert.deepEqual(
                  address,
                  addresses.map((ip) => ({ address: ip, family: 4 })),
                );
              else assert.deepEqual([address, family], [addresses[0], 4]);
              queueMicrotask(() => callback(message));
            }),
        };
      },
    });
    const host = await run();
    approved.set('api.tavily.com', ['127.0.0.1']);
    state.now += 60_000;
    const calls = direct.length;
    assert.partialDeepStrictEqual(await host.quota('tavily'), { ok: false, code: 'WEB_PRIVATE_URL' });
    assert.equal(direct.length, calls);
    assert.equal(direct.filter((path) => path === '/usage').length, 18);
    assert.equal(direct.filter((path) => path === '/v2/team/credit-usage').length, 1);
  } finally {
    dns.lookup = lookup;
    https.request = request;
    syncBuiltinESMExports();
  }
}

test.describe('消费后的配额缓存范围', { platforms: ['node'], tags: ['smoke', 'audit-keyring'] }, () => {
  test('一次搜索只刷新同凭据在三种网络模式下的默认余额和全部 8 个槽位', async () => {
    await withNetwork(async (state) => {
      await withDirectQuota(state, async () => {
        const hosts: QuotaHost[] = [];
        for (const mode of ['auto', 'host', 'direct'] as const) {
          hosts.push(await register(state, () => 'fixture-matrix', { mode, searchProvider: 'tavily' }));
        }
        const other = await register(state, () => 'fixture-other', { searchProvider: 'tavily' });
        const slots = [undefined, 1, 2, 3, 4, 5, 6, 7, 8];
        const readAll = async (expected: number, cached: boolean) => {
          for (const slot of slots) {
            state.now += 1_000;
            for (const host of hosts) {
              const reading = await host.quota('tavily', slot);
              if (cached) assert.partialDeepStrictEqual(reading, { remaining: expected, cached: true });
              else fresh(reading, expected);
            }
          }
        };
        fresh(await other.quota('tavily', 1), 100);
        for (const host of hosts) fresh(await host.quota('firecrawl', 1), 100);
        await readAll(100, false);
        state.remaining = 90;
        await readAll(100, true);
        assert.equal(state.probes.length, 31);
        assert.equal((await hosts[0].search('tavily')).sources[0]?.url, resultUrl);
        assert.deepEqual(state.searches, ['/search fixture-matrix']);
        await readAll(90, false);
        await readAll(90, true);
        for (const host of hosts) assert.partialDeepStrictEqual(await host.quota('firecrawl', 1), { remaining: 100, cached: true });
        assert.partialDeepStrictEqual(await other.quota('tavily', 1), { remaining: 100, cached: true });
        assert.equal(state.probes.length, 58);
        return hosts[2];
      });
    });
  });

  test('空凭据和越界槽位不发出查询，也不清除已配置凭据的读数', async () => {
    await withNetwork(async (state) => {
      const host = await register(state, () => 'fixture-configured', { searchProvider: 'tavily' });
      const empty = await register(state, () => undefined, { searchProvider: 'tavily' });
      fresh(await host.quota('tavily', 1), 100);
      assert.partialDeepStrictEqual(await empty.quota('tavily', 1), { ok: false, status: 'unconfigured' });
      for (const slot of [9, 10]) assert.partialDeepStrictEqual(await empty.quota('tavily', slot), { ok: false, status: 'rejected' });
      state.now += 3_000;
      assert.partialDeepStrictEqual(await host.quota('tavily', 1), { remaining: 100, cached: true });
      assert.deepEqual(state.probes, ['/usage fixture-configured']);
      assert.deepEqual(state.searches, []);
    });
  });

  test('消费后重新读取的余额在第 59 999 毫秒仍有效，第 60 000 毫秒刷新后可再次失效', async () => {
    await withNetwork(async (state) => {
      const host = await register(state, () => 'fixture-boundary', { searchProvider: 'tavily' });
      fresh(await host.quota('tavily', 1), 100);
      assert.equal((await host.search('tavily')).sources[0]?.url, resultUrl);
      state.remaining = 5;
      fresh(await host.quota('tavily', 1), 5);
      state.remaining = 8;
      state.now += 59_999;
      assert.partialDeepStrictEqual(await host.quota('tavily', 1), { remaining: 5, cached: true });
      assert.equal(state.probes.length, 2);
      state.now += 1;
      fresh(await host.quota('tavily', 1), 8);
      assert.equal((await host.search('tavily', 'second consumption')).sources[0]?.url, resultUrl);
      state.remaining = 7;
      fresh(await host.quota('tavily', 1), 7);
      assert.equal(state.probes.length, 4);
      assert.deepEqual(state.searches, Array(2).fill('/search fixture-boundary'));
    });
  });
});

test.describe('配额失效性能', { platforms: ['node'], tags: ['perf'] }, () => {
  test('600 个知乎凭据消费后，20 次搜索的总耗时低于等次数缓存读取的 8 倍', { tags: ['good'] }, async () => {
    await withNetwork(async (state) => {
      let index = 0;
      const seed = await register(state, () => 'fixture-load-' + index, { searchProvider: 'zhihu' });
      for (; index < 600; index += 1) {
        assert.equal((await seed.search('zhihu', 'load ' + index)).sources[0]?.url, resultUrl);
      }
      assert.equal(new Set(state.searches).size, 600);
      const consumer = await register(state, () => 'fixture-budget', { searchProvider: 'tavily' });
      const reader = await register(state, () => 'fixture-control', { searchProvider: 'tavily' });
      fresh(await reader.quota('tavily', 1), 100);
      fresh(await consumer.quota('tavily', 1), 100);
      let searchMs = 0;
      let readMs = 0;
      for (let iteration = 0; iteration < 23; iteration += 1) {
        state.now += 1_000;
        state.remaining -= 1;
        const beforeSearch = performance.now();
        const result = await consumer.search('tavily', 'consume ' + iteration);
        const afterSearch = performance.now();
        const cached = await reader.quota('tavily', 1);
        const afterRead = performance.now();
        if (iteration >= 3) {
          searchMs += afterSearch - beforeSearch;
          readMs += afterRead - afterSearch;
          assert.partialDeepStrictEqual(cached, { remaining: 100, cached: true });
        }
        assert.equal(result.sources[0]?.url, resultUrl);
        fresh(await consumer.quota('tavily', 1), 99 - iteration);
      }
      assert.equal(state.probes.length, 25);
      assert.deepEqual(state.searches.slice(600), Array(23).fill('/search fixture-budget'));
      assert.ok(readMs > 0);
      assert.ok(searchMs / readMs < 8, '搜索耗时 ' + searchMs + ' ms，读取耗时 ' + readMs + ' ms');
    });
  });
});
