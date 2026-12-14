#!/usr/bin/env node

import { crawl4aiProvider } from '../../src/providers/crawl4ai.ts';
import { ZhihuProvider } from '../../src/providers/zhihu.ts';
import { FreeBudgetGuard } from '../../src/freeBudget.ts';
import { createKeyResolver } from '../../src/credentials.ts';
import { apply } from '../../src/index.ts';
import { fetchProviderQuota, parseCrawl4aiQuota } from '../../src/quota.ts';
import { clearProviderUsage, nextUsageObservation, recordProviderUsage } from '../../src/quotaStore.ts';
import { resolveSettings } from '../../src/settings.ts';
import { requireKey } from '../../src/providers/shared.ts';
import { equal, ok, same } from '../../scripts/gates-lib.mjs';
import { runChecks } from './run.mjs';

const requests = [];
const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let responder = () => jsonResponse({});
globalThis.fetch = async (input, init = {}) => {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const method = String(init?.method ?? 'GET').toUpperCase();
  requests.push({ method, url, headers: new Headers(init?.headers) });
  return responder(url, init);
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

let quotaRow = 0;
const quotaProbe = async (providerId, payload, options = {}) => {
  quotaRow += 1;
  const baseURL = `https://offline.invalid/${providerId}/${quotaRow}`;
  responder = () => jsonResponse(payload);
  const before = requests.length;
  const reading = await fetchProviderQuota(providerId, {
    settings: () => ({ [providerId]: { enabled: true, apiKeyEnv: options.apiKeyEnv ?? 'SYNTHETIC_QUOTA_KEY', baseURL } }),
    resolveKey: options.resolveKey ?? (async () => 'synthetic-quota-key'),
    providers: undefined,
  });
  const sent = requests.slice(before);
  equal(sent.length, options.sent ?? 1, 'each quota row must send the expected number of requests');
  if (options.authorization !== undefined) {
    equal(sent[0].headers.get('authorization'), options.authorization, 'the quota request must carry the expected key');
  }
  return { reading, sent };
};

invariant('C415', async () => {
  const rows = [
    [plan(), { remaining: 870, limit: 900, used: 30 }],
    [plan({ account: { plan_usage: '', plan_limit: 0 } }), { remaining: 93, limit: 100, used: 7 }],
    [plan({ account: { plan_usage: 30, plan_limit: 0 } }), { remaining: 93, limit: 100, used: 7 }],
    [{}, { remaining: undefined, limit: undefined, used: undefined, access: 'keyless', freeEligible: false }],
  ];
  for (const [payload, expected] of rows) {
    const { reading, sent } = await quotaProbe('tavily', payload, { authorization: 'Bearer synthetic-quota-key' });
    ok(sent[0].url.includes('/usage'), 'the Tavily quota request must target the usage endpoint');
    equal(reading.remaining, expected.remaining, 'the Tavily remaining amount must follow the plan and key budgets');
    equal(reading.limit, expected.limit, 'the Tavily limit must follow the plan and key budgets');
    equal(reading.used, expected.used, 'the Tavily usage must follow the plan and key budgets');
    if (expected.access !== undefined) {
      equal(reading.access, expected.access, 'an unproven Tavily account must stay on keyless access');
      equal(reading.freeEligible, expected.freeEligible, 'an unproven Tavily account must not be marked free');
    }
  }
  const t0 = 1_700_000_000_000;
  let payload;
  responder = () => jsonResponse(payload);
  const sharedSettings = { tavily: { enabled: true, apiKeyEnv: 'SYNTHETIC_QUOTA_KEY', baseURL: 'https://offline.invalid/tavily/shared' } };
  const shared = (now) =>
    fetchProviderQuota('tavily', {
      settings: () => sharedSettings,
      resolveKey: async () => 'synthetic-quota-key',
      providers: undefined,
      now: () => now,
      cacheTtlMs: 1000,
    });
  const beforeShared = requests.length;
  const keyOnlyPlan = plan({ account: { plan_usage: '', plan_limit: 0 } });
  for (const [offset, rowPayload, remaining, sentCount, cached] of [
    [0, plan(), 870, 1, undefined],
    [500, keyOnlyPlan, 870, 1, true],
    [1000, keyOnlyPlan, 93, 2, undefined],
  ]) {
    payload = rowPayload;
    const reading = await shared(t0 + offset);
    equal(reading.remaining, remaining, 'the shared reading must follow the TTL and its own response');
    equal(reading.cached, cached, 'the shared reading cache flag must follow the TTL');
    equal(requests.length - beforeShared, sentCount, 'the shared reading must send the expected number of requests');
  }
  const isolated = await quotaProbe('tavily', plan());
  equal(isolated.reading.remaining, 870, 'a different endpoint must keep its own reading');
});

invariant('C416', async () => {
  const main = await quotaProbe(
    'zhihu',
    {
      Data: [
        null,
        { APIID: 'zhihu_search', RemainingQuota: '5000', TotalQuota: 5000, TotalUsed: 0 },
        { APIID: 'global_search', RemainingQuota: 0, TotalQuota: 5000, TotalUsed: 5000 },
      ],
    },
    { authorization: 'Bearer synthetic-quota-key' },
  );
  ok(main.sent[0].url.includes('/api/v1/quota'), 'the Zhihu quota request must target the quota endpoint');
  ok(main.sent[0].url.includes('APIIDs=global_search%2Czhihu_search'), 'the Zhihu quota request must ask for both buckets');
  same(main.reading.global, { remaining: 0, limit: 5000, used: 5000 }, 'global_search must be selected by APIID and keep numeric zero');
  same(main.reading.site, { remaining: 5000, limit: 5000, used: 0 }, 'zhihu_search must be selected by APIID in the reverse row order');
  same(main.reading.freeEligible, { global: false, site: true }, 'each Zhihu entry point must classify free eligibility independently');
  equal(main.reading.remaining, undefined, 'the grouped reading must not expose a top-level aggregate remaining value');
  const empty = { remaining: undefined, limit: undefined, used: undefined };
  for (const [payload, expectedGlobal, expectedSite] of [
    [
      {
        Data: [
          { APIID: 'global_search', RemainingQuota: 0, TotalQuota: null, TotalUsed: '' },
          { APIID: 'unrelated', RemainingQuota: 9, TotalQuota: 9, TotalUsed: 9 },
        ],
      },
      { remaining: 0, limit: undefined, used: undefined },
      empty,
    ],
    [{ Data: 'nope' }, empty, empty],
  ]) {
    const { reading } = await quotaProbe('zhihu', payload);
    same(reading.global, expectedGlobal, 'each Zhihu bucket must keep only its confirmed numbers');
    same(reading.site, expectedSite, 'each Zhihu bucket must keep only its confirmed numbers');
  }
});

invariant('C417', async () => {
  const main = await quotaProbe(
    'firecrawl',
    { data: { remainingCredits: 480, planCredits: 500 } },
    { authorization: 'Bearer synthetic-quota-key' },
  );
  ok(main.sent[0].url.includes('/v2/team/credit-usage'), 'the Firecrawl quota request must target the credit usage endpoint');
  equal(main.reading.remaining, 480, 'the firecrawl reading must take the remaining credits as they are');
  equal(main.reading.limit, 500, 'the firecrawl reading must take the plan credits as they are');
  for (const payload of [{ data: { remainingCredits: '480' } }, {}]) {
    const { reading } = await quotaProbe('firecrawl', payload);
    equal(reading.remaining, undefined, 'a missing or non-numeric Firecrawl credit count must stay unknown');
  }
  equal(main.reading.freeEligible, false, 'Firecrawl credits must not be guessed as free');
  ok(/do not identify which credits are free/u.test(main.reading.reason), 'Firecrawl must explain why automatic free use is unproven');
});

invariant('C418', async () => {
  const account = (current_plan, plan_usage) => ({ current_plan, plan_usage, plan_limit: 100, paygo_limit: 0, paygo_usage: 0 });
  const rows = [
    [plan({ key: { usage: 0, limit: 100 }, account: account('Free', 10) }), { freeEligible: true, access: 'account-free', remaining: 90 }],
    [plan({ key: { usage: 0, limit: 100 }, account: account('Research', 10) }), { freeEligible: false, access: 'keyless', remaining: 90 }],
    [plan({ key: { usage: 100, limit: 100 }, account: account('Free', 100) }), { freeEligible: false, access: 'keyless', remaining: 0 }],
  ];
  for (const [payload, expected] of rows) {
    const { reading } = await quotaProbe('tavily', payload);
    equal(reading.freeEligible, expected.freeEligible, 'Tavily free eligibility must follow the plan proof');
    equal(reading.access, expected.access, 'Tavily access must follow the plan proof');
    equal(reading.remaining, expected.remaining, 'Tavily remaining must follow the plan proof');
  }
  const crawlProbe = await quotaProbe('crawl4ai', { plan: 'Free', credits: 500 }, { sent: 0 });
  equal(crawlProbe.reading.remaining, undefined, 'Crawl4AI automatic quota must leave the balance unknown');
  equal(crawlProbe.reading.freeEligible, false, 'mixed Crawl4AI plan and purchased credits must not be guessed as free');
  ok(/free portion is not distinguishable/u.test(crawlProbe.reading.reason), 'Crawl4AI must explain the mixed balance');
  ok(/no balance request is sent/u.test(crawlProbe.reading.reason), 'Crawl4AI must state that no balance request is sent');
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
  for (const [providerId, settings, message] of [
    ['not-a-provider', quotaSettings(), 'does not expose a quota endpoint'],
    ['tavily', quotaSettings({ tavily: { enabled: false } }), 'disabled'],
    ['crawl4ai', quotaSettings(), 'Provider API key is not configured'],
  ]) {
    await reject(
      () => fetchProviderQuota(providerId, { settings, resolveKey: async () => undefined, providers: undefined }),
      'WEB_PROVIDER_UNAVAILABLE',
      message,
    );
  }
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
    const storeWins = createKeyResolver({ credentials: { resolve: async () => ({ value: 'from-store\n' }) } });
    const blankStore = createKeyResolver({ credentials: { resolve: async () => ({ value: '  ' }) } });
    for (const [resolver, authorization] of [
      [resolveKey, `Bearer ${FALLBACK_KEY}`],
      [storeWins, 'Bearer from-store'],
      [blankStore, `Bearer ${FALLBACK_KEY}`],
    ]) {
      await quotaProbe('tavily', plan(), { resolveKey: resolver, apiKeyEnv: 'TAVILY_API_KEY', authorization });
    }
    same(seen, ['TAVILY_API_KEY'], 'the resolver must ask the store with the plain variable name first');
  });
});

