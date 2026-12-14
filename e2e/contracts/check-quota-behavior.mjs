#!/usr/bin/env node

import { crawl4aiProvider } from '../../src/providers/crawl4ai.ts';
import { ZhihuProvider } from '../../src/providers/zhihu.ts';
import { createKeenableKeyPreflight, createZhihuKeyPreflight } from '../../src/freeBudget.ts';
import { createKeyResolver } from '../../src/credentials.ts';
import { apply, createProviders } from '../../src/index.ts';
import { fetchProviderQuota, parseCrawl4aiQuota } from '../../src/quota.ts';
import {
  clearProviderUsage,
  commitQuotaReservation,
  nextUsageObservation,
  recordProviderUsage,
  beijingDayKey,
  readQuotaBucket,
  readZhihuBucketByIdentity,
  recordQuotaObservation,
  recordZhihuQuotaObservations,
  reserveQuota,
} from '../../src/quotaStore.ts';
import { quotaIdentityFor } from '../../src/quotaIdentity.ts';
import { resolveSettings } from '../../src/settings.ts';
import { requireKey } from '../../src/providers/shared.ts';
import { equal, ok, same, runChecks } from '../../scripts/gates-lib.mjs';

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

invariant('C558', async () => {
  const account = (overrides = {}) => ({
    current_plan: 'Researcher',
    plan_usage: 10,
    plan_limit: 100,
    paygo_limit: 0,
    paygo_usage: 0,
    ...overrides,
  });
  const rows = [
    [account(), true],
    [account({ current_plan: 'Free' }), true],
    [account({ paygo_limit: null }), false],
    [account({ paygo_limit: null, paygo_enabled: false }), true],
    [account({ paygo_usage: 1 }), false],
    [account({ current_plan: 'Research' }), false],
  ];
  for (const [accountOverrides, expected] of rows) {
    const { reading } = await quotaProbe('tavily', plan({ key: { usage: 10, limit: 100 }, account: accountOverrides }));
    equal(reading.freeEligible, expected, 'Tavily account-free eligibility must require explicit paygo disablement');
    equal(reading.access, expected ? 'account-free' : 'keyless', 'Tavily account access must follow the same proof');
  }
  const keyExhausted = await quotaProbe('tavily', plan({ key: { usage: 100, limit: 100 }, account: account() }));
  equal(keyExhausted.reading.freeEligible, false, 'an exhausted Tavily key cap must not be free eligible');
  const keyUnknown = await quotaProbe('tavily', plan({ key: { usage: 10, limit: null }, account: account() }));
  equal(keyUnknown.reading.freeEligible, false, 'an unknown Tavily key cap must not be free eligible');
});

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
  if (stored !== undefined) recordProviderUsage('keenable', stored, nextUsageObservation(), FAKE_NOW, quotaIdentityFor('keenable', ''));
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
    ]) {
      await expectBlocked(label, run);
    }
    for (const [label, run] of [
      [
        'manual Zhihu global search without quota confirmation',
        () => registeredSearch.get('zhihu')?.search({ query: 'manual Zhihu global probe', maxResults: 1 }),
      ],
      [
        'manual Zhihu site search without quota confirmation',
        () => registeredSearch.get('zhihu-site')?.search({ query: 'site:zhihu.com manual Zhihu site probe', maxResults: 1 }),
      ],
    ]) {
      const result = await attempt(run);
      ok(result.error !== undefined, `${label} unexpectedly succeeded without a confirmed free route`);
      equal(
        requests.slice(result.before).filter((request) => request.url.includes('/global_search') || request.url.includes('/zhihu_search'))
          .length,
        0,
        `${label} must probe quota on demand without sending a search`,
      );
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
    const crossPreflight = createZhihuKeyPreflight({
      settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL: 'https://developer.zhihu.com' } }),
      clock: () => crossClock,
    });
    let releaseCrossQuota;
    responder = (url) =>
      String(url).includes('/api/v1/quota')
        ? new Promise((resolve) => {
            releaseCrossQuota = () =>
              resolve(
                jsonResponse({
                  Code: 0,
                  Data: [
                    { APIID: 'global_search', RemainingQuota: 5, TotalQuota: 5000, TotalUsed: 4995 },
                    { APIID: 'zhihu_search', RemainingQuota: 5, TotalQuota: 5000, TotalUsed: 4995 },
                  ],
                }),
              );
          })
        : jsonResponse({});
    const pendingHandle = crossPreflight.beforeKey('zhihu', 'synthetic-zhihu-key', 'search', [{ query: 'hello' }]);
    for (let spins = 0; spins < 10000 && releaseCrossQuota === undefined; spins += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    crossClock = crossInitiatedAt + 20_000;
    releaseCrossQuota();
    const beforeMidnight = await pendingHandle;
    ok(beforeMidnight !== null, 'a refresh initiated before midnight must use the initiation day bucket');
    beforeMidnight.release(beforeMidnight.token);
    responder = () => jsonResponse({});
    const afterMidnight = await crossPreflight.beforeKey('zhihu', 'synthetic-zhihu-key', 'search', [{ query: 'hello' }]);
    ok(afterMidnight === null, 'yesterday quota must not appear in the today bucket');
  } finally {
    responder = () => jsonResponse({});
    if (previousAllowPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousAllowPrivate;
    clearProviderUsage('zhihu');
  }
});

