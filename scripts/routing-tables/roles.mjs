import { ok, same, equal } from '../gates-lib.mjs';
import { PROVIDER_IDS, paidFetchFallback, paidSearchFallback, providerEntry, providersWithCapability } from '../../src/catalog.ts';
import { createProviders } from '../../src/index.ts';
import { classifyIntent, fastOrder, qualityPair } from '../../src/intent.ts';
import { AutoSearchProvider } from '../../src/providers/router.ts';
import { DEFAULT_SEARCH_ORDERS, SEARCH_ROLES, searchRole } from '../../src/roles.ts';
import { DEFAULT_SETTINGS, resolveSettings } from '../../src/settings.ts';
import { isTechnicalQuery, looksLikeErrorText, wantsGithub } from '../../src/technical.ts';
import { fakeResolveKey, qualitySettings, fakeSearch, sourceAt, routerSettings } from './lib.mjs';

export async function c82RoleTablesStayFree() {
  const searchProviders = providersWithCapability('search');
  for (const table of [SEARCH_ROLES.zh, SEARCH_ROLES.en]) {
    for (const row of Object.values(table)) {
      for (const id of row.quality) {
        equal(providerEntry(id)?.tier, 'free', `${id} sits in a quality role row with tier ${providerEntry(id)?.tier}`);
        ok(searchProviders.includes(id), `${id} sits in a quality role row but cannot search`);
      }
      if (row.fast === null) continue;
      for (const id of row.fast) {
        equal(providerEntry(id)?.tier, 'free', `${id} sits in a fast role row with tier ${providerEntry(id)?.tier}`);
        ok(searchProviders.includes(id), `${id} sits in a fast role row but cannot search`);
      }
    }
  }
}

export async function c83ChineseRowsKeepZhihu() {
  ok(SEARCH_ROLES.zh.general.quality.includes('zhihu'), 'the Chinese general row lost Zhihu');
  for (const intent of Object.keys(SEARCH_ROLES.en)) {
    ok(!SEARCH_ROLES.en[intent].quality.includes('zhihu'), `the English ${intent} row gained Zhihu`);
    if (SEARCH_ROLES.en[intent].fast !== null)
      ok(!SEARCH_ROLES.en[intent].fast.includes('zhihu'), `the English ${intent} fast row gained Zhihu`);
  }
  equal(SEARCH_ROLES.zh['ai-news'].quality[0], 'aihot', 'the Chinese AI-news row no longer leads with AIHOT');
  equal(SEARCH_ROLES.en['ai-news'].quality[0], 'aihot', 'the English AI-news row no longer leads with AIHOT');
  equal(
    searchRole('zh', 'chinese-community'),
    SEARCH_ROLES.zh.general,
    'an unmapped Chinese intent no longer falls back to the general row',
  );
  equal(
    searchRole('en', 'chinese-community'),
    SEARCH_ROLES.en.general,
    'an unmapped English intent no longer falls back to the general row',
  );
}

export async function c84DefaultOrdersEndWithPaidTail() {
  const tails = {
    chineseSearchOrder: paidSearchFallback(),
    defaultSearchOrder: paidSearchFallback(),
    fetchOrder: paidFetchFallback(),
    cleanFetchOrder: paidFetchFallback(),
  };
  const fetchProviders = providersWithCapability('fetch');
  for (const [key, order] of Object.entries(DEFAULT_SEARCH_ORDERS)) {
    const tail = tails[key];
    same(Object.keys(tails), Object.keys(DEFAULT_SEARCH_ORDERS), `${key} has no declared paid tail`);
    same(order.slice(-tail.length), tail, `${key} does not end with its catalog paid tail`);
    for (const id of order.slice(0, -tail.length)) {
      ok(['free', 'keyless'].includes(providerEntry(id)?.tier), `${key} puts ${id} (tier ${providerEntry(id)?.tier}) before the paid tail`);
    }
  }
  for (const id of DEFAULT_SEARCH_ORDERS.fetchOrder) ok(fetchProviders.includes(id), `${id} in fetchOrder cannot fetch`);
  for (const id of DEFAULT_SEARCH_ORDERS.cleanFetchOrder) ok(fetchProviders.includes(id), `${id} in cleanFetchOrder cannot fetch`);
}

