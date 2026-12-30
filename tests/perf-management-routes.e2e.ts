import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'e2e';
import { register, withNetwork, type HttpEndpointResult, type Provider, type Scenario } from './support/quota-host.ts';

interface QuotaEntry {
  readonly ok?: boolean;
  readonly providerId?: string;
  readonly remaining?: number;
  readonly code?: string;
  readonly message?: string;
  readonly global?: { readonly remaining?: number };
}

interface ManagementBody {
  readonly ok?: boolean;
  readonly providers?: Record<string, QuotaEntry>;
}

const CONCURRENCY_NOW = Date.UTC(2042, 1, 1, 4);
const DISCONNECT_NOW = Date.UTC(2042, 1, 2, 4);
const ISOLATION_NOW = Date.UTC(2042, 1, 3, 4);
const CACHE_NOW = Date.UTC(2042, 1, 4, 4);

function parseManagement(response: HttpEndpointResult): ManagementBody {
  assert.equal(response.status, 200);
  const contentType = response.headers['content-type'];
  assert.ok(typeof contentType === 'string' && contentType.includes('application/json'));
  return JSON.parse(response.body) as ManagementBody;
}

function countProbes(state: Scenario, path: string): number {
  return state.probes.filter((entry) => entry.startsWith(path + ' ')).length;
}

function providerPayload(provider: Provider) {
  if (provider === 'tavily') {
    return { key: { usage: 10, limit: 100 }, account: { plan_usage: 10, plan_limit: 100 } };
  }
  if (provider === 'firecrawl') {
    return { data: { remainingCredits: 77, planCredits: 100 } };
  }
  if (provider === 'tinyfish') {
    return { available_balance: 12.5, currency: 'USD' };
  }
  if (provider === 'zhihu' || provider === 'zhihu-site') {
    return {
      Data: [
        { APIID: 'global_search', RemainingQuota: 55, TotalQuota: 100, TotalUsed: 45 },
        { APIID: 'zhihu_search', RemainingQuota: 66, TotalQuota: 100, TotalUsed: 34 },
      ],
    };
  }
  throw new Error('unexpected provider ' + provider);
}

function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

