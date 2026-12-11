#!/usr/bin/env node

import { crawl4aiProvider, CRAWL4AI_PROVIDER_ID } from '../src/providers/crawl4ai.ts';
import { ExaProvider } from '../src/providers/exa.ts';
import { XProvider } from '../src/providers/x.ts';
import { XhsProvider } from '../src/providers/xhs.ts';
import { ZhihuProvider } from '../src/providers/zhihu.ts';
import { createKeyResolver } from '../src/credentials.ts';
import { fetchProviderQuota, parseFirecrawlQuota, parseGithubQuota, parseTavilyQuota, parseZhihuQuota } from '../src/quota.ts';
import { clearProviderUsage, nextUsageObservation, recordProviderUsage } from '../src/quotaStore.ts';
import { requireKey } from '../src/providers/shared.ts';
import { XClient } from '../src/tools/x/client.ts';
import { XhsState } from '../src/tools/xhs/state.ts';
import { equal, ok, same } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const CASES = [];
const invariant = (id, body) => CASES.push({ id, body });

const plan = (overrides = {}) => ({
  key: { usage: 7, limit: 100 },
  account: { plan_usage: 30, plan_limit: 900 },
  ...overrides,
});

const zhihuItems = (rows) => ({
  Data: rows.map(([remaining, total, used]) => ({ RemainingQuota: remaining, TotalQuota: total, TotalUsed: used })),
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
});

invariant('C416', () => {
  const reading = parseZhihuQuota(
    zhihuItems([
      [40, 100, 60],
      [10, 50, 40],
    ]),
    'zhihu',
  );
  equal(reading.remaining, 50, 'the remaining amount must be summed over both quota rows');
  equal(reading.limit, 150, 'the limit must be summed over both quota rows');
  equal(reading.used, 100, 'the usage must be summed over both quota rows');
  const rowsWithNoise = parseZhihuQuota({ Data: [{ RemainingQuota: 9, TotalQuota: 12 }, { note: 'no numbers here' }] }, 'zhihu');
  equal(rowsWithNoise.remaining, 9, 'a row without quota numbers must add nothing instead of poisoning the sum');
  equal(rowsWithNoise.limit, 12, 'a row without quota numbers must add nothing to the limit either');
  const empty = parseZhihuQuota({ Data: [] }, 'zhihu');
  equal(empty.remaining, undefined, 'an empty quota table must leave the remaining amount unknown');
  equal(empty.limit, undefined, 'an empty quota table must leave the limit unknown');
  const garbage = parseZhihuQuota({ Data: 'nope' }, 'zhihu');
  equal(garbage.remaining, undefined, 'a non-array Data must be treated as an empty table');
});

invariant('C417', () => {
  const firecrawl = parseFirecrawlQuota({ data: { remainingCredits: 480, planCredits: 500 } }, 'firecrawl');
  equal(firecrawl.remaining, 480, 'the firecrawl reading must take the remaining credits as they are');
  equal(firecrawl.limit, 500, 'the firecrawl reading must take the plan credits as they are');
  const firecrawlShape = parseFirecrawlQuota({ data: { remainingCredits: '480' } }, 'firecrawl');
  equal(firecrawlShape.remaining, undefined, 'a string credit count must not be silently coerced into a number');
  const firecrawlMiss = parseFirecrawlQuota({}, 'firecrawl');
  equal(firecrawlMiss.remaining, undefined, 'a response without the data block must leave the reading unknown');
});

invariant('C418', () => {
  const github = parseGithubQuota({ resources: { search: { remaining: 25, limit: 30 } } }, 'github');
  equal(github.remaining, 25, 'the github reading must take the search bucket remaining count');
  equal(github.limit, 30, 'the github reading must take the search bucket limit');
  const githubMiss = parseGithubQuota({ resources: { search: { remaining: Number.NaN } } }, 'github');
  equal(githubMiss.remaining, undefined, 'a missing search remaining count must stay unknown');
  const githubNoBucket = parseGithubQuota({}, 'github');
  equal(githubNoBucket.remaining, undefined, 'a response without the search bucket must stay unknown');
});