invariant('C423', async () => {
  await withTavilyEnv(async () => {
    for (const credentials of [{ resolve: async () => undefined }, undefined]) {
      const resolver = createKeyResolver(credentials === undefined ? {} : { credentials });
      await quotaProbe('tavily', plan(), { resolveKey: resolver, apiKeyEnv: 'TAVILY_API_KEY', authorization: `Bearer ${FALLBACK_KEY}` });
    }
  });
});

invariant('C424', async () => {
  await reject(() => requireKey(undefined, 'Tavily API key'), 'WEB_PROVIDER_CREDENTIAL_MISSING', 'Tavily API key is not configured');
  equal(requireKey('present', 'Tavily API key'), 'present', 'a present key must be returned untouched');
});

invariant('C425', async () => {
  const resolveKey = async () => undefined;
  const attempts = [
    [
      () =>
        new ZhihuProvider({
          settings: () => ({
            zhihu: { enabled: true, baseURL: 'https://developer.zhihu.com' },
            requestTimeoutMs: 1000,
            maxSnippetChars: 100,
          }),
          resolveKey,
        }).search({ query: 'test' }),
      'Zhihu Access Secret is not configured',
    ],
    [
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
      'Crawl4AI API key is not configured',
    ],
  ];
  for (const [run, message] of attempts) {
    const before = requests.length;
    await reject(run, 'WEB_PROVIDER_CREDENTIAL_MISSING', message);
    equal(requests.length - before, 0, 'a search without a key must not send a request');
  }
});

