#!/usr/bin/env node

import { crawl4aiProvider } from '../../src/providers/crawl4ai.ts';
import { ZhihuProvider } from '../../src/providers/zhihu.ts';
import { createKeyResolver } from '../../src/credentials.ts';
import { apply } from '../../src/index.ts';
import { fetchProviderQuota, parseCrawl4aiQuota, parseFirecrawlQuota, parseTavilyQuota, parseZhihuQuota } from '../../src/quota.ts';
import {
  beijingDayKey,
  clearProviderUsage,
  nextUsageObservation,
  readQuotaBucket,
  recordProviderUsage,
  recordQuotaObservation,
} from '../../src/quotaStore.ts';
import { resolveSettings } from '../../src/settings.ts';
import { requireKey } from '../../src/providers/shared.ts';
import { equal, ok, same } from '../../scripts/gates-lib.mjs';
import { runChecks } from './run.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const CASES = [];
const invariant = (id, body) => CASES.push({ id, body });

const withEnv = async (name, value, run) => {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
};

const plan = (overrides = {}) => ({
  key: { usage: 7, limit: 100 },
  account: { plan_usage: 30, plan_limit: 900 },
  ...overrides,
});

invariant('C415', () => {
  const reading = parseTavilyQuota(plan(), 'tavily');
  equal(reading.remaining, 870, 'the plan budget must win over the per-key budget: 900-30');
  equal(reading.limit, 900, 'the reported limit must be the plan limit when the plan is present');
  equal(reading.used, 30, 'the reported usage must be the plan usage when the plan is present');
  const keyOnly = parseTavilyQuota(plan({ account: { plan_usage: '', plan_limit: 0 } }), 'tavily');
  equal(keyOnly.remaining, 93, 'without a plan budget the per-key budget answers: 100-7');
  equal(keyOnly.limit, 100, 'the reported limit falls back to the per-key limit');
  equal(keyOnly.used, 7, 'the reported usage falls back to the per-key usage');
  const mixed = parseTavilyQuota(plan({ account: { plan_usage: 30, plan_limit: 0 } }), 'tavily');
  equal(mixed.remaining, 93, 'a plan line with a zero limit must not shadow the per-key budget');
  const none = parseTavilyQuota(undefined, 'tavily');
  equal(none.remaining, undefined, 'no plan and no key budget must leave the remaining amount unknown');
  equal(none.limit, undefined, 'no plan and no key budget must leave the limit unknown');
  equal(none.access, 'keyless', 'an unproven Tavily account must stay on keyless access');
  equal(none.freeEligible, false, 'an unproven Tavily account must not be marked free');
});

invariant('C416', () => {
  const reading = parseZhihuQuota(
    {
      Data: [
        null,
        { APIID: 'zhihu_search', RemainingQuota: '5000', TotalQuota: 5000, TotalUsed: 0 },
        { APIID: 'global_search', RemainingQuota: 0, TotalQuota: 5000, TotalUsed: 5000 },
      ],
    },
    'zhihu',
  );
  same(reading.global, { remaining: 0, limit: 5000, used: 5000 }, 'global_search must be selected by APIID and keep numeric zero');
  same(reading.site, { remaining: 5000, limit: 5000, used: 0 }, 'zhihu_search must be selected by APIID in the reverse row order');
  same(reading.freeEligible, { global: false, site: true }, 'each Zhihu entry point must classify free eligibility independently');
  equal(reading.remaining, undefined, 'the grouped reading must not expose a top-level aggregate remaining value');

  const partial = parseZhihuQuota(
    {
      Data: [
        { APIID: 'global_search', RemainingQuota: 0, TotalQuota: null, TotalUsed: '' },
        { APIID: 'unrelated', RemainingQuota: 9, TotalQuota: 9, TotalUsed: 9 },
      ],
    },
    'zhihu',
  );
  same(partial.global, { remaining: 0, limit: undefined, used: undefined }, 'a missing or invalid Zhihu value must stay undefined');
  same(
    partial.site,
    { remaining: undefined, limit: undefined, used: undefined },
    'a missing APIID must keep its bucket with undefined values',
  );
  const garbage = parseZhihuQuota({ Data: 'nope' }, 'zhihu');
  same(garbage.global, { remaining: undefined, limit: undefined, used: undefined }, 'non-array Data must keep the global bucket empty');
  same(garbage.site, { remaining: undefined, limit: undefined, used: undefined }, 'non-array Data must keep the site bucket empty');
});