const quotaSettings =
  (overrides = {}) =>
  () => ({
    tavily: { enabled: true, apiKeyEnv: 'TAVILY_API_KEY', baseURL: 'https://api.tavily.com' },
    github: { enabled: true, apiKeyEnv: 'GITHUB_TOKEN', baseURL: 'https://api.github.com' },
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
    () => fetchProviderQuota('siliconflow', { settings: quotaSettings(), resolveKey: async () => 'k', providers: undefined }),
    'WEB_PROVIDER_UNAVAILABLE',
    'SiliconFlow balance is available in the provider console',
  );
});

invariant('C420', async () => {
  const noReading = { settings: quotaSettings(), resolveKey: async () => 'k', providers: undefined };
  await reject(
    () => fetchProviderQuota('keenable', noReading),
    'WEB_PROVIDER_UNAVAILABLE',
    'Keenable has no quota reading yet; run a search first',
  );
  await reject(
    () => fetchProviderQuota('crawl4ai', noReading),
    'WEB_PROVIDER_UNAVAILABLE',
    'Crawl4AI has no credit reading yet; fetch one page first',
  );
  recordProviderUsage(CRAWL4AI_PROVIDER_ID, { credits_remaining: 12, sku: 'search', paid: true }, nextUsageObservation(), Date.now());
  const reading = await fetchProviderQuota('crawl4ai', noReading);
  equal(reading.ok, true, 'the cached reading must answer ok');
  equal(reading.remaining, 12, 'the cached reading must carry the recorded remaining credits');
  equal(reading.cached, true, 'the crawl4ai quota must come from the usage recorded during earlier calls');
});

invariant('C421', async () => {
  const machine = process.env.TAVILY_API_KEY;
  delete process.env.TAVILY_API_KEY;
  try {
    await reject(
      () => fetchProviderQuota('tavily', { settings: quotaSettings(), resolveKey: createKeyResolver({}), providers: undefined }),
      'WEB_PROVIDER_UNAVAILABLE',
      'Provider API key is not configured',
    );
  } finally {
    if (machine === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = machine;
  }
});

const FALLBACK_KEY = ['gate', 'fallback', 'not', 'a', 'key'].join('-');

const withTavilyEnv = async (run) => {
  const machine = process.env.TAVILY_API_KEY;
  process.env.TAVILY_API_KEY = FALLBACK_KEY;
  try {
    return await run();
  } finally {
    if (machine === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = machine;
  }
};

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
      new ExaProvider({
        settings: () => ({ exa: { enabled: true, apiKeyEnv: 'EXA_API_KEY', baseURL: 'https://api.exa.ai' } }),
        resolveKey,
      }).search({ query: 'test' }),
    'WEB_PROVIDER_CREDENTIAL_MISSING',
    'Exa API key is not configured',
  );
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

invariant('C426', async () => {
  await reject(async () => new XClient({ cookie: 'other=1' }).init(), 'X_COOKIE_MISSING', 'auth_token');
  await reject(async () => new XClient({ cookie: 'auth_token=1' }).init(), 'X_COOKIE_INVALID', 'ct0');
});

invariant('C427', async () => {
  const state = new XhsState({ a1: 'short' });
  await reject(() => state.assertCredentials(), 'WEB_PROVIDER_CREDENTIAL_MISSING', 'a1 长度不对（5，应为 52）');
});

invariant('C428', async () => {
  const provider = new XProvider({
    settings: () => ({ xTools: { enabled: true, cookieRef: 'X_COOKIE' }, requestTimeoutMs: 1000, maxSnippetChars: 100 }),
    resolveKey: async () => undefined,
  });
  await reject(() => provider.search({ query: 'test' }), 'WEB_PROVIDER_CREDENTIAL_MISSING', 'X cookie credential is not configured');
});

invariant('C429', async () => {
  const provider = new XhsProvider({
    settings: () => ({ xhsTools: { enabled: true, cookieRef: 'XHS_COOKIE' }, requestTimeoutMs: 1000, maxSnippetChars: 100 }),
    resolveKey: async () => undefined,
  });
  await reject(() => provider.openClient('XHS_COOKIE'), 'WEB_PROVIDER_CREDENTIAL_MISSING', '小红书 cookie 凭据没有配置');
});

invariant('C513', async () => {
  recordProviderUsage('keenable', { remaining: 7 }, nextUsageObservation(), Date.now());
  const reading = await fetchProviderQuota('keenable', { settings: quotaSettings(), resolveKey: async () => 'k', providers: {} });
  equal(reading.ok, true, '拿不到实时读数时必须回缓存');
  equal(reading.remaining, 7, '缓存读数要带出之前记录的 remaining');
  equal(reading.cached, true, '兜底读数必须标 cached:true');
});

const FAKE_NOW = 1_700_000_000_000;

const failingKeenable = (error) => ({
  available: () => true,
  search: async () => {
    throw error;
  },
});

const withWarningCapture = async (run) => {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.map((arg) => String(arg)).join(' '));
  try {
    return { value: await run(), warnings };
  } finally {
    console.warn = original;
  }
};

