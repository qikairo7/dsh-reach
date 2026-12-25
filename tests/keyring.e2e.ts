import { AsyncLocalStorage } from 'node:async_hooks';
import { expect, test } from 'e2e';
import { createMultiKeyProvider, shouldRotateKey } from '../src/keyring.ts';
import { classifyFailure, canFallbackFailure, webError } from '../src/errors.ts';
import { createAccountGuard } from '../src/freeBudget.ts';
import { expectRejects } from './support/assert-throws.ts';

function createKeyedTavilyWrapper(options: {
  readonly keys: readonly string[];
  readonly search: (key: string) => Promise<{ sources: Array<{ url: string; title: string }>; truncated: boolean }>;
  readonly clock?: () => number;
}) {
  const slots = new AsyncLocalStorage<{ slot: number | undefined }>();
  const base = {
    id: 'tavily',
    title: 'Tavily',
    async search() {
      return { sources: [], truncated: false };
    },
    async fetch() {
      return { url: '', title: '', content: '' };
    },
    available: () => true,
    ready: async () => true,
  };
  const wrapped = createMultiKeyProvider({
    provider: base,
    factory: (key: string) => ({
      ...base,
      search: () => options.search(key),
    }),
    resolveKeys: async () => options.keys,
    slots,
    clock: options.clock ?? (() => 1_000_000),
  } as never) as unknown as { search(request: { query: string }): Promise<{ sources: unknown[] }> };
  return {
    slots,
    runSearch: (query: string) =>
      slots.run({ slot: undefined }, async () => {
        const result = (await wrapped.search({ query })) as { sources: unknown[] };
        return { result, slot: slots.getStore()?.slot };
      }),
  };
}

test.describe('凭据轮换与计费失败护栏', { platforms: ['node'], tags: ['keyring'] }, () => {
  test('401/402/403/429 触发 Key 轮换，超时/网络/服务端 500 不轮换', { tags: ['smoke'] }, () => {
    expect(classifyFailure({ status: 402 })).toBe('quota');
    expect(classifyFailure({ status: 429 })).toBe('quota');
    expect(classifyFailure({ status: 401 })).toBe('auth');
    expect(classifyFailure({ status: 403 })).toBe('auth');
    expect(shouldRotateKey(webError('payment required', 'WEB_RATE_LIMITED'))).toBe(true);
    for (const status of [401, 402, 403, 429]) {
      expect(shouldRotateKey(Object.assign(webError('credential failure', 'WEB_PROVIDER_ERROR'), { status }))).toBe(true);
    }
    expect(shouldRotateKey(Object.assign(webError('server error', 'WEB_PROVIDER_ERROR'), { status: 500 }))).toBe(false);
    expect(shouldRotateKey(webError('timed out', 'WEB_FETCH_TIMEOUT'))).toBe(false);
    expect(canFallbackFailure({ status: 429 }, new Set(['quota']))).toBe(true);
    expect(canFallbackFailure({ status: 500 }, new Set(['quota']))).toBe(false);
  });

  test('额度耗尽或鉴权失败的 Key 自动休息并切到下一槽位，再次调用直接命中未休息槽位', async () => {
    const usedKeys: string[] = [];
    const { runSearch } = createKeyedTavilyWrapper({
      keys: ['key-one', 'key-two'],
      search: async (key) => {
        usedKeys.push(key);
        if (key === 'key-one') throw Object.assign(new Error('Insufficient credits'), { status: 402 });
        return { sources: [{ url: 'https://example.com', title: 'ok' }], truncated: false };
      },
    });
    const first = await runSearch('hi');
    expect(usedKeys).toEqual(['key-one', 'key-two']);
    expect(first.result.sources).toHaveLength(1);
    expect(first.slot).toBe(2);
    const second = await runSearch('hi2');
    expect(second.result.sources).toHaveLength(1);
    expect(second.slot).toBe(2);
    expect(usedKeys.filter((k) => k === 'key-one')).toHaveLength(1);
  });

  test('所有 Key 均因鉴权失败休息时返回明确错误，不把最后一个错误吞掉', async () => {
    const { runSearch } = createKeyedTavilyWrapper({
      keys: ['bad-a', 'bad-b'],
      clock: () => 50_000,
      search: async () => {
        throw Object.assign(new Error('bad key'), { status: 401 });
      },
    });
    await expectRejects(() => runSearch('hi'), /bad key/);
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