invariant('C417', () => {
  const firecrawl = parseFirecrawlQuota({ data: { remainingCredits: 480, planCredits: 500 } }, 'firecrawl');
  equal(firecrawl.remaining, 480, 'the firecrawl reading must take the remaining credits as they are');
  equal(firecrawl.limit, 500, 'the firecrawl reading must take the plan credits as they are');
  const firecrawlShape = parseFirecrawlQuota({ data: { remainingCredits: '480' } }, 'firecrawl');
  equal(firecrawlShape.remaining, undefined, 'a string credit count must not be silently coerced into a number');
  const firecrawlMiss = parseFirecrawlQuota({}, 'firecrawl');
  equal(firecrawlMiss.remaining, undefined, 'a response without the data block must leave the reading unknown');
  equal(firecrawl.freeEligible, false, 'Firecrawl credits must not be guessed as free');
  ok(/do not identify which credits are free/u.test(firecrawl.reason), 'Firecrawl must explain why automatic free use is unproven');
});

invariant('C418', () => {
  const free = parseTavilyQuota(
    {
      key: { usage: 0, limit: 100 },
      account: { current_plan: 'Free', plan_usage: 10, plan_limit: 100, paygo_limit: 0, paygo_usage: 0 },
    },
    'tavily',
  );
  equal(free.freeEligible, true, 'an explicit Free plan with disabled paygo and remaining credits is free eligible');
  equal(free.access, 'account-free', 'the free Tavily account must expose account-free access');

  const unknownPlan = parseTavilyQuota(
    {
      key: { usage: 0, limit: 100 },
      account: { current_plan: 'Research', plan_usage: 10, plan_limit: 100, paygo_limit: 0, paygo_usage: 0 },
    },
    'tavily',
  );
  equal(unknownPlan.freeEligible, false, 'a plan name alone must not prove free eligibility');
  equal(unknownPlan.access, 'keyless', 'automatic routing must fall back to Tavily keyless access');

  const exhausted = parseTavilyQuota(
    {
      key: { usage: 100, limit: 100 },
      account: { current_plan: 'Free', plan_usage: 100, plan_limit: 100, paygo_limit: 0, paygo_usage: 0 },
    },
    'tavily',
  );
  equal(exhausted.freeEligible, false, 'an exhausted Free plan is not eligible for automatic account access');
  equal(exhausted.access, 'keyless', 'an exhausted Free plan must fall back to keyless access');

  const crawl = parseCrawl4aiQuota({ plan: 'Free', credits: 500 }, 'crawl4ai');
  equal(crawl.remaining, 500, 'Crawl4AI must read the available balance');
  equal(crawl.freeEligible, false, 'mixed Crawl4AI plan and purchased credits must not be guessed as free');
  ok(/free portion is not distinguishable/u.test(crawl.reason), 'Crawl4AI must explain the mixed balance');
});

const quotaSettings =
  (overrides = {}) =>
  () => ({
    tavily: { enabled: true, apiKeyEnv: 'TAVILY_API_KEY', baseURL: 'https://api.tavily.com' },
    ...overrides,
  });

const reject = async (run, code, message) => {
  let error;
  try {
    await run();
  } catch (caught) {
    error = caught;
  }
  ok(error !== undefined, `expected a rejection with ${code}, but the call succeeded`);
  equal(error.code, code, `the failure must carry code ${code}`);
  ok(message === undefined || new RegExp(message, 'u').test(String(error.message ?? error)), `the message must mention: ${message}`);
};

