import { SETTINGS_SPEC } from '../settings.ts';

export interface SettingsRow {
  key: string;
  card: string;
  group: string | null;
  level: string;
  kind: string;
  control: string;
  options?: readonly string[];
  min?: number;
  max?: number;
  fold?: string;
}

export interface BackendRow {
  id: string;
  providers: string[];
  labelKey: string;
  descKey: string;
  toggleKey: string;
  refKey: string | null;
  needsKey: boolean;
  keyKind: string;
  quota?: boolean;
  quotaNeedsKey?: boolean;
  canVerify: boolean;
  special: string | null;
  capability?: string;
  freeAccess?: 'ip';
}

export type CardRow = { id: string; titleKey: string };

export type CapabilityCredential = { key: string; referenceField: string; keyless: boolean };

interface SettingsPresentationRow {
  readonly key: string;
  readonly card: string;
  readonly group: string | null;
  readonly level: string;
  readonly control: string;
  readonly fold?: string;
}

const specByKey = new Map(SETTINGS_SPEC.map((spec) => [spec.key, spec]));
const settingsRowByKey = new Map<string, SettingsRow>();

const NETWORK_MODE_PRESENTATION: readonly SettingsPresentationRow[] = SETTINGS_SPEC.filter(
  (spec) => spec.kind === 'enum' && spec.path.endsWith('.networkMode'),
).map((spec) => ({
  key: spec.key,
  card: 'backends',
  group: `backend:${spec.path.split('.')[0]}`,
  level: 'advanced',
  control: 'menu',
}));

