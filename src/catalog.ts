export const PROVIDER_CATALOG = Object.freeze([
  Object.freeze({
    id: 'anysearch',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    settingsKey: 'anysearch',
  }),
  Object.freeze({
    id: 'keenable',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    settingsKey: 'keenable',
  }),
  Object.freeze({
    id: 'tavily',
    capabilities: Object.freeze(['search', 'fetch', 'domainSearch']),
    tier: 'paid',
    settingsKey: 'tavily',
    newsSupplement: true,
  }),
  Object.freeze({
    id: 'firecrawl',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'paid',
    settingsKey: 'firecrawl',
  }),
  Object.freeze({
    id: 'tinyfish',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'paid',
    settingsKey: 'tinyfish',
  }),
  Object.freeze({
    id: 'crawl4ai',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'paid',
    settingsKey: 'crawl4ai',
  }),
  Object.freeze({
    id: 'zhihu',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    settingsKey: 'zhihu',
  }),
  Object.freeze({
    id: 'zhihu-site',
    capabilities: Object.freeze(['search']),
    tier: 'free',
    settingsKey: 'zhihu',
  }),
  Object.freeze({
    id: 'exa',
    capabilities: Object.freeze(['search', 'fetch']),
    tier: 'free',
    settingsKey: 'exa',
  }),
  Object.freeze({
    id: 'http',
    capabilities: Object.freeze(['fetch']),
    tier: 'free',
    settingsKey: 'http',
  }),
]);
export const PROVIDER_IDS = Object.freeze(PROVIDER_CATALOG.map((provider) => provider.id));
export type ProviderCatalogEntry = (typeof PROVIDER_CATALOG)[number];
export type ProviderCapability = 'search' | 'fetch' | 'domainSearch';
export function providerEntry(id: string): ProviderCatalogEntry | undefined {
  return PROVIDER_CATALOG.find((provider) => provider.id === id);
}
export function providersWithCapability(capability: ProviderCapability): string[] {
  return PROVIDER_CATALOG.filter((provider) => provider.capabilities.includes(capability)).map((provider) => provider.id);
}
export function settingsKeyForProvider(id: string): string {
  return providerEntry(id)?.settingsKey ?? id;
}
