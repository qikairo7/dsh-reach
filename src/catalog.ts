export const PROVIDER_CATALOG = Object.freeze([
  Object.freeze({
    id: 'anysearch',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['language']),
    settingsKey: 'anysearch',
    quota: Object.freeze({
      zh: '1,000 次/日，按账号共享，00:00 UTC 重置',
      en: '1,000 requests a day, shared across the account, reset at 00:00 UTC',
    }),
    website: '[anysearch.com/pricing](https://anysearch.com/pricing)',
    signupUrl: 'https://www.anysearch.com/login?mode=signUp',
    signupLabel: Object.freeze({ zh: '注册', en: 'Sign up' }),
  }),
  Object.freeze({
    id: 'keenable',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['site', 'date']),
    settingsKey: 'keenable',
    quota: Object.freeze({
      zh: '100,000 次/月，每月在组织创建日重置',
      en: '100,000 requests a month, reset on the organization creation day each month',
    }),
    website: '[keenable.ai/pricing](https://keenable.ai/pricing)',
    signupUrl: 'https://app.keenable.ai/signup',
    signupLabel: Object.freeze({ zh: '注册', en: 'Sign up' }),
  }),
  Object.freeze({
    id: 'tavily',
    capabilities: Object.freeze(['search', 'fetch', 'domainSearch']),
    tier: 'paid',
    operators: Object.freeze(['site', 'lang', 'date', 'language', 'news']),
    settingsKey: 'tavily',
    newsSupplement: true,
    quota: Object.freeze({
      zh: '1,000 credits/月，每月 1 日重置',
      en: '1,000 credits a month, reset on the first day of each month',
    }),
    website: '[tavily.com/pricing](https://www.tavily.com/pricing)',
    signupUrl: 'https://app.tavily.com',
    signupLabel: Object.freeze({ zh: '注册', en: 'Sign up' }),
  }),
  Object.freeze({
    id: 'firecrawl',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'paid',
    operators: Object.freeze(['site', 'date', 'news']),
    settingsKey: 'firecrawl',
    quota: Object.freeze({
      zh: '1,000 credits/月（Search 2 credits/10 条≈5,000 条，Scrape 1 credit/页），不用卡；用推荐链接注册多送 20,000 credits，3 个月有效，每用户一次',
      en: '1,000 credits a month. Search costs 2 credits per 10 results, about 5,000 results. Scrape costs 1 credit per page. No card is needed. A referral link adds 20,000 credits, valid for 3 months, once per user.',
    }),
    website: '[firecrawl.dev/pricing](https://www.firecrawl.dev/pricing)',
    signupUrl: 'https://www.firecrawl.dev/referral?rid=WUS6B3V8',
    signupLabel: Object.freeze({ zh: '推荐链接', en: 'Referral link' }),
  }),
  Object.freeze({
    id: 'crawl4ai',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'paid',
    operators: Object.freeze([]),
    settingsKey: 'crawl4ai',
    quota: Object.freeze({
      zh: '1,000 credits/月，每月 1 日重置（免费档 10 次/分、2 并发，1 credit = $0.001，缓存命中半价）；搜索 1.1 credit/次',
      en: '1,000 credits a month, reset on the first day of each month. The free tier allows 10 requests a minute with 2 concurrent, at 1 credit = $0.001, and cache hits cost half. A search costs 1.1 credits.',
    }),
    website: '[crawl4ai.com/pricing](https://crawl4ai.com/pricing)',
    signupUrl: 'https://crawl4ai.com/r/qhyqhy-aaf3',
    signupLabel: Object.freeze({ zh: '推荐链接', en: 'Referral link' }),
  }),
  Object.freeze({
    id: 'zhihu',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    operators: Object.freeze(['site', 'date', 'news']),
    settingsKey: 'zhihu',
    quota: Object.freeze({
      zh: '知乎搜索 5,000 次/天（开放平台“各接口限免额度”）；限免额度以开放平台页面为准',
      en: '5,000 Zhihu searches a day under the free-tier quota listed on the developer platform. The developer platform page is authoritative.',
    }),
    website: '[developer.zhihu.com/docs](https://developer.zhihu.com/docs)',
    signupUrl: 'https://developer.zhihu.com',
    signupLabel: Object.freeze({ zh: '注册', en: 'Sign up' }),
  }),
  Object.freeze({
    id: 'zhihu-site',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    operators: Object.freeze([]),
    settingsKey: 'zhihu',
    quota: Object.freeze({
      zh: '各接口 5,000 次/天，与全网搜索分开计',
      en: '5,000 requests a day per endpoint, counted separately from web search',
    }),
    website: '[developer.zhihu.com/docs](https://developer.zhihu.com/docs)',
    signupUrl: 'https://developer.zhihu.com',
    signupLabel: Object.freeze({ zh: '注册', en: 'Sign up' }),
  }),
  Object.freeze({
    id: 'aihot',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    operators: Object.freeze([]),
    settingsKey: 'aihot',
    newsBoost: 0.5,
    quota: Object.freeze({
      zh: '无需 Key；robots.txt 写明限流 60 次/分',
      en: 'No key needed. robots.txt states a limit of 60 requests a minute.',
    }),
    website: '[aihot.news](https://aihot.news)',
    signupUrl: 'https://aihot.news/agent?tab=api',
    signupLabel: Object.freeze({ zh: 'API 页', en: 'API page' }),
  }),
  Object.freeze({
    id: 'exa',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['site', 'date']),
    settingsKey: 'exa',
    quota: Object.freeze({
      zh: '每月 $10 + 完成注册一次性 $10（不过期），每月 1 日重置不累积；10 QPS；本插件用 auto 档非 Lite，$10 约 1,400 次',
      en: '$10 of credit a month, plus $10 once at sign-up that does not expire. Credit resets on the first day of each month and does not roll over. 10 QPS. This plugin uses the auto tier, not Lite, so $10 buys about 1,400 searches.',
    }),
    website: '[exa.ai/pricing](https://exa.ai/pricing)',
    signupUrl: 'https://dashboard.exa.ai',
    signupLabel: Object.freeze({ zh: '注册', en: 'Sign up' }),
  }),
  Object.freeze({
    id: 'bing',
    capabilities: Object.freeze(['search']),
    tier: 'keyless',
    operators: Object.freeze([]),
    settingsKey: 'bing',
    quota: Object.freeze({
      zh: '未核实，官网没有对第三方抓取的配额页',
      en: 'Not verified. The official site publishes no quota for third-party scraping.',
    }),
    website: '[bing.com](https://www.bing.com)',
    signupUrl: null,
    signupLabel: Object.freeze({ zh: '不需要', en: 'Not needed' }),
  }),
  Object.freeze({
    id: 'github',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['site', 'date']),
    settingsKey: 'github',
    quota: Object.freeze({
      zh: '搜索 10 次/分（Token 30 次/分）；抓取 60 次/时（Token 5,000 次/时）',
      en: '10 searches a minute with a token raises it to 30. 60 fetches an hour, or 5,000 an hour with a token.',
    }),
    website: Object.freeze({
      zh: '[GitHub 搜索限流](https://docs.github.com/en/rest/search/search#rate-limit)',
      en: '[GitHub search rate limits](https://docs.github.com/en/rest/search/search#rate-limit)',
    }),
    signupUrl: 'https://github.com/settings/tokens',
    signupLabel: Object.freeze({ zh: '建 Token', en: 'Create a token' }),
  }),
  Object.freeze({
    id: 'x',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    operators: Object.freeze(['site']),
    settingsKey: 'xTools',
    quota: Object.freeze({
      zh: '用你自己的 X 登录 cookie 走网页端，无额度概念，受 X 网页限流；官方 API 另计费与本插件无关',
      en: 'Uses the X website through your own login cookie. There is no quota, only the website rate limit. The official API is billed separately and is not used by this plugin.',
    }),
    website: '[x.com](https://x.com)',
    signupUrl: 'https://x.com',
    signupLabel: Object.freeze({ zh: '登录', en: 'Log in' }),
  }),
  Object.freeze({
    id: 'bilibili',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['site']),
    settingsKey: 'bilibiliTools',
    quota: Object.freeze({
      zh: '用你自己的 B 站登录 cookie 走网页端，受网页限流',
      en: 'Uses the Bilibili website through your own login cookie, under the website rate limit.',
    }),
    website: '[bilibili.com](https://www.bilibili.com)',
    signupUrl: 'https://www.bilibili.com',
    signupLabel: Object.freeze({ zh: '登录', en: 'Log in' }),
  }),
  Object.freeze({
    id: 'xhs',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    operators: Object.freeze(['site']),
    settingsKey: 'xhsTools',
    quota: Object.freeze({
      zh: '用你自己的小红书登录 cookie 走网页端，风控最严，受网页限流',
      en: 'Uses the Xiaohongshu website through your own login cookie, under the website rate limit. Risk control here is the strictest of any backend.',
    }),
    website: '[xiaohongshu.com](https://www.xiaohongshu.com)',
    signupUrl: 'https://www.xiaohongshu.com',
    signupLabel: Object.freeze({ zh: '登录', en: 'Log in' }),
  }),
  Object.freeze({
    id: 'http',
    capabilities: Object.freeze(['fetch']),
    tier: 'free',
    operators: Object.freeze([]),
    settingsKey: 'http',
    quota: Object.freeze({
      zh: '你的机器直接出网，没有第三方额度',
      en: 'Your machine connects directly. There is no third-party quota.',
    }),
    website: Object.freeze({ zh: '无', en: 'None' }),
    signupUrl: null,
    signupLabel: Object.freeze({ zh: '不需要', en: 'Not needed' }),
  }),
]);

