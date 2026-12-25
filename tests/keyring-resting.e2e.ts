import { AsyncLocalStorage } from 'node:async_hooks';
import { expect, test } from 'e2e';
import { createMultiKeyProvider } from '../src/keyring.ts';
import { createProviders } from '../src/index.ts';
import { canFallbackFailure, classifyFailure } from '../src/errors.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

async function rejectionOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return error;
  }
}

test.describe('Key 休息期全量拦截', { platforms: ['node'], tags: ['keyring'] }, () => {
  test('所有 Key 进入休息期后不再重复发请求，休息到期后恢复探测并在成功后清除休息状态', async () => {
    let now = 1_000_000;
    let calls = 0;
    let healthyKey: string | undefined;
    const keys = ['resting-key-1', 'resting-key-2', 'resting-key-3', 'resting-key-4'];
    const base = {
      async search() {
        return { sources: [] as Array<{ url: string; title: string }>, truncated: false };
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
        search: async (..._args: unknown[]) => {
          calls += 1;
          if (key !== healthyKey) {
            throw Object.assign(new Error(`unauthorized credential ${key}`), { status: 401 });
          }
          return { sources: [{ url: 'https://example.com/recovered', title: 'recovered' }], truncated: false };
        },
      }),
      resolveKeys: async () => keys,
      slots: new AsyncLocalStorage<{ slot: number | undefined }>(),
      clock: () => now,
    });

    const firstError = await rejectionOf(() => wrapped.search({ query: 'first' }));
    expect(firstError !== undefined).toBe(true);
    expect(calls).toBe(4);

    now += 60_000;
    const secondError = await rejectionOf(() => wrapped.search({ query: 'second' }));
    expect(secondError !== undefined && typeof secondError === 'object').toBe(true);
    expect(calls).toBe(4);
    expect(secondError !== null && typeof secondError === 'object' && 'code' in secondError && secondError.code).toBe('WEB_RATE_LIMITED');
    expect(classifyFailure(secondError)).toBe('quota');
    expect(canFallbackFailure(secondError, new Set(['quota']))).toBe(true);
    expect(String(secondError instanceof Error ? secondError.message : '')).not.toContain(keys[0] ?? '');

    now += 30 * 60_000;
    healthyKey = 'resting-key-2';
    const third = await wrapped.search({ query: 'third' });
    expect(third.sources[0]?.url).toBe('https://example.com/recovered');
    expect(calls).toBe(6);

    healthyKey = 'resting-key-1';
    now += 30 * 60_000;
    const fourth = await wrapped.search({ query: 'fourth' });
    expect(fourth.sources[0]?.url).toBe('https://example.com/recovered');
    expect(calls).toBe(7);
  });

  test('createProviders 下 Tavily 全部槽位 Key 401 后连续调用第二次零新增 HTTP 且返回可回退错误', async () => {
    const slotKeys: Record<string, string> = {
      TAVILY_API_KEY: 'tvly-slot-one',
      TAVILY_API_KEY_2: 'tvly-slot-two',
    };
    const settings = () => ({
      ...DEFAULT_SETTINGS,
      tavily: {
        ...DEFAULT_SETTINGS.tavily,
        enabled: true,
        baseURL: 'https://api.tavily.com',
        apiKeyEnv: 'TAVILY_API_KEY',
      },
    });
    const resolveKey = Object.assign(async (reference: string | undefined) => (reference === undefined ? undefined : slotKeys[reference]), {
      all: async (reference: string | undefined) => (reference === undefined ? [] : [reference]),
    });
    const providers = createProviders({ settings: settings as never, resolveKey: resolveKey as never });
    const tavily = providers.tavily;
    if (tavily?.search === undefined) throw new Error('tavily search missing');
    const searchTavily = (request: { query: string }) => tavily.search!(request);
    const originalFetch = globalThis.fetch;
    const requestedAuths: string[] = [];
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      requestedAuths.push(String(headers.get('authorization') ?? ''));
      return new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    try {
      const firstError = await rejectionOf(() => searchTavily({ query: 'tavily-first' }));
      expect(firstError !== undefined).toBe(true);
      expect(requestedAuths.length).toBeGreaterThanOrEqual(2);
      const countAfterFirst = requestedAuths.length;

      const secondError = await rejectionOf(() => searchTavily({ query: 'tavily-second' }));
      expect(secondError !== undefined).toBe(true);
      expect(requestedAuths.length).toBe(countAfterFirst);
      expect(secondError instanceof Error ? secondError.message : '').not.toContain('official endpoint required');
      expect(classifyFailure(secondError)).toBe('quota');
      expect(canFallbackFailure(secondError, new Set(['quota']))).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
