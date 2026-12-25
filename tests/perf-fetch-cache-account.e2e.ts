import type { KeyResolver } from '../src/credentials.ts';
import { PROVIDER_IDS } from '../src/catalog.ts';
import { AutoFetchProvider } from '../src/providers/router.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';
import { expect, test } from 'e2e';

const URL = 'https://example.com/article';

interface Harness {
  readonly resolveKey: KeyResolver;
  readonly state: {
    account: string;
    enabled: boolean;
    allCalls: number;
    resolvedKeys: number;
    fetchCalls: number;
  };
  deferred(): { promise: Promise<void>; resolve(): void };
}

function makeHarness(options: { keysPerProvider?: number; stableKeys?: boolean } = {}): Harness {
  const state = { account: 'account-A', enabled: true, allCalls: 0, resolvedKeys: 0, fetchCalls: 0 };
  const keysPerProvider = options.keysPerProvider ?? 1;
  const resolveKey: KeyResolver = Object.assign(async (reference: string | undefined) => (reference ? `key-for-${reference}` : undefined), {
    all: async (reference: string | undefined) => {
      state.allCalls += 1;
      if (!reference) return [];
      state.resolvedKeys += keysPerProvider;
      const account = options.stableKeys === true ? 'stable' : state.account;
      return Array.from({ length: keysPerProvider }, (_, index) => `key-for-${reference}-${account}-${index}`);
    },
  });
  return {
    resolveKey,
    state,
    deferred() {
      let resolve = () => {};
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    },
  };
}

function makeFetcher(harness: Harness, beforeFetch?: (signal: AbortSignal | undefined) => Promise<void>) {
  const settings = {
    ...DEFAULT_SETTINGS,
    fetchOrder: ['tavily'],
    cleanFetchOrder: [...DEFAULT_SETTINGS.cleanFetchOrder],
    cacheEligibility: { fetch: true, search: true },
  };
  return {
    settings,
    fetcher: new AutoFetchProvider({
      settings: () => settings,
      providers: Object.fromEntries(
        PROVIDER_IDS.map((id) => [
          id,
          {
            id,
            available: () => true,
            ready: async () => true,
            fetch: async (request: { url: string }, signal?: AbortSignal) => {
              if (id !== 'tavily') throw new Error(`${id} is outside the explicit order`);
              harness.state.fetchCalls += 1;
              const account = harness.state.account;
              await beforeFetch?.(signal);
              return {
                url: request.url,
                statusCode: 200,
                truncated: false,
                body: { kind: 'text' as const, content: `${account}:${harness.state.fetchCalls}` },
              };
            },
          },
        ]),
      ) as never,
      resolveKey: harness.resolveKey,
    }),
  };
}

async function rejected(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('expected fetch to fail');
}