test.describe('管理路由批量额度并发与断连取消', { platforms: ['node'] }, () => {
  test('非 slot 批量查询并发执行、去重重复 id 且保留各来源正确额度值', { tags: ['smoke'] }, async () => {
    await withNetwork(async (state) => {
      state.now = CONCURRENCY_NOW;
      const calls: Provider[] = [];
      state.respond = async ({ provider, init }) => {
        calls.push(provider);
        await wait(800, init?.signal);
        return Response.json(providerPayload(provider));
      };
      const credential = 'fixture-management-concurrency-' + randomUUID();
      const host = await register(state, () => credential);
      state.now += 120_000;
      const startedAt = performance.now();
      const response = await host.management({
        providerIds: ['tavily', 'firecrawl', 'zhihu', 'tinyfish', 'tavily'],
      });
      const elapsed = performance.now() - startedAt;
      const body = parseManagement(response);
      assert.equal(body.ok, true);
      const providers = body.providers ?? {};
      assert.deepEqual(Object.keys(providers).sort(), ['firecrawl', 'tavily', 'tinyfish', 'zhihu']);
      assert.equal(providers.tavily?.ok, true);
      assert.equal(providers.tavily?.remaining, 90);
      assert.equal(providers.firecrawl?.ok, true);
      assert.equal(providers.firecrawl?.remaining, 77);
      assert.equal(providers.zhihu?.ok, true);
      assert.equal(providers.zhihu?.global?.remaining, 55);
      assert.equal(providers.tinyfish?.ok, true);
      assert.equal(providers.tinyfish?.remaining, 12.5);
      assert.equal(calls.length, 4);
      assert.equal(state.probes.length, 4);
      assert.ok(elapsed < 800 * 2.2, '批量查询耗时 ' + elapsed + ' ms，超过并发预算');
    });
  });

  test('真实 HTTP 客户端断开时中止上游请求并停止派发剩余来源', async () => {
    await withNetwork(async (state) => {
      state.now = DISCONNECT_NOW;
      const calls: Provider[] = [];
      let aborted = 0;
      const threeStarted = Promise.withResolvers<void>();
      const allAborted = Promise.withResolvers<void>();
      state.respond = async ({ provider, init }) => {
        calls.push(provider);
        if (calls.length === 3) threeStarted.resolve();
        try {
          await wait(1500, init?.signal);
        } catch (error) {
          aborted += 1;
          if (aborted === 3) allAborted.resolve();
          throw error;
        }
        return Response.json(providerPayload(provider));
      };
      const credential = 'fixture-management-disconnect-' + randomUUID();
      const host = await register(state, () => credential);
      state.now += 120_000;
      const controller = new AbortController();
      const startedAt = performance.now();
      const pending = host.management(
        { providerIds: ['tavily', 'firecrawl', 'tinyfish', 'zhihu', 'zhihu-site', 'exa'] },
        { signal: controller.signal },
      );
      const outcome = pending.then(
        () => 'resolved',
        () => 'aborted',
      );
      const started = await withTimeout(
        threeStarted.promise.then(() => true),
        500,
        false,
      );
      assert.equal(started, true, '三个上游请求未在预算内启动');
      assert.equal(calls.length, 3);
      const abortAt = performance.now();
      controller.abort();
      const [clientOutcome, upstreamOutcome] = await Promise.all([
        withTimeout(outcome, 500, 'timeout'),
        withTimeout(
          allAborted.promise.then(() => true),
          500,
          false,
        ),
      ]);
      const settleAfterAbortMs = performance.now() - abortAt;
      assert.equal(clientOutcome, 'aborted');
      assert.equal(upstreamOutcome, true);
      assert.ok(settleAfterAbortMs < 500, '断开后取消耗时 ' + settleAfterAbortMs + ' ms，超过 500 ms 预算');
      assert.ok(performance.now() - startedAt < 900, '断开场景总耗时超过 900 ms 预算');
      await wait(60);
      assert.equal(calls.length, 3);
      assert.equal(aborted, 3);
      assert.equal(state.probes.length, 3);
    });
  });

  test('单个来源网络拒绝或 HTTP 500 不影响其余来源且不泄露凭据', async () => {
    await withNetwork(async (state) => {
      state.now = ISOLATION_NOW;
      const fakeKey = 'fixture-management-secret';
      state.respond = async ({ provider }) => {
        if (provider === 'tavily') {
          throw new Error('connect ECONNREFUSED ' + fakeKey);
        }
        if (provider === 'firecrawl') {
          return new Response(JSON.stringify({ error: 'upstream echoed ' + fakeKey }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          });
        }
        return Response.json({ available_balance: 12.5, currency: 'USD' });
      };
      const credential = fakeKey + '-' + randomUUID();
      const host = await register(state, () => credential);
      state.now += 120_000;
      const response = await host.management({ providerIds: ['tavily', 'firecrawl', 'tinyfish'] });
      const body = parseManagement(response);
      assert.equal(body.ok, true);
      const providers = body.providers ?? {};
      for (const id of ['tavily', 'firecrawl'] as const) {
        const entry = providers[id];
        assert.ok(entry !== undefined);
        assert.equal(entry.ok, false);
        assert.equal(entry.providerId, id);
        assert.equal(typeof entry.code, 'string');
        assert.equal(typeof entry.message, 'string');
        assert.ok(String(entry.message).length > 0);
        assert.ok(!String(entry.message).includes(fakeKey));
      }
      assert.ok(!response.body.includes(fakeKey));
      assert.ok(!response.body.includes('upstream echoed'));
      assert.equal(providers.tinyfish?.ok, true);
      assert.equal(providers.tinyfish?.remaining, 12.5);
      assert.equal(state.probes.length, 3);
    });
  });

  test('保留 3s 短缓存与知乎额度读取契约', async () => {
    await withNetwork(async (state) => {
      state.now = CACHE_NOW;
      state.remaining = 90;
      const credential = 'fixture-management-cache-' + randomUUID();
      const host = await register(state, () => credential);
      state.now += 120_000;
      const first = parseManagement(await host.management({ providerIds: ['tavily', 'zhihu'] }));
      assert.equal(countProbes(state, '/usage'), 1, '首次查询应只读取一次 Tavily 额度');
      assert.equal(countProbes(state, '/api/v1/quota'), 1, '首次查询应只读取一次知乎额度');
      assert.equal(first.providers?.tavily?.ok, true);
      assert.equal(first.providers?.tavily?.remaining, 90);
      assert.equal(first.providers?.zhihu?.ok, true);
      assert.equal(first.providers?.zhihu?.global?.remaining, 90);
      state.now += 1_000;
      const second = parseManagement(await host.management({ providerIds: ['tavily', 'zhihu'] }));
      assert.equal(second.providers?.tavily?.ok, true);
      assert.equal(second.providers?.zhihu?.ok, true);
      assert.equal(countProbes(state, '/usage'), 1, '1 秒内再次查询应命中 Tavily 缓存');
      assert.equal(countProbes(state, '/api/v1/quota'), 1, '1 秒内再次查询应命中知乎缓存');
      state.now += 3_000;
      const third = parseManagement(await host.management({ providerIds: ['tavily'] }));
      assert.equal(countProbes(state, '/usage'), 1, '3 秒短缓存窗口内不应重新读取 Tavily 额度');
      assert.partialDeepStrictEqual(third.providers?.tavily, { ok: true, remaining: 90 });
    });
  });
});