export async function c85BingSitsAfterExa() {
  for (const [key, order] of [
    ['chineseSearchOrder', DEFAULT_SEARCH_ORDERS.chineseSearchOrder],
    ['defaultSearchOrder', DEFAULT_SEARCH_ORDERS.defaultSearchOrder],
  ]) {
    ok(order.indexOf('exa') < order.indexOf('bing'), `${key} no longer places exa before bing`);
    ok(order.indexOf('bing') < order.indexOf('tavily'), `${key} no longer places the keyless floor before the paid tail`);
    equal(order.includes('bing', order.indexOf('tavily')), false, `${key} places bing inside the paid tail`);
  }
}

export async function c86OrdersDeriveFromRoleTable() {
  for (const [key, value] of Object.entries(DEFAULT_SEARCH_ORDERS)) {
    equal(DEFAULT_SETTINGS[key], value, `${key} is hand-written instead of deriving from the role table`);
  }
  same(
    DEFAULT_SEARCH_ORDERS.chineseSearchOrder.slice(0, 3),
    [...SEARCH_ROLES.zh.general.quality, 'exa'].slice(0, 3),
    'the Chinese order no longer starts from the Chinese role row',
  );
  same(
    DEFAULT_SEARCH_ORDERS.defaultSearchOrder.slice(0, 3),
    [...SEARCH_ROLES.en.general.quality, 'exa'].slice(0, 3),
    'the English order no longer starts from the English role row',
  );
}

export async function c87SixCellOrderTable() {
  const called = [];
  const make = (settings) =>
    new AutoSearchProvider({
      settings: () => settings,
      providers: {
        keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, called, 'keenable'),
        anysearch: fakeSearch({ sources: [sourceAt('https://anysearch.example/')], truncated: false }, called, 'anysearch'),
        zhihu: fakeSearch({ sources: [sourceAt('https://zhihu.example/')], truncated: false }, called, 'zhihu'),
        exa: fakeSearch({ sources: [sourceAt('https://exa.example/')], truncated: false }, called, 'exa'),
        github: fakeSearch({ sources: [sourceAt('https://github.example/')], truncated: false }, called, 'github'),
        http: {
          id: 'http',
          available: () => true,
          ready: async () => true,
          async fetch() {
            called.push('http');
            return { url: 'https://http.example/', statusCode: 200, body: { kind: 'text', content: '' }, truncated: false };
          },
        },
      },
    });
  const providerSettingsFor = {
    keenable: { enabled: true },
    anysearch: { enabled: true },
    zhihu: { enabled: true },
    exa: { enabled: true },
    github: { enabled: true },
    http: { enabled: true },
  };
  const cell = async (label, settings, query, expectedFirst) => {
    called.length = 0;
    await make({ ...settings, ...providerSettingsFor }).search({ query });
    same(called.slice(0, 1), [expectedFirst], `the ${label} cell routed to the wrong provider chain`);
  };
  const settingsOrders = ['keenable', 'anysearch'];
  const flippedSearches = ['anysearch', 'zhihu'];
  await cell(
    'fast / intentRouting off / Chinese',
    routerSettings({ searchMode: 'fast', intentRouting: false, chineseSearchOrder: settingsOrders, defaultSearchOrder: flippedSearches }),
    'DeepSeek 插件开发',
    'keenable',
  );
  await cell(
    'fast / intentRouting off / English',
    routerSettings({ searchMode: 'fast', intentRouting: false, chineseSearchOrder: settingsOrders, defaultSearchOrder: flippedSearches }),
    'quiet harbor',
    'anysearch',
  );
  await cell(
    'fast / intentRouting on / general intent',
    routerSettings({ searchMode: 'fast', intentRouting: true, chineseSearchOrder: settingsOrders, defaultSearchOrder: settingsOrders }),
    'quiet harbor',
    'keenable',
  );
  await cell(
    'fast / intentRouting on / technical intent',
    routerSettings({ searchMode: 'fast', intentRouting: true, chineseSearchOrder: ['http'], defaultSearchOrder: ['http'] }),
    'react useEffect 闭包陷阱',
    'keenable',
  );
  for (const intentRouting of [true, false]) {
    called.length = 0;
    await make({
      ...qualitySettings(),
      intentRouting,
      chineseSearchOrder: ['http'],
      defaultSearchOrder: ['http'],
      ...providerSettingsFor,
    }).search({ query: 'quiet harbor' });
    equal(called.includes('http'), false, `quality mode read the settings chain with intentRouting=${intentRouting}`);
    ok(called.length > 0, `quality mode called nothing with intentRouting=${intentRouting}`);
  }
  called.length = 0;
  await make({
    ...routerSettings({ searchMode: 'fast', intentRouting: true, chineseSearchOrder: ['http'], defaultSearchOrder: ['http'] }),
    ...providerSettingsFor,
  }).search({ query: '2026年11月 AI 行业新闻' });
  equal(called.includes('http'), false, 'an intent-routed fast chain still read the settings order');
  same(called.slice(0, 1), ['zhihu'], 'the AI-news fast chain did not follow the role row after the AIHOT slot was unregistered');
}

