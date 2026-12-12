import { FAILURE_CLASSES } from './errors.ts';
import type { FailureClass } from './errors.ts';
import { providerEntry, settingsKeyForProvider } from './catalog.ts';
import { DEFAULT_SEARCH_ORDERS } from './roles.ts';

export const MAX_KEY_REFS = 8;

const isFailureClass = (value: string): value is FailureClass => FAILURE_CLASSES.some((known) => known === value);

interface SpecBase {
  readonly key: string;
  readonly path: string;
}

interface NumberFields {
  readonly kind: 'number';
  readonly coerce?: 'positive-integer' | 'non-negative-integer' | 'number' | 'ratio';
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}

type SpecFields =
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'order' }
  | { readonly kind: 'failure-classes'; readonly values: readonly string[] }
  | { readonly kind: 'string'; readonly role?: 'credential-ref' }
  | NumberFields;

export type SettingsSpec = SpecFields & SpecBase;

export type SettingsKind = SettingsSpec['kind'];

type SpecFor<K extends SettingsKind> = Extract<SettingsSpec, { readonly kind: K }>;

type DefaultByKind<K extends SettingsKind> = K extends 'boolean'
  ? boolean
  : K extends 'number'
    ? number
    : K extends 'order' | 'failure-classes'
      ? readonly string[]
      : string;

export function assertNever(_value: never, message: string): never {
  throw new TypeError(message);
}

export function readConfigValue(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function') {
    return (value as { get: () => unknown }).get();
  }
  return value;
}

export const DEFAULT_SETTINGS = Object.freeze({
  searchMode: 'quality',
  fetchMode: 'fast',
  intentRouting: true,
  languageRouting: true,
  fetchViaHostProxy: false,
  qualityMaxEngines: 4,
  qualityExcludedProviders: Object.freeze([]),
  fastPrimaryProvider: '',
  fastMaxFallbacks: 5,
  cleanExtractProviders: Object.freeze(['keenable', 'anysearch', 'exa']),
  officialDocsEnabled: true,
  newsFreshnessEnabled: true,
  chineseSearchOrder: DEFAULT_SEARCH_ORDERS.chineseSearchOrder,
  defaultSearchOrder: DEFAULT_SEARCH_ORDERS.defaultSearchOrder,
  fetchOrder: DEFAULT_SEARCH_ORDERS.fetchOrder,
  cleanFetchOrder: DEFAULT_SEARCH_ORDERS.cleanFetchOrder,
  anysearch: Object.freeze({
    enabled: true,
    searchEnabled: true,
    fetchEnabled: true,
    apiKeyEnv: 'ANYSEARCH_API_KEY',
    baseURL: 'https://api.anysearch.com',
    tag: '',
    zone: 'auto',
    cleanContent: true,
  }),
  keenable: Object.freeze({
    enabled: true,
    searchEnabled: true,
    fetchEnabled: true,
    apiKeyEnv: 'KEENABLE_API_KEY',
    baseURL: 'https://api.keenable.ai',
  }),
  exa: Object.freeze({
    enabled: true,
    searchEnabled: true,
    fetchEnabled: true,
    apiKeyEnv: 'EXA_API_KEY',
    baseURL: 'https://api.exa.ai',
  }),
  bing: Object.freeze({
    enabled: true,
    baseURL: 'https://www.bing.com',
    market: '',
  }),
  github: Object.freeze({
    enabled: true,
    searchEnabled: true,
    fetchEnabled: true,
    apiKeyEnv: 'GITHUB_TOKEN',
    baseURL: 'https://api.github.com',
  }),
  tavily: Object.freeze({
    enabled: true,
    searchEnabled: true,
    fetchEnabled: true,
    apiKeyEnv: 'TAVILY_API_KEY',
    baseURL: 'https://api.tavily.com',
    includeAnswer: true,
  }),
  firecrawl: Object.freeze({
    enabled: true,
    searchEnabled: true,
    fetchEnabled: true,
    apiKeyEnv: 'FIRECRAWL_API_KEY',
    baseURL: 'https://api.firecrawl.dev',
  }),
  crawl4ai: Object.freeze({
    enabled: true,
    searchEnabled: true,
    fetchEnabled: true,
    apiKeyEnv: 'CRAWL4AI_API_KEY',
    baseURL: 'https://api.crawl4ai.com',
  }),
  zhihu: Object.freeze({
    enabled: true,
    searchEnabled: true,
    apiKeyEnv: 'ZHIHU_API_KEY',
    baseURL: 'https://developer.zhihu.com',
    includeMetadata: true,
    searchMode: 'global',
  }),
  http: Object.freeze({ enabled: true }),
  aihot: Object.freeze({
    enabled: true,
    baseURL: 'https://aihot.news',
  }),
  xTools: Object.freeze({
    enabled: false,
    cookieRef: 'X_COOKIE',
  }),
  bilibiliTools: Object.freeze({
    enabled: false,
    cookieRef: 'BILIBILI_COOKIE',
  }),
  xhsTools: Object.freeze({
    enabled: false,
    cookieRef: 'XIAOHONGSHU_COOKIE',
  }),
  siliconflow: Object.freeze({
    enabled: true,
    apiKeyEnv: 'SILICONFLOW_API_KEY',
    baseURL: 'https://api.siliconflow.cn/v1',
    embeddingsEnabled: true,
    embeddingModel: 'BAAI/bge-m3',
  }),
  semanticDedupThreshold: 0.95,
  enrichEnabled: true,
  enrichTopN: 5,
  enrichSummaryMinChars: 800,
  enrichSummaryMaxChars: 1_500,
  requestTimeoutMs: 30_000,
  maxFetchChars: 200_000,
  maxSnippetChars: 4_000,
  minDirectHtmlChars: 2_048,
  searchCacheTtlMs: 300_000,
  searchCacheMaxEntries: 200,
  fetchCacheTtlMs: 600_000,
  fetchCacheMaxEntries: 100,
  breakerFailureThreshold: 3,
  breakerCooldownMs: 300_000,
  fallbackFailureClasses: FAILURE_CLASSES,
});

