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

type RuleTuple = readonly [key: string, card: string, group: string | null, advanced: 0 | 1, control: string, fold?: string];

const specByKey = new Map(SETTINGS_SPEC.map((spec) => [spec.key, spec]));
const settingsRowByKey = new Map<string, SettingsRow>();

const GENERAL_RULES: readonly RuleTuple[] = [
  ['searchMode', 'search', null, 0, 'menu'],
  ['fetchMode', 'fetch', null, 0, 'menu'],
  ['qualityMaxEngines', 'search', 'quality', 1, 'number'],
  ['qualityExcludedProviders', 'search', 'quality', 1, 'text'],
  ['fastPrimaryProvider', 'search', 'quality', 1, 'text'],
  ['fastMaxFallbacks', 'search', 'quality', 1, 'number'],
  ['cleanExtractProviders', 'fetch', 'enrich', 1, 'text'],
  ['intentRouting', 'search', null, 0, 'switch'],
  ['xSessionEnabled', 'backends', 'backend:x', 0, 'switch'],
  ['fxEmbedEnabled', 'backends', 'backend:x', 0, 'switch'],
  ['xProxyUrl', 'backends', 'backend:x', 1, 'text'],
  ['languageRouting', 'fetch', null, 0, 'switch'],
  ['fetchViaHostProxy', 'fetch', 'transport', 1, 'switch'],
  ['sentryEnabled', 'fetch', 'transport', 1, 'switch'],
  ['officialDocsEnabled', 'search', null, 0, 'switch'],
  ['newsFreshnessEnabled', 'search', null, 0, 'switch'],
  ['chineseSearchOrder', 'routing', 'orders', 1, 'text'],
  ['defaultSearchOrder', 'routing', 'orders', 1, 'text'],
  ['fetchOrder', 'routing', 'orders', 1, 'text'],
  ['cleanFetchOrder', 'routing', 'orders', 1, 'text'],
  ['enrichEnabled', 'fetch', null, 0, 'switch'],
  ['enrichTopN', 'fetch', 'enrich', 1, 'number'],
  ['enrichSummaryMinChars', 'fetch', 'enrich', 1, 'number'],
  ['enrichSummaryMaxChars', 'fetch', 'enrich', 1, 'number'],
  ['requestTimeoutMs', 'routing', 'limits', 1, 'number'],
  ['maxFetchChars', 'routing', 'limits', 1, 'number'],
  ['maxSnippetChars', 'routing', 'limits', 1, 'number'],
  ['minDirectHtmlChars', 'routing', 'limits', 1, 'number'],
  ['searchCacheTtlMs', 'routing', 'limits', 1, 'number'],
  ['searchCacheMaxEntries', 'routing', 'limits', 1, 'number'],
  ['fetchCacheTtlMs', 'routing', 'limits', 1, 'number'],
  ['fetchCacheMaxEntries', 'routing', 'limits', 1, 'number'],
  ['fallbackFailureClasses', 'routing', 'fallback', 1, 'checkgroup'],
  ['breakerFailureThreshold', 'routing', 'fallback', 1, 'number'],
  ['breakerCooldownMs', 'routing', 'fallback', 1, 'number'],
];
const SERVICE_SUFFIX_RULES: readonly [suffix: string, control: string, advanced: 0 | 1, fold?: string][] = [
  ['Enabled', 'switch', 0],
  ['ApiKeyEnv', 'text', 1],
  ['BaseURL', 'text', 1],
  ['FetchBaseURL', 'text', 1],
  ['SearchEnabled', 'switch', 0, 'search'],
  ['FetchEnabled', 'switch', 0, 'fetch'],
  ['IncludeAnswer', 'switch', 0, 'search'],
  ['Tag', 'text', 1],
  ['Zone', 'menu', 0],
  ['CleanContent', 'switch', 0, 'fetch'],
  ['SearchMode', 'menu', 0],
  ['IncludeMetadata', 'switch', 0, 'search'],
];
const SERVICE_PREFIXES = ['anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu', 'http'];
const keysOfGeneral = new Set(GENERAL_RULES.map(([key]) => key));
const PRESENTATION_ROWS: RuleTuple[] = [
  ...GENERAL_RULES,
  ...SERVICE_PREFIXES.flatMap((service) =>
    SERVICE_SUFFIX_RULES.map(([suffix, control, advanced, fold]): RuleTuple | null => {
      const key = `${service}${suffix}`;
      const spec = specByKey.get(key);
      if (spec === undefined || keysOfGeneral.has(key)) return null;
      return [key, 'backends', `backend:${service}`, advanced, control, fold];
    }).filter((row): row is RuleTuple => row !== null),
  ),
  ...SETTINGS_SPEC.filter((spec) => spec.path.endsWith('.networkMode')).map((spec): RuleTuple => [
    spec.key,
    'backends',
    `backend:${spec.path.split('.')[0]}`,
    1,
    'menu',
  ]),
];

const UI_PRESENTATION = PRESENTATION_ROWS.map(([key, card, group, advanced, control, fold]) => ({
  key,
  card,
  group,
  level: advanced === 1 ? 'advanced' : 'common',
  control,
  ...(fold === undefined ? {} : { fold }),
}));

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