const FAKE_NOW = 1_700_000_000_000;

const seedKeenable = (stored) => {
  clearProviderUsage('keenable');
  if (stored !== undefined) recordProviderUsage('keenable', stored, nextUsageObservation(), FAKE_NOW);
};

const keenableCachedQuota = async (
  stored,
  search = () => {
    throw new Error('quota view must not search');
  },
) => {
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
  const { reading, searchCalls } = await keenableCachedQuota({ remaining: 7, sku: 'search.pro', paid: false });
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
  const { reading, searchCalls } = await keenableCachedQuota({ credits_remaining: ' ' });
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
  let confirmedRemaining = 0;
  responder = (url) => {
    const text = String(url);
    if (text.includes('/api/v1/quota')) {
      return jsonResponse({
        Code: 0,
        Data: [
          { APIID: 'global_search', RemainingQuota: confirmedRemaining, TotalQuota: 5000, TotalUsed: 5000 },
          { APIID: 'zhihu_search', RemainingQuota: 0, TotalQuota: 5000, TotalUsed: 5000 },
        ],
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
    equal(result.after - result.before, 0, `${label} must not send a request before failing`);
    return result;
  };
  const previousAllowPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  try {
    process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '0';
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
    for (const [label, run] of [
      [
        'manual Crawl4AI search without confirmed free quota',
        () => registeredSearch.get('crawl4ai')?.search({ query: 'manual free budget probe', maxResults: 1 }),
      ],
      [
        'manual Crawl4AI fetch without confirmed free quota',
        () => registeredFetch.get('crawl4ai')?.fetch({ url: 'https://example.com/manual' }),
      ],
      [
        'manual Zhihu global search without quota confirmation',
        () => registeredSearch.get('zhihu')?.search({ query: 'manual Zhihu global probe', maxResults: 1 }),
      ],
      [
        'manual Zhihu site search without quota confirmation',
        () => registeredSearch.get('zhihu-site')?.search({ query: 'site:zhihu.com manual Zhihu site probe', maxResults: 1 }),
      ],
    ]) {
      await expectBlocked(label, run);
    }
    for (const [patterns, label] of [
      [['/content/global_search', '/content/zhihu_search'], 'unconfirmed manual Zhihu search must not send any request'],
      [['/search/online', '/fetch'], 'unconfirmed manual Crawl4AI calls must not send any request'],
    ]) {
      equal(requests.filter((request) => patterns.some((pattern) => request.url.includes(pattern))).length, 0, label);
    }

    confirmedRemaining = 1;
    clearProviderUsage('zhihu');
    const confirmedReading = await fetchProviderQuota('zhihu', {
      settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL: 'https://developer.zhihu.com' } }),
      resolveKey: async () => syntheticKey,
      providers: undefined,
    });
    equal(confirmedReading.global?.remaining, 1, 'the confirmed quota probe must read one remaining credit');
    const beforeConfirmed = requests.filter((request) => request.url.includes('/content/global_search')).length;
    const confirmed = await attempt(() => registeredSearch.get('zhihu')?.search({ query: 'confirmed final quota probe', maxResults: 1 }));
    const afterConfirmed = requests.filter((request) => request.url.includes('/content/global_search')).length;
    equal(confirmed.error, undefined, `confirmed final Zhihu credit must succeed, saw ${confirmed.error?.code ?? confirmed.error?.name}`);
    equal(afterConfirmed - beforeConfirmed, 1, 'confirmed final credit must send exactly one global Zhihu request');
    equal(confirmed.outcome?.sources?.[0]?.url, 'https://www.zhihu.com/question/1', 'confirmed credit must return the synthetic result');
    await expectBlocked('manual Zhihu global search after final credit is spent', () =>
      registeredSearch.get('zhihu')?.search({ query: 'confirmed final quota probe', maxResults: 1 }),
    );
    const pendingQuota = [];
    const plannedQuota = [];
    responder = (url) => {
      const text = String(url);
      if (text.includes('/api/v1/quota')) {
        const snapshot = plannedQuota.shift() ?? confirmedRemaining;
        return new Promise((resolve) => {
          pendingQuota.push({ snapshot, resolve });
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
    const releaseQuota = (index) => {
      const pending = pendingQuota[index];
      pending.resolve(
        jsonResponse({
          Code: 0,
          Data: [
            { APIID: 'global_search', RemainingQuota: pending.snapshot, TotalQuota: 5000, TotalUsed: 5000 - pending.snapshot },
            { APIID: 'zhihu_search', RemainingQuota: pending.snapshot, TotalQuota: 5000, TotalUsed: 5000 - pending.snapshot },
          ],
        }),
      );
    };
    const waitQuota = async (count) => {
      for (let spins = 0; spins < 10000 && pendingQuota.length < count; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      ok(pendingQuota.length >= count, 'the controlled quota probe never arrived');
    };
    const zhihuQuotaDeps = (now) => ({
      settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL: 'https://developer.zhihu.com' } }),
      resolveKey: async () => syntheticKey,
      providers: undefined,
      now: () => now,
    });
    clearProviderUsage('zhihu');
    plannedQuota.push(1);
    const primeIndex = pendingQuota.length;
    const priming = fetchProviderQuota('zhihu', zhihuQuotaDeps(Date.now()));
    await waitQuota(primeIndex + 1);
    releaseQuota(primeIndex);
    equal((await priming).global.remaining, 1, 'the priming quota probe must confirm one credit');
    const refreshNow = Date.now() + 61_000;
    plannedQuota.push(1);
    const refreshIndex = pendingQuota.length;
    const refresh = fetchProviderQuota('zhihu', zhihuQuotaDeps(refreshNow));
    await waitQuota(refreshIndex + 1);
    const committed = await attempt(() => registeredSearch.get('zhihu')?.search({ query: 'spend the confirmed credit', maxResults: 1 }));
    equal(committed.error, undefined, 'the confirmed final credit must succeed while a refresh is in flight');
    releaseQuota(refreshIndex);
    const refreshReading = await refresh;
    equal(refreshReading.global.remaining, 0, 'the slow response must be corrected to the committed bucket value');
    equal(refreshReading.site.remaining, 1, 'the accepted site bucket must keep its probed value');
    equal(refreshReading.cached, undefined, 'an unadopted response must not be marked as a cache hit');
    await expectBlocked('manual Zhihu global search after an in-flight refresh returns a spent snapshot', () =>
      registeredSearch.get('zhihu')?.search({ query: 'must not resurrect the spent credit', maxResults: 1 }),
    );
    plannedQuota.push(0);
    const afterRefreshIndex = pendingQuota.length;
    const afterRefresh = fetchProviderQuota('zhihu', zhihuQuotaDeps(refreshNow));
    await waitQuota(afterRefreshIndex + 1);
    releaseQuota(afterRefreshIndex);
    const afterRefreshReading = await afterRefresh;
    equal(afterRefreshReading.global.remaining, 0, 'a fresh probe after the rejected refresh must read zero credits');
    equal(afterRefreshReading.cached, undefined, 'the spent snapshot must not survive in the display cache');
    clearProviderUsage('zhihu');
    plannedQuota.push(10, 1);
    const roundNow = Date.now();
    const staleIndex = pendingQuota.length;
    const staleProbe = fetchProviderQuota('zhihu', zhihuQuotaDeps(roundNow));
    await waitQuota(staleIndex + 1);
    const freshIndex = pendingQuota.length;
    const freshProbe = fetchProviderQuota('zhihu', zhihuQuotaDeps(roundNow));
    await waitQuota(freshIndex + 1);
    releaseQuota(freshIndex);
    equal((await freshProbe).global.remaining, 1, 'the later-started probe must confirm one credit');
    releaseQuota(staleIndex);
    const staleReading = await staleProbe;
    equal(staleReading.global.remaining, 1, 'the slow response must be corrected to the fresh bucket value');
    equal(staleReading.cached, undefined, 'the slow response must not be marked as a cache hit');
    const quotaRequestsBeforeThird = pendingQuota.length;
    const thirdReading = await fetchProviderQuota('zhihu', zhihuQuotaDeps(roundNow));
    equal(thirdReading.global.remaining, 1, 'the late stale response must not overwrite the display cache');
    equal(thirdReading.cached, true, 'the third reading must come from the fresh cached response');
    equal(pendingQuota.length, quotaRequestsBeforeThird, 'the third reading must not send another quota request');
    const spent = await attempt(() => registeredSearch.get('zhihu')?.search({ query: 'spend the fresh confirmed credit', maxResults: 1 }));
    equal(spent.error, undefined, 'the fresh confirmed credit must succeed once');
    await expectBlocked('manual Zhihu global search after the fresh credit is spent', () =>
      registeredSearch.get('zhihu')?.search({ query: 'must not spend the stale ten credits', maxResults: 1 }),
    );
    clearProviderUsage('zhihu');
    const crossInitiatedAt = Date.UTC(2026, 0, 15, 15, 59, 50);
    let crossClock = crossInitiatedAt;
    let crossCalls = 0;
    const crossGuard = new FreeBudgetGuard({
      settings: () => ({}),
      clock: () => crossClock,
      loadQuota: async () => {
        crossCalls += 1;
        crossClock = crossInitiatedAt + 20_000;
        if (crossCalls > 1) throw new Error('synthetic refresh failure');
        return {
          global: { remaining: 5, limit: 5000, used: 4995 },
          site: { remaining: 5, limit: 5000, used: 4995 },
        };
      },
    });
    const crossContext = { provider: 'zhihu', capability: 'search', request: { query: 'hello' }, settings: {} };
    const beforeMidnight = await crossGuard.begin(crossContext);
    ok(beforeMidnight.permit !== undefined, 'a refresh initiated before midnight must use the initiation day bucket');
    const afterMidnight = await crossGuard.begin(crossContext);
    ok(afterMidnight.permit === undefined, 'yesterday quota must not appear in the today bucket');
  } finally {
    responder = () => jsonResponse({});
    if (previousAllowPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousAllowPrivate;
    clearProviderUsage('zhihu');
  }
});

await runChecks(CASES.map(({ id, body }) => [id, body]));
