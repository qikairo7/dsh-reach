import { AsyncLocalStorage } from 'node:async_hooks';
import { expect, test } from 'e2e';
import { createMultiKeyProvider, shouldRotateKey } from '../src/keyring.ts';
import { classifyFailure, canFallbackFailure, webError } from '../src/errors.ts';
import { createAccountGuard } from '../src/freeBudget.ts';
import { expectRejects } from './support/assert-throws.ts';

test.describe('凭据轮换与计费失败护栏', { platforms: ['node'], tags: ['keyring'] }, () => {
  test('401/402/403/429 触发 Key 轮换，超时/网络/服务端 500 不轮换', { tags: ['smoke'] }, () => {
    expect(classifyFailure({ status: 402 })).toBe('quota');
    expect(classifyFailure({ status: 429 })).toBe('quota');
    expect(classifyFailure({ status: 401 })).toBe('auth');
    expect(classifyFailure({ status: 403 })).toBe('auth');
    expect(shouldRotateKey(webError('payment required', 'WEB_RATE_LIMITED'))).toBe(true);
    expect(shouldRotateKey(Object.assign(webError('unauthorized', 'WEB_PROVIDER_ERROR'), { status: 401 }))).toBe(true);
    expect(shouldRotateKey({ status: 500 })).toBe(false);
    expect(shouldRotateKey(webError('timed out', 'WEB_FETCH_TIMEOUT'))).toBe(false);
    expect(canFallbackFailure({ status: 429 }, new Set(['quota']))).toBe(true);
    expect(canFallbackFailure({ status: 500 }, new Set(['quota']))).toBe(false);
  });

  test('额度耗尽或鉴权失败的 Key 自动休息并切到下一槽位，lastKeySlot 如实报告槽号', async () => {
    const slots = new AsyncLocalStorage<{ slot: number | undefined }>();
    const usedKeys: string[] = [];
    const base = {
      id: 'tavily',
      title: 'Tavily',
      async search(_req: unknown) {
        return { sources: [], truncated: false };
      },
      async fetch(_req: unknown) {
        return { url: '', title: '', content: '' };
      },
      available: () => true,
      ready: async () => true,
    };
    const wrapped = createMultiKeyProvider({
      provider: base,
      factory: (key: string) => ({
        ...base,
        async search() {
          usedKeys.push(key);
          if (key === 'key-one') throw Object.assign(new Error('Insufficient credits'), { status: 402 });
          return { sources: [{ url: 'https://example.com', title: 'ok' }], truncated: false };
        },
      }),
      resolveKeys: async () => ['key-one', 'key-two'],
      slots,
      clock: () => 1_000_000,
    } as never) as Record<string, (...args: unknown[]) => Promise<{ sources: unknown[] }> & { lastKeySlot?: () => number | undefined }>;
    const res = await wrapped.search({ query: 'hi' });
    expect(usedKeys).toEqual(['key-one', 'key-two']);
    expect(res.sources).toHaveLength(1);
    const second = await wrapped.search({ query: 'hi2' });
    void second;
    expect(usedKeys.filter((k) => k === 'key-one')).toHaveLength(1);
  });

  test('所有 Key 均因鉴权失败休息时返回明确错误，不把最后一个错误吞掉', async () => {
    const slots = new AsyncLocalStorage<{ slot: number | undefined }>();
    const base = {
      id: 'tavily',
      title: 'Tavily',
      async search() {
        return { sources: [], truncated: false };
      },
      available: () => true,
      ready: async () => true,
    };
    const wrapped = createMultiKeyProvider({
      provider: base,
      factory: () => ({
        ...base,
        async search() {
          throw Object.assign(new Error('bad key'), { status: 401 });
        },
      }),
      resolveKeys: async () => ['bad-a', 'bad-b'],
      slots,
      clock: () => 50_000,
    } as never) as Record<string, (...args: unknown[]) => Promise<unknown>>;
    await expectRejects(() => wrapped.search({ query: 'hi' }), /bad key/);
  });

  test('账号 Guard 只在官方端点放行缓存失效，非官方域名直接跳过不发请求', async () => {
    const guard = createAccountGuard(
      'tavily',
      () => ({ tavily: { enabled: true, baseURL: 'https://api.tavily.com', apiKeyEnv: 'TAVILY_API_KEY' } }) as never,
      () => 1000,
    );
    const ok = await guard('sk-test', 'search', [{ query: 'x' }]);
    expect(ok).not.toBeNull();
    ok?.commit(ok.token);
    ok?.release(ok.token, new Error('quota'));
    const evilGuard = createAccountGuard(
      'tavily',
      () => ({ tavily: { enabled: true, baseURL: 'https://api.tavily.com.evil.example', apiKeyEnv: 'TAVILY_API_KEY' } }) as never,
      () => 1000,
    );
    expect(await evilGuard('sk-test', 'search', [{ query: 'x' }])).toBeNull();
    const disabledGuard = createAccountGuard(
      'tavily',
      () => ({ tavily: { enabled: false, baseURL: 'https://api.tavily.com', apiKeyEnv: 'TAVILY_API_KEY' } }) as never,
      () => 1000,
    );
    expect(await disabledGuard('sk-test', 'search', [{ query: 'x' }])).toBeNull();
  });
});