export const SETTINGS_SPEC = Object.freeze([
  {
    key: 'searchMode',
    path: 'searchMode',
    kind: 'enum',
    values: ['fast', 'quality'],
  },
  {
    key: 'fetchMode',
    path: 'fetchMode',
    kind: 'enum',
    values: ['fast', 'clean'],
  },
  { key: 'qualityMaxEngines', path: 'qualityMaxEngines', kind: 'number', coerce: 'positive-integer', min: 1, max: 8, step: 1 },
  { key: 'qualityExcludedProviders', path: 'qualityExcludedProviders', kind: 'order' },
  { key: 'fastPrimaryProvider', path: 'fastPrimaryProvider', kind: 'string' },
  { key: 'fastMaxFallbacks', path: 'fastMaxFallbacks', kind: 'number', coerce: 'non-negative-integer', min: 0, max: 5, step: 1 },
  { key: 'cleanExtractProviders', path: 'cleanExtractProviders', kind: 'order' },
  { key: 'intentRouting', path: 'intentRouting', kind: 'boolean' },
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
  { key: 'anysearchZone', path: 'anysearch.zone', kind: 'enum', values: ['auto', 'cn', 'intl'] },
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
    key: 'bingEnabled',
    path: 'bing.enabled',
    kind: 'boolean',
  },
  {
    key: 'bingBaseURL',
    path: 'bing.baseURL',
    kind: 'string',
  },
  {
    key: 'bingMarket',
    path: 'bing.market',
    kind: 'string',
  },
  {
    key: 'githubEnabled',
    path: 'github.enabled',
    kind: 'boolean',
  },
  {
    key: 'githubApiKeyEnv',
    path: 'github.apiKeyEnv',
    kind: 'string',
    role: 'credential-ref',
  },
  {
    key: 'githubBaseURL',
    path: 'github.baseURL',
    kind: 'string',
  },
  { key: 'githubSearchEnabled', path: 'github.searchEnabled', kind: 'boolean' },
  { key: 'githubFetchEnabled', path: 'github.fetchEnabled', kind: 'boolean' },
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
  { key: 'zhihuSearchMode', path: 'zhihu.searchMode', kind: 'enum', values: ['global', 'site'] },
  {
    key: 'zhihuIncludeMetadata',
    path: 'zhihu.includeMetadata',
    kind: 'boolean',
  },
  { key: 'httpEnabled', path: 'http.enabled', kind: 'boolean' },
  {
    key: 'aihotEnabled',
    path: 'aihot.enabled',
    kind: 'boolean',
  },
  {
    key: 'aihotBaseURL',
    path: 'aihot.baseURL',
    kind: 'string',
  },
  {
    key: 'xToolsEnabled',
    path: 'xTools.enabled',
    kind: 'boolean',
  },
  {
    key: 'xToolsCookieRef',
    path: 'xTools.cookieRef',
    kind: 'string',
    role: 'credential-ref',
  },
  { key: 'bilibiliToolsEnabled', path: 'bilibiliTools.enabled', kind: 'boolean' },
  { key: 'bilibiliToolsCookieRef', path: 'bilibiliTools.cookieRef', kind: 'string', role: 'credential-ref' },
  { key: 'xhsToolsEnabled', path: 'xhsTools.enabled', kind: 'boolean' },
  { key: 'xhsToolsCookieRef', path: 'xhsTools.cookieRef', kind: 'string', role: 'credential-ref' },
  {
    key: 'siliconflowEnabled',
    path: 'siliconflow.enabled',
    kind: 'boolean',
  },
  {
    key: 'siliconflowApiKeyEnv',
    path: 'siliconflow.apiKeyEnv',
    kind: 'string',
    role: 'credential-ref',
  },
  {
    key: 'siliconflowBaseURL',
    path: 'siliconflow.baseURL',
    kind: 'string',
  },
  {
    key: 'siliconflowEmbeddingsEnabled',
    path: 'siliconflow.embeddingsEnabled',
    kind: 'boolean',
  },
  {
    key: 'siliconflowEmbeddingModel',
    path: 'siliconflow.embeddingModel',
    kind: 'string',
  },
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
] satisfies readonly SettingsSpec[]);