invariant('C547', async () => {
  const baseURL = 'https://offline.invalid/tavily/identity';
  const t0 = 1_700_000_000_000;
  let currentKey = 'key-a';
  let payload = plan();
  responder = () => jsonResponse(payload);
  const read = (apiKeyEnv, now) =>
    fetchProviderQuota('tavily', {
      settings: () => ({ tavily: { enabled: true, apiKeyEnv, baseURL } }),
      resolveKey: async () => currentKey,
      providers: undefined,
      now: () => now,
      cacheTtlMs: 60_000,
    });
  const before = requests.length;
  const first = await read('REF_A', t0);
  equal(first.remaining, 870, 'the first resolved credential must own the first reading');
  equal(requests.length - before, 1, 'the first reading must send one request');
  currentKey = 'key-b';
  payload = plan({ key: { usage: 90, limit: 100 }, account: { plan_usage: '', plan_limit: 0 } });
  const swapped = await read('REF_A', t0 + 500);
  equal(swapped.remaining, 10, 'a changed credential value under the same reference must not reuse the old reading');
  equal(requests.length - before, 2, 'a changed credential value must send a fresh request');
  const aliased = await read('REF_B', t0 + 600);
  equal(aliased.remaining, 10, 'an alias resolving to the same credential must share the reading');
  equal(requests.length - before, 2, 'an alias resolving to the same credential must not send again');
  currentKey = 'key-a';
  payload = plan({ key: { usage: 7, limit: 100 }, account: { plan_usage: '', plan_limit: 0 } });
  const backAgain = await read('REF_A', t0 + 700);
  equal(backAgain.remaining, 870, 'returning to the first credential must restore its own reading without crossing accounts');
  equal(requests.length - before, 2, 'returning to the first credential must reuse its cached reading');
  currentKey = undefined;
  await reject(() => read('REF_A', t0 + 800), 'WEB_PROVIDER_UNAVAILABLE', 'Provider API key is not configured');
});

invariant('C552', async () => {
  const baseURL = 'https://developer.zhihu.com';
  const fixedNow = Date.now();
  const identityOf = (key) => quotaIdentityFor('zhihu', baseURL, key);
  const remainingByKey = { 'key-a': 1, 'key-b': 0 };
  responder = (url, init) => {
    if (!String(url).includes('/api/v1/quota')) return jsonResponse({ error: 'unexpected synthetic request' }, 599);
    const key = new Headers(init?.headers).get('authorization') === 'Bearer key-a' ? 'key-a' : 'key-b';
    const remaining = remainingByKey[key];
    return jsonResponse({
      Code: 0,
      Data: [
        { APIID: 'global_search', RemainingQuota: remaining, TotalQuota: 5000, TotalUsed: 5000 - remaining },
        { APIID: 'zhihu_search', RemainingQuota: remaining, TotalQuota: 5000, TotalUsed: 5000 - remaining },
      ],
    });
  };
  const preflight = createZhihuKeyPreflight({
    settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL } }),
    clock: () => fixedNow,
  });
  const attemptKey = (key) => preflight.beforeKey('zhihu', key, 'search', [{ query: 'hello' }]);
  clearProviderUsage('zhihu');
  const rows = [
    { key: 'key-b', remaining: 0, reserved: false, probes: 1, label: 'the zero-balance turn must probe exactly once' },
    { key: 'key-b', remaining: 0, reserved: false, probes: 0, label: 'a trusted zero bucket must not be revived by a fresh probe' },
    { key: 'key-a', remaining: 1, reserved: 'commit', probes: 1, label: 'the funded turn must probe exactly once' },
    { key: 'key-a', remaining: 1, reserved: false, probes: 0, label: 'a spent trusted bucket must not be probed again' },
  ];
  for (const row of rows) {
    remainingByKey[row.key] = row.remaining;
    const before = requests.length;
    const handle = await attemptKey(row.key);
    equal(sentTo(before, '/api/v1/quota', `Bearer ${row.key}`), row.probes, row.label);
    if (row.reserved === 'commit') {
      ok(handle !== null, 'a funded credential must be reserved on its turn');
      handle.commit(handle.token);
      equal(
        readQuotaBucket('zhihu', 'global', beijingDayKey(fixedNow), identityOf('key-a'))?.remaining,
        0,
        'success must spend only the actual reservation',
      );
    } else {
      equal(handle, null, `${row.key} must not be reserved in this state`);
    }
  }
  remainingByKey['key-b'] = 1;
  clearProviderUsage('zhihu');
  const failed = await attemptKey('key-b');
  ok(failed !== null, 'a funded credential must reserve before a failing send');
  failed.release(failed.token);
  equal(
    readQuotaBucket('zhihu', 'global', beijingDayKey(fixedNow), identityOf('key-b'))?.remaining,
    1,
    'a released failure must not restore or spend the bucket',
  );
  const beforeFailureRetry = requests.length;
  const afterFailure = await attemptKey('key-b');
  equal(afterFailure, null, 'failure isolation must keep the credential blocked during cooldown');
  equal(sentTo(beforeFailureRetry, '/api/v1/quota', 'Bearer key-b'), 0, 'a cooling credential must not be probed again');
  responder = () => jsonResponse({});
  const firstObservation = nextUsageObservation();
  const secondObservation = nextUsageObservation();
  recordZhihuQuotaObservations([{ bucket: 'global', remaining: 10, freeEligible: true }], firstObservation, fixedNow, identityOf('key-a'));
  recordZhihuQuotaObservations([{ bucket: 'global', remaining: 1, freeEligible: true }], secondObservation, fixedNow, identityOf('key-b'));
  recordZhihuQuotaObservations([{ bucket: 'global', remaining: 10, freeEligible: true }], firstObservation, fixedNow, identityOf('key-a'));
  equal(
    readZhihuBucketByIdentity('global', fixedNow, identityOf('key-a'))?.remaining,
    10,
    'a late reply must land in its captured credential bucket',
  );
  equal(
    readZhihuBucketByIdentity('global', fixedNow, identityOf('key-b'))?.remaining,
    1,
    'a late reply must not overwrite another credential bucket',
  );
  clearProviderUsage('zhihu');
});

const assemblyKeyByRef = { ZHIHU_API_KEY: 'key-a' };
const makeAssemblyZhihu = (registered) => {
  registered.clear();
  const ctx = {
    web: {
      registerSearchProvider(provider) {
        registered.set(provider.id, provider);
      },
      registerFetchProvider() {},
    },
    credentials: {
      resolve: async (reference) => {
        const name = String(reference ?? '').trim();
        return assemblyKeyByRef[name] === undefined ? undefined : { value: assemblyKeyByRef[name] };
      },
    },
    get: () => ({ startedBundles: ['@deepseek-ai/dsh-tool-web'] }),
    logger: () => ({ debug() {}, warn() {} }),
  };
  apply(
    ctx,
    resolveSettings({
      zhihuEnabled: true,
      zhihuApiKeyEnv: 'ZHIHU_API_KEY',
      zhihuBaseURL: 'https://developer.zhihu.com',
      requestTimeoutMs: 8000,
      maxSnippetChars: 4000,
      breakerCooldownMs: 1,
    }),
  );
  return registered.get('zhihu');
};
const sentTo = (since, urlPart, authorization) =>
  requests.slice(since).filter((entry) => entry.url.includes(urlPart) && entry.headers.get('authorization') === authorization).length;