invariant('C419', async () => {
  await reject(
    () => fetchProviderQuota('not-a-provider', { settings: quotaSettings(), resolveKey: async () => undefined, providers: undefined }),
    'WEB_PROVIDER_UNAVAILABLE',
    'does not expose a quota endpoint',
  );
  await reject(
    () =>
      fetchProviderQuota('tavily', {
        settings: quotaSettings({ tavily: { enabled: false } }),
        resolveKey: async () => undefined,
        providers: undefined,
      }),
    'WEB_PROVIDER_UNAVAILABLE',
    'disabled',
  );
  await reject(
    () =>
      fetchProviderQuota('crawl4ai', {
        settings: quotaSettings(),
        resolveKey: async () => undefined,
        providers: undefined,
      }),
    'WEB_PROVIDER_UNAVAILABLE',
    'Provider API key is not configured',
  );
});

invariant('C420', async () => {
  const noReading = { settings: quotaSettings(), resolveKey: async () => 'k', providers: undefined };
  seedKeenable();
  const kept = await fetchProviderQuota('keenable', noReading);
  equal(kept.ok, true, 'Keenable without a stored reading must answer ok');
  equal(kept.providerId, 'keenable', 'Keenable must identify itself');
  equal(kept.cached, true, 'Keenable without a stored reading must return a cached envelope');
  equal(kept.access, 'keyless', 'Keenable automatic calls must stay keyless');
  equal(kept.freeEligible, true, 'Keenable keyless calls must be free eligible');
  equal(kept.balanceMixed, true, 'Keenable balance must remain marked mixed');
  equal(kept.balanceLagging, true, 'Keenable balance must remain marked lagging');
});

invariant('C421', async () => {
  await withEnv('TAVILY_API_KEY', undefined, () =>
    reject(
      () => fetchProviderQuota('tavily', { settings: quotaSettings(), resolveKey: createKeyResolver({}), providers: undefined }),
      'WEB_PROVIDER_UNAVAILABLE',
      'Provider API key is not configured',
    ),
  );
});

const FALLBACK_KEY = ['gate', 'fallback', 'not', 'a', 'key'].join('-');

const withTavilyEnv = (run) => withEnv('TAVILY_API_KEY', FALLBACK_KEY, run);

invariant('C422', async () => {
  await withTavilyEnv(async () => {
    const seen = [];
    const resolveKey = createKeyResolver({
      credentials: {
        resolve: async (reference) => {
          seen.push(String(reference));
          throw new Error('credential store is down');
        },
      },
    });
    same(
      await resolveKey('TAVILY_API_KEY'),
      FALLBACK_KEY,
      'when the credential store throws the resolver must read the environment instead',
    );
    same(seen, ['TAVILY_API_KEY'], 'the resolver must ask the store with the plain variable name first');
    const resolvingDb = { resolve: async () => ({ value: 'from-store\n' }) };
    same(
      await createKeyResolver({ credentials: resolvingDb })('TAVILY_API_KEY'),
      'from-store',
      'a store value must win over the environment',
    );
    same(
      await createKeyResolver({ credentials: { resolve: async () => ({ value: '  ' }) } })('TAVILY_API_KEY'),
      FALLBACK_KEY,
      'a blank store value must fall through to the environment',
    );
  });
});

invariant('C423', async () => {
  await withTavilyEnv(async () => {
    same(
      await createKeyResolver({ credentials: { resolve: async () => undefined } })('TAVILY_API_KEY'),
      FALLBACK_KEY,
      'a store that resolves to nothing must fall back to the environment',
    );
    same(
      await createKeyResolver({})('TAVILY_API_KEY'),
      FALLBACK_KEY,
      'without any credential store the resolver must read the environment directly',
    );
  });
});

invariant('C424', async () => {
  await reject(() => requireKey(undefined, 'Tavily API key'), 'WEB_PROVIDER_CREDENTIAL_MISSING', 'Tavily API key is not configured');
  equal(requireKey('present', 'Tavily API key'), 'present', 'a present key must be returned untouched');
});

