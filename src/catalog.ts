export const PROVIDER_CATALOG = Object.freeze([
  Object.freeze({
    id: 'anysearch',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    operators: Object.freeze(['language']),
    settingsKey: 'anysearch',
    quota: Object.freeze({
      zh: '免密钥匿名通道每日免费额度；达到额度即停止，不读取账号 Key 或 Pro 余额',
      en: 'Keyless anonymous daily allowance; stops at the allowance and never reads an account key or Pro balance',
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
      zh: '官方月度免费额度确认充足时优先使用，条件不足走免密钥通道；不使用预付积分',
      en: 'Proven monthly free allowance first when sufficient, otherwise the keyless route; prepaid credits are not used',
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
      zh: '能确认免费的账户额度优先，条件不足走免密钥通路，按服务端限流',
      en: 'Proven free account credits first, otherwise the keyless route; rate-limited by the service',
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
      zh: '免密钥搜索与抓取，由服务端按 IP 限流；不读取账号 Key，不消耗账户积分',
      en: 'Keyless search and fetch, IP-rate-limited by the service; no account key or account credits are used',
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
      zh: '有 Key 时先查官方钱包余额，余额大于 0 才参与自动搜索与抓取；余额归零或查询失败时跳过',
      en: 'Checks the official wallet balance first when a key is set; positive balance is used and zero or unavailable balance is skipped',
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
      zh: '有 Key 即参与自动搜索与抓取，余额在服务商后台查看；余额归零时服务端拒绝后跳过',
      en: 'Uses the configured key automatically and skips after a server rejection when the balance is zero; view the balance in the provider dashboard',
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
      zh: '全网与站内分别使用自然日免费额度；额度不足即停止，不使用付费余额',
      en: 'Web and site search use separate natural-day free allowances; stops when either is insufficient and never uses paid balance',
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
      zh: '免密钥 MCP 通道，按服务端限流；不读取账号 Key 或赠送额度',
      en: 'Keyless MCP access, rate-limited by the service; no account key or bonus credits are used',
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