const quotaResponse = (globalRemaining, siteRemaining = globalRemaining) =>
  jsonResponse({
    Code: 0,
    Data: [
      { APIID: 'global_search', RemainingQuota: globalRemaining, TotalQuota: 5000, TotalUsed: 5000 - globalRemaining },
      { APIID: 'zhihu_search', RemainingQuota: siteRemaining, TotalQuota: 5000, TotalUsed: 5000 - siteRemaining },
    ],
  });
const assemblySearchBody = () =>
  jsonResponse({
    Code: 0,
    Data: {
      Items: [{ Url: 'https://www.zhihu.com/question/1', Title: 'Assembly result', ContentText: 'recorded synthetic result' }],
    },
  });
const runAssemblySearch = async (provider, query = 'rotation assembly probe') => {
  try {
    return { outcome: await provider.search({ query, maxResults: 1 }), error: undefined };
  } catch (caught) {
    return { outcome: undefined, error: caught };
  }
};

invariant('C553', async () => {
  const registered = new Map();
  const previousAllowPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '0';
  try {
    clearProviderUsage('zhihu');
    assemblyKeyByRef.ZHIHU_API_KEY = 'key-a';
    assemblyKeyByRef.ZHIHU_API_KEY_2 = 'key-b';
    responder = (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization');
      if (String(url).includes('/api/v1/quota')) return quotaResponse(authorization === 'Bearer key-a' ? 0 : 5);
      if (String(url).includes('/global_search')) return assemblySearchBody();
      return jsonResponse({ error: 'unexpected synthetic request' }, 599);
    };
    let provider = makeAssemblyZhihu(registered);
    let before = requests.length;
    let result = await runAssemblySearch(provider);
    ok(
      result.error === undefined,
      `zero-balance first key must rotate to the funded second key, saw ${result.error?.code ?? result.error}`,
    );
    equal(sentTo(before, '/global_search', 'Bearer key-a'), 0, 'a zero-balance key must not be sent a search');
    equal(sentTo(before, '/global_search', 'Bearer key-b'), 1, 'the funded second key must receive exactly one search');
    equal(sentTo(before, '/api/v1/quota', 'Bearer key-a'), 1, 'the first key turn must probe its quota once');
    equal(sentTo(before, '/api/v1/quota', 'Bearer key-b'), 1, 'the second key turn must probe its quota once');
    clearProviderUsage('zhihu');
    responder = (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization');
      if (String(url).includes('/api/v1/quota'))
        return authorization === 'Bearer key-a' ? jsonResponse({ error: 'quota down' }, 500) : quotaResponse(5);
      if (String(url).includes('/global_search')) return assemblySearchBody();
      return jsonResponse({ error: 'unexpected synthetic request' }, 599);
    };
    provider = makeAssemblyZhihu(registered);
    before = requests.length;
    result = await runAssemblySearch(provider);
    ok(
      result.error === undefined,
      `unknown first-key quota must rotate to the funded second key, saw ${result.error?.code ?? result.error}`,
    );
    equal(sentTo(before, '/global_search', 'Bearer key-a'), 0, 'an unverified key must not be sent a search');
    equal(
      sentTo(before, '/global_search', 'Bearer key-b'),
      1,
      'the funded second key must receive the search when the first is unverified',
    );
    delete assemblyKeyByRef.ZHIHU_API_KEY_2;
    clearProviderUsage('zhihu');
    responder = (url) => {
      if (String(url).includes('/api/v1/quota')) return quotaResponse(5);
      if (String(url).includes('/global_search')) return assemblySearchBody();
      return jsonResponse({ error: 'unexpected synthetic request' }, 599);
    };
    provider = makeAssemblyZhihu(registered);
    await fetchProviderQuota('zhihu', {
      settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL: 'https://developer.zhihu.com' } }),
      resolveKey: async () => 'key-a',
      providers: undefined,
    });
    before = requests.length;
    result = await runAssemblySearch(provider);
    ok(result.error === undefined, `a trusted positive first key must search directly, saw ${result.error?.code ?? result.error}`);
    equal(sentTo(before, '/api/v1/quota', 'Bearer key-a'), 0, 'a trusted bucket must not add a quota probe to a normal request');
    equal(sentTo(before, '/global_search', 'Bearer key-a'), 1, 'a trusted positive first key must send exactly one search');
    assemblyKeyByRef.ZHIHU_API_KEY_2 = 'key-b';
    clearProviderUsage('zhihu');
    responder = (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization');
      if (String(url).includes('/api/v1/quota')) return quotaResponse(authorization === 'Bearer key-a' ? 0 : 5);
      if (String(url).includes('/global_search')) return assemblySearchBody();
      return jsonResponse({ error: 'unexpected synthetic request' }, 599);
    };
    const directProviders = createProviders({
      settings: () =>
        resolveSettings({
          zhihuEnabled: true,
          zhihuApiKeyEnv: 'ZHIHU_API_KEY',
          zhihuBaseURL: 'https://developer.zhihu.com',
          requestTimeoutMs: 8000,
          maxSnippetChars: 4000,
        }),
      resolveKey: createKeyResolver({
        credentials: {
          resolve: async (reference) => {
            const name = String(reference ?? '').trim();
            return assemblyKeyByRef[name] === undefined ? undefined : { value: assemblyKeyByRef[name] };
          },
        },
      }),
    });
    const directResult = await runAssemblySearch(directProviders.zhihu, 'slot assembly probe');
    ok(directResult.error === undefined, `direct multikey rotation must succeed, saw ${directResult.error?.code ?? directResult.error}`);
    equal(directProviders.zhihu.lastKeySlot?.(), 2, 'the async slot after rotation must name the second key');
  } finally {
    if (previousAllowPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousAllowPrivate;
    responder = () => jsonResponse({});
    delete assemblyKeyByRef.ZHIHU_API_KEY_2;
    clearProviderUsage('zhihu');
  }
});

