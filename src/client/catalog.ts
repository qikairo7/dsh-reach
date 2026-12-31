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
  logo: string;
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
  { key: 'xSessionEnabled', card: 'search', group: null, level: 'common', control: 'switch' },
  { key: 'fxEmbedEnabled', card: 'fetch', group: null, level: 'common', control: 'switch' },
  { key: 'languageRouting', card: 'fetch', group: null, level: 'common', control: 'switch' },
  { key: 'fetchViaHostProxy', card: 'fetch', group: 'transport', level: 'advanced', control: 'switch' },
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

const LOGOS = {
  anysearch:
    '<svg viewBox="0 0 48 48"><image width="48" height="48" href="data:image/png;base64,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"/></svg>',
  keenable:
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25"><circle cx="5.6" cy="8" r="4.1"/><circle cx="10.4" cy="8" r="4.1"/><path d="M1.5 8h13"/></svg>',
  exa: '<svg viewBox="0 0 214 204" fill="none" style="color:light-dark(#1840ED,#FFFFFF)"><path fill="currentColor" fill-rule="evenodd" d="M124.1 4.6L124.2 4.5L207.3 136.4L207.2 136.4L214 147.1L214 147.1L205.5 171.3L192.6 175.8V175.9L113.8 203.4L113.8 203.4L112.1 204H101.9L100.3 203.4V203.4L21.4 175.9V175.9L8.5 171.3L0 147.1L6.8 136.4L6.8 136.4L84.2 13.6H84.2L89.9 4.5L89.9 4.6L92.8 0H121.2L124.1 4.6ZM108.4 134.4C107.6 134.4 106.5 134.4 105.4 134.5L40.9 157V162.1L105.2 184.6H108.8L173.2 162.1V157L108.4 134.4ZM116.7 37.5V116.7L180.3 139L183.4 135.1L121.1 36.3L116.7 37.5ZM30.6 135L33.8 139L97.3 116.8V37.5L92.9 36.3L30.6 135Z"/></svg>',

  tavily:
    '<svg viewBox="0 0 55 55" fill="none"><path fill="currentColor" fill-rule="evenodd" d="M38.8 0C44.5 0 47.3 9.2e-05 49.5 1.1C51.4 2.1 52.9 3.6 53.9 5.5C55 7.7 55 10.5 55 16.2V38.8C55 44.5 55 47.3 53.9 49.5C52.9 51.4 51.4 52.9 49.5 53.9C47.3 55 44.5 55 38.8 55H16.2C10.5 55 7.7 55 5.5 53.9C3.6 52.9 2.1 51.4 1.1 49.5C0 47.3 0 44.5 0 38.8V16.2C0 10.5 0 7.7 1.1 5.5C2.1 3.6 3.6 2.1 5.5 1.1C7.7 8.9e-05 10.5 0 16.2 0H38.8ZM23.4 30.4C23.1 30.4 22.8 30.5 22.5 30.6C22.2 30.7 22 30.9 21.8 31.1L17.5 35.4L16.3 34.3C15.5 33.4 14 33.8 13.7 35L12.1 42.3C12 42.6 12.1 42.8 12.1 43.1C12.2 43.3 12.3 43.5 12.5 43.7L12.5 43.7C12.7 43.9 12.9 44 13.2 44.1C13.4 44.2 13.7 44.2 13.9 44.1L21.2 42.5C22.4 42.2 22.8 40.8 21.9 39.9L20.8 38.8L25.1 34.4C25.5 34 25.8 33.4 25.8 32.8C25.8 32.2 25.5 31.6 25.1 31.2L25 31.1L25 31.1L25 31.1C24.8 30.9 24.5 30.7 24.3 30.6C24 30.5 23.7 30.4 23.4 30.4ZM39 27.7C38 27 36.7 27.8 36.7 29V30.6H27.4C27.7 31.2 27.9 31.9 27.9 32.6C27.9 33.6 27.5 34.6 26.9 35.3L36.7 35.3L36.7 36.9C36.7 38.1 38 38.9 39 38.2L45.3 34.2C45.8 33.9 46 33.4 46 32.9C46 32.5 45.8 32 45.3 31.7L39 27.7ZM23.6 10.2C23.4 10.2 23.1 10.3 22.9 10.4C22.7 10.5 22.5 10.7 22.3 10.9L18.3 17.3H18.3C17.7 18.3 18.4 19.6 19.6 19.6H21.3V29C21.9 28.5 22.7 28.3 23.6 28.3C24.5 28.3 25.3 28.5 26 29V19.6H27.6C28.8 19.6 29.5 18.3 28.9 17.3L24.9 10.9C24.6 10.5 24.1 10.2 23.6 10.2Z"/></svg>',
  firecrawl:
    '<svg viewBox="0 0 200 284" fill="none"><path fill="#FA5D19" d="M166.9 90.8C155.8 94.1 147.5 101.5 141.4 109.5C140.1 111.3 137.3 110 137.9 107.8C149.5 59.8 134.1 19.9 86 0.2C83.6 -0.8 81 1.4 81.7 4C103.6 91.8 11.5 84.4 23.2 184C23.4 185.7 21.4 186.9 20 185.9C15.7 182.8 10.8 176.2 7.5 171.6C6.5 170.3 4.4 170.7 3.9 172.3C1.3 181.9 0 191 0 200C0 235 18 265.8 45.2 283.6C46.8 284.6 48.8 283.2 48.2 281.4C46.8 276.7 46.1 271.7 46 266.6C46 263.5 46.2 260.2 46.7 257.2C47.8 249.7 50.4 242.5 54.8 236C69.9 213.3 100.2 191.5 95.4 161.7C95 159.9 97.3 158.6 98.7 159.9C120 179.4 124.2 205.6 120.7 229.1C120.4 231.1 123 232.2 124.2 230.6C127.5 226.5 131.5 222.9 135.8 220.2C136.9 219.6 138.3 220.1 138.7 221.3C141.2 228.3 144.7 234.9 148.1 241.5C152.2 249.4 154.3 258.4 154 268C153.8 272.6 153 277.1 151.7 281.4C151.2 283.2 153.2 284.7 154.8 283.7C182 265.8 200 235 200 200C200 187.8 197.9 175.9 193.8 164.7C185.4 141.2 164 123.6 169.4 93.1C169.6 91.6 168.3 90.4 166.9 90.8Z"/></svg>',
  tinyfish:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12c3-4 7-5 10-2 2 2 4 2 8-1-1 4-3 6-6 7-4 1-9 0-12-4z"/><circle cx="8" cy="11" r="1" fill="currentColor" stroke="none"/></svg>',
  zhihu:
    '<svg viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M5.721 0C2.251 0 0 2.25 0 5.719V18.28C0 21.751 2.252 24 5.721 24h12.56C21.751 24 24 21.75 24 18.281V5.72C24 2.249 21.75 0 18.281 0zm1.964 4.078c-.271.73-.5 1.434-.68 2.11h4.587c.545-.006.445 1.168.445 1.171H9.384a58.104 58.104 0 01-.112 3.797h2.712c.388.023.393 1.251.393 1.266H9.183a9.223 9.223 0 01-.408 2.102l.757-.604c.452.456 1.512 1.712 1.906 2.177.473.681.063 2.081.063 2.081l-2.794-3.382c-.653 2.518-1.845 3.607-1.845 3.607-.523.468-1.58.82-2.64.516 2.218-1.73 3.44-3.917 3.667-6.497H4.491c0-.015.197-1.243.806-1.266h2.71c.024-.32.086-3.254.086-3.797H6.598c-.136.406-.158.447-.268.753-.594 1.095-1.603 1.122-1.907 1.155.906-1.821 1.416-3.6 1.591-4.064.425-1.124 1.671-1.125 1.671-1.125zM13.078 6h6.377v11.33h-2.573l-2.184 1.373-.401-1.373h-1.219zm1.313 1.219v8.86h.623l.263.937 1.455-.938h1.456v-8.86z"/></svg>',

  crawl4ai:
    '<svg viewBox="0 0 300 300" fill="none"><path d="m255.7 50.2c1.3.1 2-.1 3 .7 1 .8 1.1 1.7 1 2.9-.2 1.4-1.3 2.3-2.2 3.3-.3.3-.5.7-.8 1-.6.7-1.2 1.4-1.8 2.1-1 1.1-1.9 2.3-2.9 3.4-2 2.5-4 4.8-6.1 7.2-1.9 2.3-3.9 4.6-5.8 7-1.3 1.6-2.6 3.1-4 4.7-1.2 1.4-2.4 2.9-3.7 4.3-.4.5-.8 1-1.2 1.5-1.2 1.4-2.5 2.9-3.7 4.4-1.6 2-3.3 4-5 5.9-1.6 1.9-3.2 3.8-4.7 5.7-.8 1-1.6 1.9-2.3 2.8-1 1.1-1.9 2.2-2.8 3.3-1.4 1.8-2.8 3.4-4.2 5.1-2 2.2-3.8 4.5-5.7 6.7-1.4 1.7-2.8 3.4-4.3 5.1-1.6 1.9-3.2 3.8-4.8 5.8-.8 1-1.8 2.1-2.7 3.2-.8 1-1.6 2-2.5 3-.8 1-1.7 2.1-2.6 3.1-4.4 5.1-5.7 6.1-5.6 9.1 0 2.2 2 3.9 3.5 5.6 0 0 2.7 3.1 4 4.7 1.3 1.7 2.6 3.3 4 4.8.8 1.1 1.7 2.1 2.6 3.2 1 1.2 2 2.4 3.1 3.6 1.2 1.5 2.5 3 3.7 4.5.7.9 1.5 1.8 2.3 2.7 1.2 1.4 2.4 2.9 3.5 4.3.8.9 1.6 1.8 2.3 2.7 1.2 1.5 2.4 2.9 3.6 4.3.8 1 1.5 1.9 2.3 2.8 1.2 1.4 2.4 2.8 3.6 4.3.7.9 1.5 1.8 2.2 2.7 1.3 1.4 2.4 2.9 3.6 4.3.9 1.1 1.8 2.2 2.7 3.2.9 1 1.7 2 2.5 3 1 1.3 2.1 2.5 3.1 3.7 1.3 1.5 2.5 3 3.7 4.5.8.9 1.6 1.8 2.3 2.7 1 1.2 2 2.3 2.9 3.5 1 1.2 2.1 2.5 3.1 3.7 1.3 1.4 2.5 2.9 3.8 4.4.6.8 1.2 1.5 1.8 2.2 1.6 1.9 3.1 3.7 4.5 5.6.5.6.9 1.1 1.4 1.6 1 1.3 1.3 2.1 1.3 3.7-.3 1-.6 1.4-1.4 2.1-.9.2-1.9.2-2.9.2-.4 0-.4 0-.9 0-.9 0-1.9 0-2.9 0-.7 0-1.3 0-2 0-1.5 0-2.9 0-4.3 0-1.8 0-3.7 0-5.5 0-1.4 0-2.8 0-4.2 0-.7 0-1.3 0-2 0-1 0-1.9 0-2.8 0-.5 0-.5 0-.9 0-3.2-.1-5.9-1.2-8.2-3.4-2-2.2-3.9-4.5-5.8-6.8-.7-.9-1.4-1.8-2.2-2.7-.1-.2-.3-.3-.4-.5-.4-.5-.8-1-1.2-1.4-1.8-2.1-3.5-4.2-5.2-6.3-.8-.9-1.6-1.8-2.3-2.7-1.2-1.3-2.3-2.7-3.4-4.1-.8-1-1.7-2.1-2.6-3.1-1.1-1.3-2.1-2.5-3.1-3.8-.8-.9-1.6-1.9-2.4-2.8-.9-1.1-1.8-2.2-2.7-3.3-1-1.2-1.9-2.4-3-3.5-1.1-1.4-2.3-2.8-3.4-4.2-2.3-2.9-4.6-5.7-7-8.5-1.1-1.2-2.2-2.5-3.2-3.8-.8-.9-1.6-1.8-2.3-2.7-1.2-1.4-2.4-2.9-3.6-4.3-.9-1.1-1.8-2.2-2.7-3.2-.8-1-1.7-2-2.5-3.1-1.1-1.4-2.3-2.8-3.5-4.2-.7-.8-.8-.8-2.1-2.4-1.7-2.2-2-3.6-4.4-3.6-1.4 0-2.5 0-3.7.9-1.1 1.2-2.1 2.4-3 3.6-.8 1-1.6 1.9-2.3 2.8-1.2 1.4-2.4 2.8-3.6 4.2-1 1.3-2.1 2.6-3.2 3.9-.9 1.1-1.8 2.2-2.7 3.3-1.7 2.1-3.4 4.1-5.1 6.2-1.3 1.5-2.5 3-3.8 4.5-.4.5-.8 1-1.2 1.5-.8 1-1.5 1.9-2.3 2.9-1.6 2-3.3 4-5 6-1.3 1.5-2.5 3-3.8 4.6-1.5 1.8-3.1 3.7-4.6 5.6-.9 1-1.7 2-2.5 3-1.1 1.4-2.3 2.7-3.4 4-.8 1-1.7 2-2.5 3-1.1 1.4-2.2 2.7-3.3 4-.9 1-1.7 2-2.5 3-1.2 1.4-2.3 2.8-3.5 4.1-1.2 1.4-2.3 2.8-3.5 4.2-6.7 8.2-6.7 8.2-11.4 8.9-.9 0-1.9.1-2.8.1-.5 0-.5 0-.9 0-1 0-1.9 0-2.8 0-.5 0-.5 0-1 0-1.7 0-3.4 0-5.2 0-1.7 0-3.5 0-5.3 0-1.3 0-2.7 0-4 0-.7 0-1.4 0-2 0-.9 0-1.8 0-2.7 0-.3 0-.6 0-.9.1-1.5-.1-1.7-.1-2.3-.5-.3-.2-.5-.4-.7-.7-.4-.7-.5-1.5-.5-2.4.1-.3.1-.5.2-.8.9-1.7 2.3-3.1 3.6-4.5 1-1.2 2-2.4 2.9-3.7 1.1-1.4 2.3-2.8 3.5-4.1.8-.9 1.5-1.8 2.3-2.8 1.2-1.6 2.5-3.2 3.9-4.7.9-1 1.7-2.1 2.6-3.1 1.3-1.6 2.6-3.1 3.9-4.7 1.3-1.4 2.5-2.9 3.7-4.3.4-.5.8-1 1.3-1.5 1.2-1.5 2.4-2.9 3.6-4.4 1.3-1.5 2.5-3 3.8-4.4 1.1-1.3 2.3-2.7 3.4-4 .7-1 1.5-1.9 2.4-2.9 1.1-1.3 2.2-2.7 3.3-4.1 1.3-1.7 2.7-3.3 4.1-4.9 1.1-1.2 2.1-2.5 3.1-3.8.7-.8 1.5-1.7 2.2-2.5 1.1-1.4 2.2-2.7 3.3-4.1 1.1-1.4 2.2-2.7 3.3-4 .9-1 1.7-2 2.5-3 .8-.9 1.6-1.9 2.4-2.8.9-1.1 1.9-2.3 2.9-3.5 1-1.2 2.5-2.9 3.1-3.6 0-.1 5.9-5.8 5.9-9.2 0-2.4-2.9-5.4-4.9-7.6-.7-.8-1.4-1.7-2.1-2.5-.2-.2-.3-.3-.4-.5-.9-1-1.7-1.9-2.5-2.9-1-1.3-2-2.5-3.1-3.7-1.2-1.5-2.5-3-3.7-4.5-.7-.9-1.5-1.8-2.3-2.7-1.2-1.4-2.4-2.8-3.5-4.3-.8-.9-1.6-1.8-2.3-2.7-1.2-1.4-2.4-2.9-3.6-4.3-.8-.9-1.5-1.8-2.3-2.8-1.2-1.4-2.4-2.8-3.6-4.3-.7-.9-1.5-1.8-2.2-2.7-1.3-1.4-2.4-2.8-3.6-4.3-.9-1.1-1.8-2.1-2.7-3.2-.9-1-1.7-2-2.5-3-1.3-1.6-2.6-3.2-4-4.7-1.8-2.1-3.6-4.3-5.4-6.4-1.3-1.6-2.6-3.2-4-4.7-1.8-2.2-3.6-4.3-5.4-6.5-1.4-1.7-2.9-3.5-4.4-5.2-6.3-7.3-6.3-7.3-9.2-11-.6-.6-.5-.5-1.1-1.1-.6-.6-.7-1.4-.8-2.3.1-1.2.4-1.7 1.3-2.5 1-.5 2.2-.4 3.3-.4.3 0 .6 0 .8 0 1 0 1.9 0 2.9 0 .6 0 1.2 0 1.9 0 1.4 0 2.7 0 4.1 0 1.7 0 3.5 0 5.2 0 1.4 0 2.7 0 4 0 .7 0 1.3 0 2 0 .9 0 1.8 0 2.7 0 .2 0 .5 0 .8 0 3.6 0 6.3 1.3 8.9 3.8 1.5 1.6 2.9 3.4 4.3 5.1.8 1 1.7 2 2.6 3.1 1.3 1.5 2.6 3 3.9 4.6 1.7 2 3.4 4 5.1 6 1.7 1.9 3.3 3.7 4.8 5.7 1 1.2 2 2.3 3.1 3.5 1.4 1.7 2.8 3.3 4.2 5 .5.5.9 1 1.3 1.5 1.2 1.4 2.4 2.9 3.6 4.4 1.4 1.7 2.8 3.3 4.2 4.9 1.1 1.2 2.1 2.4 3.2 3.7.9 1.1 1.9 2.1 2.8 3.2 1.5 1.7 2.9 3.4 4.3 5.1.8 1 1.5 1.8 2.3 2.7 1 1.2 1.9 2.4 2.9 3.5 1.3 1.6 2.6 3.2 4 4.7 1.8 2.2 3.6 4.3 5.3 6.5 1.6 1.8 3.2 3.7 4.8 5.5.4.4.7.9 1.1 1.3 1.2 1.4 2 2.5 4 2.6 1.8 0 2.9-1.2 4-2.5 1.1-1.3 2.2-2.6 3.2-3.8.9-1.2 1.9-2.3 2.9-3.5.9-1 1.8-2.1 2.7-3.2 1-1.3 2.1-2.5 3.2-3.7.7-.8 1.3-1.5 1.9-2.3 1.6-1.9 3.2-3.7 4.8-5.5 1.2-1.4 2.3-2.8 3.5-4.2.5-.5.9-1 1.4-1.5 1.3-1.6 2.6-3.1 3.9-4.7 1.4-1.8 2.9-3.5 4.4-5.2.7-.8 1.4-1.7 2.2-2.6.9-1 1.8-2 2.7-3.1 1.3-1.5 2.6-3 3.9-4.6 1.4-1.8 2.9-3.5 4.4-5.2.7-.9 1.4-1.7 2.2-2.6.9-1 1.7-2.1 2.6-3.1 1.4-1.5 2.7-3.1 3.9-4.6 1.1-1.3 2.2-2.6 3.3-3.9 1.3-1.5 2.6-3 3.9-4.6 1.1-1.4 2.3-2.7 3.4-4.1.5-.5.9-1 1.4-1.6.3-.3.6-.7.9-1.1.2-.2.2-.2.4-.5 1.3-1.5 2.7-3 4.5-3.8.2-.1.4-.2.6-.3 1-.4 1.9-.5 3-.6.2 0 .5 0 .8 0 .4 0 .4 0 .8 0 .3 0 .6 0 .9 0 .9 0 1.9 0 2.8 0 .5 0 .5 0 1 0 1.7 0 3.5 0 5.2 0 1.8 0 3.6 0 5.4 0 1.3 0 2.7 0 4.1 0 .6 0 1.3 0 2 0 .9 0 1.8 0 2.7 0 .4-.1.4-.1.8-.1zm13.6 48.5c1.8-.3 3.6-.8 4.3 1.3 0 1.3-.3 1.7-1.1 2.7-.2.2-.2.2-.4.5-.4.5-.8 1-1.2 1.6-1 1.2-2.1 2.5-3 3.8-1.4 1.7-2.7 3.4-4.1 5.1-1.1 1.3-2.1 2.6-3.2 3.9-1.2 1.7-2.5 3.3-3.9 4.9-1 1.3-2.1 2.6-3.1 3.9-2.2 2.9-4.5 5.7-6.8 8.5-1.6 2-3.2 3.9-4.7 5.8-.7.9-1.4 1.8-2.1 2.6-.2.3-.3.5-.5.7-.4.4-.7.8-1 1.2-1.6 1.8-3.5 3.9-3.5 6 0 1.4 3.8 6.5 3.9 6.5.3.5.7.9 1.1 1.3.4.5.8 1 1.2 1.5 1.2 1.4 2.4 2.8 3.5 4.2.4.5.8 1 1.2 1.5.5.6 1 1.2 1.5 1.8.8 1 1.7 2.1 2.6 3.2.8 1 1.6 2 2.4 3 1 1.3 2.1 2.6 3.1 3.8 1 1.1 1.9 2.2 2.8 3.4.9 1.1 1.8 2.2 2.7 3.3 1.4 1.7 2.8 3.4 4.2 5.2.9 1.1 1.8 2.2 2.7 3.3 1.9 2.3 5.1 5.2 5.8 8.1-.1.9-.1.9-.6 1.6-1.1.7-1.1.7-3.3.4-.4-.1-.7-.2-1-.3-.5-.1-1.1-.2-1.7-.3-.8-.2-1.6-.4-2.4-.6-.2 0-.4-.1-.7-.1-1.6-.4-3.3-.8-5-1.1-.5-.1-1-.2-1.5-.3-.8-.2-1.5-.3-2.3-.5-.7-.1-1.4-.3-2.1-.4-.2 0-.5-.1-.7-.1-1.8-.4-3.3-1-4.6-2.4-.9-1.3-1.9-2.5-3-3.7-.8-1.1-1.7-2.1-2.6-3.2-.9-1.1-1.9-2.3-2.8-3.5-1.4-1.5-2.7-3.2-4-4.8-1.1-1.3-2.2-2.6-3.3-3.9-1-1.2-2-2.3-2.9-3.6-.8-1-1.7-2.1-2.6-3.1-.8-1-1.6-1.9-2.3-2.8-1.1-1.3-2.1-2.6-3.2-3.8-1.1-1.3-2.1-2.6-3.2-3.9-.6-.8-1.3-1.6-1.9-2.4-.7-.8-1.4-1.6-2.1-2.4-.1-.2-.3-.3-.4-.5-1.1-1.3-2.1-2.5-2.3-4.3 0-1.8.3-2.5 4.2-7 .7-.8 1.3-1.5 2-2.3 1.1-1.4 2.2-2.7 3.3-4.1.7-.9 1.5-1.7 2.2-2.6 1.2-1.5 2.3-2.9 3.5-4.3 1-1.1 2-2.3 3-3.5.9-1.1 1.8-2.2 2.7-3.3.8-.9 1.5-1.8 2.3-2.8 1.1-1.3 2.2-2.7 3.4-4 1.2-1.4 2.4-2.8 3.6-4.3.9-1.1 1.8-2.2 2.7-3.3 1.1-1.2 2.1-2.4 3.1-3.7 1.1-1.4 2.2-2.6 4-3.3.5-.1.5-.1 1.1-.2.6-.1 1.2-.3 1.9-.4.4-.1.8-.2 1.3-.3 1.3-.3 2.6-.6 3.9-.9.9-.2 1.8-.4 2.7-.6.3-.1.3-.1.7-.1 1.1-.3 2.2-.5 3.3-.8.3-.1.3-.1.6-.1.5-.2.9-.3 1.4-.4.4-.1.8-.2 1.2-.3zm-242.9 1.3c.6-2.1 2.5-1.7 4.3-1.3.4 0 .8.1 1.2.3.4.1.9.2 1.3.3.3.1.3.1.7.1 1.1.3 2.2.6 3.3.8.3.1.3.1.7.1.9.2 1.7.4 2.6.6 1.3.3 2.7.6 4 .9.4.1.8.2 1.3.3.6.1 1.2.3 1.9.4.5.1.5.1 1.1.3 1.8.6 2.8 1.8 4 3.3 1 1.2 2 2.4 3 3.6 1 1.1 1.9 2.2 2.8 3.3 1.1 1.5 2.3 2.9 3.6 4.3 1.1 1.3 2.2 2.7 3.4 4.1.7.9 1.5 1.8 2.2 2.7 1 1.1 1.9 2.2 2.8 3.3.9 1.2 1.9 2.4 2.9 3.6 1.2 1.3 2.4 2.8 3.5 4.2.8.9 1.5 1.8 2.2 2.6 1.2 1.4 2.3 2.7 3.4 4.1.6.8 1.3 1.5 1.9 2.3 4 4.5 4.3 5.2 4.2 7-.1 1.8-1.1 3-2.3 4.4-.1.1-.2.3-.3.4-.7.8-1.4 1.6-2.1 2.5-.7.7-1.3 1.5-2 2.3-1 1.3-2.1 2.6-3.2 3.9-1 1.2-2.1 2.5-3.1 3.8-.8.9-1.6 1.9-2.3 2.8-.9 1-1.8 2.1-2.6 3.2-1 1.2-2 2.4-3 3.5-1.1 1.3-2.1 2.6-3.2 3.9-1.3 1.7-2.7 3.3-4 4.9-1 1.1-1.9 2.3-2.9 3.5-.8 1-1.7 2.1-2.6 3.1-1 1.2-2 2.5-3 3.7-1.3 1.5-2.7 2-4.6 2.4-.2 0-.4.1-.6.1-.8.2-1.5.3-2.2.4-.7.2-1.5.3-2.2.5-.5.1-1.1.2-1.6.3-1.6.3-3.3.7-5 1.1-.2 0-.4.1-.6.1-.9.2-1.7.4-2.5.6-.6.1-1.1.2-1.7.4-.3 0-.6.1-.9.2-2.3.4-2.3.4-3.4-.3-.4-.8-.4-.8-.5-1.6.7-3 3.9-5.9 5.8-8.2.9-1 1.8-2.1 2.6-3.3 1.4-1.7 2.8-3.5 4.3-5.2.9-1.1 1.8-2.2 2.7-3.3.8-1.1 1.8-2.2 2.7-3.3 1.1-1.3 2.1-2.6 3.1-3.9.8-1 1.6-2 2.4-3 .9-1 1.8-2.1 2.7-3.2.5-.6 1-1.2 1.5-1.8.3-.5.7-1 1.1-1.5 1.2-1.4 2.3-2.8 3.5-4.2.4-.5.9-1 1.3-1.4.3-.5.7-.9 1.1-1.4 0 0 3.8-5.1 3.8-6.4 0-2.2-1.9-4.3-3.4-6.1-.4-.4-.7-.8-1-1.2-.2-.2-.4-.4-.5-.6-.8-.9-1.4-1.8-2.1-2.7-1.5-1.9-3.1-3.8-4.7-5.7-2.3-2.9-4.6-5.7-6.9-8.5-1-1.4-2-2.6-3.1-3.9-1.3-1.7-2.6-3.3-3.9-4.9-1-1.4-2.1-2.7-3.1-3.9-1.4-1.7-2.8-3.5-4.1-5.2-1-1.3-2-2.6-3-3.8-.5-.5-.9-1.1-1.3-1.6-.2-.2-.2-.2-.4-.5-.7-1-1-1.4-1-2.6z" fill="currentColor"/></svg>',
  http: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25"><circle cx="4" cy="12" r="2"/><circle cx="12" cy="4" r="2"/><path d="M5.4 10.6l5.2-5.2"/></svg>',
};

export const BACKENDS: BackendRow[] = [
  {
    id: 'zhihu',
    logo: LOGOS.zhihu,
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
    logo: LOGOS.anysearch,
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
    logo: LOGOS.keenable,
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
    logo: LOGOS.exa,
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
    logo: LOGOS.tavily,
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
    logo: LOGOS.firecrawl,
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
    logo: LOGOS.tinyfish,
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
    logo: LOGOS.crawl4ai,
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
    logo: LOGOS.http,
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