invariant('C425', async () => {
  const resolveKey = async () => undefined;
  await reject(
    () =>
      new ZhihuProvider({
        settings: () => ({
          zhihu: { enabled: true, baseURL: 'https://developer.zhihu.com' },
          requestTimeoutMs: 1000,
          maxSnippetChars: 100,
        }),
        resolveKey,
      }).search({ query: 'test' }),
    'WEB_PROVIDER_CREDENTIAL_MISSING',
    'Zhihu Access Secret is not configured',
  );
  await reject(
    () =>
      new crawl4aiProvider({
        settings: () => ({
          crawl4ai: { enabled: true, apiKeyEnv: 'CRAWL4AI_API_KEY', baseURL: 'https://api.crawl4ai.com' },
          requestTimeoutMs: 1000,
          maxSnippetChars: 100,
          maxFetchChars: 1000,
        }),
        resolveKey,
      }).search({ query: 'test' }),
    'WEB_PROVIDER_CREDENTIAL_MISSING',
    'Crawl4AI API key is not configured',
  );
});

const FAKE_NOW = 1_700_000_000_000;

const seedKeenable = (stored) => {
  clearProviderUsage('keenable');
  if (stored !== undefined) recordProviderUsage('keenable', stored, nextUsageObservation(), FAKE_NOW);
};

const keenableCachedQuota = async (stored, search) => {
  seedKeenable(stored);
  let searchCalls = 0;
  const reading = await fetchProviderQuota('keenable', {
    settings: quotaSettings(),
    resolveKey: async () => 'k',
    providers: {
      keenable: {
        available: () => true,
        search: async () => {
          searchCalls += 1;
          return search();
        },
      },
    },
  });
  return { reading, searchCalls };
};

invariant('C513', async () => {
  const { reading, searchCalls } = await keenableCachedQuota({ remaining: 7, sku: 'search.pro', paid: false }, () => {
    throw new Error('quota view must not search');
  });
  equal(searchCalls, 0, '查看 Keenable 额度时不得发起搜索');
  equal(reading.remaining, 7, '缓存读数要带出之前记录的 remaining');
  equal(reading.cached, true, '兜底读数必须标 cached:true');
  equal(reading.at, FAKE_NOW, '缓存读数必须保留最后一次用量时间');
  equal(reading.sku, 'search.pro', '缓存读数必须保留已记录的 sku');
  equal(reading.paid, false, '缓存读数必须保留已记录的 paid 标记');
});

invariant('C541', async () => {
  const { reading, searchCalls } = await keenableCachedQuota({ credits_remaining: 9 }, () => {
    throw Object.assign(new Error('upstream answered 503'), { code: 'WEB_PROVIDER_ERROR' });
  });
  equal(searchCalls, 0, '缓存命中也不得触碰 Keenable 搜索通道');
  equal(reading.ok, true, '上游搜索通道返回 503 时缓存读数仍必须返回 ok');
});

invariant('C542', async () => {
  const { reading, searchCalls } = await keenableCachedQuota({ credits_remaining: ' ' }, () => {
    throw new Error('quota view must not search');
  });
  equal(searchCalls, 0, '无缓存时也不得为了查额度发起 Keenable 搜索');
  equal(reading.ok, true, '无缓存时必须返回 ok');
  equal(reading.providerId, 'keenable', '无缓存时必须返回 providerId');
  equal(reading.cached, true, '无缓存时必须返回 cached:true');
  equal(reading.access, 'keyless', '无缓存时仍必须声明 keyless 访问');
  equal(reading.freeEligible, true, '无缓存时仍必须声明免费资格');
  ok(!Object.hasOwn(reading, 'remaining'), '无缓存响应不得伪造 remaining 属性');
});

