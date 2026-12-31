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

const KIND_BOOLEAN = 'boolean';
const KIND_STRING = 'string';
const KIND_NUMBER = 'number';
const KIND_ENUM = 'enum';
const KIND_ORDER = 'order';
const COERCE_POSITIVE_INTEGER = 'positive-integer';
const ROLE_CREDENTIAL_REF = 'credential-ref';

const BASE_SETTINGS_SPEC = [
  {
    key: 'searchMode',
    path: 'searchMode',
    kind: KIND_ENUM,
    values: SEARCH_MODES,
  },
  {
    key: 'fetchMode',
    path: 'fetchMode',
    kind: KIND_ENUM,
    values: FETCH_MODES,
  },
  { key: 'qualityMaxEngines', path: 'qualityMaxEngines', kind: KIND_NUMBER, coerce: COERCE_POSITIVE_INTEGER, min: 1, max: 8, step: 1 },
  { key: 'qualityExcludedProviders', path: 'qualityExcludedProviders', kind: KIND_ORDER },
  { key: 'fastPrimaryProvider', path: 'fastPrimaryProvider', kind: KIND_STRING },
  { key: 'fastMaxFallbacks', path: 'fastMaxFallbacks', kind: KIND_NUMBER, coerce: 'non-negative-integer', min: 0, max: 5, step: 1 },
  { key: 'cleanExtractProviders', path: 'cleanExtractProviders', kind: KIND_ORDER },
  { key: 'intentRouting', path: 'intentRouting', kind: KIND_BOOLEAN },
  { key: 'fxEmbedEnabled', path: 'fxEmbedEnabled', kind: KIND_BOOLEAN },
  { key: 'xProxyUrl', path: 'xProxyUrl', kind: KIND_STRING },
  { key: 'xSessionEnabled', path: 'xSessionEnabled', kind: KIND_BOOLEAN },
  {
    key: 'languageRouting',
    path: 'languageRouting',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'fetchViaHostProxy',
    path: 'fetchViaHostProxy',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'sentryEnabled',
    path: 'sentryEnabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'officialDocsEnabled',
    path: 'officialDocsEnabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'newsFreshnessEnabled',
    path: 'newsFreshnessEnabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'chineseSearchOrder',
    path: 'chineseSearchOrder',
    kind: KIND_ORDER,
  },
  {
    key: 'defaultSearchOrder',
    path: 'defaultSearchOrder',
    kind: KIND_ORDER,
  },
  { key: 'fetchOrder', path: 'fetchOrder', kind: KIND_ORDER },
  {
    key: 'cleanFetchOrder',
    path: 'cleanFetchOrder',
    kind: KIND_ORDER,
  },
  {
    key: 'anysearchEnabled',
    path: 'anysearch.enabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'anysearchApiKeyEnv',
    path: 'anysearch.apiKeyEnv',
    kind: KIND_STRING,
    role: ROLE_CREDENTIAL_REF,
  },
  {
    key: 'anysearchBaseURL',
    path: 'anysearch.baseURL',
    kind: KIND_STRING,
  },
  { key: 'anysearchSearchEnabled', path: 'anysearch.searchEnabled', kind: KIND_BOOLEAN },
  { key: 'anysearchFetchEnabled', path: 'anysearch.fetchEnabled', kind: KIND_BOOLEAN },
  { key: 'anysearchTag', path: 'anysearch.tag', kind: KIND_STRING },
  { key: 'anysearchZone', path: 'anysearch.zone', kind: KIND_ENUM, values: ANYSEARCH_ZONES },
  { key: 'anysearchCleanContent', path: 'anysearch.cleanContent', kind: KIND_BOOLEAN },
  {
    key: 'keenableEnabled',
    path: 'keenable.enabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'keenableApiKeyEnv',
    path: 'keenable.apiKeyEnv',
    kind: KIND_STRING,
    role: ROLE_CREDENTIAL_REF,
  },
  {
    key: 'keenableBaseURL',
    path: 'keenable.baseURL',
    kind: KIND_STRING,
  },
  { key: 'keenableSearchEnabled', path: 'keenable.searchEnabled', kind: KIND_BOOLEAN },
  { key: 'keenableFetchEnabled', path: 'keenable.fetchEnabled', kind: KIND_BOOLEAN },
  {
    key: 'exaEnabled',
    path: 'exa.enabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'exaApiKeyEnv',
    path: 'exa.apiKeyEnv',
    kind: KIND_STRING,
    role: ROLE_CREDENTIAL_REF,
  },
  {
    key: 'exaBaseURL',
    path: 'exa.baseURL',
    kind: KIND_STRING,
  },
  { key: 'exaSearchEnabled', path: 'exa.searchEnabled', kind: KIND_BOOLEAN },
  { key: 'exaFetchEnabled', path: 'exa.fetchEnabled', kind: KIND_BOOLEAN },
  {
    key: 'tavilyEnabled',
    path: 'tavily.enabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'tavilyApiKeyEnv',
    path: 'tavily.apiKeyEnv',
    kind: KIND_STRING,
    role: ROLE_CREDENTIAL_REF,
  },
  {
    key: 'tavilyBaseURL',
    path: 'tavily.baseURL',
    kind: KIND_STRING,
  },
  { key: 'tavilySearchEnabled', path: 'tavily.searchEnabled', kind: KIND_BOOLEAN },
  { key: 'tavilyFetchEnabled', path: 'tavily.fetchEnabled', kind: KIND_BOOLEAN },
  {
    key: 'tavilyIncludeAnswer',
    path: 'tavily.includeAnswer',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'firecrawlEnabled',
    path: 'firecrawl.enabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'firecrawlApiKeyEnv',
    path: 'firecrawl.apiKeyEnv',
    kind: KIND_STRING,
    role: ROLE_CREDENTIAL_REF,
  },
  {
    key: 'firecrawlBaseURL',
    path: 'firecrawl.baseURL',
    kind: KIND_STRING,
  },
  { key: 'firecrawlSearchEnabled', path: 'firecrawl.searchEnabled', kind: KIND_BOOLEAN },
  { key: 'firecrawlFetchEnabled', path: 'firecrawl.fetchEnabled', kind: KIND_BOOLEAN },
  {
    key: 'tinyfishEnabled',
    path: 'tinyfish.enabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'tinyfishApiKeyEnv',
    path: 'tinyfish.apiKeyEnv',
    kind: KIND_STRING,
    role: ROLE_CREDENTIAL_REF,
  },
  {
    key: 'tinyfishBaseURL',
    path: 'tinyfish.baseURL',
    kind: KIND_STRING,
  },
  {
    key: 'tinyfishFetchBaseURL',
    path: 'tinyfish.fetchBaseURL',
    kind: KIND_STRING,
  },
  { key: 'tinyfishSearchEnabled', path: 'tinyfish.searchEnabled', kind: KIND_BOOLEAN },
  { key: 'tinyfishFetchEnabled', path: 'tinyfish.fetchEnabled', kind: KIND_BOOLEAN },
  {
    key: 'crawl4aiEnabled',
    path: 'crawl4ai.enabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'crawl4aiApiKeyEnv',
    path: 'crawl4ai.apiKeyEnv',
    kind: KIND_STRING,
    role: ROLE_CREDENTIAL_REF,
  },
  {
    key: 'crawl4aiBaseURL',
    path: 'crawl4ai.baseURL',
    kind: KIND_STRING,
  },
  { key: 'crawl4aiSearchEnabled', path: 'crawl4ai.searchEnabled', kind: 'boolean' },
  { key: 'crawl4aiFetchEnabled', path: 'crawl4ai.fetchEnabled', kind: 'boolean' },
  {
    key: 'zhihuEnabled',
    path: 'zhihu.enabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'zhihuApiKeyEnv',
    path: 'zhihu.apiKeyEnv',
    kind: KIND_STRING,
    role: ROLE_CREDENTIAL_REF,
  },
  {
    key: 'zhihuBaseURL',
    path: 'zhihu.baseURL',
    kind: KIND_STRING,
  },
  { key: 'zhihuSearchEnabled', path: 'zhihu.searchEnabled', kind: KIND_BOOLEAN },
  { key: 'zhihuSearchMode', path: 'zhihu.searchMode', kind: KIND_ENUM, values: ZHIHU_SEARCH_MODES },
  {
    key: 'zhihuIncludeMetadata',
    path: 'zhihu.includeMetadata',
    kind: KIND_BOOLEAN,
  },
  { key: 'httpEnabled', path: 'http.enabled', kind: KIND_BOOLEAN },
  {
    key: 'semanticDedupThreshold',
    path: 'semanticDedupThreshold',
    kind: KIND_NUMBER,
    coerce: 'ratio',
    min: 0,
    max: 1,
  },
  {
    key: 'enrichEnabled',
    path: 'enrichEnabled',
    kind: KIND_BOOLEAN,
  },
  {
    key: 'enrichTopN',
    path: 'enrichTopN',
    kind: KIND_NUMBER,
    coerce: 'non-negative-integer',
    min: 0,
    max: 10,
    step: 1,
  },
  {
    key: 'enrichSummaryMinChars',
    path: 'enrichSummaryMinChars',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
  {
    key: 'enrichSummaryMaxChars',
    path: 'enrichSummaryMaxChars',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
  {
    key: 'requestTimeoutMs',
    path: 'requestTimeoutMs',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
  {
    key: 'maxFetchChars',
    path: 'maxFetchChars',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
  {
    key: 'maxSnippetChars',
    path: 'maxSnippetChars',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
  {
    key: 'minDirectHtmlChars',
    path: 'minDirectHtmlChars',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
  {
    key: 'searchCacheTtlMs',
    path: 'searchCacheTtlMs',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
  {
    key: 'searchCacheMaxEntries',
    path: 'searchCacheMaxEntries',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
  {
    key: 'fetchCacheTtlMs',
    path: 'fetchCacheTtlMs',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
  {
    key: 'fetchCacheMaxEntries',
    path: 'fetchCacheMaxEntries',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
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
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
  {
    key: 'breakerCooldownMs',
    path: 'breakerCooldownMs',
    kind: KIND_NUMBER,
    coerce: COERCE_POSITIVE_INTEGER,
    min: 1,
    step: 1,
  },
] satisfies readonly SettingsSpec[];

const NETWORK_MODE_SERVICES = Object.freeze([
  ...new Set(PROVIDER_CATALOG.map((entry) => entry.settingsKey).filter((service) => service !== 'http' && service !== 'x')),
]);

type NetworkModeSpec = Extract<SettingsSpec, { readonly kind: KIND_ENUM }> & {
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
    kind: KIND_ENUM,
    values: NETWORK_MODES,
  } satisfies SettingsSpec;
});

export const SETTINGS_SPEC = Object.freeze([...BASE_SETTINGS_SPEC, ...NETWORK_MODE_SPECS] satisfies readonly SettingsSpec[]);