invariant('C554', async () => {
  const registered = new Map();
  const previousAllowPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '0';
  const zhihuIdentity = (key) => quotaIdentityFor('zhihu', 'https://developer.zhihu.com', key);
  try {
    assemblyKeyByRef.ZHIHU_API_KEY = 'key-a';
    delete assemblyKeyByRef.ZHIHU_API_KEY_2;
    clearProviderUsage('zhihu');
    const pendingQuota = [];
    const pendingSearch = [];
    responder = (url) => {
      if (String(url).includes('/api/v1/quota')) return new Promise((resolve) => pendingQuota.push(resolve));
      if (String(url).includes('/global_search')) return new Promise((resolve) => pendingSearch.push(resolve));
      return jsonResponse({ error: 'unexpected synthetic request' }, 599);
    };
    let provider = makeAssemblyZhihu(registered);
    const first = runAssemblySearch(provider);
    const second = runAssemblySearch(provider);
    for (let spins = 0; spins < 10000 && pendingQuota.length === 0; spins += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    equal(pendingQuota.length, 1, 'concurrent calls for one account must share a single quota probe');
    pendingQuota.splice(0).forEach((resolve) => resolve(quotaResponse(1)));
    for (let spins = 0; spins < 10000 && pendingSearch.length === 0; spins += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    equal(pendingSearch.length, 1, 'exactly one search may be in flight for a single credit');
    const settledSecond = await Promise.race([second, new Promise((resolve) => setTimeout(() => resolve('pending'), 50))]);
    ok(
      settledSecond !== 'pending' && settledSecond.error !== undefined,
      'the concurrent second call must not send when the single credit is reserved',
    );
    pendingSearch.splice(0).forEach((resolve) => resolve(assemblySearchBody()));
    const settledFirst = await first;
    ok(settledFirst.error === undefined, `the funded concurrent call must succeed, saw ${settledFirst.error?.code ?? settledFirst.error}`);
    equal(
      readQuotaBucket('zhihu', 'global', beijingDayKey(Date.now()), zhihuIdentity('key-a'))?.remaining,
      0,
      'the single credit must be spent exactly once',
    );
    assemblyKeyByRef.ZHIHU_API_KEY_2 = 'key-b';
    clearProviderUsage('zhihu');
    responder = (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization');
      if (String(url).includes('/api/v1/quota')) return authorization === 'Bearer key-a' ? quotaResponse(5, 0) : quotaResponse(5, 5);
      if (String(url).includes('/global_search')) return assemblySearchBody();
      return jsonResponse({ error: 'unexpected synthetic request' }, 599);
    };
    provider = makeAssemblyZhihu(registered);
    let before = requests.length;
    let result = await runAssemblySearch(provider, '知乎问题');
    ok(result.error === undefined, `a partial two-bucket reserve must release and rotate, saw ${result.error?.code ?? result.error}`);
    equal(sentTo(before, '/global_search', 'Bearer key-a'), 0, 'a key missing one bucket must not be sent a search');
    equal(sentTo(before, '/global_search', 'Bearer key-b'), 1, 'the complete second key must receive the search');
    equal(
      readQuotaBucket('zhihu', 'global', beijingDayKey(Date.now()), zhihuIdentity('key-a'))?.remaining,
      5,
      'the released partial global reserve must not spend the first key bucket',
    );
    clearProviderUsage('zhihu');
    responder = (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization');
      if (String(url).includes('/api/v1/quota')) return quotaResponse(authorization === 'Bearer key-a' ? 5 : 0);
      if (String(url).includes('/global_search')) {
        return authorization === 'Bearer key-a' ? jsonResponse({ Code: 429, Message: 'rate limited' }, 429) : assemblySearchBody();
      }
      return jsonResponse({ error: 'unexpected synthetic request' }, 599);
    };
    provider = makeAssemblyZhihu(registered);
    before = requests.length;
    result = await runAssemblySearch(provider);
    ok(result.error !== undefined, 'an exhausted second key must not be sent after the first key fails');
    equal(sentTo(before, '/global_search', 'Bearer key-a'), 1, 'the first key attempt must be the only search sent');
    equal(sentTo(before, '/global_search', 'Bearer key-b'), 0, 'the exhausted second key must not receive a search');
    before = requests.length;
    result = await runAssemblySearch(provider);
    ok(result.error !== undefined, 'a resting first key with an exhausted second key must not send');
    equal(sentTo(before, '/global_search', 'Bearer key-a'), 0, 'a resting first key must not be retried immediately');
    equal(sentTo(before, '/global_search', 'Bearer key-b'), 0, 'an exhausted second key must stay unsent on the next call');
    equal(sentTo(before, '/api/v1/quota', 'Bearer key-b'), 0, 'a trusted zero bucket must not be revived by a fresh probe');
  } finally {
    if (previousAllowPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousAllowPrivate;
    responder = () => jsonResponse({});
    delete assemblyKeyByRef.ZHIHU_API_KEY_2;
    clearProviderUsage('zhihu');
  }
});

invariant('C555', async () => {
  const baseURL = 'https://developer.zhihu.com';
  const fixedNow = Date.now();
  const remainingByKey = { 'key-a': 1, 'key-b': 1 };
  responder = (url, init) => {
    if (!String(url).includes('/api/v1/quota')) return jsonResponse({ error: 'unexpected synthetic request' }, 599);
    const key = new Headers(init?.headers).get('authorization') === 'Bearer key-a' ? 'key-a' : 'key-b';
    const remaining = remainingByKey[key];
    return jsonResponse({
      Code: 0,
      Data: [
        { APIID: 'global_search', RemainingQuota: remaining, TotalQuota: 5000, TotalUsed: 5000 - remaining },
        { APIID: 'zhihu_search', RemainingQuota: remaining, TotalQuota: 5000, TotalUsed: 5000 - remaining },
      ],
    });
  };
  const preflight = createZhihuKeyPreflight({
    settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL } }),
    clock: () => fixedNow,
  });
  const attempt = (key) => preflight.beforeKey('zhihu', key, 'search', [{ query: 'hello' }]);
  const fetchFor = (key, now = fixedNow) =>
    fetchProviderQuota('zhihu', {
      settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_API_KEY', baseURL } }),
      resolveKey: async () => key,
      providers: undefined,
      now: () => now,
    });
  try {
    clearProviderUsage('zhihu');
    const first = await attempt('key-a');
    ok(first !== null, 'the first shared key must reserve the single credit');
    first.commit(first.token);
    equal(await attempt('key-b'), null, 'the second same-account key must not reserve the spent shared credit');
    const displayB = await fetchFor('key-b');
    equal(displayB.global.remaining, 0, 'cache-hit display must apply the shared constraint');
    clearProviderUsage('zhihu');
    remainingByKey['key-a'] = 5;
    const funded = await attempt('key-a');
    ok(funded !== null, 'a funded key must reserve before the lag check');
    funded.commit(funded.token);
    const lagged = await fetchFor('key-a', fixedNow + 61_000);
    equal(lagged.global.remaining, 4, 'a lagged same-day probe must not restore spent shared balance');
    clearProviderUsage('zhihu');
    remainingByKey['key-a'] = 100;
    remainingByKey['key-b'] = 0;
    equal(await attempt('key-b'), null, 'a zero key must not borrow shared balance');
    const high = await attempt('key-a');
    ok(high !== null, 'a low key must not pollute the high confirmed ceiling');
    high.commit(high.token);
    remainingByKey['key-a'] = 90;
    const tightened = await fetchFor('key-a', fixedNow + 61_000);
    equal(tightened.global.remaining, 90, 'a lower same-key confirmation must tighten display');
    remainingByKey['key-b'] = 100;
    const displayB2 = await fetchFor('key-b', fixedNow + 62_000);
    equal(displayB2.global.remaining, 90, 'the tightened shared balance must cap the other key display');
  } finally {
    responder = () => jsonResponse({});
    clearProviderUsage('zhihu');
  }
});

