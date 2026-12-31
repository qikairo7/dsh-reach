export type ProviderCapability = 'search' | 'fetch' | 'domainSearch';

interface ProviderCatalogShape {
  readonly id: string;
  readonly capabilities: readonly ProviderCapability[];
  readonly tier: 'free' | 'paid';
  readonly settingsKey: string;
  readonly newsSupplement?: true;
}

function providerCapabilities(...capabilities: ProviderCapability[]): readonly ProviderCapability[] {
  return Object.freeze(capabilities);
}

export const PROVIDER_CATALOG = Object.freeze([
  Object.freeze({
    id: 'anysearch',
    capabilities: providerCapabilities('search', 'fetch'),
    tier: 'free',
    settingsKey: 'anysearch',
  }),
  Object.freeze({
    id: 'keenable',
    capabilities: providerCapabilities('search', 'fetch'),
    tier: 'free',
    settingsKey: 'keenable',
  }),
  Object.freeze({
    id: 'tavily',
    capabilities: providerCapabilities('search', 'fetch', 'domainSearch'),
    tier: 'paid',
    settingsKey: 'tavily',
    newsSupplement: true,
  }),
  Object.freeze({
    id: 'firecrawl',
    capabilities: providerCapabilities('search', 'fetch'),
    tier: 'paid',
    settingsKey: 'firecrawl',
  }),
  Object.freeze({
    id: 'tinyfish',
    capabilities: providerCapabilities('search', 'fetch'),
    tier: 'paid',
    settingsKey: 'tinyfish',
  }),
  Object.freeze({
    id: 'crawl4ai',
    capabilities: providerCapabilities('search', 'fetch'),
    tier: 'paid',
    settingsKey: 'crawl4ai',
  }),
  Object.freeze({
    id: 'zhihu',
    capabilities: providerCapabilities('search'),
    tier: 'free',
    settingsKey: 'zhihu',
  }),
  Object.freeze({
    id: 'zhihu-site',
    capabilities: providerCapabilities('search'),
    tier: 'free',
    settingsKey: 'zhihu',
  }),
  Object.freeze({
    id: 'exa',
    capabilities: providerCapabilities('search', 'fetch'),
    tier: 'paid',
    settingsKey: 'exa',
  }),
  Object.freeze({
    id: 'http',
    capabilities: providerCapabilities('fetch'),
    tier: 'free',
    settingsKey: 'http',
  }),
  Object.freeze({
    id: 'x',
    capabilities: providerCapabilities('search', 'fetch'),
    tier: 'free',
    settingsKey: 'x',
  }),
] satisfies readonly ProviderCatalogShape[]);
export const PROVIDER_IDS = Object.freeze(PROVIDER_CATALOG.map((provider) => provider.id));
export type ProviderCatalogEntry = (typeof PROVIDER_CATALOG)[number];
export function providerEntry(id: string): ProviderCatalogEntry | undefined {
  return PROVIDER_CATALOG.find((provider) => provider.id === id);
}
export function isProviderId(value: string): boolean {
  return providerEntry(value) !== undefined;
}
export function providersWithCapability(capability: ProviderCapability): string[] {
  return PROVIDER_CATALOG.filter((provider) => provider.capabilities.includes(capability)).map((provider) => provider.id);
}
export function settingsKeyForProvider(id: string): string {
  return providerEntry(id)?.settingsKey ?? id;
}