const UI_PRESENTATION: readonly SettingsPresentationRow[] = [
  { key: 'searchMode', card: 'search', group: null, level: 'common', control: 'menu' },
  { key: 'fetchMode', card: 'fetch', group: null, level: 'common', control: 'menu' },
  { key: 'qualityMaxEngines', card: 'search', group: 'quality', level: 'advanced', control: 'number' },
  { key: 'qualityExcludedProviders', card: 'search', group: 'quality', level: 'advanced', control: 'text' },
  { key: 'fastPrimaryProvider', card: 'search', group: 'quality', level: 'advanced', control: 'text' },
  { key: 'fastMaxFallbacks', card: 'search', group: 'quality', level: 'advanced', control: 'number' },
  { key: 'cleanExtractProviders', card: 'fetch', group: 'enrich', level: 'advanced', control: 'text' },
  { key: 'intentRouting', card: 'search', group: null, level: 'common', control: 'switch' },
  { key: 'xSessionEnabled', card: 'backends', group: 'backend:x', level: 'common', control: 'switch' },
  { key: 'fxEmbedEnabled', card: 'backends', group: 'backend:x', level: 'common', control: 'switch' },
  { key: 'xProxyUrl', card: 'backends', group: 'backend:x', level: 'advanced', control: 'text' },
  { key: 'languageRouting', card: 'fetch', group: null, level: 'common', control: 'switch' },
  { key: 'fetchViaHostProxy', card: 'fetch', group: 'transport', level: 'advanced', control: 'switch' },
  { key: 'sentryEnabled', card: 'fetch', group: 'transport', level: 'advanced', control: 'switch' },
  { key: 'officialDocsEnabled', card: 'search', group: null, level: 'common', control: 'switch' },
  { key: 'newsFreshnessEnabled', card: 'search', group: null, level: 'common', control: 'switch' },
  { key: 'chineseSearchOrder', card: 'routing', group: 'orders', level: 'advanced', control: 'text' },
  { key: 'defaultSearchOrder', card: 'routing', group: 'orders', level: 'advanced', control: 'text' },
  { key: 'fetchOrder', card: 'routing', group: 'orders', level: 'advanced', control: 'text' },
  { key: 'cleanFetchOrder', card: 'routing', group: 'orders', level: 'advanced', control: 'text' },
  { key: 'anysearchEnabled', card: 'backends', group: 'backend:anysearch', level: 'common', control: 'switch' },
  { key: 'anysearchApiKeyEnv', card: 'backends', group: 'backend:anysearch', level: 'advanced', control: 'text' },
  { key: 'anysearchBaseURL', card: 'backends', group: 'backend:anysearch', level: 'advanced', control: 'text' },
  { key: 'anysearchSearchEnabled', card: 'backends', group: 'backend:anysearch', level: 'common', control: 'switch', fold: 'search' },
  { key: 'anysearchFetchEnabled', card: 'backends', group: 'backend:anysearch', level: 'common', control: 'switch', fold: 'fetch' },
  { key: 'anysearchTag', card: 'backends', group: 'backend:anysearch', level: 'advanced', control: 'text' },
  { key: 'anysearchZone', card: 'backends', group: 'backend:anysearch', level: 'common', control: 'menu' },
  { key: 'anysearchCleanContent', card: 'backends', group: 'backend:anysearch', level: 'common', control: 'switch', fold: 'fetch' },
  { key: 'keenableEnabled', card: 'backends', group: 'backend:keenable', level: 'common', control: 'switch' },
  { key: 'keenableApiKeyEnv', card: 'backends', group: 'backend:keenable', level: 'advanced', control: 'text' },
  { key: 'keenableBaseURL', card: 'backends', group: 'backend:keenable', level: 'advanced', control: 'text' },
  { key: 'keenableSearchEnabled', card: 'backends', group: 'backend:keenable', level: 'common', control: 'switch', fold: 'search' },
  { key: 'keenableFetchEnabled', card: 'backends', group: 'backend:keenable', level: 'common', control: 'switch', fold: 'fetch' },
  { key: 'exaEnabled', card: 'backends', group: 'backend:exa', level: 'common', control: 'switch' },
  { key: 'exaApiKeyEnv', card: 'backends', group: 'backend:exa', level: 'advanced', control: 'text' },
  { key: 'exaBaseURL', card: 'backends', group: 'backend:exa', level: 'advanced', control: 'text' },
  { key: 'exaSearchEnabled', card: 'backends', group: 'backend:exa', level: 'common', control: 'switch', fold: 'search' },
  { key: 'exaFetchEnabled', card: 'backends', group: 'backend:exa', level: 'common', control: 'switch', fold: 'fetch' },
  { key: 'tavilyEnabled', card: 'backends', group: 'backend:tavily', level: 'common', control: 'switch' },
  { key: 'tavilyApiKeyEnv', card: 'backends', group: 'backend:tavily', level: 'advanced', control: 'text' },
  { key: 'tavilyBaseURL', card: 'backends', group: 'backend:tavily', level: 'advanced', control: 'text' },
  { key: 'tavilySearchEnabled', card: 'backends', group: 'backend:tavily', level: 'common', control: 'switch', fold: 'search' },
  { key: 'tavilyFetchEnabled', card: 'backends', group: 'backend:tavily', level: 'common', control: 'switch', fold: 'fetch' },
  { key: 'tavilyIncludeAnswer', card: 'backends', group: 'backend:tavily', level: 'common', control: 'switch', fold: 'search' },
  { key: 'firecrawlEnabled', card: 'backends', group: 'backend:firecrawl', level: 'common', control: 'switch' },
  { key: 'firecrawlApiKeyEnv', card: 'backends', group: 'backend:firecrawl', level: 'advanced', control: 'text' },
  { key: 'firecrawlBaseURL', card: 'backends', group: 'backend:firecrawl', level: 'advanced', control: 'text' },
  { key: 'firecrawlSearchEnabled', card: 'backends', group: 'backend:firecrawl', level: 'common', control: 'switch', fold: 'search' },
  { key: 'firecrawlFetchEnabled', card: 'backends', group: 'backend:firecrawl', level: 'common', control: 'switch', fold: 'fetch' },
  { key: 'tinyfishEnabled', card: 'backends', group: 'backend:tinyfish', level: 'common', control: 'switch' },
  { key: 'tinyfishApiKeyEnv', card: 'backends', group: 'backend:tinyfish', level: 'advanced', control: 'text' },
  { key: 'tinyfishBaseURL', card: 'backends', group: 'backend:tinyfish', level: 'advanced', control: 'text' },
  { key: 'tinyfishFetchBaseURL', card: 'backends', group: 'backend:tinyfish', level: 'advanced', control: 'text' },
  { key: 'tinyfishSearchEnabled', card: 'backends', group: 'backend:tinyfish', level: 'common', control: 'switch', fold: 'search' },
  { key: 'tinyfishFetchEnabled', card: 'backends', group: 'backend:tinyfish', level: 'common', control: 'switch', fold: 'fetch' },
  { key: 'crawl4aiEnabled', card: 'backends', group: 'backend:crawl4ai', level: 'common', control: 'switch' },
  { key: 'crawl4aiApiKeyEnv', card: 'backends', group: 'backend:crawl4ai', level: 'advanced', control: 'text' },
  { key: 'crawl4aiBaseURL', card: 'backends', group: 'backend:crawl4ai', level: 'advanced', control: 'text' },
  { key: 'crawl4aiSearchEnabled', card: 'backends', group: 'backend:crawl4ai', level: 'common', control: 'switch', fold: 'search' },
  { key: 'crawl4aiFetchEnabled', card: 'backends', group: 'backend:crawl4ai', level: 'common', control: 'switch', fold: 'fetch' },
  { key: 'zhihuEnabled', card: 'backends', group: 'backend:zhihu', level: 'common', control: 'switch' },
  { key: 'zhihuApiKeyEnv', card: 'backends', group: 'backend:zhihu', level: 'advanced', control: 'text' },
  { key: 'zhihuBaseURL', card: 'backends', group: 'backend:zhihu', level: 'advanced', control: 'text' },
  { key: 'zhihuSearchEnabled', card: 'backends', group: 'backend:zhihu', level: 'common', control: 'switch', fold: 'search' },
  { key: 'zhihuSearchMode', card: 'backends', group: 'backend:zhihu', level: 'common', control: 'menu' },
  { key: 'zhihuIncludeMetadata', card: 'backends', group: 'backend:zhihu', level: 'common', control: 'switch', fold: 'search' },
  { key: 'httpEnabled', card: 'backends', group: 'backend:http', level: 'common', control: 'switch' },
  { key: 'enrichEnabled', card: 'fetch', group: null, level: 'common', control: 'switch' },
  { key: 'enrichTopN', card: 'fetch', group: 'enrich', level: 'advanced', control: 'number' },
  { key: 'enrichSummaryMinChars', card: 'fetch', group: 'enrich', level: 'advanced', control: 'number' },
  { key: 'enrichSummaryMaxChars', card: 'fetch', group: 'enrich', level: 'advanced', control: 'number' },
  { key: 'requestTimeoutMs', card: 'routing', group: 'limits', level: 'advanced', control: 'number' },
  { key: 'maxFetchChars', card: 'routing', group: 'limits', level: 'advanced', control: 'number' },
  { key: 'maxSnippetChars', card: 'routing', group: 'limits', level: 'advanced', control: 'number' },
  { key: 'minDirectHtmlChars', card: 'routing', group: 'limits', level: 'advanced', control: 'number' },
  { key: 'searchCacheTtlMs', card: 'routing', group: 'limits', level: 'advanced', control: 'number' },
  { key: 'searchCacheMaxEntries', card: 'routing', group: 'limits', level: 'advanced', control: 'number' },
  { key: 'fetchCacheTtlMs', card: 'routing', group: 'limits', level: 'advanced', control: 'number' },
  { key: 'fetchCacheMaxEntries', card: 'routing', group: 'limits', level: 'advanced', control: 'number' },
  { key: 'fallbackFailureClasses', card: 'routing', group: 'fallback', level: 'advanced', control: 'checkgroup' },
  { key: 'breakerFailureThreshold', card: 'routing', group: 'fallback', level: 'advanced', control: 'number' },
  { key: 'breakerCooldownMs', card: 'routing', group: 'fallback', level: 'advanced', control: 'number' },
  ...NETWORK_MODE_PRESENTATION,
];

