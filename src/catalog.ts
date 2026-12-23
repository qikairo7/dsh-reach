export const PROVIDER_CATALOG = Object.freeze([
  Object.freeze({
    id: 'anysearch',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['language']),
    settingsKey: 'anysearch',
    quota: Object.freeze({
      zh: '有 Key 时使用账户，未配置时走公开通道。限额由 AnySearch 决定',
      en: 'Uses your account with a key. Public access is subject to AnySearch limits',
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
      zh: '有 Key 时使用账户，未配置时走公开通道。可手动查询余额',
      en: 'Uses your account with a key or public access without one. Check your balance on demand',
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
      zh: '有 Key 时使用账户，未配置时走公开通道。可手动查询用量',
      en: 'Uses your account with a key or public access without one. Check your usage on demand',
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
      zh: '有 Key 时使用账户，未配置时匿名访问并受 IP 限流。可手动查询积分',
      en: 'Uses your account with a key. Anonymous access is rate limited by IP. Check your credits on demand',
    }),
    website: '[firecrawl.dev/pricing](https://www.firecrawl.dev/pricing)',
    signupUrl: 'https://www.firecrawl.dev/referral?rid=WUS6B3V8',
    signupLabel: Object.freeze({ zh: '推荐链接', en: 'Referral link' }),
  }),
  Object.freeze({
    id: 'tinyfish',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'paid',
    operators: Object.freeze(['site', 'lang', 'date', 'language', 'news']),
    settingsKey: 'tinyfish',
    quota: Object.freeze({
      zh: '需要 Key。可手动查询钱包余额，实际扣费取决于套餐',
      en: 'Requires a key. You can check the wallet balance on demand. Charges depend on your plan',
    }),
    website: '[agent.tinyfish.ai/wallet](https://agent.tinyfish.ai/wallet)',
    signupUrl: 'https://agent.tinyfish.ai/api-keys',
    signupLabel: Object.freeze({ zh: '获取 Key', en: 'Get a key' }),
  }),
  Object.freeze({
    id: 'crawl4ai',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'paid',
    operators: Object.freeze([]),
    settingsKey: 'crawl4ai',
    quota: Object.freeze({
      zh: '需要 Key；服务端余额与限流响应决定调用是否可用，插件记录响应余额并在失败后回退',
      en: 'Requires a key; provider balance and rate-limit responses determine availability, while the adapter records returned balance and falls back after failure',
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
      zh: '需要 Key。可分别查询全网搜索和站内搜索的当日剩余额度',
      en: 'Requires a key. Check the daily allowance for web search and site search separately',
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
      zh: '使用知乎的 Key 和站内搜索额度',
      en: 'Uses your Zhihu key and the site search allowance',
    }),
    website: '[developer.zhihu.com/docs](https://developer.zhihu.com/docs)',
    signupUrl: 'https://developer.zhihu.com',
    signupLabel: Object.freeze({ zh: '注册', en: 'Sign up' }),
  }),
  Object.freeze({
    id: 'exa',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['site', 'date']),
    settingsKey: 'exa',
    quota: Object.freeze({
      zh: '有 Key 时调用官方 Search 和 Contents API，未配置时使用公共 MCP 通道',
      en: 'Uses the Search and Contents APIs with a key, or the public MCP service without one',
    }),
    website: '[exa.ai/pricing](https://exa.ai/pricing)',
    signupUrl: 'https://dashboard.exa.ai',
    signupLabel: Object.freeze({ zh: '注册', en: 'Sign up' }),
  }),
  Object.freeze({
    id: 'http',
    capabilities: Object.freeze(['fetch']),
    tier: 'free',
    operators: Object.freeze([]),
    settingsKey: 'http',
    quota: Object.freeze({
      zh: '从本机直连，不消耗第三方抓取额度',
      en: 'Direct requests use no third-party fetch credits',
    }),
    website: Object.freeze({ zh: '无', en: 'None' }),
    signupUrl: null,
    signupLabel: Object.freeze({ zh: '不需要', en: 'Not needed' }),
  }),
]);

export const PROVIDER_IDS = Object.freeze(PROVIDER_CATALOG.map((provider) => provider.id));

export type ProviderCatalogEntry = (typeof PROVIDER_CATALOG)[number];

export type ProviderCapability = 'search' | 'fetch' | 'domainSearch';

const PAID_SEARCH_FALLBACK = Object.freeze(['tavily', 'crawl4ai', 'firecrawl', 'tinyfish']);

const PAID_FETCH_FALLBACK = Object.freeze(['tavily', 'crawl4ai', 'firecrawl', 'tinyfish']);

const KEYLESS_SEARCH_FALLBACK = Object.freeze([]);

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
