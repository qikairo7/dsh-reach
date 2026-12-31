import { FAILURE_CLASSES } from './errors.ts';
import type { FailureClass } from './errors.ts';
import { isProviderId, settingsKeyForProvider } from './catalog.ts';
import { DEFAULT_SEARCH_ORDERS } from './roles.ts';
import { DEFAULT_NETWORK_MODE, SETTINGS_SPEC } from './settingsSpec.ts';

export const MAX_KEY_REFS = 8;
export const CREDENTIAL_REFERENCE_PATTERN = /^(?:[A-Za-z_][A-Za-z0-9_]*)?$/u;
const BASE_URL_DEFAULT_PATTERN = /^https:\/\/[a-z0-9.-]+(?::443)?\/*$/iu;

export type CredentialReferenceKind = 'blank' | 'valid' | 'invalid';

export function credentialReferenceKind(value: string): CredentialReferenceKind {
  const name = value.trim();
  if (name === '') return 'blank';
  return CREDENTIAL_REFERENCE_PATTERN.test(name) ? 'valid' : 'invalid';
}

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
type StringSpec = Extract<SettingsSpec, { readonly kind: 'string' }>;
type NumberSpec = Extract<SettingsSpec, { readonly kind: 'number' }>;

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

function providerDefaults<Extra extends Readonly<Record<string, unknown>> = Readonly<Record<never, never>>>(
  service: string,
  baseURL: string,
  mode?: 'search-and-fetch',
  extra?: Extra,
): Readonly<ProviderDefaultsBase & { fetchEnabled: true } & Extra>;
function providerDefaults<Extra extends Readonly<Record<string, unknown>> = Readonly<Record<never, never>>>(
  service: string,
  baseURL: string,
  mode: 'search-only',
  extra?: Extra,
): Readonly<ProviderDefaultsBase & Extra>;
function providerDefaults<Extra extends Readonly<Record<string, unknown>> = Readonly<Record<never, never>>>(
  service: string,
  baseURL: string,
  mode: 'search-and-fetch' | 'search-only' = 'search-and-fetch',
  extra?: Extra,
): Readonly<ProviderDefaultsBase & { fetchEnabled?: boolean } & Extra> {
  return Object.freeze({
    enabled: true,
    searchEnabled: true,
    ...(mode === 'search-and-fetch' ? { fetchEnabled: true } : {}),
    apiKeyEnv: `${service.toUpperCase()}_API_KEY`,
    baseURL,
    ...(extra ?? {}),
    networkMode: DEFAULT_NETWORK_MODE,
  }) as Readonly<ProviderDefaultsBase & { fetchEnabled?: boolean } & Extra>;
}

type ProviderDefaultsBase = Readonly<{
  enabled: true;
  searchEnabled: true;
  apiKeyEnv: string;
  baseURL: string;
  networkMode: typeof DEFAULT_NETWORK_MODE;
}>;

export const DEFAULT_SETTINGS = Object.freeze({
  searchMode: 'auto',
  fetchMode: 'fast',
  intentRouting: true,
  fxEmbedEnabled: false,
  xSessionEnabled: false,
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
  anysearch: providerDefaults('anysearch', 'https://api.anysearch.com', 'search-and-fetch', { tag: '', zone: 'auto', cleanContent: true }),
  keenable: providerDefaults('keenable', 'https://api.keenable.ai'),
  exa: providerDefaults('exa', 'https://api.exa.ai'),
  tavily: providerDefaults('tavily', 'https://api.tavily.com', 'search-and-fetch', { includeAnswer: true }),
  firecrawl: providerDefaults('firecrawl', 'https://api.firecrawl.dev'),
  tinyfish: providerDefaults('tinyfish', 'https://api.search.tinyfish.ai', 'search-and-fetch', {
    fetchBaseURL: 'https://api.fetch.tinyfish.ai',
  }),
  crawl4ai: providerDefaults('crawl4ai', 'https://api.crawl4ai.com'),
  zhihu: providerDefaults('zhihu', 'https://developer.zhihu.com', 'search-only', { includeMetadata: true, searchMode: 'global' }),
  http: Object.freeze({ enabled: true }),
  x: Object.freeze({ baseURL: 'https://x.com' }),
  semanticDedupThreshold: 0.95,
  enrichEnabled: true,
  enrichTopN: 1,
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

export { SETTINGS_SPEC };

function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 32));
}

export function parseProviderOrder(value: unknown): string[] | undefined {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\s]+/u) : undefined;
  if (raw === undefined) return undefined;
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return undefined;
    const name = asciiLower(item.trim());
    if (name.length > 0) names.push(name);
  }
  if (names.length === 0 || names.some((name) => !isProviderId(name))) return undefined;
  return [...new Set(names)];
}

export function parseOrder(value: unknown, fallback: readonly string[]): string[] {
  return parseProviderOrder(value) ?? [...fallback];
}

export function parseFailureClasses(value: unknown, fallback: readonly string[]): readonly string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,;\s]+/u) : undefined;
  if (raw === undefined) return [...fallback];
  if (Array.isArray(value) && raw.length === 0) return [];
  const classes: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return [...fallback];
    const name = asciiLower(item.trim());
    if (name.length === 0) continue;
    if (!isFailureClass(name)) return [...fallback];
    classes.push(name);
  }
  if (classes.length === 0) return Array.isArray(value) ? [] : [...fallback];
  return [...new Set(classes)];
}

export function parseEnum(value: unknown, allowed: readonly string[], fallback: string): string {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

function integerInRange(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}

export function positiveInteger(value: unknown, fallback: number): number {
  return integerInRange(value, 1, Number.MAX_SAFE_INTEGER) ?? fallback;
}

export function nonNegativeInteger(value: unknown, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  return integerInRange(value, 0, max) ?? fallback;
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

function defaultValid(spec: SettingsSpec, value: unknown): boolean {
  const kind = spec.kind;
  switch (spec.kind) {
    case 'enum':
      return typeof value === 'string' && spec.values.includes(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'order':
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string' && isProviderId(entry));
    case 'failure-classes':
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string' && spec.values.includes(entry));
    case 'string':
      return typeof value === 'string' && (spec.role !== 'credential-ref' || credentialReferenceKind(value) !== 'invalid');
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      if (spec.min !== undefined && value < spec.min) return false;
      if (spec.max !== undefined && value > spec.max) return false;
      return (spec.coerce !== 'positive-integer' && spec.coerce !== 'non-negative-integer') || Number.isSafeInteger(value);
    default:
      return assertNever(spec, `unknown setting kind: ${kind}`);
  }
}

export function settingDefault<K extends SettingsKind>(spec: SpecFor<K>): DefaultByKind<K> {
  let node: unknown = DEFAULT_SETTINGS;
  for (const key of spec.path.split('.')) {
    if (!isSettingsNode(node) || !Object.hasOwn(node, key)) throw defaultMismatch(spec);
    node = node[key];
  }
  if (!isDefaultFor(spec.kind, node) || !defaultValid(spec, node)) throw defaultMismatch(spec);
  return node;
}

function stepAligned(value: number, min: number, step: number): boolean {
  const steps = (value - min) / step;
  return Math.abs(steps - Math.round(steps)) <= 1e-9;
}

function resolveString(spec: StringSpec, value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  if (spec.role === 'credential-ref') {
    const name = value.trim();
    return credentialReferenceKind(name) === 'invalid' ? '' : name;
  }
  if (spec.key.endsWith('BaseURL') && value !== fallback && BASE_URL_DEFAULT_PATTERN.test(value) && URL.parse(value)?.origin === fallback) {
    return fallback;
  }
  return value;
}

function resolveNumber(spec: NumberSpec, value: unknown, fallback: number): number {
  if (spec.coerce === 'positive-integer' || spec.coerce === 'non-negative-integer') {
    const min = spec.min ?? (spec.coerce === 'positive-integer' ? 1 : 0);
    const max = spec.max ?? Number.MAX_SAFE_INTEGER;
    const integer = integerInRange(value, min, max);
    if (integer === undefined) return fallback;
    return spec.step !== undefined && !stepAligned(integer, min, spec.step) ? fallback : integer;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (spec.min !== undefined && value < spec.min) return fallback;
  if (spec.max !== undefined && value > spec.max) return fallback;
  return spec.step !== undefined && !stepAligned(value, spec.min ?? 0, spec.step) ? fallback : value;
}

function resolveSetting(spec: SettingsSpec, value: unknown): unknown {
  const kind = spec.kind;
  switch (spec.kind) {
    case 'enum': {
      const fallback = settingDefault(spec);
      return parseEnum(value, spec.values, fallback);
    }
    case 'boolean': {
      const fallback = settingDefault(spec);
      return typeof value === 'boolean' ? value : fallback;
    }
    case 'order': {
      const fallback = settingDefault(spec);
      return parseOrder(value, fallback);
    }
    case 'failure-classes': {
      const fallback = settingDefault(spec);
      return parseFailureClasses(value, fallback);
    }
    case 'string': {
      const fallback = settingDefault(spec);
      return resolveString(spec, value, fallback);
    }
    case 'number': {
      const fallback = settingDefault(spec);
      return resolveNumber(spec, value, fallback);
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

export function isOfficialEndpoint(providerId: string, config: object): boolean {
  const defaults = providerSettings(DEFAULT_SETTINGS, providerId);
  if (typeof defaults?.baseURL !== 'string' || !('baseURL' in config) || typeof config.baseURL !== 'string') return false;
  if (config.baseURL.replace(/\/+$/u, '') !== defaults.baseURL) return false;
  return (
    defaults.fetchBaseURL === undefined ||
    ('fetchBaseURL' in config &&
      typeof config.fetchBaseURL === 'string' &&
      config.fetchBaseURL.replace(/\/+$/u, '') === defaults.fetchBaseURL)
  );
}

export function providerSettings(settings: object, name: string): Record<string, unknown> | undefined {
  const value = (settings as Record<string, unknown>)[settingsKeyForProvider(name)];
  return isSettingsNode(value) ? value : undefined;
}
