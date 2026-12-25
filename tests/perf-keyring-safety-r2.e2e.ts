import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'e2e';
import { createMultiKeyProvider } from '../src/keyring.ts';
import { createProbe } from '../src/probe.ts';

async function rejectionOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return error;
  }
}

interface Harness {
  search: (request: { query: string }, signal?: AbortSignal) => Promise<{ sources: { url: string }[] }>;
  calls: number;
  now: number;
  healthyKey: string | undefined;
}

function createHarness(keyCount: number): Harness {
  const keys = Array.from({ length: keyCount }, (_value, index) => `safety-key-${index + 1}`);
  const harness: Harness = {
    calls: 0,
    now: 1_000_000,
    healthyKey: undefined,
    search: async () => ({ sources: [] }),
  };
  const base = {
    available: () => true,
    ready: async () => true,
    async search() {
      return { sources: [] as { url: string }[] };
    },
  };
  const wrapped = createMultiKeyProvider({
    provider: base,
    factory: (key: string) => ({
      ...base,
      async search() {
        harness.calls += 1;
        await delay(10);
        if (key !== harness.healthyKey) throw Object.assign(new Error(`unauthorized credential ${key}`), { status: 401 });
        return { sources: [{ url: 'https://example.com/recovered' }] };
      },
    }),
    resolveKeys: async () => keys,
    slots: new AsyncLocalStorage<{ slot: number | undefined }>(),
    clock: () => harness.now,
  });
  harness.search = wrapped.search.bind(wrapped);
  return harness;
}

test.describe('Key 冷却公开行为安全契约', { platforms: ['node'], tags: ['keyring'] }, () => {
  test('正常单 Key 成功请求只调用一次上游', async () => {
    const harness = createHarness(1);
    harness.healthyKey = 'safety-key-1';
    const result = await harness.search({ query: 'healthy' });
    expect(result.sources[0]?.url).toBe('https://example.com/recovered');
    expect(harness.calls).toBe(1);
  });

  test('单 Key 鉴权失败进入冷却后，到期恢复成功', async () => {
    const harness = createHarness(1);
    const first = await rejectionOf(() => harness.search({ query: 'first' }));
    expect(first !== undefined).toBe(true);
    expect(harness.calls).toBe(1);

    harness.now += 60_000;
    const second = await rejectionOf(() => harness.search({ query: 'cooldown' }));
    expect(second !== undefined).toBe(true);
    expect(second).toMatchObject({ code: 'WEB_RATE_LIMITED' });
    expect(harness.calls).toBe(1);

    harness.now += 30 * 60_000;
    harness.healthyKey = 'safety-key-1';
    const recovered = await harness.search({ query: 'recovered' });
    expect(recovered.sources[0]?.url).toBe('https://example.com/recovered');
    expect(harness.calls).toBe(2);
  });
});

test.describe('健康探测并发合并', { platforms: ['node'], tags: ['probe'] }, () => {
  test('同一 provider 的并发探测只调用一次上游，完成后不缓存并允许失败后重试', async () => {
    let calls = 0;
    let shouldFail = false;
    const provider = {
      available: () => true,
      ready: async () => true,
      async search() {
        calls += 1;
        await delay(30);
        if (shouldFail) throw Object.assign(new Error('probe failed'), { code: 'WEB_PROVIDER_ERROR' });
        return { sources: [{ url: 'https://example.com/probe' }] };
      },
    };
    const probe = createProbe({ providers: { tavily: provider }, settings: () => ({ requestTimeoutMs: 5_000 }) });
    const results = await Promise.all(Array.from({ length: 20 }, () => probe('tavily', 'search')));
    expect(calls).toBe(1);
    expect(results.every((result) => result['ok'] === true && result['count'] === 1)).toBe(true);

    await probe('tavily', 'search');
    expect(calls).toBe(2);

    shouldFail = true;
    const failures = await Promise.allSettled(Array.from({ length: 20 }, () => probe('tavily', 'search')));
    expect(calls).toBe(3);
    expect(failures.every((result) => result.status === 'rejected')).toBe(true);
    await rejectionOf(() => probe('tavily', 'search'));
    expect(calls).toBe(4);
  });

  test('探测超时保持取消错误语义，清理在途状态并允许随后成功', async () => {
    let calls = 0;
    let shouldTimeout = true;
    const provider = {
      available: () => true,
      ready: async () => true,
      async search(_request: { query: string; maxResults?: number }, signal?: AbortSignal) {
        calls += 1;
        if (shouldTimeout) {
          await new Promise<never>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(Object.assign(new Error('probe aborted'), { name: 'AbortError' })), {
              once: true,
            });
          });
        }
        return { sources: [{ url: 'https://example.com/after-timeout' }] };
      },
    };
    const probe = createProbe({ providers: { tavily: provider }, settings: () => ({ requestTimeoutMs: 1 }) });
    const timeoutError = await rejectionOf(() => probe('tavily', 'search'));
    expect(timeoutError !== null && typeof timeoutError === 'object' && 'message' in timeoutError && timeoutError.message).toBe(
      'tavily search timed out after 1000 ms',
    );
    expect(calls).toBe(1);

    shouldTimeout = false;
    const recovered = await probe('tavily', 'search');
    expect(recovered['ok']).toBe(true);
    expect(recovered['count']).toBe(1);
    expect(calls).toBe(2);
  });
});