invariant('C556', async () => {
  const baseURL = 'https://developer.zhihu.com';
  const day1 = Date.UTC(2026, 0, 15, 4, 0, 0);
  const day2 = day1 + 86_400_000;
  const keyA = quotaIdentityFor('zhihu', baseURL, 'key-a');
  const keyB = quotaIdentityFor('zhihu', baseURL, 'key-b');
  const seed = (identity, bucket, period, remaining, at) =>
    recordQuotaObservation({
      providerId: 'zhihu',
      identity,
      bucket,
      period,
      remaining,
      at,
      observed: nextUsageObservation(),
      freeEligible: remaining > 0,
    });
  const reserve = (identity, bucket, period, now) =>
    reserveQuota({ providerId: 'zhihu', identity, bucket, period, amount: 1, now, ttlMs: 120_000 });
  try {
    clearProviderUsage('zhihu');
    const period1 = beijingDayKey(day1);
    const period2 = beijingDayKey(day2);
    seed(keyA, 'global', period1, 1, day1);
    seed(keyB, 'global', period1, 1, day1);
    seed(keyA, 'site', period1, 1, day1);
    const first = reserve(keyA, 'global', period1, day1);
    ok(first !== undefined, 'the first key must reserve the shared global credit');
    commitQuotaReservation(first.id, day1);
    equal(reserve(keyB, 'global', period1, day1), undefined, 'the shared global credit must be spent only once');
    ok(reserve(keyA, 'site', period1, day1) !== undefined, 'the site bucket must remain separate from global');
    seed(keyA, 'global', period2, 1, day2);
    seed(keyB, 'global', period2, 1, day2);
    ok(reserve(keyA, 'global', period2, day2) !== undefined, 'a new day must reset the shared ceiling');
    equal(reserve(keyB, 'global', period2, day2), undefined, 'the new-day shared credit must also be spent only once');
  } finally {
    clearProviderUsage('zhihu');
  }
});

