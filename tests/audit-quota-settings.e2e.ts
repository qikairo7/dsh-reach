import { AsyncLocalStorage } from 'node:async_hooks';
import { expect, test } from 'e2e';
import { createMultiKeyProvider } from '../src/keyring.ts';
import { fetchProviderQuota } from '../src/quota.ts';
import { quotaIdentityFor } from '../src/quotaIdentity.ts';
import { beijingDayKey, effectiveQuotaRemaining } from '../src/quotaStore.ts';

interface ZhihuQuotaReading {
  readonly global: { readonly remaining?: number };
}

async function probeZhihu(credential: string, remaining: number, now: number): Promise<ZhihuQuotaReading> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        Data: [
          { APIID: 'global_search', RemainingQuota: remaining, TotalQuota: 100, TotalUsed: 100 - remaining },
          { APIID: 'zhihu_search', RemainingQuota: 100, TotalQuota: 100, TotalUsed: 0 },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )) as typeof fetch;
  try {
    const reading = await fetchProviderQuota('zhihu', {
      settings: () => ({
        requestTimeoutMs: 30_000,
        zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL: 'https://developer.zhihu.com' },
      }),
      resolveKey: Object.assign(async () => credential, { all: async () => [credential] }),
      providers: undefined,
      now: () => now,
      cacheTtlMs: 0,
    });
    return reading as ZhihuQuotaReading;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test.describe('配额共享账本审计', { platforms: ['node'], tags: ['audit-quota'] }, () => {
  test('同一凭据额度从 50 消耗到 10 后，滞后上报 100 不虚增有效剩余', async () => {
    const now = Date.UTC(2026, 11, 25, 4, 0, 0);
    const credential = 'audit-quota-lag-same-key';
    const identity = quotaIdentityFor('zhihu', 'https://developer.zhihu.com', credential);
    const period = beijingDayKey(now);

    await probeZhihu(credential, 50, now);
    await probeZhihu(credential, 10, now + 1_000);
    const lagged = await probeZhihu(credential, 100, now + 2_000);

    expect(lagged.global.remaining).toBe(10);
    expect(effectiveQuotaRemaining('zhihu', 'global', period, identity)).toBe(10);
  });

  test('共享池被另一凭据消耗压低后，本凭据滞后高值与跨凭据缓存都不抬高共享可用额度', async () => {
    const now = Date.UTC(2026, 11, 26, 4, 0, 0);
    const keyA = 'audit-quota-shared-key-a';
    const keyB = 'audit-quota-shared-key-b';
    const identityA = quotaIdentityFor('zhihu', 'https://developer.zhihu.com', keyA);
    const identityB = quotaIdentityFor('zhihu', 'https://developer.zhihu.com', keyB);
    const period = beijingDayKey(now);

    await probeZhihu(keyA, 100, now);
    await probeZhihu(keyB, 50, now + 1_000);
    expect(effectiveQuotaRemaining('zhihu', 'global', period, identityB)).toBe(50);

    const laggedA = await probeZhihu(keyA, 100, now + 2_000);
    const laggedB = await probeZhihu(keyB, 100, now + 3_000);

    expect(laggedA.global.remaining).toBe(50);
    expect(laggedB.global.remaining).toBe(50);
    expect(effectiveQuotaRemaining('zhihu', 'global', period, identityA)).toBe(50);
    expect(effectiveQuotaRemaining('zhihu', 'global', period, identityB)).toBe(50);
  });

  test('共享池低水位不吞掉更低的单凭据余额，也不跨 period、bucket 或不同 baseURL 串账', async () => {
    const now = Date.UTC(2026, 11, 27, 4, 0, 0);
    const keyA = 'audit-quota-isolation-key-a';
    const keyB = 'audit-quota-isolation-key-b';
    const identityA = quotaIdentityFor('zhihu', 'https://developer.zhihu.com', keyA);
    const identityB = quotaIdentityFor('zhihu', 'https://developer.zhihu.com', keyB);
    const period = beijingDayKey(now);

    await probeZhihu(keyA, 50, now);
    await probeZhihu(keyA, 20, now + 1_000);
    await probeZhihu(keyB, 10, now + 2_000);

    expect(effectiveQuotaRemaining('zhihu', 'global', period, identityB)).toBe(10);
    expect(effectiveQuotaRemaining('zhihu', 'site', period, identityA)).toBe(100);
    expect(effectiveQuotaRemaining('zhihu', 'global', beijingDayKey(now + 86_400_000), identityA)).toBeUndefined();
    expect(effectiveQuotaRemaining('zhihu', 'global', period, quotaIdentityFor('zhihu', 'https://other.example', keyA))).toBeUndefined();
  });
});

test.describe('凭据预检句柄审计', { platforms: ['node'], tags: ['audit-keyring'] }, () => {
  test('KeyPreflightHandle 按 token/commit/release 契约执行，不因附带属性跳过凭据或调用 discard', async () => {
    const usedKeys: string[] = [];
    const committed: unknown[] = [];
    const released: unknown[] = [];
    const discarded: unknown[] = [];
    const handle = {
      token: 'slot-1',
      commit: (token: unknown) => committed.push(token),
      release: (token: unknown) => released.push(token),
      usable: () => false,
      discard: (token: unknown) => discarded.push(token),
    };
    const base = {
      async search() {
        return { sources: [] };
      },
      available: () => true,
      ready: async () => true,
    };
    const wrapped = createMultiKeyProvider({
      provider: base,
      factory: (key) => ({
        ...base,
        async search() {
          usedKeys.push(key);
          return { sources: [key] };
        },
      }),
      resolveKeys: async () => ['key-one'],
      slots: new AsyncLocalStorage<{ slot: number | undefined }>(),
      clock: () => 1_000,
      beforeKey: async () => handle,
    });

    const result = await wrapped.search();

    expect(result).toEqual({ sources: ['key-one'] });
    expect(usedKeys).toEqual(['key-one']);
    expect(committed).toEqual(['slot-1']);
    expect(discarded).toEqual([]);
    expect(released).toEqual([]);
  });
});