invariant('C543', async () => {
  const context = { settings: quotaSettings(), resolveKey: async () => 'k', providers: undefined };
  const anysearch = await fetchProviderQuota('anysearch', context);
  equal(anysearch.access, 'keyless', 'AnySearch automatic calls must stay keyless');
  equal(anysearch.freeEligible, true, 'AnySearch anonymous quota must be free eligible');
  equal(anysearch.freePath, 'anonymous', 'AnySearch must name its anonymous path');
  equal(anysearch.period, 'utc-day', 'AnySearch free quota must use its UTC day');

  seedKeenable({ remaining: 4 });
  const keenable = await fetchProviderQuota('keenable', context);
  equal(keenable.access, 'keyless', 'Keenable automatic calls must stay keyless');
  equal(keenable.freeEligible, true, 'Keenable keyless calls must be free eligible');
  equal(keenable.balanceMixed, true, 'Keenable balance must remain mixed');
  equal(keenable.balanceLagging, true, 'Keenable balance must remain lagging');
  equal(keenable.remaining, 4, 'Keenable must carry the cached remaining amount');

  let exaError;
  try {
    await fetchProviderQuota('exa', context);
  } catch (error) {
    exaError = error;
  }
  ok(exaError !== undefined, 'Exa must refuse an unprovable free balance');
  equal(exaError.code, 'WEB_PROVIDER_UNAVAILABLE', 'Exa refusal must be unavailable');
  equal(exaError.providerId, 'exa', 'Exa refusal must identify the provider');
});