export function parseOrder(value: unknown, fallback: readonly string[]): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\s]+/u) : [];
  const names = raw.map((name) => String(name).trim().toLowerCase()).filter((name) => name.length > 0 && providerEntry(name) !== undefined);
  return names.length > 0 ? [...new Set(names)] : [...fallback];
}

export function parseFailureClasses(value: unknown, fallback: readonly string[]): readonly string[] {
  if (Array.isArray(value)) {
    return [...new Set(value.map((item) => String(item).trim().toLowerCase()).filter((item) => isFailureClass(item)))];
  }
  if (typeof value === 'string') {
    const classes = value
      .split(/[,;\s]+/u)
      .map((item) => item.trim().toLowerCase())
      .filter((item) => isFailureClass(item));
    return classes.length > 0 ? [...new Set(classes)] : [...fallback];
  }
  return fallback;
}

export function parseEnum(value: unknown, allowed: readonly string[], fallback: string): string {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

export function positiveInteger(value: unknown, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

export function nonNegativeInteger(value: unknown, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(number) && number >= 0 && number <= max ? number : fallback;
}

function isSettingsNode(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDefaultFor<K extends SettingsKind>(kind: K, value: unknown): value is DefaultByKind<K> {
  switch (kind) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'order':
    case 'failure-classes':
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
    case 'enum':
    case 'string':
      return typeof value === 'string';
    default:
      return assertNever(kind, `unknown setting kind: ${kind}`);
  }
}

function defaultMismatch(spec: SpecBase): TypeError {
  return new TypeError(`默认值与 spec 不符：${spec.key}（${spec.path}）`);
}

export function settingDefault<K extends SettingsKind>(spec: SpecFor<K>): DefaultByKind<K> {
  let node: unknown = DEFAULT_SETTINGS;
  for (const key of spec.path.split('.')) {
    if (!isSettingsNode(node) || !Object.hasOwn(node, key)) throw defaultMismatch(spec);
    node = node[key];
  }
  if (!isDefaultFor(spec.kind, node)) throw defaultMismatch(spec);
  return node;
}

function resolveSetting(spec: SettingsSpec, value: unknown): unknown {
  const kind = spec.kind;
  switch (spec.kind) {
    case 'enum':
      return parseEnum(value, spec.values, settingDefault(spec));
    case 'order':
      return parseOrder(value, settingDefault(spec));
    case 'failure-classes':
      return parseFailureClasses(value, settingDefault(spec));
    case 'boolean':
    case 'string':
      return value ?? settingDefault(spec);
    case 'number': {
      const fallback = settingDefault(spec);
      if (spec.coerce === 'non-negative-integer') {
        return nonNegativeInteger(value, fallback, spec.max);
      }
      if (spec.coerce === 'positive-integer') {
        const number = positiveInteger(value, fallback);
        return spec.max !== undefined && number > spec.max ? fallback : number;
      }
      if (spec.coerce === 'ratio') {
        const number = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
        return Math.min(spec.max ?? 1, Math.max(spec.min ?? 0, number));
      }
      return typeof value === 'number' ? value : fallback;
    }
    default:
      return assertNever(spec, `unknown setting kind: ${kind}`);
  }
}

function assignSetting(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  const leaf = parts.pop() as string;
  let node = target;
  for (const part of parts) {
    node[part] ??= {};
    node = node[part] as Record<string, unknown>;
  }
  node[leaf] = value;
}

export function resolveSettings(config: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const spec of SETTINGS_SPEC) {
    assignSetting(resolved, spec.path, resolveSetting(spec, readConfigValue(config[spec.key])));
  }
  return resolved;
}

export function providerSettings(settings: object, name: string): Record<string, unknown> | undefined {
  const value = (settings as Record<string, unknown>)[settingsKeyForProvider(name)];
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}