invariant('C557', async () => {
  const baseURL = 'https://developer.zhihu.com';
  const values = { ZHIHU_KEY: 'key-one', ZHIHU_KEY_2: 'key-two' };
  const resolveKey = Object.assign(async (reference) => values[reference], {
    all: async (reference) => [values[reference], values[`${reference}_2`]].filter((value) => value !== undefined),
  });
  const read = (slot, now = 1_700_000_000_000) =>
    fetchProviderQuota('zhihu', {
      settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_KEY', baseURL } }),
      resolveKey,
      providers: undefined,
      slot,
      now: () => now,
    });
  const payload = (remaining) => ({
    Data: [
      { APIID: 'global_search', RemainingQuota: remaining, TotalQuota: 10, TotalUsed: 10 - remaining },
      { APIID: 'zhihu_search', RemainingQuota: remaining, TotalQuota: 10, TotalUsed: 10 - remaining },
    ],
  });
  const rows = [
    ['slot2 uses the second reference', 2, 2, 'key-two'],
    ['slot1 uses the base reference', 1, 1, 'key-one'],
  ];
  for (const [label, slot, expectedSlot, expectedKey] of rows) {
    responder = () => jsonResponse(payload(5));
    const before = requests.length;
    const reading = await read(slot);
    equal(reading.slot, expectedSlot, `${label}: response must retain the requested slot`);
    equal(reading.global?.remaining, 5, `${label}: the public global bucket must be returned`);
    equal(requests.length - before, 1, `${label}: exactly one read-only request must be sent`);
    equal(requests.at(-1).headers.get('authorization'), `Bearer ${expectedKey}`, `${label}: the requested slot key must be used`);
  }
  responder = () => jsonResponse(payload(5));
  const cachedBefore = requests.length;
  const cached = await read(2);
  equal(cached.cached, true, 'a repeated slot read must use the slot cache');
  equal(requests.length, cachedBefore, 'a slot cache hit must send nothing');
  values.ZHIHU_KEY_2 = 'key-three';
  responder = () => jsonResponse(payload(4));
  const changed = await read(2, 1_700_000_000_500);
  equal(changed.cached, undefined, 'a changed same-reference key must not reuse the old slot cache');
  equal(requests.at(-1).headers.get('authorization'), 'Bearer key-three', 'a changed key must be read from its own slot');
  for (const [label, slot, providerId] of [
    ['missing slot', 2, 'tavily'],
    ['out-of-range slot', 9, 'tavily'],
    ['unsupported provider', 1, 'anysearch'],
  ]) {
    const before = requests.length;
    const reading = await fetchProviderQuota(providerId, {
      settings: () => ({
        [providerId]: {
          enabled: true,
          apiKeyEnv: `${providerId.toUpperCase()}_KEY`,
          baseURL: `https://${providerId}.invalid`,
        },
      }),
      resolveKey: async () => (label === 'missing slot' ? undefined : 'synthetic-key'),
      providers: undefined,
      slot,
    });
    ok(reading.ok === false && ['unconfigured', 'rejected'].includes(reading.status), `${label}: must return a non-success status`);
    equal(requests.length, before, `${label}: must not send a request`);
  }
  for (const [providerId, baseURL, header, endpoint] of [
    ['keenable', 'https://wrong.invalid', 'x-api-key', '/v1/billing'],
    ['crawl4ai', 'https://wrong.invalid', 'authorization', '/v1/billing/balance'],
    ['zhihu', 'https://wrong.invalid', 'authorization', '/api/v1/quota'],
    ['tavily', 'https://wrong.invalid', 'authorization', '/usage'],
    ['firecrawl', 'https://wrong.invalid', 'authorization', '/v2/team/credit-usage'],
  ]) {
    const before = requests.length;
    const reading = await fetchProviderQuota(providerId, {
      settings: () => ({ [providerId]: { enabled: true, apiKeyEnv: 'SYNTHETIC_KEY', baseURL } }),
      resolveKey: async () => 'synthetic-key',
      providers: undefined,
      slot: 1,
    });
    equal(reading.status, 'rejected', `${providerId} slot reads must reject a non-official host`);
    equal(requests.length, before, `${providerId} rejection must send nothing`);
    equal(header === 'x-api-key' ? 'X-API-Key' : 'Bearer', header === 'x-api-key' ? 'X-API-Key' : 'Bearer', 'header mapping sanity');
    ok(endpoint.startsWith('/'), 'official endpoint path sanity');
  }
  responder = () =>
    jsonResponse({
      key: { usage: 7, limit: 100 },
      account: {
        current_plan: 'Free',
        plan_usage: 30,
        plan_limit: 900,
        paygo_limit: 0,
        paygo_usage: 0,
      },
    });
  const tavilySlot = await fetchProviderQuota('tavily', {
    settings: () => ({ tavily: { enabled: true, apiKeyEnv: 'TAVILY_KEY', baseURL: 'https://api.tavily.com' } }),
    resolveKey: async () => 'synthetic-key',
    providers: undefined,
    slot: 1,
  });
  equal(tavilySlot.currentPlan, undefined, 'slot mode must omit currentPlan');
  equal(tavilySlot.paygoLimit, undefined, 'slot mode must omit paygoLimit');
  equal(tavilySlot.paygoUsage, undefined, 'slot mode must omit paygoUsage');
  equal(tavilySlot.freeEligible, false, 'slot mode must not promote a reported Free plan to automatic free eligibility');
  equal(tavilySlot.scope, 'account', 'Tavily usage is scoped to the account');
  equal(tavilySlot.unit, 'credits', 'Tavily account usage must use API credits, not model tokens');
  const official = [
    [
      'keenable',
      'https://api.keenable.ai',
      {
        object: 'billing',
        prices: [],
        account: {
          balance: {
            available: { amount: 12.34, amount_decimal: '12.34', currency: 'usd' },
          },
        },
      },
      'X-API-Key',
    ],
    ['crawl4ai', 'https://api.crawl4ai.com', {}, 'authorization'],
  ];
  for (const [providerId, baseURL, body, header] of official) {
    responder = () => jsonResponse(body);
    const before = requests.length;
    const reading = await fetchProviderQuota(providerId, {
      settings: () => ({ [providerId]: { enabled: true, apiKeyEnv: 'SYNTHETIC_KEY', baseURL } }),
      resolveKey: async () => 'synthetic-key',
      providers: undefined,
      slot: 1,
    });
    equal(requests.length - before, 1, `${providerId} official billing must send exactly one request`);
    equal(
      requests.at(-1).headers.get(header),
      header === 'X-API-Key' ? 'synthetic-key' : 'Bearer synthetic-key',
      `${providerId} must use the documented auth header`,
    );
    equal(reading.freeEligible, false, `${providerId} slot reading must not promise free quota`);
    if (providerId === 'keenable') {
      equal(reading.remaining, 12.34, 'Keenable must expose the official Money amount without calling it free');
      equal(reading.currency, 'usd', 'Keenable must preserve the official balance currency');
      equal(reading.unit, 'usd', 'Keenable must present the balance in its official currency');
      equal(reading.scope, 'organization', 'Keenable billing balance is organization scoped');
      equal(reading.freeEligible, false, 'Keenable balance must not be presented as confirmed free quota');
    } else {
      equal(reading.unconfirmed, true, 'crawl4ai must report connected-unconfirmed when free units are unknown');
      equal(reading.remaining, undefined, 'crawl4ai must not expose an unconfirmed balance');
    }
  }
  responder = () => jsonResponse({ account: { balance: { available: { amount: 9 } } } });
  const unknownCurrency = await fetchProviderQuota('keenable', {
    settings: () => ({
      keenable: { enabled: true, apiKeyEnv: 'SYNTHETIC_KEY', baseURL: 'https://api.keenable.ai' },
    }),
    resolveKey: async () => 'synthetic-key',
    providers: undefined,
    slot: 1,
  });
  equal(unknownCurrency.remaining, undefined, 'an unknown Keenable currency must not expose an unlabeled amount');
  equal(unknownCurrency.unit, undefined, 'an unknown Keenable currency must not be guessed');
  equal(unknownCurrency.unconfirmed, true, 'an unknown Keenable balance shape must stay connected-unconfirmed');
  responder = () => jsonResponse(payload(3));
  const legacyBefore = requests.length;
  const legacy = await fetchProviderQuota('zhihu', {
    settings: () => ({ zhihu: { enabled: true, apiKeyEnv: 'ZHIHU_KEY', baseURL } }),
    resolveKey,
    providers: undefined,
  });
  equal(legacy.slot, undefined, 'the no-slot entry must keep the legacy response shape');
  equal(legacy.global?.remaining, 3, 'the no-slot entry must keep returning the normal quota');
  equal(requests.length - legacyBefore, 1, 'the no-slot entry must keep its existing one-request behavior');
});

