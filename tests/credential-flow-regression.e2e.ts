import assert from 'node:assert/strict';
import type { WebFetchProvider, WebSearchProvider } from '@deepseek-ai/dsh-web/types';
import { test } from 'e2e';
import { apply, Config } from '../src/index.ts';
import { withDnsPromisesLookup } from './support/network-security-runtime.ts';

interface RegisteredRegistry {
  readonly fetchers: Map<string, WebFetchProvider>;
  readonly searchers: Map<string, WebSearchProvider>;
}

function registerProviders(config: Record<string, unknown>): RegisteredRegistry {
  const fetchers = new Map<string, WebFetchProvider>();
  const searchers = new Map<string, WebSearchProvider>();
  apply(
    {
      credentials: { resolve: async () => undefined },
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

function jsonFetchResult(text: string, url: string) {
  return { results: [{ url, final_url: url, text }] };
}

function tavilyResult(marker: string) {
  return {
    results: [{ url: 'https://example.com/' + marker, title: 'Title ' + marker, content: 'Content ' + marker }],
  };
}

const PAGE_URL = 'https://203.0.113.10/page';

function exaFetchBody(text: string, url = PAGE_URL) {
  return { results: [{ id: url, url, text, title: 'Exa page' }] };
}
const LONG_TEXT =
  'Authoritative extracted article body covering configuration defaults, provider fallback ordering and timeout handling in detail. '.repeat(
    4,
  );

test.describe('凭据生命周期公开回归', { platforms: ['node'] }, () => {
  test('clean 抓取首选来源全 Key 休息后仍回退到健康云来源且不谎报安全拦截', { tags: ['good'] }, async () => {
    const envA = 'DSH_E2E_REG_TAVILY_KEY';
    const envB = 'DSH_E2E_REG_EXA_KEY';
    const prevA = process.env[envA];
    const prevB = process.env[envB];
    const prevState = process.env.DSH_REACH_STATE_DIR;
    process.env[envA] = 'tavily-regression-key';
    process.env[envB] = 'exa-regression-key';
    delete process.env.DSH_REACH_STATE_DIR;
    const originalFetch = globalThis.fetch;
    const outbound: string[] = [];
    const publicDns = () => [{ address: '203.0.113.55', family: 4 }];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      outbound.push(url);
      const host = new URL(url).hostname;
      if (host === 'api.tavily.com') return Response.json({ error: 'invalid api key' }, { status: 401 });
      if (host === 'api.exa.ai') return Response.json(exaFetchBody(LONG_TEXT, secondPageUrl ?? PAGE_URL));
      throw new Error('Unexpected outbound host: ' + url);
    }) as typeof fetch;
    let secondPageUrl: string | undefined;
    try {
      await withDnsPromisesLookup(publicDns, async () => {
        const { fetchers } = registerProviders({
          fetchMode: 'clean',
          cleanExtractProviders: 'tavily,exa',
          fetchOrder: 'tavily,exa',
          tavilyEnabled: true,
          tavilyFetchEnabled: true,
          tavilyApiKeyEnv: envA,
          tavilyBaseURL: 'https://api.tavily.com',
          tavilyNetworkMode: 'host',
          exaEnabled: true,
          exaFetchEnabled: true,
          exaApiKeyEnv: envB,
          exaBaseURL: 'https://api.exa.ai',
          exaNetworkMode: 'host',
          fetchCacheTtlMs: 1,
        });
        const auto = fetchers.get('auto');
        assert.ok(auto);
        const first = await auto.fetch({ url: PAGE_URL });
        assert.equal(first.statusCode, 200);
        assert.ok(outbound.some((url) => url.includes('api.exa.ai')));

        outbound.length = 0;
        const secondUrl = 'https://203.0.113.10/page-2';
        secondPageUrl = secondUrl;
        const second = await auto.fetch({ url: secondUrl });
        assert.equal(second.statusCode, 200);
        assert.ok(second.body.content.includes('Authoritative extracted article body'));
        assert.ok(
          outbound.some((url) => url.includes('api.exa.ai')),
          'expected fallback to reach healthy Exa after Tavily keys entered rest, actual outbound=' + JSON.stringify(outbound),
        );
      });
    } finally {
      globalThis.fetch = originalFetch;
      if (prevA === undefined) delete process.env[envA];
      else process.env[envA] = prevA;
      if (prevB === undefined) delete process.env[envB];
      else process.env[envB] = prevB;
      if (prevState === undefined) delete process.env.DSH_REACH_STATE_DIR;
      else process.env.DSH_REACH_STATE_DIR = prevState;
    }
  });

  test('TinyFish 调用方主动取消在途请求不触发全局五分钟的搜索与抓取双封锁', { tags: ['good'] }, async () => {
    const envKey = 'DSH_E2E_REG_TINYFISH_KEY';
    const prevKey = process.env[envKey];
    const prevState = process.env.DSH_REACH_STATE_DIR;
    process.env[envKey] = 'tinyfish-regression-key';
    delete process.env.DSH_REACH_STATE_DIR;
    const originalFetch = globalThis.fetch;
    const outbound: string[] = [];
    let holdInFlight = true;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      outbound.push(url);
      if (url.includes('api.search.tinyfish.ai') && holdInFlight) {
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () => reject(signal?.reason ?? new DOMException('aborted', 'AbortError'));
          if (signal?.aborted) onAbort();
          else signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
      if (url.includes('api.search.tinyfish.ai')) {
        return Response.json({ results: [{ url: 'https://example.com/t', title: 'Tiny result', snippet: 'Tiny snippet' }] });
      }
      if (url.includes('api.fetch.tinyfish.ai')) {
        const target = new URL(url).searchParams.get('url') ?? 'https://203.0.113.20/after-cancel';
        return Response.json(jsonFetchResult(LONG_TEXT, target));
      }
      throw new Error('Unexpected outbound host: ' + url);
    }) as typeof fetch;
    try {
      const { searchers, fetchers } = registerProviders({
        searchMode: 'fast',
        fastPrimaryProvider: 'tinyfish',
        tinyfishEnabled: true,
        tinyfishSearchEnabled: true,
        tinyfishFetchEnabled: true,
        tinyfishApiKeyEnv: envKey,
        tinyfishNetworkMode: 'host',
        tinyfishBaseURL: 'https://api.search.tinyfish.ai',
      });
      const search = searchers.get('tinyfish');
      const fetch = fetchers.get('tinyfish');
      assert.ok(search && fetch);

      const caller = new AbortController();
      const pending = search.search({ query: 'first tinyfish query' }, caller.signal).catch((error: unknown) => error);
      for (let wait = 0; wait < 200 && outbound.length === 0; wait += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(outbound.length, 1);
      caller.abort();
      await pending;

      holdInFlight = false;
      outbound.length = 0;
      await search.search({ query: 'fresh tinyfish search after caller cancel' });
      await fetch.fetch({ url: 'https://203.0.113.20/after-cancel' });
      assert.equal(outbound.filter((url) => url.includes('api.search.tinyfish.ai')).length, 1);
      assert.equal(outbound.filter((url) => url.includes('api.fetch.tinyfish.ai')).length, 1);
    } finally {
      globalThis.fetch = originalFetch;
      if (prevKey === undefined) delete process.env[envKey];
      else process.env[envKey] = prevKey;
      if (prevState === undefined) delete process.env.DSH_REACH_STATE_DIR;
      else process.env.DSH_REACH_STATE_DIR = prevState;
    }
  });

  test('TinyFish 内部截止时间到期仍保留五分钟封锁，不被误当作调用方取消放行', async () => {
    const envKey = 'DSH_E2E_REG_TINYFISH_INTERNAL_KEY';
    const prevKey = process.env[envKey];
    const prevState = process.env.DSH_REACH_STATE_DIR;
    process.env[envKey] = 'tinyfish-internal-deadline-key';
    delete process.env.DSH_REACH_STATE_DIR;
    const originalFetch = globalThis.fetch;
    const outbound: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      outbound.push(url);
      if (url.includes('api.search.tinyfish.ai')) {
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () => reject(signal?.reason ?? new DOMException('TimeoutError', 'TimeoutError'));
          if (signal?.aborted) onAbort();
          else signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
      throw new Error('Unexpected outbound host: ' + url);
    }) as typeof fetch;
    try {
      const { searchers } = registerProviders({
        searchMode: 'fast',
        fastPrimaryProvider: 'tinyfish',
        fastMaxFallbacks: 0,
        requestTimeoutMs: 10,
        tinyfishEnabled: true,
        tinyfishSearchEnabled: true,
        tinyfishApiKeyEnv: envKey,
        tinyfishNetworkMode: 'host',
      });
      const auto = searchers.get('auto');
      assert.ok(auto);
      const first = await auto.search({ query: 'trigger tinyfish internal deadline' }).catch((error: unknown) => error);
      assert.ok(first instanceof Error, 'internal deadline search should fail');
      outbound.length = 0;
      const second = await auto.search({ query: 'second tinyfish during internal cooldown' }).catch((error: unknown) => error);
      assert.equal(
        outbound.filter((url) => url.includes('api.search.tinyfish.ai')).length,
        0,
        'internal deadline timeout must still block subsequent TinyFish calls, got: ' +
          JSON.stringify({ second: String(second), outbound }),
      );
    } finally {
      globalThis.fetch = originalFetch;
      if (prevKey === undefined) delete process.env[envKey];
      else process.env[envKey] = prevKey;
      if (prevState === undefined) delete process.env.DSH_REACH_STATE_DIR;
      else process.env.DSH_REACH_STATE_DIR = prevState;
    }
  });

  test('Key 冷却自然到期不等于恢复健康，在途请求迟到的新限流 Retry-After 仍然写入休息期', async () => {
    const envKey = 'DSH_E2E_REG_LATE_RETRY';
    const prevKey = process.env[envKey];
    const prevState = process.env.DSH_REACH_STATE_DIR;
    process.env[envKey] = 'tvly-late-retry-key';
    delete process.env.DSH_REACH_STATE_DIR;
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    const originalFetch = globalThis.fetch;
    let requestCount = 0;
    let releaseSlow: (() => void) | undefined;
    globalThis.fetch = (async () => {
      requestCount += 1;
      const index = requestCount;
      if (index === 1) {
        await new Promise<void>((resolve) => {
          releaseSlow = resolve;
        });
        return Response.json({ error: 'slow late auth limit' }, { status: 401, headers: { 'retry-after': '120' } });
      }
      return Response.json({ error: 'fast early auth limit' }, { status: 401, headers: { 'retry-after': '10' } });
    }) as typeof fetch;
    try {
      const { searchers } = registerProviders({
        searchMode: 'fast',
        fastPrimaryProvider: 'tavily',
        fastMaxFallbacks: 0,
        tavilyEnabled: true,
        tavilySearchEnabled: true,
        tavilyApiKeyEnv: envKey,
        tavilyBaseURL: 'https://api.tavily.com',
        tavilyNetworkMode: 'host',
      });
      const search = searchers.get('tavily');
      assert.ok(search);
      const slow = search.search({ query: 'slow request A started first' }).catch((error: unknown) => error);
      await new Promise((resolve) => setTimeout(resolve, 30));
      await search.search({ query: 'fast request B starts after A' }).catch(() => undefined);
      now += 11_000;
      assert.ok(releaseSlow);
      releaseSlow();
      await slow;
      const countBeforeNext = requestCount;
      await search.search({ query: 'next search should respect late 120s Retry-After' }).catch(() => undefined);
      assert.equal(
        requestCount - countBeforeNext,
        0,
        `late Retry-After: 120 received at t+21s must keep key resting until t+141s, dispatched ${requestCount - countBeforeNext} requests`,
      );
    } finally {
      Date.now = originalNow;
      globalThis.fetch = originalFetch;
      if (prevKey === undefined) delete process.env[envKey];
      else process.env[envKey] = prevKey;
      if (prevState === undefined) delete process.env.DSH_REACH_STATE_DIR;
      else process.env.DSH_REACH_STATE_DIR = prevState;
    }
  });

  test('配额冷却跳过的真实业务错误不显示设置页验证暂停文案', { tags: ['good'] }, async () => {
    const envKey = 'DSH_E2E_REG_FC_KEY_ONE';
    const prevKey = process.env[envKey];
    const prevState = process.env.DSH_REACH_STATE_DIR;
    process.env[envKey] = 'firecrawl-regression-key-one';
    delete process.env.DSH_REACH_STATE_DIR;
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes('api.firecrawl.dev')) return Response.json({ error: 'quota exceeded' }, { status: 429 });
      throw new Error('Unexpected outbound host: ' + url);
    }) as typeof fetch;
    try {
      const { searchers } = registerProviders({
        searchMode: 'fast',
        fastPrimaryProvider: 'firecrawl',
        fastMaxFallbacks: 2,
        breakerFailureThreshold: 10,
        firecrawlEnabled: true,
        firecrawlSearchEnabled: true,
        firecrawlApiKeyEnv: envKey,
        firecrawlBaseURL: 'https://api.firecrawl.dev',
        firecrawlNetworkMode: 'host',
      });
      const search = searchers.get('firecrawl');
      assert.ok(search);
      await search.search({ query: 'prime firecrawl cooldown' }).catch(() => undefined);
      now += 31_000;
      const second = await search.search({ query: 'hit firecrawl cooldown for all keys' }).catch((error: unknown) => error);
      assert.ok(second instanceof Error);
      assert.equal(
        second.message.toLowerCase().includes('paused verification'),
        false,
        'business cooldown message must not reuse probe verification text (got ' +
          (second as { code?: string }).code +
          '): ' +
          second.message,
      );
    } finally {
      globalThis.fetch = originalFetch;
      Date.now = originalNow;
      if (prevKey === undefined) delete process.env[envKey];
      else process.env[envKey] = prevKey;
      if (prevState === undefined) delete process.env.DSH_REACH_STATE_DIR;
      else process.env.DSH_REACH_STATE_DIR = prevState;
    }
  });

  test('更晚已恢复健康请求的迟到旧失败不把健康 Key 重新打入休息期', { tags: ['good'] }, async () => {
    const envKey = 'DSH_E2E_REG_SLOWKEY';
    const prevKey = process.env[envKey];
    const prevState = process.env.DSH_REACH_STATE_DIR;
    process.env[envKey] = 'slow-key-original';
    delete process.env.DSH_REACH_STATE_DIR;
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;

    const originalFetch = globalThis.fetch;
    const seenKeys: string[] = [];
    let releaseLate401: (() => void) | undefined;
    let firstDispatched = false;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      assert.equal(new URL(url).hostname, 'api.tavily.com');
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      seenKeys.push(auth);
      if (!firstDispatched) {
        firstDispatched = true;
        await new Promise<void>((resolve) => {
          releaseLate401 = resolve;
        });
        return Response.json({ error: 'unauthorized' }, { status: 401 });
      }
      if (seenKeys.length === 2) return Response.json({ error: 'unauthorized' }, { status: 401 });
      return Response.json(tavilyResult('healthy-reply'));
    }) as typeof fetch;
    try {
      const { searchers } = registerProviders({
        searchMode: 'fast',
        fastPrimaryProvider: 'tavily',
        fastMaxFallbacks: 0,
        tavilyEnabled: true,
        tavilySearchEnabled: true,
        tavilyApiKeyEnv: envKey,
        tavilyBaseURL: 'https://api.tavily.com',
        tavilyNetworkMode: 'host',
        tavilyIncludeAnswer: false,
        requestTimeoutMs: 600_000,
      });
      const search = searchers.get('tavily');
      assert.ok(search);

      const slowOld = search.search({ query: 'slow request started before rest' }).catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));
      await search.search({ query: 'second request triggers rest' }).catch(() => undefined);
      assert.equal(seenKeys.length, 2);

      now += 30 * 60_000 + 1000;
      const recovered = await search.search({ query: 'request after rest expiry succeeds' });
      assert.ok(JSON.stringify(recovered).includes('healthy-reply'));

      const beforeLate = seenKeys.length;
      releaseLate401?.();
      await slowOld;

      const next = await search.search({ query: 'subsequent request must use recovered key immediately' });
      assert.ok(JSON.stringify(next).includes('healthy-reply'));
      assert.equal(
        seenKeys.length,
        beforeLate + 1,
        'late failure from an earlier request re-rested the already recovered healthy key; auth headers seen=' +
          JSON.stringify(seenKeys.map((h) => (h.startsWith('Bearer ') ? h.slice(0, 10) + '...' : h))),
      );
    } finally {
      Date.now = originalNow;
      globalThis.fetch = originalFetch;
      if (prevKey === undefined) delete process.env[envKey];
      else process.env[envKey] = prevKey;
      if (prevState === undefined) delete process.env.DSH_REACH_STATE_DIR;
      else process.env.DSH_REACH_STATE_DIR = prevState;
    }
  });
});