invariant('C544', async () => {
  const syntheticKey = 'gate-synthetic-key-not-a-real-secret';
  const requests = [];
  const jsonResponse = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const responseFor = (url) => {
    const text = String(url);
    if (text.includes('/api/v1/quota')) {
      return jsonResponse({
        Code: 0,
        Data: [
          { APIID: 'global_search', RemainingQuota: 0, TotalQuota: 5000, TotalUsed: 5000 },
          { APIID: 'zhihu_search', RemainingQuota: 0, TotalQuota: 5000, TotalUsed: 5000 },
        ],
      });
    }
    if (text.includes('/online/search')) {
      return jsonResponse({
        code: 0,
        data: {
          results: [{ url: 'https://example.com/manual', title: 'Manual result', snippet: 'recorded synthetic result' }],
        },
      });
    }
    if (text.includes('/zhihu_search') || text.includes('/global_search')) {
      return jsonResponse({
        Code: 0,
        Data: {
          Items: [
            {
              Url: 'https://www.zhihu.com/question/1',
              Title: 'Manual Zhihu result',
              ContentText: 'recorded synthetic result',
            },
          ],
        },
      });
    }
    return jsonResponse({ error: 'unexpected synthetic request' }, 599);
  };
  const capture = async (input, init = {}) => {
    const method = String(init?.method ?? 'GET').toUpperCase();
    const url = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    requests.push({ method, url });
    return responseFor(url);
  };
  const registeredSearch = new Map();
  const registeredFetch = new Map();
  const makeHost = (settingsOverrides) => {
    const config = resolveSettings({
      ...settingsOverrides,
      requestTimeoutMs: 8000,
      maxSnippetChars: 4000,
      maxFetchChars: 200000,
      breakerCooldownMs: 1,
    });
    const ctx = {
      web: {
        registerSearchProvider(provider) {
          registeredSearch.set(provider.id, provider);
        },
        registerFetchProvider(provider) {
          registeredFetch.set(provider.id, provider);
        },
      },
      credentials: {
        resolve: async (reference) => {
          const name = String(reference ?? '').trim();
          return name.length > 0 ? { value: syntheticKey } : undefined;
        },
      },
      get: () => ({ startedBundles: ['@deepseek-ai/dsh-tool-web'] }),
      logger: () => ({ debug() {}, warn() {} }),
    };
    apply(ctx, config);
  };
  const attempt = async (run) => {
    const before = requests.length;
    let outcome;
    let error;
    try {
      outcome = await run();
    } catch (caught) {
      error = caught;
    }
    return { before, after: requests.length, outcome, error };
  };
  const expectBlocked = async (label, run) => {
    const result = await attempt(run);
    ok(result.error !== undefined, `${label} unexpectedly succeeded without a confirmed free route`);
    equal(
      result.after - result.before,
      0,
      `${label} sent ${result.after - result.before} synthetic paid request(s) before failing (${result.error?.code ?? result.error?.name})`,
    );
    return result;
  };
  const previousFetch = globalThis.fetch;
  const previousAllowPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  try {
    process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '0';
    globalThis.fetch = capture;
    clearProviderUsage('zhihu');
    makeHost({
      anysearchEnabled: false,
      keenableEnabled: false,
      tavilyEnabled: false,
      exaEnabled: false,
      firecrawlEnabled: false,
      'crawl4aiSearchEnabled': true,
      zhihuEnabled: true,
      httpEnabled: true,
      cloudFetchEnabled: true,
    });
    await expectBlocked('manual Crawl4AI search without confirmed free quota', () =>
      registeredSearch.get('crawl4ai')?.search({ query: 'manual free budget probe', maxResults: 1 }),
    );
    await expectBlocked('manual Crawl4AI fetch without confirmed free quota', () =>
      registeredFetch.get('crawl4ai')?.fetch({ url: 'https://example.com/manual' }),
    );
    await expectBlocked('manual Zhihu global search without quota confirmation', () =>
      registeredSearch.get('zhihu')?.search({ query: 'manual Zhihu global probe', maxResults: 1 }),
    );
    await expectBlocked('manual Zhihu site search without quota confirmation', () =>
      registeredSearch.get('zhihu-site')?.search({ query: 'site:zhihu.com manual Zhihu site probe', maxResults: 1 }),
    );
    equal(
      requests.filter((request) => request.url.includes('/content/global_search') || request.url.includes('/content/zhihu_search')).length,
      0,
      'unconfirmed manual Zhihu search must not send any request',
    );
    equal(
      requests.filter((request) => request.url.includes('/search/online') || request.url.includes('/fetch')).length,
      0,
      'unconfirmed manual Crawl4AI calls must not send any request',
    );

    await new Promise((resolveWait) => setTimeout(resolveWait, 5));
    const confirmedAt = Date.now();
    recordQuotaObservation({
      providerId: 'zhihu',
      bucket: 'global',
      period: beijingDayKey(confirmedAt),
      remaining: 1,
      limit: 5000,
      used: 4999,
      at: confirmedAt,
      observed: nextUsageObservation() + 1000,
      freeEligible: true,
      reason: 'synthetic confirmed free quota for public-host regression',
    });
    const beforeConfirmed = requests.filter((request) => request.url.includes('/content/global_search')).length;
    const confirmed = await attempt(() => registeredSearch.get('zhihu')?.search({ query: 'confirmed final quota probe', maxResults: 1 }));
    const afterConfirmed = requests.filter((request) => request.url.includes('/content/global_search')).length;
    equal(confirmed.error, undefined, `confirmed final Zhihu credit must succeed, saw ${confirmed.error?.code ?? confirmed.error?.name}`);
    equal(afterConfirmed - beforeConfirmed, 1, 'confirmed final credit must send exactly one global Zhihu request');
    equal(
      confirmed.outcome?.sources?.[0]?.url,
      'https://www.zhihu.com/question/1',
      'confirmed final credit must return the synthetic Zhihu result',
    );
    const bucket = readQuotaBucket('zhihu', 'global', beijingDayKey(confirmedAt));
    equal(bucket?.remaining, 0, 'confirmed final credit must expire at zero remaining');
    equal(bucket?.used, 5000, 'confirmed final credit must be charged exactly once');
    await expectBlocked('manual Zhihu global search after final credit is spent', () =>
      registeredSearch.get('zhihu')?.search({ query: 'confirmed final quota probe', maxResults: 1 }),
    );
  } finally {
    globalThis.fetch = previousFetch;
    if (previousAllowPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousAllowPrivate;
    clearProviderUsage('zhihu');
  }
});

await runChecks(CASES.map(({ id, body }) => [id, body]));