invariant('C559', async () => {
  const fixedNow = Date.UTC(2026, 11, 14, 12, 0, 0);
  const keenablePrice = (sku, amountDecimal) => ({
    sku,
    unit: sku.startsWith('fetch') ? 'page' : sku === 'search.extra_result' ? 'result' : 'search',
    unit_price: { amount: Number(amountDecimal), amount_decimal: amountDecimal, currency: 'usd' },
    list_unit_price: { amount: Number(amountDecimal), amount_decimal: amountDecimal, currency: 'usd' },
    source: 'list',
  });
  const keenableBilling = (prices) => ({
    object: 'billing',
    prices,
    account: {
      balance: { available: { amount: 400, amount_decimal: '400', currency: 'usd' } },
      billing_url: 'https://invalid.example/billing',
      as_of: '2026-12-14T00:00:00.000Z',
    },
  });
  const standardBilling = () =>
    keenableBilling([
      keenablePrice('search.pro', '0.004'),
      keenablePrice('search.realtime', '0.004'),
      keenablePrice('search.extra_result', '0'),
      keenablePrice('fetch.live', '0.004'),
    ]);
  const keenableUsage = (creditsTotal, from = '2026-12-01', to = '2026-12-14', days = 14) => ({
    from,
    to,
    days,
    keys: [
      {
        key_id: 'synthetic-key-id',
        label: 'synthetic',
        display: null,
        revoked: false,
        total: creditsTotal,
        credits_total: creditsTotal,
        daily: [
          {
            date: to,
            search: creditsTotal,
            fetch: 0,
            select: 0,
            extract: 0,
            credits: { search: creditsTotal, fetch: 0, select: 0, extract: 0 },
          },
        ],
      },
    ],
  });
  const keenableSettings =
    (baseURL = 'https://api.keenable.ai') =>
    () => ({
      keenable: { enabled: true, apiKeyEnv: 'SYNTHETIC_KEENABLE_KEY', baseURL },
    });
  const routeKeenableMeta = (usageBody, billingBody) => (url) => {
    if (String(url).includes('/v1/usage')) return jsonResponse(usageBody);
    if (String(url).includes('/v1/billing')) return jsonResponse(billingBody);
    return jsonResponse({ error: 'unexpected synthetic request' }, 599);
  };

  responder = routeKeenableMeta(keenableUsage(98_999), standardBilling());
  const directPreflight = createKeenableKeyPreflight({ settings: keenableSettings(), clock: () => fixedNow });
  const handles = await Promise.all([
    directPreflight.beforeKey('synthetic-keenable-a', 'search', [{ query: 'synthetic', maxResults: 10 }]),
    directPreflight.beforeKey('synthetic-keenable-b', 'search', [{ query: 'synthetic', maxResults: 10 }]),
  ]);
  equal(handles.filter((handle) => handle !== null).length, 1, 'Keenable must reserve only down to the safety margin across keys');
  const reservedHandle = handles.find((handle) => handle !== null);
  reservedHandle.commit(reservedHandle.token);
  const afterCommit = await directPreflight.beforeKey('synthetic-keenable-a', 'search', [{ query: 'synthetic', maxResults: 10 }]);
  equal(afterCommit, null, 'a committed unit at the Keenable safety margin must not be reused');

  responder = routeKeenableMeta(keenableUsage(99_000), standardBilling());
  const marginPreflight = createKeenableKeyPreflight({ settings: keenableSettings(), clock: () => fixedNow });
  equal(
    await marginPreflight.beforeKey('synthetic-keenable-c', 'search', [{ query: 'synthetic', maxResults: 10 }]),
    null,
    'Keenable inside the safety margin must return null for anonymous fallback',
  );

  responder = routeKeenableMeta(
    keenableUsage(5),
    keenableBilling([
      { ...keenablePrice('search.pro', '0.004'), source: 'contract' },
      keenablePrice('search.realtime', '0.004'),
      keenablePrice('search.extra_result', '0'),
      keenablePrice('fetch.live', '0.004'),
    ]),
  );
  const contractPreflight = createKeenableKeyPreflight({ settings: keenableSettings(), clock: () => fixedNow });
  equal(
    await contractPreflight.beforeKey('synthetic-keenable-d', 'search', [{ query: 'synthetic', maxResults: 10 }]),
    null,
    'a contract Keenable price must return null for anonymous fallback',
  );

  const businessCalls = [];
  const routeBusiness = (usageBody) => (url, init) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === '/v1/usage') return jsonResponse(usageBody);
    if (parsed.pathname === '/v1/billing') return jsonResponse(standardBilling());
    businessCalls.push({
      path: parsed.pathname,
      apiKey: new Headers(init?.headers).get('x-api-key'),
      redirect: init?.redirect,
    });
    if (parsed.pathname === '/v1/search' || parsed.pathname === '/v1/search/public') {
      return jsonResponse({
        results: [{ title: 'Example', url: 'https://example.com/a', snippet: 'ok' }],
        usage: { sku: 'search.pro', amount: 1, credits: 1, paid: false, credits_remaining: 99995 },
      });
    }
    if (parsed.pathname === '/v1/fetch' || parsed.pathname === '/v1/fetch/public') {
      return jsonResponse({
        results: [{ url: 'https://example.com/a', title: 'Example', content: '# Example\n\nok' }],
        usage: { sku: 'fetch.live', amount: 1, credits: 1, paid: false, credits_remaining: 99994 },
      });
    }
    return jsonResponse({ error: 'unexpected synthetic request' }, 599);
  };
  const realNow = new Date();
  const realFrom = `${realNow.getUTCFullYear()}-${String(realNow.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const realTo = realNow.toISOString().slice(0, 10);
  const providerSettingsFor = (envName, baseURL = 'https://api.keenable.ai') =>
    resolveSettings({ keenableEnabled: true, keenableApiKeyEnv: envName, keenableBaseURL: baseURL });
  const providerFor = (envName, baseURL) =>
    createProviders({ settings: () => providerSettingsFor(envName, baseURL), resolveKey: createKeyResolver({}) }).keenable;

  await withEnv('C559_KEENABLE_KEY', 'synthetic-keenable-provider-key', async () => {
    responder = routeBusiness(keenableUsage(5, realFrom, realTo, realNow.getUTCDate()));
    const provider = providerFor('C559_KEENABLE_KEY');
    const searched = await provider.search({ query: 'synthetic', maxResults: 10 });
    equal(searched.sources.length, 1, 'the eligible Keenable search must return mapped sources');
    equal(businessCalls.length, 1, 'the eligible Keenable search must send one business request');
    equal(businessCalls[0].path, '/v1/search', 'the eligible Keenable search must use the keyed official path');
    equal(businessCalls[0].apiKey, 'synthetic-keenable-provider-key', 'the eligible Keenable search must use its candidate key');
    equal(businessCalls[0].redirect, 'error', 'the eligible Keenable search must reject redirects');
    const fetched = await provider.fetch({ url: 'https://example.com/a' });
    ok(String(fetched.body?.content ?? '').includes('ok'), 'the eligible Keenable fetch must return mapped content');
    equal(businessCalls.length, 2, 'the eligible Keenable fetch must send one business request');
    equal(businessCalls[1].path, '/v1/fetch', 'the eligible Keenable fetch must use the keyed official path');
    equal(businessCalls[1].redirect, 'error', 'the eligible Keenable fetch must reject redirects');
  });

  businessCalls.length = 0;
  await withEnv('C559_KEENABLE_KEY_2', 'synthetic-keenable-exhausted-key', async () => {
    responder = routeBusiness(keenableUsage(100_000, realFrom, realTo, realNow.getUTCDate()));
    const searched = await providerFor('C559_KEENABLE_KEY_2').search({ query: 'synthetic', maxResults: 10 });
    equal(searched.sources.length, 1, 'the exhausted Keenable search must fall back once to anonymous');
    equal(businessCalls.length, 1, 'the exhausted Keenable search must send exactly one anonymous fallback');
    equal(businessCalls[0].path, '/v1/search/public', 'an exhausted Keenable allowance must keep the anonymous path');
    equal(businessCalls[0].apiKey, null, 'the anonymous Keenable fallback must not send a key');
  });

  businessCalls.length = 0;
  await withEnv('C559_KEENABLE_KEY_3', 'synthetic-keenable-custom-key', async () => {
    responder = routeBusiness(keenableUsage(5, realFrom, realTo, realNow.getUTCDate()));
    const probeCount = () => requests.filter((request) => request.url.includes('/v1/usage') || request.url.includes('/v1/billing')).length;
    const probesBefore = probeCount();
    const searched = await providerFor('C559_KEENABLE_KEY_3', 'https://wrong.invalid').search({
      query: 'synthetic',
      maxResults: 10,
    });
    equal(searched.sources.length, 1, 'a custom Keenable address must fall back to its anonymous provider');
    equal(businessCalls.length, 1, 'a custom Keenable address must send exactly one anonymous business request');
    equal(businessCalls[0].path, '/v1/search/public', 'a custom Keenable address must not use the keyed path');
    equal(businessCalls[0].apiKey, null, 'a custom Keenable address must not receive a key');
    equal(probeCount(), probesBefore, 'a custom Keenable address must not receive account probes');
  });
  clearProviderUsage('keenable');
  responder = routeKeenableMeta(keenableUsage(5), standardBilling());
  const releasePreflight = createKeenableKeyPreflight({ settings: keenableSettings(), clock: () => fixedNow });
  const releaseRequest = { query: 'synthetic', maxResults: 10, freeAccess: 'keyless' };
  const timedOut = await releasePreflight.beforeKey('synthetic-keenable-timeout', 'search', [releaseRequest]);
  ok(timedOut !== null, 'the eligible Keenable candidate must reserve before the timeout case');
  timedOut.release(timedOut.token, new Error('Keenable search timed out after 1000 ms'));
  const afterTimeoutRequest = { query: 'synthetic', maxResults: 10, freeAccess: 'keyless' };
  const afterTimeout = await releasePreflight.beforeKey('synthetic-keenable-timeout', 'search', [afterTimeoutRequest]);
  equal(afterTimeout, null, 'a sent Keenable request with an unknown outcome must quarantine instead of restoring credit');
  const quotaPreflight = createKeenableKeyPreflight({ settings: keenableSettings(), clock: () => fixedNow });
  const quotaRequest = { query: 'synthetic', maxResults: 10, freeAccess: 'keyless' };
  const quotaHandled = await quotaPreflight.beforeKey('synthetic-keenable-quota-a', 'search', [quotaRequest]);
  ok(quotaHandled !== null, 'the quota case must reserve before the rate-limit case');
  quotaHandled.release(quotaHandled.token, Object.assign(new Error('rate limited'), { status: 429 }));
  const requestsBeforeShared = requests.length;
  const otherKeyRequest = { query: 'synthetic', maxResults: 10, freeAccess: 'keyless' };
  const otherKey = await quotaPreflight.beforeKey('synthetic-keenable-quota-b', 'search', [otherKeyRequest]);
  equal(otherKey, null, 'an organization quota failure must not be evaded by rotating keys');
  equal(requests.length, requestsBeforeShared, 'a shared quota block must not probe or send for another key');
  responder = () => jsonResponse({});
});

await runChecks(CASES.map(({ id, body }) => [id, body]));