invariant('C541', async () => {
  clearProviderUsage('keenable');
  recordProviderUsage('keenable', { credits_remaining: 9 }, nextUsageObservation(), FAKE_NOW);
  const failure = Object.assign(new Error('upstream answered 503'), { code: 'WEB_PROVIDER_ERROR' });
  const { value: reading, warnings } = await withWarningCapture(() =>
    fetchProviderQuota('keenable', {
      settings: quotaSettings(),
      resolveKey: async () => 'k',
      providers: { keenable: failingKeenable(failure) },
    }),
  );
  equal(reading.ok, true, '探测抛错但本地有缓存时仍要返回读数');
  equal(reading.cached, true, '探测失败后的读数必须标 cached:true');
  equal(reading.remaining, 9, '探测失败后要返回缓存里记录的 remaining');
  equal(reading.at, FAKE_NOW, '探测失败后的读数时刻必须来自缓存记录');
  equal(warnings.length, 1, '探测失败必须打一条可见告警，不能静默');
  ok(warnings[0].includes('WEB_PROVIDER_ERROR'), '告警必须带原始错误码');
});

invariant('C542', async () => {
  clearProviderUsage('keenable');
  const failure = Object.assign(new Error('socket hang up'), { code: 'WEB_PROVIDER_TIMEOUT' });
  const { warnings } = await withWarningCapture(async () => {
    let thrown;
    try {
      await fetchProviderQuota('keenable', {
        settings: quotaSettings(),
        resolveKey: async () => 'k',
        providers: { keenable: failingKeenable(failure) },
      });
    } catch (error) {
      thrown = error;
    }
    ok(thrown !== undefined, '探测抛错且没有缓存时必须抛错，不能返回假读数');
    equal(thrown.code, 'WEB_PROVIDER_UNAVAILABLE', '没有缓存时的失败必须归类为 WEB_PROVIDER_UNAVAILABLE');
    ok(/probe failed/iu.test(String(thrown.message)), '错误消息必须写明探测失败');
    ok(/no cached/iu.test(String(thrown.message)), '错误消息必须写明没有缓存');
    same(thrown.cause, failure, '原始探测错误必须挂在 cause 上');
  });
  equal(warnings.length, 1, '探测失败必须打一条可见告警，不能静默');
  ok(warnings[0].includes('WEB_PROVIDER_TIMEOUT'), '告警必须带原始错误码');
});

let passed = 0;
let failed = 0;
for (const { id, body } of CASES) {
  try {
    await body();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error?.message ?? error).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