export async function c88CatalogOrderIsRegistrationOrder() {
  const providers = createProviders({ settings: () => resolveSettings(), resolveKey: fakeResolveKey() });
  same(Object.keys(providers), PROVIDER_IDS, 'the registered provider order drifted from the catalog order');
  for (const id of PROVIDER_IDS) ok(providers[id] !== undefined, `${id} is in the catalog but never registered`);
}

export async function c90RoutingIsPure() {
  const variants = [
    resolveSettings(),
    { ...resolveSettings(), chineseSearchOrder: ['tavily', 'exa'], defaultSearchOrder: ['exa', 'tavily'] },
    { ...resolveSettings(), intentRouting: false },
  ];
  const queries = ['DeepSeek 插件开发', '怎么评价 DeepSeek', '2026年11月 AI 最新新闻', 'Node.js fetch timeout', 'USD CNY exchange rate'];
  const outputs = (query, settings) => {
    const intent = classifyIntent(query, Date.now());
    return { intent, fastOrder: fastOrder(query, settings, intent), qualityPair: qualityPair(query, intent) };
  };
  const baseline = variants.map((settings) => {
    const pristine = JSON.stringify(settings);
    const snapshot = queries.map((query) => outputs(query, settings));
    equal(JSON.stringify(settings), pristine, 'routing mutated the settings it was handed');
    return JSON.parse(JSON.stringify(snapshot));
  });
  const originalNow = Date.now;
  const originalRandom = Math.random;
  let tick = 0;
  Date.now = () => 1_800_000_000_000 + (tick += 1) * 79_193;
  Math.random = () => 0.123_456_789;
  try {
    variants.forEach((settings, variantIndex) => {
      queries.forEach((query, queryIndex) => {
        same(
          outputs(query, settings),
          baseline[variantIndex][queryIndex],
          `routing output for ${query} depends on the clock or randomness`,
        );
      });
    });
  } finally {
    Date.now = originalNow;
    Math.random = originalRandom;
  }
  for (const settings of variants) {
    for (const query of queries) {
      same(outputs(query, settings), outputs(query, settings), `routing output for ${query} is not stable across calls`);
    }
  }
}

export async function c91TechnicalVocabulary() {
  const positives = [
    'react',
    'vue',
    'css grid',
    'sql 索引',
    'docker compose',
    'k8s 部署',
    'nginx 配置',
    'git rebase',
    'regex 语法',
    'useMemo 依赖',
  ];
  for (const query of positives) ok(isTechnicalQuery(query) === true, `${query} is no longer technical`);
  for (const query of ['digital marketing tips', 'a success story', 'recommend a restaurant', 'legitimate business', '这个数字怎么读']) {
    ok(isTechnicalQuery(query) === false, `${query} is wrongly technical, so a short word lost its word boundary`);
  }
  equal(classifyIntent('react useEffect 闭包陷阱', Date.now()), 'technical', 'a front-end query no longer classifies as technical');
  equal(classifyIntent('docker compose 网络', Date.now()), 'technical', 'an ops query no longer classifies as technical');
  for (const query of ['这个数字怎么读', 'recommend a restaurant', '今天天气怎么样']) {
    ok(classifyIntent(query, Date.now()) !== 'technical', `${query} wrongly classifies as technical`);
  }
  ok(wantsGithub('facebook/react') === true, 'a repo slug no longer routes to GitHub');
  ok(wantsGithub('input/output format') === false, 'a generic slash pair wrongly routes to GitHub');
  ok(wantsGithub('node.js/utf-8') === false, 'a file path wrongly routes to GitHub');
  ok(isTechnicalQuery('user manual') === false, 'a lowercase use-prefixed word triggered the hook branch');
  ok(looksLikeErrorText('ERR_MODULE_NOT_FOUND') === true, 'a Node ERR_ error code no longer reads as an error');
  ok(wantsGithub('utf-8') === false, 'a standard spec id wrongly routes to GitHub');
  ok(wantsGithub('dsh-reach') === true, 'a bare package name no longer routes to GitHub');
}
