import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WebFetchProvider, WebSearchProvider } from '@deepseek-ai/dsh-web/types';
import { test } from 'e2e';
import { apply, Config } from '../src/index.ts';

const TAVILY_SEARCH = 'https://api.tavily.com/search';
const TINYFISH_SEARCH_HOST = 'api.search.tinyfish.ai';
const LONG_PAGE_TEXT =
  'Reference documentation body covering search provider behavior, credential slots and cache identity boundaries in detail. '.repeat(4);

function registerProviders(config: Record<string, unknown>, resolveKey?: (reference: string) => string | undefined) {
  const fetchers = new Map<string, WebFetchProvider>();
  const searchers = new Map<string, WebSearchProvider>();
  apply(
    {
      credentials: {
        resolve: async (reference: unknown) => {
          const ref = String(reference);
          const value = resolveKey ? resolveKey(ref) : process.env[ref];
          return value === undefined ? undefined : { value };
        },
      },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: (provider: WebSearchProvider) => searchers.set(provider.id, provider),
        registerFetchProvider: (provider: WebFetchProvider) => fetchers.set(provider.id, provider),
      },
    } as never,
    Config({
      httpEnabled: false,
      anysearchEnabled: false,
      keenableEnabled: false,
      tavilyEnabled: false,
      exaEnabled: false,
      firecrawlEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
      zhihuEnabled: false,
      enrichEnabled: false,
      officialDocsEnabled: false,
      newsFreshnessEnabled: false,
      languageRouting: false,
      intentRouting: false,
      ...config,
    } as never),
  );
  return { fetchers, searchers };
}

function registerTavilyPool(envName: string, config: Record<string, unknown>, resolveKey: (ref: string) => string | undefined) {
  return registerProviders(
    {
      searchMode: 'fast',
      fastMaxFallbacks: 0,
      searchCacheTtlMs: 600_000,
      searchCacheMaxEntries: 50,
      tavilyEnabled: true,
      tavilySearchEnabled: true,
      tavilyApiKeyEnv: envName,
      tavilyNetworkMode: 'host',
      ...config,
    },
    resolveKey,
  );
}