export const SETTINGS_UI: SettingsRow[] = UI_PRESENTATION.map((row) => {
  const spec = specByKey.get(row.key);
  if (spec === undefined) throw new Error(`unknown settings key in UI projection: ${row.key}`);
  const values = 'values' in spec ? spec.values : undefined;
  return {
    key: row.key,
    card: row.card,
    group: row.group,
    level: row.level,
    kind: spec.kind,
    control: row.control,
    ...(row.fold === undefined ? {} : { fold: row.fold }),
    ...(values === undefined ? {} : { options: values }),
    ...(spec.kind === 'number' && spec.min !== undefined ? { min: spec.min } : {}),
    ...(spec.kind === 'number' && spec.max !== undefined ? { max: spec.max } : {}),
  };
});
for (const row of SETTINGS_UI) settingsRowByKey.set(row.key, row);

export const CAPABILITY_CREDENTIALS: CapabilityCredential[] = [
  { key: 'officialDocsEnabled', referenceField: 'tavilyApiKeyEnv', keyless: true },
  { key: 'newsFreshnessEnabled', referenceField: 'tavilyApiKeyEnv', keyless: true },
];

export const BACKENDS: BackendRow[] = [
  {
    id: 'zhihu',
    providers: ['zhihu', 'zhihu-site'],
    labelKey: 'backendZhihu',
    descKey: 'backendZhihuDesc',
    toggleKey: 'zhihuEnabled',
    refKey: 'zhihuApiKeyEnv',
    needsKey: true,
    keyKind: 'required',
    quota: true,
    canVerify: true,
    special: 'searchMode',
  },
  {
    id: 'anysearch',
    providers: ['anysearch'],
    labelKey: 'backendAnysearch',
    descKey: 'backendAnysearchDesc',
    toggleKey: 'anysearchEnabled',
    refKey: 'anysearchApiKeyEnv',
    needsKey: true,
    keyKind: 'optional',
    quota: false,
    canVerify: true,
    special: 'zone',
    freeAccess: 'ip',
  },
  {
    id: 'keenable',
    providers: ['keenable'],
    labelKey: 'backendKeenable',
    descKey: 'backendKeenableDesc',
    toggleKey: 'keenableEnabled',
    refKey: 'keenableApiKeyEnv',
    needsKey: true,
    keyKind: 'optional',
    quota: true,
    canVerify: true,
    special: null,
    freeAccess: 'ip',
  },
  {
    id: 'exa',
    providers: ['exa'],
    labelKey: 'backendExa',
    descKey: 'backendExaDesc',
    toggleKey: 'exaEnabled',
    refKey: 'exaApiKeyEnv',
    needsKey: true,
    keyKind: 'required',
    quota: false,
    canVerify: true,
    special: null,
  },
  {
    id: 'tavily',
    providers: ['tavily'],
    labelKey: 'backendTavily',
    descKey: 'backendTavilyDesc',
    toggleKey: 'tavilyEnabled',
    refKey: 'tavilyApiKeyEnv',
    needsKey: true,
    keyKind: 'optional',
    quota: true,
    quotaNeedsKey: true,
    canVerify: true,
    special: null,
    freeAccess: 'ip',
  },
  {
    id: 'firecrawl',
    providers: ['firecrawl'],
    labelKey: 'backendFirecrawl',
    descKey: 'backendFirecrawlDesc',
    toggleKey: 'firecrawlEnabled',
    refKey: 'firecrawlApiKeyEnv',
    needsKey: true,
    keyKind: 'optional',
    quota: true,
    quotaNeedsKey: true,
    canVerify: true,
    special: null,
    freeAccess: 'ip',
  },
  {
    id: 'tinyfish',
    providers: ['tinyfish'],
    labelKey: 'backendTinyfish',
    descKey: 'backendTinyfishDesc',
    toggleKey: 'tinyfishEnabled',
    refKey: 'tinyfishApiKeyEnv',
    needsKey: true,
    keyKind: 'required',
    quota: true,
    quotaNeedsKey: true,
    canVerify: true,
    special: null,
  },
  {
    id: 'crawl4ai',
    providers: ['crawl4ai'],
    labelKey: 'backendCrawl4ai',
    descKey: 'backendCrawl4aiDesc',
    toggleKey: 'crawl4aiEnabled',
    refKey: 'crawl4aiApiKeyEnv',
    needsKey: true,
    keyKind: 'required',
    quota: false,
    canVerify: true,
    special: null,
  },
  {
    id: 'http',
    providers: ['http'],
    labelKey: 'backendHttp',
    descKey: 'backendHttpDesc',
    toggleKey: 'httpEnabled',
    refKey: null,
    needsKey: false,
    keyKind: 'none',
    quota: false,
    canVerify: true,
    capability: 'fetch',
    special: null,
  },
  {
    id: 'x',
    providers: ['x'],
    labelKey: 'backendX',
    descKey: 'backendXDesc',
    toggleKey: 'xSessionEnabled',
    refKey: null,
    needsKey: false,
    keyKind: 'none',
    quota: false,
    canVerify: true,
    special: null,
    capability: 'fetch',
  },
];

export const PROVIDER_IDS = BACKENDS.flatMap((backend) => backend.providers);

export const CARDS: CardRow[] = [
  { id: 'backends', titleKey: 'cardBackends' },
  { id: 'search', titleKey: 'cardSearch' },
  { id: 'fetch', titleKey: 'cardFetch' },
  { id: 'routing', titleKey: 'cardRouting' },
];

export const rowOf = (key: string): SettingsRow => {
  const row = settingsRowByKey.get(key);
  if (row === undefined) throw new Error(`unknown settings row: ${key}`);
  return row;
};
