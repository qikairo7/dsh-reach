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

const LEVEL_ADVANCED = 'advanced';
const LEVEL_COMMON = 'common';
const CONTROL_SWITCH = 'switch';
const CARD_BACKENDS = 'backends';

const specByKey = new Map(SETTINGS_SPEC.map((spec) => [spec.key, spec]));
const settingsRowByKey = new Map<string, SettingsRow>();

const NETWORK_MODE_PRESENTATION: readonly SettingsPresentationRow[] = SETTINGS_SPEC.filter(
  (spec) => spec.kind === 'enum' && spec.path.endsWith('.networkMode'),
).map((spec) => ({
  key: spec.key,
  card: CARD_BACKENDS,
  group: `backend:${spec.path.split('.')[0]}`,
  level: LEVEL_ADVANCED,
  control: 'menu',
}));

const UI_PRESENTATION: readonly SettingsPresentationRow[] = [
  { key: 'searchMode', card: 'search', group: null, level: LEVEL_COMMON, control: 'menu' },
  { key: 'fetchMode', card: 'fetch', group: null, level: LEVEL_COMMON, control: 'menu' },
  { key: 'qualityMaxEngines', card: 'search', group: 'quality', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'qualityExcludedProviders', card: 'search', group: 'quality', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'fastPrimaryProvider', card: 'search', group: 'quality', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'fastMaxFallbacks', card: 'search', group: 'quality', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'cleanExtractProviders', card: 'fetch', group: 'enrich', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'intentRouting', card: 'search', group: null, level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'xSessionEnabled', card: CARD_BACKENDS, group: 'backend:x', level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'fxEmbedEnabled', card: CARD_BACKENDS, group: 'backend:x', level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'xProxyUrl', card: CARD_BACKENDS, group: 'backend:x', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'languageRouting', card: 'fetch', group: null, level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'fetchViaHostProxy', card: 'fetch', group: 'transport', level: LEVEL_ADVANCED, control: CONTROL_SWITCH },
  { key: 'sentryEnabled', card: 'fetch', group: 'transport', level: LEVEL_ADVANCED, control: CONTROL_SWITCH },
  { key: 'officialDocsEnabled', card: 'search', group: null, level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'newsFreshnessEnabled', card: 'search', group: null, level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'chineseSearchOrder', card: 'routing', group: 'orders', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'defaultSearchOrder', card: 'routing', group: 'orders', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'fetchOrder', card: 'routing', group: 'orders', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'cleanFetchOrder', card: 'routing', group: 'orders', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'anysearchEnabled', card: CARD_BACKENDS, group: 'backend:anysearch', level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'anysearchApiKeyEnv', card: CARD_BACKENDS, group: 'backend:anysearch', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'anysearchBaseURL', card: CARD_BACKENDS, group: 'backend:anysearch', level: LEVEL_ADVANCED, control: 'text' },
  {
    key: 'anysearchSearchEnabled',
    card: CARD_BACKENDS,
    group: 'backend:anysearch',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'search',
  },
  {
    key: 'anysearchFetchEnabled',
    card: CARD_BACKENDS,
    group: 'backend:anysearch',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'fetch',
  },
  { key: 'anysearchTag', card: CARD_BACKENDS, group: 'backend:anysearch', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'anysearchZone', card: CARD_BACKENDS, group: 'backend:anysearch', level: LEVEL_COMMON, control: 'menu' },
  {
    key: 'anysearchCleanContent',
    card: CARD_BACKENDS,
    group: 'backend:anysearch',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'fetch',
  },
  { key: 'keenableEnabled', card: CARD_BACKENDS, group: 'backend:keenable', level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'keenableApiKeyEnv', card: CARD_BACKENDS, group: 'backend:keenable', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'keenableBaseURL', card: CARD_BACKENDS, group: 'backend:keenable', level: LEVEL_ADVANCED, control: 'text' },
  {
    key: 'keenableSearchEnabled',
    card: CARD_BACKENDS,
    group: 'backend:keenable',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'search',
  },
  {
    key: 'keenableFetchEnabled',
    card: CARD_BACKENDS,
    group: 'backend:keenable',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'fetch',
  },
  { key: 'exaEnabled', card: CARD_BACKENDS, group: 'backend:exa', level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'exaApiKeyEnv', card: CARD_BACKENDS, group: 'backend:exa', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'exaBaseURL', card: CARD_BACKENDS, group: 'backend:exa', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'exaSearchEnabled', card: CARD_BACKENDS, group: 'backend:exa', level: LEVEL_COMMON, control: CONTROL_SWITCH, fold: 'search' },
  { key: 'exaFetchEnabled', card: CARD_BACKENDS, group: 'backend:exa', level: LEVEL_COMMON, control: CONTROL_SWITCH, fold: 'fetch' },
  { key: 'tavilyEnabled', card: CARD_BACKENDS, group: 'backend:tavily', level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'tavilyApiKeyEnv', card: CARD_BACKENDS, group: 'backend:tavily', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'tavilyBaseURL', card: CARD_BACKENDS, group: 'backend:tavily', level: LEVEL_ADVANCED, control: 'text' },
  {
    key: 'tavilySearchEnabled',
    card: CARD_BACKENDS,
    group: 'backend:tavily',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'search',
  },
  { key: 'tavilyFetchEnabled', card: CARD_BACKENDS, group: 'backend:tavily', level: LEVEL_COMMON, control: CONTROL_SWITCH, fold: 'fetch' },
  {
    key: 'tavilyIncludeAnswer',
    card: CARD_BACKENDS,
    group: 'backend:tavily',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'search',
  },
  { key: 'firecrawlEnabled', card: CARD_BACKENDS, group: 'backend:firecrawl', level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'firecrawlApiKeyEnv', card: CARD_BACKENDS, group: 'backend:firecrawl', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'firecrawlBaseURL', card: CARD_BACKENDS, group: 'backend:firecrawl', level: LEVEL_ADVANCED, control: 'text' },
  {
    key: 'firecrawlSearchEnabled',
    card: CARD_BACKENDS,
    group: 'backend:firecrawl',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'search',
  },
  {
    key: 'firecrawlFetchEnabled',
    card: CARD_BACKENDS,
    group: 'backend:firecrawl',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'fetch',
  },
  { key: 'tinyfishEnabled', card: CARD_BACKENDS, group: 'backend:tinyfish', level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'tinyfishApiKeyEnv', card: CARD_BACKENDS, group: 'backend:tinyfish', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'tinyfishBaseURL', card: CARD_BACKENDS, group: 'backend:tinyfish', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'tinyfishFetchBaseURL', card: CARD_BACKENDS, group: 'backend:tinyfish', level: LEVEL_ADVANCED, control: 'text' },
  {
    key: 'tinyfishSearchEnabled',
    card: CARD_BACKENDS,
    group: 'backend:tinyfish',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'search',
  },
  {
    key: 'tinyfishFetchEnabled',
    card: CARD_BACKENDS,
    group: 'backend:tinyfish',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'fetch',
  },
  { key: 'crawl4aiEnabled', card: 'backends', group: 'backend:crawl4ai', level: 'common', control: 'switch' },
  { key: 'crawl4aiApiKeyEnv', card: 'backends', group: 'backend:crawl4ai', level: 'advanced', control: 'text' },
  { key: 'crawl4aiBaseURL', card: 'backends', group: 'backend:crawl4ai', level: 'advanced', control: 'text' },
  { key: 'crawl4aiSearchEnabled', card: 'backends', group: 'backend:crawl4ai', level: 'common', control: 'switch', fold: 'search' },
  { key: 'crawl4aiFetchEnabled', card: 'backends', group: 'backend:crawl4ai', level: 'common', control: 'switch', fold: 'fetch' },
  { key: 'zhihuEnabled', card: CARD_BACKENDS, group: 'backend:zhihu', level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'zhihuApiKeyEnv', card: CARD_BACKENDS, group: 'backend:zhihu', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'zhihuBaseURL', card: CARD_BACKENDS, group: 'backend:zhihu', level: LEVEL_ADVANCED, control: 'text' },
  { key: 'zhihuSearchEnabled', card: CARD_BACKENDS, group: 'backend:zhihu', level: LEVEL_COMMON, control: CONTROL_SWITCH, fold: 'search' },
  { key: 'zhihuSearchMode', card: CARD_BACKENDS, group: 'backend:zhihu', level: LEVEL_COMMON, control: 'menu' },
  {
    key: 'zhihuIncludeMetadata',
    card: CARD_BACKENDS,
    group: 'backend:zhihu',
    level: LEVEL_COMMON,
    control: CONTROL_SWITCH,
    fold: 'search',
  },
  { key: 'httpEnabled', card: CARD_BACKENDS, group: 'backend:http', level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'enrichEnabled', card: 'fetch', group: null, level: LEVEL_COMMON, control: CONTROL_SWITCH },
  { key: 'enrichTopN', card: 'fetch', group: 'enrich', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'enrichSummaryMinChars', card: 'fetch', group: 'enrich', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'enrichSummaryMaxChars', card: 'fetch', group: 'enrich', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'requestTimeoutMs', card: 'routing', group: 'limits', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'maxFetchChars', card: 'routing', group: 'limits', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'maxSnippetChars', card: 'routing', group: 'limits', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'minDirectHtmlChars', card: 'routing', group: 'limits', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'searchCacheTtlMs', card: 'routing', group: 'limits', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'searchCacheMaxEntries', card: 'routing', group: 'limits', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'fetchCacheTtlMs', card: 'routing', group: 'limits', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'fetchCacheMaxEntries', card: 'routing', group: 'limits', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'fallbackFailureClasses', card: 'routing', group: 'fallback', level: LEVEL_ADVANCED, control: 'checkgroup' },
  { key: 'breakerFailureThreshold', card: 'routing', group: 'fallback', level: LEVEL_ADVANCED, control: 'number' },
  { key: 'breakerCooldownMs', card: 'routing', group: 'fallback', level: LEVEL_ADVANCED, control: 'number' },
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