async function withStateDir<T>(entries: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-reg-state-'));
  try {
    return await withEnv({ ...entries, DSH_REACH_STATE_DIR: dir }, run);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withEnv<T>(entries: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(entries).map((key) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(entries)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test.describe('凭据实际使用与超时边界回归', { platforms: ['node'], tags: ['keyring', 'cache', 'providers'] }, () => {
  test('多 Key 切换后缓存只按实际回答的 Key 分段，Key B 不读 Key A 的缓存回答', { tags: ['good'] }, async () => {
    const envName = 'DSH_E2E_REG_CACHE_POOL_KEY';
    await withStateDir({ [envName]: 'pool-key-alpha-1', [`${envName}_2`]: 'pool-key-beta-2' }, async () => {
      const originalFetch = globalThis.fetch;
      const usedSlots: string[] = [];
      let alphaCooling = false;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        assert.equal(url, TAVILY_SEARCH);
        const auth = new Headers(init?.headers).get('authorization');
        usedSlots.push(auth ?? '');
        if (auth === 'Bearer pool-key-alpha-1' && alphaCooling) {
          return Response.json({ error: 'rate limited' }, { status: 429, headers: { 'retry-after': '300' } });
        }
        const marker = auth === 'Bearer pool-key-alpha-1' ? 'alpha-key-answer' : 'beta-key-answer';
        return Response.json({ results: [{ url: 'https://example.com/' + marker, title: marker, content: marker + ' body' }] });
      }) as typeof fetch;
      try {
        const { searchers } = registerTavilyPool(envName, {}, (ref) =>
          ref.endsWith('_2') ? 'pool-key-beta-2' : ref === envName ? 'pool-key-alpha-1' : undefined,
        );
        const auto = searchers.get('auto');
        assert.ok(auto);
        const query = 'shared query answered across key rotation';
        const first = await auto.search({ query, maxResults: 5 });
        assert.equal(first.sources[0]?.title, 'alpha-key-answer');

        alphaCooling = true;
        usedSlots.length = 0;
        const trigger = await auto.search({ query: 'live query that triggers alpha 429 cooldown', maxResults: 5 });
        assert.equal(trigger.sources[0]?.title, 'beta-key-answer');
        assert.deepEqual(usedSlots.slice(0, 2), ['Bearer pool-key-alpha-1', 'Bearer pool-key-beta-2']);
        usedSlots.length = 0;
        const second = await auto.search({ query, maxResults: 5 });
        assert.notEqual(
          second.sources[0]?.title,
          'alpha-key-answer',
          `query served to key B must not reuse key A cached answer: ${JSON.stringify({ title: second.sources[0]?.title, usedSlots })}`,
        );
        assert.ok(
          usedSlots.includes('Bearer pool-key-beta-2'),
          `expected outbound request with beta key, got ${JSON.stringify(usedSlots)}`,
        );

        usedSlots.length = 0;
        const third = await auto.search({ query, maxResults: 5 });
        assert.equal(usedSlots.length, 0, 'second query under beta key should reuse beta own cached entry');
        assert.equal(third.sources[0]?.title, 'beta-key-answer');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  test('缓存键与实际使用 Key 一致时不降低同一 Key 缓存复用率', async () => {
    const envName = 'DSH_E2E_REG_CACHE_SINGLE_SLOT';
    await withStateDir({ [envName]: 'only-key-alpha' }, async () => {
      const originalFetch = globalThis.fetch;
      let outbound = 0;
      globalThis.fetch = (async () => {
        outbound += 1;
        return Response.json({ results: [{ url: 'https://example.com/a', title: 'cached-alpha', content: 'body' }] });
      }) as typeof fetch;
      try {
        const { searchers } = registerProviders({
          searchMode: 'fast',
          fastMaxFallbacks: 0,
          searchCacheTtlMs: 600_000,
          searchCacheMaxEntries: 50,
          tavilyEnabled: true,
          tavilySearchEnabled: true,
          tavilyApiKeyEnv: envName,
          tavilyNetworkMode: 'host',
        });
        const auto = searchers.get('auto');
        assert.ok(auto);
        await auto.search({ query: 'repeatable cached query', maxResults: 5 });
        await auto.search({ query: 'repeatable cached query', maxResults: 5 });
        assert.equal(outbound, 1, 'repeated query on the same active key must reuse cache');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  test('云端抓取缓存按实际使用的 Key 分段，Key A 冷却切到 Key B 后不返回 Key A 缓存正文', async () => {
    const envName = 'DSH_E2E_REG_FETCH_POOL_KEY';
    await withStateDir({ [envName]: 'fetch-alpha-key', [`${envName}_2`]: 'fetch-beta-key' }, async () => {
      const originalFetch = globalThis.fetch;
      const authUsed: string[] = [];
      let alphaCooling = false;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        assert.equal(new URL(url).hostname, 'api.tavily.com');
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        authUsed.push(auth);
        if (url.includes('/search')) {
          return Response.json({ results: [{ url: 'https://203.0.113.60/page', title: 'page', content: 'body' }] });
        }
        if (auth === 'Bearer fetch-alpha-key' && alphaCooling && init?.method === 'POST' && url.includes('/extract')) {
          return Response.json({ error: 'rate limit' }, { status: 429, headers: { 'retry-after': '300' } });
        }
        const marker = auth === 'Bearer fetch-alpha-key' ? 'alpha-extract-body' : 'beta-extract-body';
        return Response.json({
          results: [{ url: 'https://203.0.113.60/page', raw_content: marker + ' ' + LONG_PAGE_TEXT }],
        });
      }) as typeof fetch;
      try {
        const { fetchers } = registerProviders(
          {
            fetchMode: 'fast',
            fetchOrder: 'tavily',
            fastMaxFallbacks: 0,
            fetchViaHostProxy: true,
            fetchCacheTtlMs: 600_000,
            fetchCacheMaxEntries: 50,
            tavilyEnabled: true,
            tavilyFetchEnabled: true,
            tavilyApiKeyEnv: envName,
            tavilyNetworkMode: 'host',
          },
          (ref) => (ref.endsWith('_2') ? 'fetch-beta-key' : ref === envName ? 'fetch-alpha-key' : undefined),
        );
        const auto = fetchers.get('auto');
        assert.ok(auto);
        const page = 'https://203.0.113.60/page';
        const first = await auto.fetch({ url: page });
        assert.ok(first.body.content.includes('alpha-extract-body') || first.body.content.includes('beta-extract-body'));
        assert.ok(first.body.content.includes('alpha-extract-body'), `expected alpha body, got ${first.body.content.slice(0, 60)}`);

        alphaCooling = true;
        await auto.fetch({ url: 'https://203.0.113.60/trigger-cooldown' });
        authUsed.length = 0;
        const second = await auto.fetch({ url: page });
        assert.ok(
          second.body.content.includes('beta-extract-body'),
          `after alpha 429 rest, fetch must not return alpha cached body to beta: ${second.body.content.slice(0, 80)}`,
        );
        assert.ok(authUsed.some((value) => value === 'Bearer fetch-beta-key'));
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  test('TinyFish 自身内部请求超时在未包装信号路径下仍封锁五分钟，调用方传入的超时信号豁免封锁', { tags: ['good'] }, async () => {
    const envKey = 'DSH_E2E_REG_TINYFISH_NATIVE_TIMEOUT';
    await withStateDir({ [envKey]: 'tinyfish-native-timeout-key' }, async () => {
      const originalFetch = globalThis.fetch;
      let blockMode = true;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        assert.ok(url.includes(TINYFISH_SEARCH_HOST), 'unexpected host: ' + url);
        if (!blockMode) {
          return Response.json({ results: [{ url: 'https://example.com/t', title: 'recovered', snippet: LONG_PAGE_TEXT }] });
        }
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () => reject(signal?.reason ?? new DOMException('TimeoutError', 'TimeoutError'));
          if (signal?.aborted) onAbort();
          else signal?.addEventListener('abort', onAbort, { once: true });
        });
      }) as typeof fetch;
      try {
        const { searchers } = registerProviders({
          requestTimeoutMs: 30,
          tinyfishEnabled: true,
          tinyfishSearchEnabled: true,
          tinyfishApiKeyEnv: envKey,
          tinyfishNetworkMode: 'host',
        });
        const direct = searchers.get('tinyfish');
        assert.ok(direct);
        const timedOut = await direct.search({ query: 'internal http timeout probe' }).catch((error: unknown) => error);
        assert.ok(timedOut instanceof Error, 'internal request timeout should reject');
        blockMode = false;
        const afterTimeout = await direct.search({ query: 'probe after internal timeout' }).catch((error: unknown) => error);
        assert.ok(
          afterTimeout instanceof Error,
          `internal HTTP timeout must still apply TinyFish cooldown, got: ${JSON.stringify(afterTimeout)}`,
        );

        const fresh = registerProviders({
          requestTimeoutMs: 30_000,
          tinyfishEnabled: true,
          tinyfishSearchEnabled: true,
          tinyfishApiKeyEnv: envKey,
          tinyfishNetworkMode: 'host',
        }).searchers.get('tinyfish');
        assert.ok(fresh);
        blockMode = true;
        await fresh.search({ query: 'caller timeout signal probe' }, AbortSignal.timeout(20)).catch((error: unknown) => error);
        blockMode = false;
        const afterCallerTimeout = await fresh.search({ query: 'probe after caller timeout signal' });
        assert.equal(afterCallerTimeout.sources[0]?.title, 'recovered');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  test('跨进程共享冷却不会被早于失败开始的迟到成功清除，过期冷却标记也不阻塞恢复后搜索', { tags: ['good'] }, async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'dsh-shared-cooldown-guard-'));
    const envKey = 'DSH_E2E_REG_SHARED_COOLDOWN_KEY';
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    try {
      await withEnv({ [envKey]: 'shared-cooldown-secret-key', DSH_REACH_STATE_DIR: stateDir }, async () => {
        const originalFetch = globalThis.fetch;
        const outboundKeys: string[] = [];
        let slowRelease: (() => void) | undefined;
        let requestIndex = 0;
        globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
          requestIndex += 1;
          const index = requestIndex;
          outboundKeys.push(new Headers(init?.headers).get('authorization') ?? '');
          if (index === 1) {
            await new Promise<void>((resolve) => {
              slowRelease = resolve;
            });
            return Response.json({
              results: [{ url: 'https://example.com/ok', title: 'early request recovered', content: LONG_PAGE_TEXT }],
            });
          }
          if (index === 2) {
            return Response.json({ error: 'limit' }, { status: 429, headers: { 'retry-after': '60' } });
          }
          return Response.json({ results: [{ url: 'https://example.com/after', title: 'after expiry', content: LONG_PAGE_TEXT }] });
        }) as typeof fetch;
        try {
          const make = () => {
            const { searchers } = registerProviders({
              searchMode: 'fast',
              fastMaxFallbacks: 0,
              searchCacheTtlMs: 1,
              tavilyEnabled: true,
              tavilySearchEnabled: true,
              tavilyApiKeyEnv: envKey,
              tavilyNetworkMode: 'host',
            });
            const s = searchers.get('tavily');
            assert.ok(s);
            return s;
          };
          const processA = make();
          const earlySuccess = processA.search({ query: 'slow in-flight before failure' }).catch((error: unknown) => error);
          for (let i = 0; i < 100 && slowRelease === undefined; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
          assert.ok(slowRelease);
          const processB = make();
          await processB.search({ query: 'separate process fails with 429' }).catch(() => undefined);
          now += 1_000;
          slowRelease();
          await earlySuccess;
          outboundKeys.length = 0;
          await processA.search({ query: 'query while shared 60s cooldown active' }).catch(() => undefined);
          assert.equal(outboundKeys.length, 0, 'late success started before a newer 429 must not clear shared cooldown');
          now += 60_001;
          const recovered = await processA.search({ query: 'query after shared cooldown expired' });
          assert.equal(recovered.sources[0]?.title, 'after expiry');
        } finally {
          globalThis.fetch = originalFetch;
        }
      });
    } finally {
      Date.now = originalNow;
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  test('带锚点的 URL 被云端拒绝时给出可操作的去除片段提示，带用户信息或签名参数的 URL 仍严格拒绝', async () => {
    await withEnv({ DSH_REACH_STATE_DIR: undefined }, async () => {
      const originalFetch = globalThis.fetch;
      let outbound = 0;
      globalThis.fetch = (async () => {
        outbound += 1;
        return Response.json({ results: [] });
      }) as typeof fetch;
      try {
        const { fetchers } = registerProviders({
          fetchMode: 'clean',
          fetchOrder: 'tavily',
          tavilyEnabled: true,
          tavilyFetchEnabled: true,
        });
        const direct = fetchers.get('tavily');
        assert.ok(direct);
        const fragmentError = await direct.fetch({ url: 'https://example.com/docs#install' }).catch((e: unknown) => e);
        assert.ok(fragmentError instanceof Error);
        assert.match(fragmentError.message, /fragment/iu);
        assert.match(fragmentError.message, /remove the # fragment/iu);
        assert.equal(outbound, 0);

        const secretError = await direct.fetch({ url: 'https://example.com/docs?access_token=secret123' }).catch((e: unknown) => e);
        assert.ok(secretError instanceof Error);
        assert.match(secretError.message, /credentials or a signature/iu);
        assert.equal(outbound, 0);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  test('短 Retry-After 过后账户守卫冷却仍在时不误把 Key A 的缓存交给由 Key B 执行的请求', async () => {
    const envName = 'DSH_E2E_REG_GUARD_CACHE_KEY';
    await withStateDir({ [envName]: 'guard-alpha-key', [`${envName}_2`]: 'guard-beta-key' }, async () => {
      const originalNow = Date.now;
      let now = 1_700_000_000_000;
      Date.now = () => now;
      const originalFetch = globalThis.fetch;
      const auths: string[] = [];
      let alphaLimited = false;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        auths.push(auth);
        if (auth === 'Bearer guard-alpha-key' && alphaLimited) {
          return Response.json({ error: 'short retry-after' }, { status: 429, headers: { 'retry-after': '2' } });
        }
        const marker = auth === 'Bearer guard-alpha-key' ? 'alpha-guard-body' : 'beta-guard-body';
        return Response.json({ results: [{ url: 'https://example.com/g', title: marker, content: marker + ' body' }] });
      }) as typeof fetch;
      try {
        const { searchers } = registerTavilyPool(envName, {}, (ref) =>
          ref.endsWith('_2') ? 'guard-beta-key' : ref === envName ? 'guard-alpha-key' : undefined,
        );
        const auto = searchers.get('auto');
        assert.ok(auto);
        const query = 'shared query under guard cooldown';
        const first = await auto.search({ query, maxResults: 5 });
        assert.equal(first.sources[0]?.title, 'alpha-guard-body');

        alphaLimited = true;
        const trigger = await auto.search({ query: 'trigger alpha short retry after', maxResults: 5 });
        assert.equal(trigger.sources[0]?.title, 'beta-guard-body');
        now += 3_000;
        auths.length = 0;
        const second = await auto.search({ query, maxResults: 5 });
        assert.notEqual(
          second.sources[0]?.title,
          'alpha-guard-body',
          'must not return alpha cached answer while guard skips alpha and beta answers',
        );
      } finally {
        Date.now = originalNow;
        globalThis.fetch = originalFetch;
      }
    });
  });

  test('慢请求返回前另一 Key 冷却到期恢复时，缓存写键仍归属实际回答该请求的 Key', async () => {
    const envName = 'DSH_E2E_REG_RACE_WRITE_KEY';
    await withStateDir({ [envName]: 'race-alpha-key', [`${envName}_2`]: 'race-beta-key' }, async () => {
      const originalNow = Date.now;
      let now = 1_700_000_000_000;
      Date.now = () => now;
      const originalFetch = globalThis.fetch;
      let releaseBeta: (() => void) | undefined;
      let round = 0;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        if (auth === 'Bearer race-alpha-key' && now < 1_700_000_010_000) {
          return Response.json({ error: 'alpha auth cooling' }, { status: 401, headers: { 'retry-after': '10' } });
        }
        if (auth === 'Bearer race-beta-key' && (round === 0 || round === 1)) {
          const currentRound = round;
          round += 1;
          await new Promise<void>((resolve) => {
            releaseBeta = () => {
              if (round === currentRound + 1) releaseBeta = undefined;
              resolve();
            };
          });
          return Response.json({ results: [{ url: 'https://example.com/b', title: 'beta-slow-answer', content: 'beta body' }] });
        }
        return Response.json({ results: [{ url: 'https://example.com/a', title: 'alpha-own-answer', content: 'alpha body' }] });
      }) as typeof fetch;
      try {
        const { searchers } = registerTavilyPool(envName, {}, (ref) =>
          ref.endsWith('_2') ? 'race-beta-key' : ref === envName ? 'race-alpha-key' : undefined,
        );
        const auto = searchers.get('auto');
        assert.ok(auto);
        const warm = auto.search({ query: 'trigger alpha rest for race', maxResults: 5 });
        for (let i = 0; i < 100 && releaseBeta === undefined; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
        assert.ok(releaseBeta);
        releaseBeta();
        await warm;
        const betaInflight = auto.search({ query: 'shared race query - second', maxResults: 5 });
        for (let i = 0; i < 100 && releaseBeta === undefined; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
        assert.ok(releaseBeta);
        now += 10_100;
        releaseBeta();
        const betaResult = await betaInflight;
        assert.equal(betaResult.sources[0]?.title, 'beta-slow-answer');
        const alphaAfter = await auto.search({ query: 'shared race query - second', maxResults: 5 });
        assert.equal(alphaAfter.sources[0]?.title, 'alpha-own-answer');
      } finally {
        Date.now = originalNow;
        globalThis.fetch = originalFetch;
      }
    });
  });
});
