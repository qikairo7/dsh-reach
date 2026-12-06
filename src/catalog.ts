export const PROVIDER_CATALOG = Object.freeze([
  Object.freeze({
    id: 'anysearch',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['language']),
    settingsKey: 'anysearch',
    quota: '1,000 次/日，按账号共享，00:00 UTC 重置',
    website: '[anysearch.com/pricing](https://anysearch.com/pricing)',
    signupUrl: 'https://www.anysearch.com/login?mode=signUp',
    signupLabel: '注册',
  }),
  Object.freeze({
    id: 'keenable',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['site', 'date']),
    settingsKey: 'keenable',
    quota: '100,000 次/月，每月在组织创建日重置',
    website: '[keenable.ai/pricing](https://keenable.ai/pricing)',
    signupUrl: 'https://app.keenable.ai/signup',
    signupLabel: '注册',
  }),
  Object.freeze({
    id: 'tavily',
    capabilities: Object.freeze(['search', 'fetch', 'domainSearch']),
    tier: 'paid',
    operators: Object.freeze(['site', 'lang', 'date', 'language', 'news']),
    settingsKey: 'tavily',
    newsSupplement: true,
    quota: '1,000 credits/月，每月 1 日重置',
    website: '[tavily.com/pricing](https://www.tavily.com/pricing)',
    signupUrl: 'https://app.tavily.com',
    signupLabel: '注册',
  }),
  Object.freeze({
    id: 'firecrawl',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'paid',
    operators: Object.freeze(['site', 'date', 'news']),
    settingsKey: 'firecrawl',
    quota:
      '1,000 credits/月（Search 2 credits/10 条≈5,000 条，Scrape 1 credit/页），不用卡；用推荐链接注册多送 20,000 credits，3 个月有效，每用户一次',
    website: '[firecrawl.dev/pricing](https://www.firecrawl.dev/pricing)',
    signupUrl: 'https://www.firecrawl.dev/referral?rid=WUS6B3V8',
    signupLabel: '推荐链接',
  }),
  Object.freeze({
    id: 'crawl4ai',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'paid',
    operators: Object.freeze([]),
    settingsKey: 'crawl4ai',
    quota: '1,000 credits/月，每月 1 日重置（免费档 10 次/分、2 并发，1 credit = $0.001，缓存命中半价）；搜索 1.1 credit/次',
    website: '[crawl4ai.com/pricing](https://crawl4ai.com/pricing)',
    signupUrl: 'https://crawl4ai.com/r/qhyqhy-aaf3',
    signupLabel: '推荐链接',
  }),
  Object.freeze({
    id: 'zhihu',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    operators: Object.freeze(['site', 'date', 'news']),
    settingsKey: 'zhihu',
    quota: '知乎搜索 5,000 次/天（开放平台「各接口限免额度」）；限免额度以开放平台页面为准',
    website: '[developer.zhihu.com/docs](https://developer.zhihu.com/docs)',
    signupUrl: 'https://developer.zhihu.com',
    signupLabel: '注册',
  }),
  Object.freeze({
    id: 'zhihu-site',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    operators: Object.freeze([]),
    settingsKey: 'zhihu',
    quota: '各接口 5,000 次/天，与全网搜索分开计',
    website: '[developer.zhihu.com/docs](https://developer.zhihu.com/docs)',
    signupUrl: 'https://developer.zhihu.com',
    signupLabel: '注册',
  }),
  Object.freeze({
    id: 'aihot',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    operators: Object.freeze([]),
    settingsKey: 'aihot',
    newsBoost: 0.5,
    quota: '无需 Key；robots.txt 写明限流 60 次/分',
    website: '[aihot.news](https://aihot.news)',
    signupUrl: 'https://aihot.news/agent?tab=api',
    signupLabel: 'API 页',
  }),
  Object.freeze({
    id: 'exa',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['site', 'date']),
    settingsKey: 'exa',
    quota: '每月 $10 + 完成注册一次性 $10（不过期），每月 1 日重置不累积；10 QPS；本插件用 auto 档非 Lite，$10 约 1,400 次',
    website: '[exa.ai/pricing](https://exa.ai/pricing)',
    signupUrl: 'https://dashboard.exa.ai',
    signupLabel: '注册',
  }),
  Object.freeze({
    id: 'bing',
    capabilities: Object.freeze(['search']),
    tier: 'keyless',
    operators: Object.freeze([]),
    settingsKey: 'bing',
    quota: '未核实，官网没有对第三方抓取的配额页',
    website: '[bing.com](https://www.bing.com)',
    signupUrl: null,
    signupLabel: '不需要',
  }),
  Object.freeze({
    id: 'github',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['site', 'date']),
    settingsKey: 'github',
    quota: '搜索 10 次/分（Token 30 次/分）；抓取 60 次/时（Token 5,000 次/时）',
    website: '[GitHub 搜索限流](https://docs.github.com/en/rest/search/search#rate-limit)',
    signupUrl: 'https://github.com/settings/tokens',
    signupLabel: '建 Token',
  }),
  Object.freeze({
    id: 'x',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    operators: Object.freeze(['site']),
    settingsKey: 'xTools',
    quota: '用你自己的 X 登录 cookie 走网页端，无额度概念，受 X 网页限流；官方 API 另计费与本插件无关',
    website: '[x.com](https://x.com)',
    signupUrl: 'https://x.com',
    signupLabel: '登录',
  }),
  Object.freeze({
    id: 'bilibili',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['site']),
    settingsKey: 'bilibiliTools',
    quota: '用你自己的 B 站登录 cookie 走网页端，受网页限流',
    website: '[bilibili.com](https://www.bilibili.com)',
    signupUrl: 'https://www.bilibili.com',
    signupLabel: '登录',
  }),
  Object.freeze({
    id: 'xhs',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    operators: Object.freeze(['site']),
    settingsKey: 'xhsTools',
    quota: '用你自己的小红书登录 cookie 走网页端，风控最严，受网页限流',
    website: '[xiaohongshu.com](https://www.xiaohongshu.com)',
    signupUrl: 'https://www.xiaohongshu.com',
    signupLabel: '登录',
  }),
  Object.freeze({
    id: 'http',
    capabilities: Object.freeze(['fetch']),
    tier: 'free',
    operators: Object.freeze([]),
    settingsKey: 'http',
    quota: '你的机器直接出网，没有第三方额度',
    website: '无',
    signupUrl: null,
    signupLabel: '不需要',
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