test.describe('抓取缓存账号切换边界', { platforms: ['node'], tags: ['perf-fetch-cache-account'] }, () => {
  test('缓存启用时同账号命中且跨账号不串', async () => {
    const harness = makeHarness();
    const { fetcher } = makeFetcher(harness);
    const firstA = await fetcher.fetch({ url: URL });
    expect(await fetcher.fetch({ url: URL })).toEqual(firstA);
    expect(harness.state.fetchCalls).toBe(1);

    harness.state.account = 'account-B';
    const firstB = await fetcher.fetch({ url: URL });
    expect(firstB.body.content).toContain('account-B:');
    expect(firstB).not.toEqual(firstA);
    expect(await fetcher.fetch({ url: URL })).toEqual(firstB);
    expect(harness.state.fetchCalls).toBe(2);
  });

  test('禁用期间零解析且恢复启用不读旧账号结果', { tags: ['smoke'] }, async () => {
    const harness = makeHarness({ stableKeys: true });
    const { fetcher, settings } = makeFetcher(harness);
    const firstA = await fetcher.fetch({ url: URL });
    settings.cacheEligibility.fetch = false;
    harness.state.account = 'account-B';
    const resolvesBefore = harness.state.allCalls;
    const freshB = await fetcher.fetch({ url: URL });
    expect(freshB.body.content).toContain('account-B:');
    expect(freshB).not.toEqual(firstA);
    expect(harness.state.allCalls).toBe(resolvesBefore);

    settings.cacheEligibility.fetch = true;
    const restoredB = await fetcher.fetch({ url: URL });
    expect(restoredB.body.content).toContain('account-B:');
    expect(restoredB).not.toEqual(firstA);
    expect(harness.state.fetchCalls).toBe(3);
  });

  test('禁用与启用循环不回写旧命名空间', async () => {
    const harness = makeHarness({ stableKeys: true });
    const { fetcher, settings } = makeFetcher(harness);
    const expected: string[] = [];
    for (const [index, enabled] of [true, false, true, false, false, true, false, true].entries()) {
      settings.cacheEligibility.fetch = enabled;
      harness.state.account = `account-${index}`;
      const result = await fetcher.fetch({ url: URL });
      expected.push(`account-${index}:`);
      expect(result.body.content.startsWith(expected[index] ?? '')).toBe(true);
    }
    expect(harness.state.fetchCalls).toBe(expected.length);
  });

  test('运行中切换账号与取消不污染恢复后的缓存', async () => {
    const harness = makeHarness({ stableKeys: true });
    const gate = harness.deferred();
    const abortGate = harness.deferred();
    const started = harness.deferred();
    const abortStarted = harness.deferred();
    let hold = true;
    const { fetcher, settings } = makeFetcher(harness, async (signal) => {
      if (hold) {
        started.resolve();
        await gate.promise;
      } else {
        abortStarted.resolve();
        await abortGate.promise;
      }
      if (signal?.aborted === true) throw signal.reason;
    });
    const pendingA = fetcher.fetch({ url: URL });
    await started.promise;
    settings.cacheEligibility.fetch = false;
    harness.state.account = 'account-B';
    gate.resolve();
    const oldA = await pendingA;
    expect(oldA.body.content).toContain('account-A:');

    settings.cacheEligibility.fetch = true;
    const freshB = await fetcher.fetch({ url: URL });
    expect(freshB.body.content).toContain('account-B:');
    harness.state.account = 'account-C';
    settings.cacheEligibility.fetch = false;
    expect((await fetcher.fetch({ url: URL })).body.content).toContain('account-C:');
    settings.cacheEligibility.fetch = true;
    expect((await fetcher.fetch({ url: URL })).body.content).toContain('account-C:');

    hold = false;
    const cancelled = new AbortController();
    const abortedPending = fetcher.fetch({ url: 'https://example.com/aborted' }, cancelled.signal);
    await abortStarted.promise;
    cancelled.abort(new Error('stop fetch'));
    abortGate.resolve();
    expect(String(await rejected(() => abortedPending))).toContain('stop fetch');
    harness.state.account = 'account-D';
    expect((await fetcher.fetch({ url: 'https://example.com/aborted' })).body.content).toContain('account-D:');
  });

  test('六十四个槽位的账号集合参与隔离且禁用时不解析', async () => {
    const harness = makeHarness({ keysPerProvider: 8 });
    const { fetcher, settings } = makeFetcher(harness);
    await fetcher.fetch({ url: URL });
    expect(harness.state.resolvedKeys).toBe(64);
    expect(harness.state.allCalls).toBe(8);

    settings.cacheEligibility.fetch = false;
    harness.state.account = 'account-B';
    await fetcher.fetch({ url: URL });
    expect(harness.state.allCalls).toBe(8);
    settings.cacheEligibility.fetch = true;
    expect((await fetcher.fetch({ url: URL })).body.content).toContain('account-B:');
    expect(harness.state.resolvedKeys).toBe(128);
    expect(harness.state.allCalls).toBe(16);
  });

  test('禁用请求在重新启用后完成也不能写入当前命名空间', async () => {
    const harness = makeHarness({ stableKeys: true });
    const started = harness.deferred();
    const release = harness.deferred();
    let blockFirst = true;
    const { fetcher, settings } = makeFetcher(harness, async () => {
      if (blockFirst) {
        blockFirst = false;
        started.resolve();
        await release.promise;
      }
    });
    settings.cacheEligibility.fetch = false;
    const pendingA = fetcher.fetch({ url: URL });
    await started.promise;
    settings.cacheEligibility.fetch = true;
    harness.state.account = 'account-B';
    const firstB = await fetcher.fetch({ url: URL });
    release.resolve();
    expect((await pendingA).body.content).toContain('account-A:');
    expect(await fetcher.fetch({ url: URL })).toEqual(firstB);
    expect(firstB.body.content).toContain('account-B:');
    expect(harness.state.fetchCalls).toBe(2);
  });
});
