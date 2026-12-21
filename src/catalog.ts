export const PROVIDER_CATALOG = Object.freeze([
  Object.freeze({
    id: 'anysearch',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['language']),
    settingsKey: 'anysearch',
    quota: Object.freeze({
      zh: '当前适配器使用服务商公开路径；注册、额度与限流以 AnySearch 官方规则为准',
      en: 'The adapter uses the provider public path; AnySearch account, allowance, and rate-limit rules remain authoritative',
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
      zh: '先核对账户月度免费额度，条件不足时使用公开路径；不使用预付积分',
      en: 'Checks the account monthly free allowance first, then uses the public path when the account route is not eligible; prepaid credits are not used',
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
      zh: '先核对免费账户额度，条件不足时使用官方公共路径；自动路由不使用付费额度',
      en: 'Checks free account allowance first, then uses the official public path when the account route is not eligible; automatic routing does not use paid allowance',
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
      zh: '当前适配器使用匿名请求路径，由服务端限流；配置 Key 不进入搜索与抓取请求',
      en: 'The adapter uses the provider anonymous request path and is rate-limited by the service; configured keys are not sent with search or fetch requests',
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
      zh: '需要 Key，并在自动调用前检查官方钱包余额；余额归零或查询失败时跳过',
      en: 'Requires a key and checks the official wallet before automatic calls; zero or unavailable balance skips the provider',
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
      zh: '需要 Key；全网与站内分别使用自然日额度，额度不足即停止，不使用付费余额',
      en: 'Requires a key; web and site search use separate daily allowances, stopping when either is insufficient and never using paid balance',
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
      zh: '站内使用自然日免费额度；额度不足即停止，不使用付费余额',
      en: 'Site search uses a natural-day free allowance; stops when it is insufficient and never uses paid balance',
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
      zh: '当前适配器使用公开 Exa MCP 路径，由服务端限流；不读取账号 Key',
      en: 'The adapter uses the public Exa MCP path and is rate-limited by the service; account keys are not read',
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