export const PROVIDER_IDS = Object.freeze(PROVIDER_CATALOG.map((provider) => provider.id));

export type ProviderCatalogEntry = (typeof PROVIDER_CATALOG)[number];

export type ProviderCapability = 'search' | 'fetch' | 'domainSearch';

const PAID_SEARCH_FALLBACK = Object.freeze(['tavily', 'crawl4ai', 'firecrawl']);

const PAID_FETCH_FALLBACK = Object.freeze(['tavily', 'crawl4ai', 'firecrawl']);

const KEYLESS_SEARCH_FALLBACK = Object.freeze(['bing']);

export function providerEntry(id: string): ProviderCatalogEntry | undefined {
  return PROVIDER_CATALOG.find((provider) => provider.id === id);
}

export function providersWithCapability(capability: ProviderCapability): string[] {
  return PROVIDER_CATALOG.filter((provider) => provider.capabilities.includes(capability)).map((provider) => provider.id);
}

export function settingsKeyForProvider(id: string): string {
  return providerEntry(id)?.settingsKey ?? id;
}

export function paidSearchFallback(): string[] {
  return PAID_SEARCH_FALLBACK.map((id) => {
    const entry = providerEntry(id);
    if (entry === undefined) throw new TypeError(`${id} is in PAID_SEARCH_FALLBACK but the catalog does not register it`);
    return entry.id;
  });
}

export function keylessSearchFallback(): string[] {
  return KEYLESS_SEARCH_FALLBACK.map((id) => {
    const entry = providerEntry(id);
    if (entry === undefined) throw new TypeError(`${id} is in KEYLESS_SEARCH_FALLBACK but the catalog does not register it`);
    return entry.id;
  });
}

export function paidFetchFallback(): string[] {
  return PAID_FETCH_FALLBACK.map((id) => {
    const entry = providerEntry(id);
    if (entry === undefined) throw new TypeError(`${id} is in PAID_FETCH_FALLBACK but the catalog does not register it`);
    return entry.id;
  });
}
