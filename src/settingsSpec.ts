import { PROVIDER_CATALOG } from './catalog.ts';
import { FAILURE_CLASSES } from './errors.ts';
import type { SettingsSpec } from './settings.ts';

const SEARCH_MODES = Object.freeze(['auto', 'fast', 'quality'] as const);
const FETCH_MODES = Object.freeze(['fast', 'clean'] as const);
const ANYSEARCH_ZONES = Object.freeze(['auto', 'cn', 'intl'] as const);
const ZHIHU_SEARCH_MODES = Object.freeze(['global', 'site'] as const);
const NETWORK_MODES = Object.freeze(['auto', 'direct', 'host'] as const);
type NetworkMode = (typeof NETWORK_MODES)[number];

export const DEFAULT_NETWORK_MODE: NetworkMode = 'auto';

const BASE_SETTINGS_SPEC = [
  {
    key: 'searchMode',
    path: 'searchMode',
    kind: 'enum',
    values: SEARCH_MODES,
  },
  {
    key: 'fetchMode',
    path: 'fetchMode',
    kind: 'enum',
    values: FETCH_MODES,
  },
  { key: 'qualityMaxEngines', path: 'qualityMaxEngines', kind: 'number', coerce: 'positive-integer', min: 1, max: 8, step: 1 },
  { key: 'qualityExcludedProviders', path: 'qualityExcludedProviders', kind: 'order' },
  { key: 'fastPrimaryProvider', path: 'fastPrimaryProvider', kind: 'string' },
  { key: 'fastMaxFallbacks', path: 'fastMaxFallbacks', kind: 'number', coerce: 'non-negative-integer', min: 0, max: 5, step: 1 },
  { key: 'cleanExtractProviders', path: 'cleanExtractProviders', kind: 'order' },
  { key: 'intentRouting', path: 'intentRouting', kind: 'boolean' },
  { key: 'fxEmbedEnabled', path: 'fxEmbedEnabled', kind: 'boolean' },
  { key: 'xProxyUrl', path: 'xProxyUrl', kind: 'string' },
  { key: 'xSessionEnabled', path: 'xSessionEnabled', kind: 'boolean' },
  {
    key: 'languageRouting',
    path: 'languageRouting',
    kind: 'boolean',
  },
  {
    key: 'fetchViaHostProxy',
    path: 'fetchViaHostProxy',
    kind: 'boolean',
  },
  {
    key: 'sentryEnabled',
    path: 'sentryEnabled',
    kind: 'boolean',
  },
  {
    key: 'officialDocsEnabled',
    path: 'officialDocsEnabled',
    kind: 'boolean',
  },
  {
    key: 'newsFreshnessEnabled',
    path: 'newsFreshnessEnabled',
    kind: 'boolean',
  },
  {
    key: 'chineseSearchOrder',
    path: 'chineseSearchOrder',
    kind: 'order',
  },
  {
    key: 'defaultSearchOrder',
    path: 'defaultSearchOrder',
    kind: 'order',
  },
  { key: 'fetchOrder', path: 'fetchOrder', kind: 'order' },
  {
    key: 'cleanFetchOrder',
    path: 'cleanFetchOrder',
    kind: 'order',
  },
  {
    key: 'anysearchEnabled',
    path: 'anysearch.enabled',
    kind: 'boolean',
  },
  {
    key: 'anysearchApiKeyEnv',
    path: 'anysearch.apiKeyEnv',
    kind: 'string',
    role: 'credential-ref',
  },
  {
    key: 'anysearchBaseURL',
    path: 'anysearch.baseURL',
    kind: 'string',
  },
  { key: 'anysearchSearchEnabled', path: 'anysearch.searchEnabled', kind: 'boolean' },
  { key: 'anysearchFetchEnabled', path: 'anysearch.fetchEnabled', kind: 'boolean' },
  { key: 'anysearchTag', path: 'anysearch.tag', kind: 'string' },
  { key: 'anysearchZone', path: 'anysearch.zone', kind: 'enum', values: ANYSEARCH_ZONES },
  { key: 'anysearchCleanContent', path: 'anysearch.cleanContent', kind: 'boolean' },
  {
    key: 'keenableEnabled',
    path: 'keenable.enabled',
    kind: 'boolean',
  },
  {
    key: 'keenableApiKeyEnv',
    path: 'keenable.apiKeyEnv',
    kind: 'string',
    role: 'credential-ref',
  },
  {
    key: 'keenableBaseURL',
    path: 'keenable.baseURL',
    kind: 'string',
  },
  { key: 'keenableSearchEnabled', path: 'keenable.searchEnabled', kind: 'boolean' },
  { key: 'keenableFetchEnabled', path: 'keenable.fetchEnabled', kind: 'boolean' },
  {
    key: 'exaEnabled',
    path: 'exa.enabled',
    kind: 'boolean',
  },
  {
    key: 'exaApiKeyEnv',
    path: 'exa.apiKeyEnv',
    kind: 'string',
    role: 'credential-ref',
  },
  {
    key: 'exaBaseURL',
    path: 'exa.baseURL',
    kind: 'string',
  },
  { key: 'exaSearchEnabled', path: 'exa.searchEnabled', kind: 'boolean' },
  { key: 'exaFetchEnabled', path: 'exa.fetchEnabled', kind: 'boolean' },
  {
    key: 'tavilyEnabled',
    path: 'tavily.enabled',
    kind: 'boolean',
  },
  {
    key: 'tavilyApiKeyEnv',
    path: 'tavily.apiKeyEnv',
    kind: 'string',
    role: 'credential-ref',
  },
  {
    key: 'tavilyBaseURL',
    path: 'tavily.baseURL',
    kind: 'string',
  },
  { key: 'tavilySearchEnabled', path: 'tavily.searchEnabled', kind: 'boolean' },
  { key: 'tavilyFetchEnabled', path: 'tavily.fetchEnabled', kind: 'boolean' },
  {
    key: 'tavilyIncludeAnswer',
    path: 'tavily.includeAnswer',
    kind: 'boolean',
  },
  {
    key: 'firecrawlEnabled',
    path: 'firecrawl.enabled',
    kind: 'boolean',
  },
  {
    key: 'firecrawlApiKeyEnv',
    path: 'firecrawl.apiKeyEnv',
    kind: 'string',
    role: 'credential-ref',
  },
  {
    key: 'firecrawlBaseURL',
    path: 'firecrawl.baseURL',
    kind: 'string',
  },
  { key: 'firecrawlSearchEnabled', path: 'firecrawl.searchEnabled', kind: 'boolean' },
  { key: 'firecrawlFetchEnabled', path: 'firecrawl.fetchEnabled', kind: 'boolean' },
  {
    key: 'tinyfishEnabled',
    path: 'tinyfish.enabled',
    kind: 'boolean',
  },
  {
    key: 'tinyfishApiKeyEnv',
    path: 'tinyfish.apiKeyEnv',
    kind: 'string',
    role: 'credential-ref',
  },
  {
    key: 'tinyfishBaseURL',
    path: 'tinyfish.baseURL',
    kind: 'string',
  },
  {
    key: 'tinyfishFetchBaseURL',
    path: 'tinyfish.fetchBaseURL',
    kind: 'string',
  },
  { key: 'tinyfishSearchEnabled', path: 'tinyfish.searchEnabled', kind: 'boolean' },
  { key: 'tinyfishFetchEnabled', path: 'tinyfish.fetchEnabled', kind: 'boolean' },
  {
    key: 'crawl4aiEnabled',
    path: 'crawl4ai.enabled',
    kind: 'boolean',
  },
  {
    key: 'crawl4aiApiKeyEnv',
    path: 'crawl4ai.apiKeyEnv',
    kind: 'string',
    role: 'credential-ref',
  },
  {
    key: 'crawl4aiBaseURL',
    path: 'crawl4ai.baseURL',
    kind: 'string',
  },
  { key: 'crawl4aiSearchEnabled', path: 'crawl4ai.searchEnabled', kind: 'boolean' },
  { key: 'crawl4aiFetchEnabled', path: 'crawl4ai.fetchEnabled', kind: 'boolean' },
  {
    key: 'zhihuEnabled',
    path: 'zhihu.enabled',
    kind: 'boolean',
  },
  {
    key: 'zhihuApiKeyEnv',
    path: 'zhihu.apiKeyEnv',
    kind: 'string',
    role: 'credential-ref',
  },
  {
    key: 'zhihuBaseURL',
    path: 'zhihu.baseURL',
    kind: 'string',
  },
  { key: 'zhihuSearchEnabled', path: 'zhihu.searchEnabled', kind: 'boolean' },
  { key: 'zhihuSearchMode', path: 'zhihu.searchMode', kind: 'enum', values: ZHIHU_SEARCH_MODES },
  {
    key: 'zhihuIncludeMetadata',
    path: 'zhihu.includeMetadata',
    kind: 'boolean',
  },
  { key: 'httpEnabled', path: 'http.enabled', kind: 'boolean' },
  {
    key: 'semanticDedupThreshold',
    path: 'semanticDedupThreshold',
    kind: 'number',
    coerce: 'ratio',
    min: 0,
    max: 1,
  },
  {
    key: 'enrichEnabled',
    path: 'enrichEnabled',
    kind: 'boolean',
  },
  {
    key: 'enrichTopN',
    path: 'enrichTopN',
    kind: 'number',
    coerce: 'non-negative-integer',
    min: 0,
    max: 10,
    step: 1,
  },
  {
    key: 'enrichSummaryMinChars',
    path: 'enrichSummaryMinChars',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'enrichSummaryMaxChars',
    path: 'enrichSummaryMaxChars',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'requestTimeoutMs',
    path: 'requestTimeoutMs',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'maxFetchChars',
    path: 'maxFetchChars',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'maxSnippetChars',
    path: 'maxSnippetChars',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'minDirectHtmlChars',
    path: 'minDirectHtmlChars',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'searchCacheTtlMs',
    path: 'searchCacheTtlMs',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'searchCacheMaxEntries',
    path: 'searchCacheMaxEntries',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'fetchCacheTtlMs',
    path: 'fetchCacheTtlMs',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'fetchCacheMaxEntries',
    path: 'fetchCacheMaxEntries',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'fallbackFailureClasses',
    path: 'fallbackFailureClasses',
    kind: 'failure-classes',
    values: FAILURE_CLASSES,
  },
  {
    key: 'breakerFailureThreshold',
    path: 'breakerFailureThreshold',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
  {
    key: 'breakerCooldownMs',
    path: 'breakerCooldownMs',
    kind: 'number',
    coerce: 'positive-integer',
    min: 1,
    step: 1,
  },
] satisfies readonly SettingsSpec[];

const NETWORK_MODE_SERVICES = Object.freeze([
  ...new Set(PROVIDER_CATALOG.map((entry) => entry.settingsKey).filter((service) => service !== 'http' && service !== 'x')),
]);

type NetworkModeSpec = Extract<SettingsSpec, { readonly kind: 'enum' }> & {
  readonly role?: undefined;
  readonly coerce?: undefined;
  readonly min?: undefined;
  readonly max?: undefined;
  readonly step?: undefined;
};

const NETWORK_MODE_SPECS: readonly NetworkModeSpec[] = NETWORK_MODE_SERVICES.map((service): NetworkModeSpec => {
  const enabled = BASE_SETTINGS_SPEC.find((spec) => spec.path === `${service}.enabled`);
  if (enabled === undefined || !enabled.key.endsWith('Enabled')) {
    throw new TypeError(`network mode service has no enabled setting: ${service}`);
  }
  return {
    key: `${enabled.key.slice(0, -'Enabled'.length)}NetworkMode`,
    path: `${service}.networkMode`,
    kind: 'enum',
    values: NETWORK_MODES,
  } satisfies SettingsSpec;
});

export const SETTINGS_SPEC = Object.freeze([...BASE_SETTINGS_SPEC, ...NETWORK_MODE_SPECS] satisfies readonly SettingsSpec[]);
