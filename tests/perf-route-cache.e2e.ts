import { expect, test } from 'e2e';
import { AutoFetchProvider, AutoSearchProvider } from '../src/providers/router.ts';
import { createKeyResolver } from '../src/credentials.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';
import { PROVIDER_IDS } from '../src/catalog.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Harness {
  readonly resolveKey: ReturnType<typeof createKeyResolver>;
  readonly counts: { slot: number; all: number; fetch: number; search: number };
  readonly seenRouting: Array<boolean | undefined>;
  setAccount(value: string): void;
  accountLabel(): string;
}

function makeHarness(options: { slotDelayMs?: number; failSlots?: boolean } = {}): Harness {
  const state = { account: 'account-A', slot: 0, all: 0, fetch: 0, search: 0 };
  const seenRouting: Array<boolean | undefined> = [];
  const resolveSlot = async (reference: string) => {
    state.slot += 1;
    if (options.slotDelayMs) await sleep(options.slotDelayMs);
    if (options.failSlots) throw new Error('credential service disconnected');
    return { value: `${state.account}-key-for-${reference}`, source: 'test' };
  };
  const baseResolve = createKeyResolver({ credentials: { resolve: resolveSlot } });
  const resolveKey = Object.assign((reference: string | undefined) => baseResolve(reference), {
    all: async (reference: string | undefined) => {
      state.all += 1;
      return baseResolve.all(reference);
    },
  });
  return {
    resolveKey,
    counts: state,
    seenRouting,
    setAccount(value: string) {
      state.account = value;
    },
    accountLabel() {
      return state.account;
    },
  };
}

function settingsWith(overrides: Record<string, unknown> = {}) {
  return {
    ...DEFAULT_SETTINGS,
    fetchOrder: [...DEFAULT_SETTINGS.fetchOrder],
    cleanFetchOrder: [...DEFAULT_SETTINGS.cleanFetchOrder],
    ...overrides,
  };
}

test.describe('路由缓存前置凭据扇出削减', { platforms: ['node'], tags: ['perf-route-cache'] }, () => {
  test('fetch 缓存禁用时零凭据解析且返回非弱结果，含断连抛错场景', { tags: ['smoke'] }, async () => {
    for (const cacheEligibility of [{ search: false, fetch: false }, false, { search: true, fetch: false }]) {
      const harness = makeHarness({ slotDelayMs: 10 });
      const fetcher = new AutoFetchProvider({
        settings: () => settingsWith({ cacheEligibility }),
        providers: harnessProviders(harness),
        resolveKey: harness.resolveKey,
      });
      const result = await fetcher.fetch({ url: 'https://example.com/article' });
      expect(result.body.content).toContain('account-A-body');
      expect(harness.counts.fetch).toBe(1);
      expect(harness.counts.all).toBe(0);
      expect(harness.counts.slot).toBe(0);
    }

    const failing = makeHarness({ slotDelayMs: 1, failSlots: true });
    const failingFetcher = new AutoFetchProvider({
      settings: () => settingsWith({ cacheEligibility: { search: false, fetch: false } }),
      providers: harnessProviders(failing),
      resolveKey: failing.resolveKey,
    });
    const survived = await failingFetcher.fetch({ url: 'https://example.com/resilient' });
    expect(survived.body.content).toContain('account-A-body');
    expect(failing.counts.slot).toBe(0);
  });

  test('fetch 缓存启用时跨账号缓存隔离且同账号命中缓存', async () => {
    const harness = makeHarness();
    const fetcher = new AutoFetchProvider({
      settings: () => settingsWith({ cacheEligibility: { search: true, fetch: true } }),
      providers: harnessProviders(harness),
      resolveKey: harness.resolveKey,
    });
    const firstA = await fetcher.fetch({ url: 'https://example.com/shared' });
    const secondA = await fetcher.fetch({ url: 'https://example.com/shared' });
    expect(secondA.body.content).toBe(firstA.body.content);
    expect(harness.counts.fetch).toBe(1);
    expect(harness.counts.slot).toBeGreaterThan(0);

    harness.setAccount('account-B');
    const firstB = await fetcher.fetch({ url: 'https://example.com/shared' });
    expect(firstB.body.content).not.toBe(firstA.body.content);
    expect(firstB.body.content).toContain('account-B-body');
    const secondB = await fetcher.fetch({ url: 'https://example.com/shared' });
    expect(secondB.body.content).toBe(firstB.body.content);
    expect(harness.counts.fetch).toBe(2);
  });

  test('search 在缓存禁用与含敏感信息查询下保持 preferExa 路由行为等价', async () => {
    const publicQuery = 'typescript compiler architecture';
    const sensitiveQuery = 'typescript compiler api_key=supersecretcredential123456';
    const results: Array<{ routing: Array<boolean | undefined>; sources: string[] }> = [];
    for (const eligibility of [
      { search: true, fetch: true },
      { search: false, fetch: false },
    ]) {
      const harness = makeHarness();
      const searcher = new AutoSearchProvider({
        settings: () => settingsWith({ cacheEligibility: eligibility, intentRouting: true }),
        providers: harnessProviders(harness),
        resolveKey: harness.resolveKey,
      });
      for (const query of [publicQuery, sensitiveQuery]) {
        const before = harness.seenRouting.length;
        const result = await searcher.search({ query });
        expect(result.sources.length).toBeGreaterThan(0);
        const sources = result.sources.map((source) => source.title).filter((title): title is string => title !== undefined);
        results.push({ routing: harness.seenRouting.slice(before), sources });
      }
    }
    expect(results[0]?.routing.some((value) => value === true)).toBe(true);
    expect(results[2]?.routing).toEqual(results[0]?.routing);
    expect(results[3]?.routing).toEqual(results[1]?.routing);
    expect(results[2]?.sources).toEqual(results[0]?.sources);
    expect(results[3]?.sources).toEqual(results[1]?.sources);
  });
});

function harnessProviders(harness: Harness) {
  return Object.fromEntries(
    PROVIDER_IDS.map((id) => [
      id,
      {
        id,
        available: () => true,
        ready: async () => true,
        fetch: async (request: { url: string }) => {
          harness.counts.fetch += 1;
          return {
            url: request.url,
            statusCode: 200,
            truncated: false,
            body: { kind: 'text', content: `${harness.accountLabel()}-body-${harness.counts.fetch}` },
          };
        },
        search: async (request: { query: string; routing?: { preferExa?: boolean } }) => {
          harness.counts.search += 1;
          harness.seenRouting.push(request.routing?.preferExa);
          return {
            query: request.query,
            sources: [
              {
                url: `https://example.com/${harness.accountLabel()}/${harness.counts.search}`,
                title: `${harness.accountLabel()} result`,
                snippet: 'route cache harness result',
              },
            ],
          };
        },
      },
    ]),
  ) as never;
}
