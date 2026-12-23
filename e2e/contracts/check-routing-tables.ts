#!/usr/bin/env node
import assert from 'node:assert/strict';

import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import '../lib/offline-guard.ts';
import { webError, FAILURE_CLASSES } from '../../src/errors.ts';
import type { FailureClass } from '../../src/errors.ts';
import { ProviderRunner, ProviderSkipError } from '../../src/providerRunner.ts';
import { createProviders } from '../../src/index.ts';
import type { KeyResolver } from '../../src/credentials.ts';
import {
  PROVIDER_CATALOG,
  PROVIDER_IDS,
  paidFetchFallback,
  paidSearchFallback,
  providerEntry,
  settingsKeyForProvider,
  keylessSearchFallback,
  providersWithCapability,
} from '../../src/catalog.ts';
import type { ProviderCapability } from '../../src/catalog.ts';
import { DEFAULT_SEARCH_ORDERS, SEARCH_ROLES, searchRole } from '../../src/roles.ts';
import { DEFAULT_SETTINGS, providerSettings, resolveSettings as resolveSettingsRaw } from '../../src/settings.ts';
import { fetchDeadlineMs, HOST_TOOL_DEADLINE_MS, internalDeadlineMs, remainingMs } from '../../src/deadline.ts';
import { classifyIntent, fastOrder, qualityPair, researchDepth } from '../../src/intent.ts';
import { parseQuerySyntax } from '../../src/query.ts';
import type { QuerySyntax } from '../../src/query.ts';
import { countFreshSources, NEWS_FRESHNESS_MIN_DATED, NEWS_FRESHNESS_WINDOW_DAYS } from '../../src/news.ts';
import { isTechnicalQuery, looksLikeErrorText, wantsGithub } from '../../src/technical.ts';
import { enrichSources } from '../../src/enrich.ts';
import type { SourceFetcher } from '../../src/enrich.ts';
import { realtimeSearch } from '../../src/realtime.ts';
import { dateBoundary, operatorNote, queryWithoutOperators } from '../../src/providers/shared.ts';
import type { OperatorKind } from '../../src/providers/shared.ts';
import { AnySearchProvider } from '../../src/providers/anysearch.ts';
import { ExaProvider, mapExaMcpSearch } from '../../src/providers/exa.ts';
import { FirecrawlProvider, mapFirecrawlSearch } from '../../src/providers/firecrawl.ts';
import { crawl4aiProvider } from '../../src/providers/crawl4ai.ts';
import { HttpFetchProvider } from '../../src/providers/http.ts';
import { KeenableProvider } from '../../src/providers/keenable.ts';
import { TavilyProvider } from '../../src/providers/tavily.ts';
import { TinyFishProvider } from '../../src/providers/tinyfish.ts';
import { ZhihuProvider, ZhihuSiteProvider, isZhihuHost } from '../../src/providers/zhihu.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../../src/providers/router.ts';
import { QualityEngine } from '../../src/quality.ts';
import { officialDomainsForQuery } from '../../src/officialDocs.ts';
import { equal, ok, same, JSON_BODY, withRecordingFetch, runChecks } from '../../scripts/gates-lib.ts';
import type { CheckEntry, RecordedFetchCall } from '../../scripts/gates-lib.ts';
import { stubProvider } from './helpers/provider-fixtures.ts';
import type { StubExtra as ProviderStubExtra, StubProvider } from './helpers/provider-fixtures.ts';
import { mountPlugin } from './helpers/apply-host.ts';
import {
  activeCloudFetchOrder,
  activeFetchOrder,
  ACTIVE_FETCH_PROVIDER_IDS,
  ACTIVE_CLOUD_FETCH_PROVIDER_IDS,
} from '../../src/routingPolicy.ts';

type KeyLookup = (reference: string | undefined) => Promise<string | undefined>;
type CreateProvidersOptions = Parameters<typeof createProviders>[0];
type PluginSettings = ReturnType<CreateProvidersOptions['settings']>;
type AutoSearchOptions = ConstructorParameters<typeof AutoSearchProvider>[0];
type AutoFetchOptions = ConstructorParameters<typeof AutoFetchProvider>[0];
type RouterSettings = ReturnType<AutoSearchOptions['settings']>;
type KeenableSettings = ReturnType<ConstructorParameters<typeof KeenableProvider>[0]['settings']>;
type RunnerOptions = ConstructorParameters<typeof ProviderRunner>[0];
type RunnerSettings = ReturnType<RunnerOptions['settings']>;
type FetchProviders = AutoFetchOptions['providers'];
type QualityOptions = ConstructorParameters<typeof QualityEngine>[0];
type QualityProviders = QualityOptions['providers'];
type EngineProviders = Record<string, QualityProviders[string] & { id?: string }>;
type RouterSettingsFixture = Omit<Partial<RouterSettings>, 'fallbackFailureClasses'> & {
  fallbackFailureClasses?: readonly string[] | null;
  [providerId: string]: unknown;
};
type RunnerSettingsFixture = Partial<RunnerSettings> & { [providerId: string]: unknown };
type TestSource = {
  url: string;
  title: string;
  publishedAt?: string;
  summary?: string;
  snippet?: string;
  [field: string]: unknown;
};
type SourceFetcherFixture = {
  fetch: (request: Parameters<SourceFetcher['fetch']>[0], signal?: AbortSignal) => Promise<{ body: { kind: string; content: string } }>;
};
type TrailFields = { capability?: string; tried?: string[]; answered?: Array<string | undefined> };
type Trail = { message: string; fields?: TrailFields };
type RawProvider = {
  search?: (request: WebSearchRequest, signal?: AbortSignal) => Promise<WebSearchResult>;
  searchWithDomains?: (request: WebSearchRequest, domains: string[], signal?: AbortSignal) => Promise<WebSearchResult>;
  [method: string]: unknown;
};
type RunnerCapability = 'search' | 'fetch';
type RoutedSearchRequestFixture = WebSearchRequest & { fastHead?: { name: string; timeoutMs: number } };
type RunnerProviderView = {
  available(): boolean;
  ready(): Promise<boolean>;
  search?: (request: WebSearchRequest, signal?: AbortSignal) => Promise<WebSearchResult>;
  fetch?: (request: WebSearchRequest, signal?: AbortSignal) => Promise<WebSearchResult>;
};
type StubSearch = (request: WebSearchRequest, signal?: AbortSignal) => Promise<WebSearchResult>;
type StubExtra = ProviderStubExtra;
type FetchCallFixture = (request: WebFetchRequest, signal?: AbortSignal) => Promise<unknown>;
type EngineOptions = {
  settings: () => RouterSettings;
  providers: EngineProviders;
  fetcher?: SourceFetcherFixture;
  debug?: unknown;
  embeddings?: unknown;
  candidateOrder?: string[];
};
type QuerySyntaxFixture = Partial<QuerySyntax>;
type DateBoundaryArgs = [unknown, { endOfPeriod?: boolean }?];
type OperatorPoint = {
  name: string;
  run: () => unknown;
  payload: (call: RecordedFetchCall, calls: RecordedFetchCall[]) => unknown;
  translated: readonly string[];
};
type OfficialDocsInput = { queryHits: boolean; hasOfficialSource: boolean; withSite: boolean; withDate: boolean };
type OfficialDocsOptions = { enabled?: boolean; sources?: TestSource[]; supplementSources?: TestSource[] };
type NewsGroups = { keenable?: TestSource[]; anysearch?: TestSource[] };
type NewsCaseInput = { query: string; groups: NewsGroups; languageRouting?: boolean };
type FailureShape = keyof typeof FAILURE_SHAPES;
type FailureWhitelist = readonly string[] | null | undefined;
type FetchBody = WebFetchResult['body'];
type OperatorWireRow = { probe: string; field: string; value: string } | { probe: string; applied: false };
type OperatorVocabulary = 'site' | 'lang' | 'date' | 'language' | 'news';

const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const resolveSettings = (config: Readonly<Record<string, unknown>> = {}): PluginSettings => resolveSettingsRaw(config) as PluginSettings;
const asRouterSettings = (settings: RouterSettingsFixture): RouterSettings => settings as unknown as RouterSettings;
const asRunnerSettings = (settings: RunnerSettingsFixture): RunnerSettings => settings as unknown as RunnerSettings;
const asQuerySyntax = (syntax: QuerySyntaxFixture): QuerySyntax => syntax as QuerySyntax;
const asSourceFetcher = (fetcher: SourceFetcherFixture): SourceFetcher => fetcher as unknown as SourceFetcher;
const asKeyResolver = (resolve: KeyLookup): KeyResolver => resolve as unknown as KeyResolver;
const asRunnerProviderView = (provider: StubProvider): RunnerProviderView => provider as unknown as RunnerProviderView;
const asStubSearch = (search: () => Promise<unknown>): StubSearch => search as unknown as StubSearch;
const asStubFetch = (fetch: () => Promise<unknown>): NonNullable<StubExtra['fetch']> => fetch as unknown as NonNullable<StubExtra['fetch']>;
const asFetchCall = (fetch: FetchCallFixture): FetchProviders[string]['fetch'] => fetch as unknown as FetchProviders[string]['fetch'];

function fetchProviderFixture(id: string, fetch: FetchCallFixture): FetchProviders[string] {
  return stubProvider(id, null, { fetch: asFetchCall(fetch) }) as FetchProviders[string];
}

function fakeResolveKey(value = 'gate-fake-key'): KeyLookup {
  return async () => value;
}

function rawProvider(id: string, { resolveKey = fakeResolveKey() }: { resolveKey?: KeyLookup } = {}): RawProvider {
  const settings = () => resolveSettings();
  const factories: Record<string, () => object> = {
    anysearch: () => new AnySearchProvider({ settings, resolveKey }),
    keenable: () => new KeenableProvider({ settings, resolveKey }),
    tavily: () => new TavilyProvider({ settings, resolveKey }),
    firecrawl: () => new FirecrawlProvider({ settings, resolveKey }),
    tinyfish: () => new TinyFishProvider({ settings, resolveKey }),
    crawl4ai: () => new crawl4aiProvider({ settings, resolveKey }),
    zhihu: () => new ZhihuProvider({ settings, resolveKey }),
    'zhihu-site': () => new ZhihuSiteProvider({ settings, resolveKey }),
    exa: () => new ExaProvider({ settings, resolveKey }),
    http: () => new HttpFetchProvider({ settings }),
  };
  return factories[id]() as RawProvider;
}

function rawSearch(id: string, request: WebSearchRequest): Promise<WebSearchResult> {
  const provider = rawProvider(id);
  assert(provider.search !== undefined, `${id} must expose search`);
  return provider.search(request);
}

function rawSearchWithDomains(id: string, request: WebSearchRequest, domains: string[]): Promise<WebSearchResult> {
  const provider = rawProvider(id);
  assert(provider.searchWithDomains !== undefined, `${id} must expose searchWithDomains`);
  return provider.searchWithDomains(request, domains);
}

function routerSettings(overrides: RouterSettingsFixture = {}): RouterSettings {
  return asRouterSettings({
    searchMode: 'fast',
    fetchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    chineseSearchOrder: [],
    defaultSearchOrder: [],
    fetchOrder: [],
    searchCacheTtlMs: 10_000,
    searchCacheMaxEntries: 10,
    fetchCacheTtlMs: 10_000,
    fetchCacheMaxEntries: 10,
    breakerFailureThreshold: 3,
    breakerCooldownMs: 60_000,
    ...overrides,
  });
}

function qualitySettings(overrides: RouterSettingsFixture = {}): RouterSettings {
  return routerSettings({
    searchMode: 'quality',
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    keenable: { enabled: true },
    anysearch: { enabled: true },
    zhihu: { enabled: true },
    tavily: { enabled: true },
    ...overrides,
  });
}

function fakeSearch(
  result: WebSearchResult | (() => WebSearchResult) | undefined,
  calls: string[] = [],
  name = 'probe',
  { fail = false }: { fail?: boolean } = {},
) {
  return {
    id: name,
    available: () => true,
    ready: async () => true,
    async search(_request: WebSearchRequest, _signal?: AbortSignal): Promise<WebSearchResult> {
      calls.push(name);
      if (fail) throw new Error(`${name} failed`);
      return typeof result === 'function' ? result() : (result as WebSearchResult);
    },
  };
}

function makeEngine({ settings, providers, fetcher, debug, embeddings, candidateOrder }: EngineOptions) {
  const runner = new ProviderRunner({ settings, providers, debug, clock: Date.now });
  if (candidateOrder !== undefined) runner.candidates = () => [...candidateOrder];
  const options = {
    settings,
    providers,
    runner,
    embeddings,
    fetcher: fetcher === undefined ? undefined : asSourceFetcher(fetcher),
    clock: Date.now,
  };
  return new QualityEngine(options);
}

function recordingSink(): { trails: Trail[]; debug: (message: string, fields?: TrailFields) => number } {
  const trails: Trail[] = [];
  return { trails, debug: (message, fields) => trails.push({ message, fields }) };
}

function sourceAt(url: string, extra: Record<string, unknown> = {}): TestSource {
  return { url, title: url, ...extra };
}

const FAILURE_SHAPES = {
  quota: () => Object.assign(new Error('quota exhausted'), { status: 429 }),
  auth: () => Object.assign(new Error('unauthorized'), { status: 401 }),
  'bot-wall': () => Object.assign(new Error('blocked'), { code: 'WEB_BLOCKED_URL' }),
  transient: () => Object.assign(new Error('timed out'), { code: 'WEB_FETCH_TIMEOUT' }),
  'invalid-response': () => Object.assign(new Error('bad body'), { code: 'WEB_INVALID_RESPONSE' }),
  unknown: () => new Error('network down'),
  terminal: () => webError('search aborted', 'WEB_ABORTED'),
};

async function runWhitelistCell(
  failureClass: FailureShape,
  whitelist: FailureWhitelist,
  { threshold = 99, runs = 1 }: { threshold?: number; runs?: number } = {},
) {
  const calls: string[] = [];
  const error = FAILURE_SHAPES[failureClass]();
  const providers = {
    bad: asRunnerProviderView(
      stubProvider('bad', async () => {
        calls.push('bad');
        throw error;
      }),
    ),
    good: fakeSearch({ sources: [sourceAt('https://good.example/')], truncated: false }, calls, 'good'),
  };
  const settings = routerSettings({
    chineseSearchOrder: ['bad', 'good'],
    defaultSearchOrder: ['bad', 'good'],
    breakerFailureThreshold: threshold,
    breakerCooldownMs: 60_000,
    fallbackFailureClasses: whitelist,
    bad: { enabled: true },
    good: { enabled: true },
  });
  const runner = new ProviderRunner({ settings: () => settings, providers, clock: Date.now });
  let thrown: unknown;
  for (let run = 0; run < runs; run += 1) {
    try {
      await runner.run({ capability: 'search', order: ['bad', 'good'], request: { query: 'quiet harbor' } });
    } catch (caught) {
      thrown = caught;
    }
  }
  return { calls, thrown, error };
}

const ZHIHU_SETTINGS = () => ({
  ...resolveSettings(),
  zhihu: { ...resolveSettings().zhihu, baseURL: 'https://zhihu.gate.invalid', searchMode: 'global' },
});

async function a23ExtraEntrypointsDeclared() {
  for (const entry of PROVIDER_CATALOG) {
    const instance = rawProvider(entry.id);
    const declared = entry.capabilities.includes('domainSearch');
    const implemented = typeof instance.searchWithDomains === 'function';
    equal(
      implemented,
      declared,
      `${entry.id} declares domainSearch=${declared} but searchWithDomains ${implemented ? 'exists' : 'is missing'}`,
    );
  }
  const extras = { searchAdvanced: 'tavily', extractMany: 'tavily' };
  for (const [method, owner] of Object.entries(extras)) {
    for (const entry of PROVIDER_CATALOG) {
      const instance = rawProvider(entry.id);
      const present = typeof instance[method] === 'function';
      equal(present, entry.id === owner, `${entry.id} ${present ? 'exposes' : 'hides'} ${method} while only ${owner} may store it`);
    }
  }
}

async function a13FallbackWhitelistTruthTable() {
  const classes: Array<FailureClass | 'terminal'> = [...FAILURE_CLASSES, 'terminal'];
  for (const failureClass of classes) {
    const all = [...FAILURE_CLASSES];
    const full = await runWhitelistCell(failureClass, all);
    const without = await runWhitelistCell(
      failureClass,
      all.filter((entry) => entry !== failureClass),
    );
    const empty = await runWhitelistCell(failureClass, []);
    const allowedByDefault = failureClass !== 'terminal';
    if (allowedByDefault) {
      same(full.calls, ['bad', 'good'], `a ${failureClass} failure did not fall back under the default whitelist`);
      same(without.calls, ['bad'], `a ${failureClass} failure fell back while its class was outside the whitelist`);
      equal(without.thrown, without.error, `a non-whitelisted ${failureClass} failure was not rethrown unchanged`);
    } else {
      same(full.calls, ['bad'], 'a terminal error fell back even under the full whitelist');
    }
    same(empty.calls, ['bad'], `an empty whitelist let a ${failureClass} failure fall back`);
    equal(empty.thrown, empty.error, `an empty whitelist replaced the ${failureClass} error`);
  }
}

async function c30EmptyWhitelistAbortsEverything() {
  const undefinedWhitelist = await runWhitelistCell('unknown', undefined);
  same(undefinedWhitelist.calls, ['bad', 'good'], 'an absent whitelist did not default to every failure class');
  const nullWhitelist = await runWhitelistCell('unknown', null);
  same(nullWhitelist.calls, ['bad', 'good'], 'a null whitelist did not default to every failure class');
  const emptyWhitelist = await runWhitelistCell('quota', []);
  same(emptyWhitelist.calls, ['bad'], 'an empty whitelist is not "abort on any failure"');
  const single = await runWhitelistCell('quota', ['quota']);
  same(single.calls, ['bad', 'good'], 'a one-class whitelist did not admit its own class');
  const other = await runWhitelistCell('auth', ['quota']);
  same(other.calls, ['bad'], 'a whitelist admitted a class it does not list');
}

async function c33DisallowedClassSkipsBreakerAndChain() {
  const allowed = await runWhitelistCell('invalid-response', [...FAILURE_CLASSES.filter((entry) => entry !== 'invalid-response')], {
    threshold: 1,
    runs: 3,
  });
  same(allowed.calls, ['bad', 'bad', 'bad'], 'a disallowed failure class fed the breaker and blocked the provider');
  equal(allowed.thrown, allowed.error, 'a disallowed failure class did not stop the chain with its own error');
  const included = await runWhitelistCell('invalid-response', ['invalid-response'], { threshold: 1, runs: 2 });
  same(included.calls, ['bad', 'good', 'good'], 'an allowed failure class did not trip the breaker at the configured threshold');
}

async function c54RouterOmittedWhitelistDoesNotFallBack() {
  const calls: string[] = [];
  const failure = FAILURE_SHAPES.quota();
  const router = new AutoSearchProvider({
    settings: () =>
      routerSettings({
        searchMode: 'auto',
        defaultSearchOrder: ['keenable', 'anysearch'],
        keenable: { enabled: true },
        anysearch: { enabled: true },
      }),
    providers: {
      keenable: stubProvider('keenable', async () => {
        calls.push('keenable');
        throw failure;
      }),
      anysearch: fakeSearch({ sources: [sourceAt('https://anysearch.example/')], truncated: false }, calls, 'anysearch'),
    },
  });
  let thrown: unknown;
  try {
    await router.search({ query: 'quiet harbor' });
  } catch (error) {
    thrown = error;
  }
  same(calls, ['keenable'], 'an absent router whitelist fell back instead of stopping');
  equal(thrown, failure, 'an absent router whitelist replaced the first provider error');
}

async function a22CatalogDeclaresFiveFields() {
  const groups = ['search', 'fetch', 'domainSearch'];
  for (const entry of PROVIDER_CATALOG) {
    ok(entry.id !== undefined, `${entry.id} declares no id`);
    ok(entry.capabilities !== undefined, `${entry.id} declares no capabilities`);
    ok(entry.tier !== undefined, `${entry.id} declares no tier`);
    ok(entry.operators !== undefined, `${entry.id} declares no operators`);
    ok(entry.settingsKey !== undefined, `${entry.id} declares no settingsKey`);
    ok(typeof entry.id === 'string' && entry.id.length > 0, 'a catalog entry has an empty id');
    ok(Array.isArray(entry.capabilities) && entry.capabilities.length > 0, `${entry.id} declares no capability`);
    for (const capability of entry.capabilities) {
      ok(groups.includes(capability), `${entry.id} declares an unknown capability ${capability}`);
    }
    ok(typeof entry.settingsKey === 'string' && entry.settingsKey.length > 0, `${entry.id} declares no settingsKey`);
  }
  const supplements = PROVIDER_CATALOG.filter((entry) => 'newsSupplement' in entry && entry.newsSupplement === true).map(
    (entry) => entry.id,
  );
  same(supplements, ['tavily'], 'the news-freshness seam holder moved or multiplied');
  ok(
    PROVIDER_CATALOG.every((entry) => !('newsBoost' in entry) || entry.newsBoost === undefined),
    'news providers must not carry ranking weights',
  );
  const settings = resolveSettings();
  for (const entry of PROVIDER_CATALOG) {
    equal(settingsKeyForProvider(entry.id), entry.settingsKey, `${entry.id} resolves through another settings section`);
    const section = providerSettings(settings, entry.id);
    assert(section !== null && typeof section === 'object', `${entry.id} resolves to no settings section`);
    equal(typeof section.enabled, 'boolean', `${entry.id} settings section carries no enabled flag`);
  }
  equal(providerSettings(settings, 'zhihu-site'), settings.zhihu, 'zhihu-site no longer shares the zhihu settings section');
}

async function c97TierAndOperatorsDeclared() {
  const tiers = PROVIDER_CATALOG.map((entry) => entry.tier);
  for (const [index, tier] of tiers.entries())
    ok(['free', 'keyless', 'paid'].includes(tier), `${PROVIDER_IDS[index]} declares tier ${tier}`);
  const paid = PROVIDER_CATALOG.filter((entry) => entry.tier === 'paid').map((entry) => entry.id);
  same(paid.slice().sort(), ['crawl4ai', 'firecrawl', 'tavily', 'tinyfish'], 'the paid tier set drifted');
  const isKeylessTier = (tier: string): boolean => tier === 'keyless';
  const keyless = PROVIDER_CATALOG.filter((entry) => isKeylessTier(entry.tier)).map((entry) => entry.id);
  same(keyless, [], 'a retired keyless provider remains in the catalog');
  const vocabulary = ['site', 'lang', 'date', 'language', 'news'];
  for (const entry of PROVIDER_CATALOG) {
    ok(Array.isArray(entry.operators), `${entry.id} declares no operator array`);
    for (const operator of entry.operators) ok(vocabulary.includes(operator), `${entry.id} declares the unknown operator ${operator}`);
  }
  for (const id of ['keenable', 'exa']) {
    const entry = providerEntry(id);
    assert(entry !== undefined, `${id} must exist in the provider catalog`);
    same(entry.operators, ['site', 'date'], `${id} operator declaration changed`);
  }
  same(
    providersWithCapability('search'),
    ['anysearch', 'keenable', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu', 'zhihu-site', 'exa'],
    'the search-capable provider list drifted',
  );
  same(
    providersWithCapability('fetch'),
    ['anysearch', 'keenable', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'exa', 'http'],
    'the fetch-capable list drifted',
  );
  same(
    PROVIDER_CATALOG.filter((entry) => entry.capabilities.includes('domainSearch')).map((entry) => entry.id),
    ['tavily'],
    'the domain-search capability moved',
  );
}

async function c98FallbackListsMatchCatalogTiers() {
  const tierIds = (tier: string, capability: ProviderCapability) =>
    PROVIDER_CATALOG.filter((entry) => entry.tier === tier && entry.capabilities.includes(capability)).map((entry) => entry.id);
  same(
    paidSearchFallback().slice().sort(),
    tierIds('paid', 'search').sort(),
    'paidSearchFallback does not hold exactly the paid search tier',
  );
  same(paidFetchFallback().slice().sort(), tierIds('paid', 'fetch').sort(), 'paidFetchFallback does not hold exactly the paid fetch tier');
  same(
    keylessSearchFallback().slice().sort(),
    tierIds('keyless', 'search').sort(),
    'keylessSearchFallback does not hold exactly the keyless search tier',
  );
  for (const list of [paidSearchFallback(), paidFetchFallback(), keylessSearchFallback()]) {
    equal(new Set(list).size, list.length, 'a fallback list carries a duplicate provider');
  }
}

async function d5FallbackIdsResolve() {
  for (const list of [paidSearchFallback(), keylessSearchFallback()]) {
    for (const id of list) {
      const entry = providerEntry(id);
      assert(entry !== undefined, `${id} appears in a fallback list but the catalog does not resolve it`);
      equal(entry.id, id, `the catalog resolves ${id} to another provider`);
    }
  }
  const settings = resolveSettings();
  for (const id of [...paidSearchFallback(), ...keylessSearchFallback()]) {
    ok(providerSettings(settings, id) !== undefined, `${id} is in a fallback list but resolves to no settings section`);
  }
}

async function d12CapabilitySwitchHonoursFlags() {
  const search = asStubSearch(async () => ({ sources: [] }));
  const fetch = asStubFetch(async () => ({ body: { kind: 'text', content: '' } }));
  const providers = {
    alpha: asRunnerProviderView(stubProvider('alpha', search)),
    beta: asRunnerProviderView(stubProvider('beta', search, { fetch })),
    gamma: asRunnerProviderView(stubProvider('gamma', search)),
    delta: asRunnerProviderView(stubProvider('delta', null, { fetch })),
    epsilon: asRunnerProviderView(stubProvider('epsilon', search, { fetch })),
  };
  const runner = new ProviderRunner({
    providers,
    clock: Date.now,
    settings: () =>
      asRunnerSettings({
        alpha: { enabled: true, searchEnabled: false, fetchEnabled: true },
        beta: { enabled: true, searchEnabled: true, fetchEnabled: false },
        gamma: { enabled: 'false' },
        delta: { enabled: true },
        epsilon: { enabled: false },
      }),
  });
  const rows: Array<[RunnerCapability, string[], string[], string]> = [
    ['search', ['alpha', 'beta'], ['beta'], 'a false searchEnabled did not remove the provider'],
    ['search', ['beta', 'gamma'], ['beta', 'gamma'], 'a non-boolean enabled value removed the provider'],
    ['fetch', ['alpha', 'beta', 'delta'], ['delta'], 'the fetch capability switch is not honoured'],
    ['search', ['gamma'], ['gamma'], 'a string "false" enabled value was read as off instead of "not false"'],
    ['search', ['missing', 'beta'], ['beta'], 'an unregistered name was returned as a candidate'],
    ['search', ['epsilon', 'beta'], ['beta'], 'a false global enabled did not remove the provider'],
  ];
  for (const [capability, order, expected, message] of rows) same(runner.candidates(capability, order), expected, message);
}

async function d26RetainedFetchTargets() {
  same(activeFetchOrder(['github', 'http', 'exa', 'bing'], {}), ['http', 'exa'], 'retained fetch order kept retired providers');
  same(activeCloudFetchOrder(['http', 'exa', 'github'], {}), ['exa'], 'cloud fetch routing kept HTTP or a retired provider');
  same(
    activeCloudFetchOrder(['http', 'anysearch', 'github', 'exa'], {}),
    ['anysearch', 'exa'],
    'retained cloud fetch order kept HTTP or a retired provider',
  );
  same(ACTIVE_FETCH_PROVIDER_IDS[0], 'http', 'direct HTTP is not first in the retained fetch set');
  for (const id of ACTIVE_CLOUD_FETCH_PROVIDER_IDS) {
    same(ACTIVE_FETCH_PROVIDER_IDS.includes(id), true, `${id} is missing from the retained fetch set`);
  }
}

async function d26bCloudFetchOrderFiltersRetiredProviders() {
  same(activeCloudFetchOrder([], {}), [], 'cloud fetch order gained a provider from an empty request');
  same(activeCloudFetchOrder(['github', 'keenable', 'bing'], {}), ['keenable'], 'retired cloud providers survived');
  same(activeCloudFetchOrder(['exa', 'exa', 'tavily'], {}), ['exa', 'tavily'], 'cloud candidates must be unique in first-seen order');
  same(activeFetchOrder(['anysearch', 'http', 'xhs'], {}), ['http', 'anysearch'], 'retired fetch providers survived');
}

function fakeFetchProvider(name: string, calls: string[], body: FetchBody) {
  return stubProvider(name, null, {
    async fetch() {
      calls.push(name);
      return { url: `https://${name}.example/`, statusCode: 200, body, truncated: false };
    },
  });
}

async function runFetchChain(order: string[], bodies: Record<string, FetchBody>, settingsOverrides: RouterSettingsFixture = {}) {
  const calls: string[] = [];
  const providers: FetchProviders = {};
  for (const name of order) providers[name] = fakeFetchProvider(name, calls, bodies[name]);
  const router = new AutoFetchProvider({
    settings: () =>
      routerSettings({
        fetchOrder: order,
        ...Object.fromEntries(order.map((name) => [name, { enabled: true }])),
        ...settingsOverrides,
      }),
    providers,
  });
  const result = await router.fetch({ url: 'https://example.com/' });
  return { calls, result };
}

async function c23WeakSearchBudget() {
  const calls: string[] = [];
  const router = new AutoSearchProvider({
    settings: () =>
      routerSettings({
        defaultSearchOrder: ['keenable', 'anysearch', 'exa'],
        keenable: { enabled: true },
        anysearch: { enabled: true },
        exa: { enabled: true },
      }),
    providers: {
      keenable: fakeSearch({ sources: [], truncated: false }, calls, 'keenable'),
      anysearch: fakeSearch({ sources: [], truncated: false }, calls, 'anysearch'),
      exa: fakeSearch({ sources: [sourceAt('https://exa.example/')], truncated: false }, calls, 'exa'),
    },
  });
  const result = await router.search({ query: 'quiet harbor' });
  same(calls, ['keenable', 'anysearch'], 'the weak-result budget is not exactly one extra free provider');
  equal(result.sources.length, 0, 'the all-weak chain did not return the weak result it kept');
  const single: string[] = [];
  const direct = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable'], keenable: { enabled: true } }),
    providers: { keenable: fakeSearch({ sources: [], truncated: false }, single, 'keenable') },
  });
  const outcome = await direct.search({ query: 'quiet harbor' });
  same(single, ['keenable'], 'a zero-source result was treated as an error instead of a weak answer');
  ok(outcome.sources.length === 0, 'a zero-source search did not return its empty answer');
}

async function c24WeakFetchShapes() {
  const { calls: empty, result: fetched } = await runFetchChain(['http', 'anysearch', 'tavily'], {
    http: { kind: 'text', content: '' },
    anysearch: { kind: 'text', content: 'anysearch body' },
    tavily: { kind: 'text', content: 'tavily body' },
  });
  same(empty, ['http', 'anysearch'], 'an empty body did not spend exactly one extra free attempt');
  equal(fetched.body.content, 'anysearch body', 'the empty-body chain returned the weak page instead of the strong one');

  const { calls: shell, result: shellResult } = await runFetchChain(['http', 'anysearch'], {
    http: { kind: 'html', content: '<div id="root"></div>' },
    anysearch: { kind: 'text', content: 'real body' },
  });
  same(shell, ['http', 'anysearch'], 'a blank HTML shell was not read as a weak result');
  equal(shellResult.body.content, 'real body', 'the blank-shell chain kept the shell instead of the real body');
}

async function c25WeakUsesEnabledFallback() {
  const calls: string[] = [];
  const router = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'tavily'], keenable: { enabled: true }, tavily: { enabled: true } }),
    providers: {
      keenable: fakeSearch({ sources: [], truncated: false }, calls, 'keenable'),
      tavily: fakeSearch({ sources: [sourceAt('https://tavily.example/')], truncated: false }, calls, 'tavily'),
    },
  });
  const result = await router.search({ query: 'quiet harbor' });
  same(calls, ['keenable', 'tavily'], 'an enabled fallback was skipped after an empty response');
  equal(result.sources[0]?.url, 'https://tavily.example/', 'the useful answer did not replace an empty one');

  const errorCalls: string[] = [];
  const overError = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'tavily'], keenable: { enabled: true }, tavily: { enabled: true } }),
    providers: {
      keenable: fakeSearch(undefined, errorCalls, 'keenable', { fail: true }),
      tavily: fakeSearch({ sources: [sourceAt('https://tavily.example/')], truncated: false }, errorCalls, 'tavily'),
    },
  });
  const paid = await overError.search({ query: 'quiet harbor' });
  same(errorCalls, ['keenable', 'tavily'], 'a paid provider was skipped after a free provider failed with an error');
  equal(paid.sources[0].url, 'https://tavily.example/', 'the paid tail no longer answers after free providers error');

  const { calls: fetchCalls } = await runFetchChain(
    ['http', 'tavily'],
    {
      http: { kind: 'text', content: '' },
      tavily: { kind: 'text', content: 'tavily body' },
    },
    { tavily: { enabled: true, fetchEnabled: false } },
  );
  same(fetchCalls, ['http'], 'a weak fetch disclosed a URL while Tavily fetch was disabled');
}

const TRAIL_KEYS = ['answered', 'capability', 'tried'];

async function c28TrailShapeSnapshot() {
  const successCalls: string[] = [];
  const successSink = recordingSink();
  const successRouter = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable'], keenable: { enabled: true } }),
    providers: { keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, successCalls, 'keenable') },
    debug: successSink.debug,
  });
  await successRouter.search({ query: 'quiet harbor' });
  equal(successSink.trails.length, 1, 'a successful search recorded no trail');
  const successFields = successSink.trails[0]?.fields;
  assert(successFields !== undefined, 'a successful search must record trail fields');
  same(Object.keys(successFields).sort(), TRAIL_KEYS, 'the trail fields changed shape');

  const terminalSink = recordingSink();
  const terminalRouter = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'http'], keenable: { enabled: true }, http: { enabled: true } }),
    providers: {
      keenable: stubProvider('keenable', async () => {
        throw webError('blocked', 'WEB_PRIVATE_URL');
      }),
      http: fakeSearch({ sources: [sourceAt('https://http.example/')], truncated: false }, [], 'http'),
    },
    debug: terminalSink.debug,
  });
  let terminalError: unknown;
  try {
    await terminalRouter.search({ query: 'quiet harbor' });
  } catch (error) {
    terminalError = error;
  }
  equal(errorCode(terminalError), 'WEB_PRIVATE_URL', 'the terminal error did not escape the search');
  equal(terminalSink.trails.length, 1, 'a terminal failure recorded no trail');
  const terminalFields = terminalSink.trails[0]?.fields;
  assert(terminalFields !== undefined, 'a terminal failure must record trail fields');
  same(Object.keys(terminalFields).sort(), TRAIL_KEYS, 'the terminal trail fields changed shape');
  same(terminalFields.tried, ['keenable'], 'the terminal trail did not name the backend that failed');
  same(terminalFields.answered, [], 'the terminal trail named an answerer');

  const failedSink = recordingSink();
  const failedRouter = new AutoSearchProvider({
    settings: () =>
      routerSettings({
        defaultSearchOrder: ['keenable', 'anysearch'],
        keenable: { enabled: true },
        anysearch: { enabled: true },
      }),
    providers: {
      keenable: fakeSearch(undefined, [], 'keenable', { fail: true }),
      anysearch: fakeSearch(undefined, [], 'anysearch', { fail: true }),
    },
    debug: failedSink.debug,
  });
  await failedRouter.search({ query: 'quiet harbor' }).catch(() => {});
  equal(failedSink.trails.length, 1, 'an exhausted chain recorded no trail');
  const failedFields = failedSink.trails[0]?.fields;
  assert(failedFields !== undefined, 'an exhausted chain must record trail fields');
  same(Object.keys(failedFields).sort(), TRAIL_KEYS, 'the exhausted trail fields changed shape');
  same(failedFields.tried, ['keenable', 'anysearch'], 'the exhausted trail lost a tried backend');
  same(failedFields.answered, [], 'the exhausted trail named an answerer');
}

async function c34InternalDeadlineDegrades() {
  const controller = new AbortController();
  const engine = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://example.com/a')], truncated: false }, [], 'keenable'),
      anysearch: stubProvider('anysearch', async () => {
        controller.abort(new DOMException('search budget expired', 'TimeoutError'));
        throw webError('fan-out aborted', 'WEB_ABORTED');
      }),
    },
  });
  const outcome = await engine.search({ query: 'fan-out budget query' }, controller.signal);
  assert(outcome !== undefined, 'an internal deadline discarded the settled sources');
  same(
    outcome.sources.map((source) => source.url),
    ['https://example.com/a'],
    'the internal deadline lost the surviving source',
  );

  const timedStages: Array<[string, string, TestSource[]]> = [
    ['official-docs', 'node.js fs promises', [sourceAt('https://stackoverflow.com/questions/1')]],
    ['news-freshness', '2026年11月 行业新闻', [sourceAt('https://www.sohu.com/a/old', { publishedAt: '2020-01-01T00:00:00Z' })]],
  ];
  for (const [name, query, sources] of timedStages) {
    const stageController = new AbortController();
    const supplementCalls: string[] = [];
    let tavilySearchCalls = 0;
    const stage = makeEngine({
      settings: () =>
        qualitySettings({
          officialDocsEnabled: true,
          newsFreshnessEnabled: true,
          qualityMaxEngines: 1,
          qualityExcludedProviders: ['anysearch'],
        }),
      providers: {
        keenable: fakeSearch(
          () => {
            stageController.abort(new DOMException('search budget expired', 'TimeoutError'));
            return { sources, truncated: false };
          },
          [],
          'keenable',
        ),
        tavily: stubProvider(
          'tavily',
          async (_request, signal) => {
            tavilySearchCalls += 1;
            if (tavilySearchCalls > 1 && signal?.aborted === true) supplementCalls.push(`${name}:news`);
            return { sources: [], truncated: false };
          },
          {
            async searchWithDomains() {
              supplementCalls.push(`${name}:official`);
              return { sources: [], truncated: false };
            },
          },
        ),
      },
    });
    const result = await stage.search({ query, maxResults: 10 }, stageController.signal);
    assert(result !== undefined, `the internal deadline lost the ${name} main result`);
    same(
      result.sources.map((source) => source.url),
      sources.map((source) => source.url),
      `the internal deadline lost the ${name} main sources`,
    );
    equal(supplementCalls.length, 0, `the internal deadline still requested the ${name} supplement`);
  }

  const orderedUrls = [
    'https://example.com/plain-1',
    'https://example.com/plain-2',
    'https://example.com/plain-3',
    'https://developer.mozilla.org/docs',
  ];
  const orderedSources = orderedUrls.map((url) => sourceAt(url));
  const enrichController = new AbortController();
  let enrichCancelled = false;
  const ordered = makeEngine({
    settings: () => qualitySettings({ enrichEnabled: true, enrichTopN: 2 }),
    providers: {
      keenable: fakeSearch({ sources: orderedSources, truncated: false }, [], 'keenable'),
    },
    fetcher: {
      async fetch() {
        enrichCancelled = true;
        enrichController.abort(new DOMException('search budget expired', 'TimeoutError'));
        throw webError('enrich aborted', 'WEB_ABORTED');
      },
    },
  });
  const sorted = await ordered.search({ query: 'quiet harbor', maxResults: 10 }, enrichController.signal);
  assert(sorted !== undefined, 'the internal deadline lost the sorted result');
  same(
    sorted.sources.map((source) => source.url),
    orderedUrls,
    'the internal deadline lost the original provider order',
  );
  equal(enrichCancelled, true, 'the internal deadline did not reach enrichment');

  const partialController = new AbortController();
  const firstSummary = 'Original first summary';
  const secondSummary = 'Original second summary';
  const first = sourceAt('https://partial.example/first', { summary: firstSummary });
  const second = sourceAt('https://partial.example/second', { summary: secondSummary });
  const longBody = Array.from(
    { length: 40 },
    (_, index) => `Orbital station log entry ${index} recorded the daily supply run and crew status.`,
  ).join('\n');
  const partial = makeEngine({
    settings: () =>
      qualitySettings({
        enrichEnabled: true,
        enrichTopN: 2,
        enrichSummaryMinChars: 200,
        enrichSummaryMaxChars: 600,
      }),
    providers: {
      keenable: fakeSearch({ sources: [first, second], truncated: false }, [], 'keenable'),
    },
    fetcher: {
      async fetch({ url }) {
        if (url === first.url) return { body: { kind: 'text', content: longBody } };
        await new Promise((resolve) => setImmediate(resolve));
        partialController.abort(new DOMException('search budget expired', 'TimeoutError'));
        throw webError('enrich aborted', 'WEB_ABORTED');
      },
    },
  });
  const partiallyEnriched = await partial.search({ query: 'quiet harbor', maxResults: 10 }, partialController.signal);
  assert(partiallyEnriched !== undefined, 'the internal deadline lost the partially enriched result');
  same(
    partiallyEnriched.sources.map((source) => source.url),
    [first.url, second.url],
    'the internal deadline reordered the partially enriched sources',
  );
  ok(
    partiallyEnriched.sources[0]?.summary !== undefined &&
      partiallyEnriched.sources[0].summary !== firstSummary &&
      partiallyEnriched.sources[0].summary.length > firstSummary.length,
    'the internal deadline discarded the completed long summary',
  );
  equal(partiallyEnriched.sources[1].summary, secondSummary, 'the aborted source did not keep its original summary');

  const news = makeEngine({
    settings: () => qualitySettings({ newsFreshnessEnabled: false }),
    providers: {
      keenable: fakeSearch({ sources: orderedSources, truncated: false }, [], 'keenable'),
    },
  });
  const newsSorted = await news.search({ query: '2026年11月 行业新闻', maxResults: 10 });
  assert(newsSorted !== undefined, 'news search must return a result');
  same(
    newsSorted.sources.map((source) => source.url),
    orderedUrls,
    'news must preserve the provider order',
  );
}

async function c37CallerCancellationAtEveryStage() {
  const readySupplementCalls: string[] = [];
  const stages: Array<{
    name: string;
    engine: (controller: AbortController) => ReturnType<typeof makeEngine>;
    request: WebSearchRequest;
  }> = [
    {
      name: 'fan-out',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings(),
          providers: {
            keenable: fakeSearch({ sources: [sourceAt('https://k1.example/')], truncated: false }, [], 'keenable'),
            anysearch: stubProvider('anysearch', async () => {
              controller.abort(new DOMException('caller cancelled', 'AbortError'));
              throw webError('fan-out aborted', 'WEB_ABORTED');
            }),
          },
        }),
      request: { query: 'cancel fan-out query' },
    },
    {
      name: 'official-docs',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings({ officialDocsEnabled: true }),
          providers: {
            keenable: fakeSearch({ sources: [sourceAt('https://stackoverflow.com/questions/1')], truncated: false }, [], 'keenable'),
            tavily: stubProvider('tavily', null, {
              async searchWithDomains() {
                controller.abort(new DOMException('caller cancelled', 'AbortError'));
                throw webError('official docs aborted', 'WEB_ABORTED');
              },
            }),
          },
        }),
      request: { query: 'node.js fs promises', maxResults: 10 },
    },
    {
      name: 'official-docs-ready',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings({ officialDocsEnabled: true }),
          providers: {
            keenable: fakeSearch({ sources: [sourceAt('https://stackoverflow.com/questions/1')], truncated: false }, [], 'keenable'),
            tavily: {
              id: 'tavily',
              available: () => true,
              async ready() {
                await new Promise((resolve) => setImmediate(resolve));
                controller.abort(new DOMException('caller cancelled', 'AbortError'));
                return true;
              },
              async searchWithDomains() {
                readySupplementCalls.push('official-docs');
                return { sources: [], truncated: false };
              },
            },
          },
        }),
      request: { query: 'node.js fs promises', maxResults: 10 },
    },
    {
      name: 'news-freshness',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings({ newsFreshnessEnabled: true }),
          providers: {
            keenable: fakeSearch(
              { sources: [sourceAt('https://www.sohu.com/a/free', { publishedAt: '2020-01-01T00:00:00Z' })], truncated: false },
              [],
              'keenable',
            ),
            tavily: stubProvider('tavily', async () => {
              controller.abort(new DOMException('caller cancelled', 'AbortError'));
              throw webError('news supplement aborted', 'WEB_ABORTED');
            }),
          },
        }),
      request: { query: '2026年11月 行业新闻', maxResults: 10 },
    },
    {
      name: 'enrichment',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings({ enrichEnabled: true, enrichTopN: 1 }),
          providers: { keenable: fakeSearch({ sources: [sourceAt('https://example.com/a')], truncated: false }, [], 'keenable') },
          fetcher: {
            async fetch() {
              controller.abort(new DOMException('caller cancelled', 'AbortError'));
              throw webError('enrich aborted', 'WEB_ABORTED');
            },
          },
        }),
      request: { query: 'quiet harbor', maxResults: 10 },
    },
  ];
  for (const stage of stages) {
    const controller = new AbortController();
    const engine = stage.engine(controller);
    let thrown: unknown;
    try {
      await engine.search(stage.request, controller.signal);
    } catch (error) {
      thrown = error;
    }
    equal(errorCode(thrown), 'WEB_ABORTED', `caller cancellation was swallowed at the ${stage.name} stage`);
  }
  equal(readySupplementCalls.length, 0, 'caller cancellation during provider readiness still started a supplement');
}

async function c35FastHeadBudget() {
  const calls: string[] = [];
  const seenSecond: Array<{ name: string; timeoutMs: number } | undefined> = [];
  const router = new AutoSearchProvider({
    settings: () =>
      routerSettings({
        requestTimeoutMs: 120,
        defaultSearchOrder: ['tavily', 'exa'],
        tavily: { enabled: true },
        exa: { enabled: true },
      }),
    providers: {
      tavily: stubProvider(
        'tavily',
        () => new Promise((resolve) => setTimeout(() => resolve({ sources: [sourceAt('https://slow.example/')], truncated: false }), 300)),
      ),
      exa: stubProvider('exa', async (request: RoutedSearchRequestFixture) => {
        seenSecond.push(request.fastHead);
        calls.push('exa');
        return { sources: [sourceAt('https://fast.example/')], truncated: false };
      }),
    },
  });
  const started = Date.now();
  const result = await router.search({ query: 'quiet harbor' });
  const elapsed = Date.now() - started;
  equal(result.sources[0].url, 'https://fast.example/', 'the fast chain did not fall through to the next provider');
  ok(elapsed < 120, `the head provider was allowed to run ${elapsed} ms, so it did not get the halved budget`);
  equal(seenSecond.length, 1, 'the provider after the head was not called');
  same(seenSecond[0], { name: 'tavily', timeoutMs: 60 }, 'the fallback provider did not receive the head budget under the head name');
  ok(seenSecond[0]?.name !== 'exa', 'the second provider received a head budget of its own instead of the full per-provider timeout');
}

async function c35bFloorProviderKeepsCallerSignal() {
  const caller = new AbortController();
  const received: Array<AbortSignal | undefined> = [];
  const router = new AutoSearchProvider({
    settings: () =>
      routerSettings({
        searchMode: 'fast',
        requestTimeoutMs: 100,
        defaultSearchOrder: ['tavily', 'keenable'],
        tavily: { enabled: true },
        keenable: { enabled: true },
      }),
    providers: {
      tavily: fakeSearch(undefined, [], 'tavily', { fail: true }),
      keenable: stubProvider('keenable', async (request, signal) => {
        received.push(signal);
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (signal?.aborted === true) throw webError('the internal deadline poisoned the floor provider', 'WEB_ABORTED');
        return { sources: [sourceAt('https://floor.example/')], truncated: false };
      }),
    },
  });
  const result = await router.search({ query: 'quiet harbor' }, caller.signal);
  equal(result.sources[0].url, 'https://floor.example/', 'the floor provider did not answer after the head failed');
  equal(received.length, 1, 'the floor provider was called more or less than once');
  equal(received[0]?.aborted, false, 'the internal deadline aborted the caller signal handed to the floor provider (#195)');
}

async function c36DeadlineConstantsAndDateBounds() {
  const budgets: Array<[number, number, string]> = [
    [
      HOST_TOOL_DEADLINE_MS,
      30_000,
      'the host tool deadline must stay at the default 30 s: a result that outlives it is replaced by a timeout message, and the plugin cannot read the host config, so the cap uses the lower default even when the standard preset raises searchTimeoutMs',
    ],
    [
      internalDeadlineMs({}),
      23_000,
      'the default search budget must be 30 s minus a 7 s return margin kept for host dispatch, card rendering and session teardown after the search returns',
    ],
    [internalDeadlineMs({ requestTimeoutMs: 30_000 }), 23_000, 'the search budget is not capped at 23 s'],
    [internalDeadlineMs({ requestTimeoutMs: 2_000 }), 6_000, 'the search budget is not three request timeouts'],
    [
      internalDeadlineMs({ requestTimeoutMs: 1 }),
      3,
      'a tiny requestTimeoutMs must have no lower bound on purpose: it degrades at once, which is what asking for that timeout means',
    ],
    [
      fetchDeadlineMs({}),
      25_000,
      'the default fetch budget must be 30 s minus a 5 s margin: smaller than the search margin because a fetch only projects the page it already downloaded, not rank and dedupe a result set',
    ],
    [fetchDeadlineMs({ requestTimeoutMs: 2_000 }), 6_000, 'the fetch budget is not three request timeouts'],
  ];
  for (const [actual, expected, message] of budgets) equal(actual, expected, message);
  ok(internalDeadlineMs({ requestTimeoutMs: 60_000 }) < HOST_TOOL_DEADLINE_MS, 'a search may outlive the host tool deadline');

  for (const query of ['after:2026-11-01 node 新闻', 'before:2026-11-01 node 新闻']) {
    const calls: string[] = [];
    const router = new AutoSearchProvider({
      settings: () =>
        qualitySettings({
          officialDocsEnabled: true,
          newsFreshnessEnabled: true,
          qualityExcludedProviders: ['tavily'],
          searchCacheMaxEntries: 0,
        }),
      providers: {
        anysearch: fakeSearch({ sources: [sourceAt('https://a.example/', { title: 'A' })], truncated: false }, calls, 'anysearch'),
        tavily: stubProvider(
          'tavily',
          async () => {
            calls.push('tavily:search');
            return { sources: [], truncated: false };
          },
          {
            async searchWithDomains() {
              calls.push('tavily:domains');
              return { sources: [], truncated: false };
            },
          },
        ),
      },
    });
    await router.search({ query });
    same(calls, ['anysearch'], `a dated query (${query}) still ran the supplements`);
  }
}

async function d15RemainingMsFloor() {
  const now = Date.now();
  equal(remainingMs(now - 60_000, now), 1, 'a spent budget returned 0 or a negative number');
  equal(remainingMs(now - 1, now), 1, 'a budget one millisecond past due did not floor at 1');
  ok(remainingMs(now + 5_000, now) > 4_000, 'a live budget is not reported in milliseconds');
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const SEARCH_PROVIDERS = ['anysearch', 'keenable', 'tavily', 'exa', 'firecrawl', 'crawl4ai'];

function failingSearchProviders(called: string[], attemptMs = 0) {
  const providers: Record<string, StubProvider> = {};
  for (const name of SEARCH_PROVIDERS) {
    providers[name] = stubProvider(name, async () => {
      called.push(name);
      if (attemptMs > 0) await sleep(attemptMs);
      throw webError(`${name} boom`, 'WEB_PROVIDER_ERROR');
    });
  }
  return providers;
}

function searchSettings(overrides: RouterSettingsFixture = {}) {
  return routerSettings({
    searchMode: 'quality',
    chineseSearchOrder: SEARCH_PROVIDERS,
    defaultSearchOrder: SEARCH_PROVIDERS,
    ...overrides,
  });
}

async function c186SearchHandsInternalDeadlineToRunner() {
  const attemptMs = 250;
  const called: string[] = [];
  const router = new AutoSearchProvider({
    settings: () => searchSettings({ requestTimeoutMs: attemptMs, fastMaxFallbacks: 4 }),
    providers: failingSearchProviders(called, attemptMs),
  });
  let thrown: unknown;
  try {
    await router.search({ query: 'quiet harbor' });
  } catch (error) {
    thrown = error;
  }
  equal(errorCode(thrown), 'WEB_PROVIDER_ERROR', 'the exhausted fast chain did not surface the provider error');
  ok(called.length < SEARCH_PROVIDERS.length, `the chain tried all ${called.length} providers after its internal budget expired`);
}

async function fastAttempts(
  primary: string,
  maxFallbacks: number,
  providersFor: (called: string[]) => Record<string, StubProvider> = failingSearchProviders,
) {
  const called: string[] = [];
  const router = new AutoSearchProvider({
    settings: () =>
      searchSettings({
        searchMode: 'fast',
        requestTimeoutMs: 200,
        fastPrimaryProvider: primary,
        fastMaxFallbacks: maxFallbacks,
      }),
    providers: providersFor(called),
  });
  try {
    const result = await router.search({ query: 'quiet harbor' });
    return { called, sources: result.sources.map((source) => source.url), errorCode: undefined };
  } catch (error) {
    return { called, sources: [], errorCode: errorCode(error) };
  }
}

async function c187FastFallbackCapStandsAlone() {
  same((await fastAttempts('', 0)).called, ['anysearch'], 'fastMaxFallbacks=0 without a primary did not stop after the first backend');
  same((await fastAttempts('', 2)).called, ['anysearch', 'keenable'], 'the fast fallback cap did not remain capped at two attempts');
  same(
    (await fastAttempts('tavily', 1)).called,
    ['tavily', 'anysearch'],
    'a non-empty primary was not promoted before the cap was applied',
  );
  same((await fastAttempts('tavily', 0)).called, ['tavily'], 'fastMaxFallbacks=0 with a primary tried more than the primary');
}

function hangingFetch(_url: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    const fail = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    if (signal?.aborted === true) {
      fail();
      return;
    }
    signal?.addEventListener('abort', fail, { once: true });
  });
}

async function realtimeOutcome(signal: AbortSignal) {
  try {
    const result = await realtimeSearch('北京天气', { requestTimeoutMs: 30_000 }, signal);
    return result === undefined ? 'undefined' : `sources:${result.sources.length}`;
  } catch (error) {
    return `threw:${errorCode(error) ?? (error instanceof Error ? error.name : String(error))}`;
  }
}

async function c188RealtimeDistinguishesInternalDeadlineFromCancel() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = hangingFetch;
  try {
    const caller = new AbortController();
    const expired = AbortSignal.any([caller.signal, AbortSignal.timeout(5)]);
    await sleep(30);
    equal(
      await realtimeOutcome(expired),
      'undefined',
      'an expired internal deadline made a realtime query throw instead of falling back to the normal search',
    );

    const cancelled = new AbortController();
    setTimeout(() => cancelled.abort(new DOMException('caller cancelled', 'AbortError')), 5);
    equal(await realtimeOutcome(cancelled.signal), 'threw:WEB_ABORTED', 'a real caller cancellation was not surfaced as WEB_ABORTED');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function c191FallbackCapCountsOnlyRealAttempts() {
  const called: string[] = [];
  const heads: Array<{ name: string; timeoutMs: number } | undefined> = [];
  const router = new AutoSearchProvider({
    settings: () =>
      searchSettings({
        searchMode: 'fast',
        requestTimeoutMs: 200,
        intentRouting: false,
        fastMaxFallbacks: 1,
        defaultSearchOrder: ['anysearch', 'keenable', 'exa'],
        chineseSearchOrder: ['anysearch', 'keenable', 'exa'],
        anysearch: { enabled: true },
        keenable: { enabled: true },
        exa: { enabled: true },
      }),
    providers: {
      anysearch: stubProvider(
        'anysearch',
        async () => {
          called.push('anysearch');
          throw webError('anysearch should have been skipped', 'WEB_PROVIDER_ERROR');
        },
        { ready: async () => false },
      ),
      keenable: stubProvider('keenable', async (request: RoutedSearchRequestFixture) => {
        called.push('keenable');
        heads.push(request.fastHead);
        throw webError('keenable boom', 'WEB_PROVIDER_ERROR');
      }),
      exa: stubProvider('exa', async (request: RoutedSearchRequestFixture) => {
        called.push('exa');
        heads.push(request.fastHead);
        return { sources: [sourceAt('https://exa.example/')], truncated: false };
      }),
    },
  });
  const result = await router.search({ query: 'quiet harbor' });
  same(called, ['keenable', 'exa'], 'a backend skipped for a missing credential still consumed a fallback slot');
  same(heads[0], { name: 'keenable', timeoutMs: 100 }, 'the head budget did not move to the first ready backend');
  equal(result.sources[0].url, 'https://exa.example/', 'the chain did not reach the backend after the skipped one');
}

async function c192DefaultConfigHonorsFastFallbackCap() {
  const names = SEARCH_PROVIDERS;
  const called: string[] = [];
  const settings = {
    ...resolveSettings({}),
    searchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    requestTimeoutMs: 200,
    defaultSearchOrder: names,
    chineseSearchOrder: names,
    searchCacheMaxEntries: 0,
  };
  const router = new AutoSearchProvider({ settings: () => settings, providers: failingSearchProviders(called) });
  let thrown: unknown;
  try {
    await router.search({ query: 'quiet harbor' });
  } catch (error) {
    thrown = error;
  }
  equal(errorCode(thrown), 'WEB_PROVIDER_ERROR', 'the capped fast chain did not surface the provider error');
  equal(typeof settings.fastMaxFallbacks, 'number', 'the shipped default lost its fast fallback cap');
  same(called, names.slice(0, 2), 'the default fast cap did not stop after the primary and one fallback');
}

async function c192bFastPrimaryOnlyAffectsFastMode() {
  const constrained = 'quiet harbor site:example.com after:2026-01-01 before:2026-01-31';
  const rows: ReadonlyArray<readonly ['auto' | 'quality' | 'fast', string, string, string]> = [
    ['auto', 'tavily', 'quiet harbor', 'anysearch'],
    ['quality', 'keenable', 'quiet harbor', 'anysearch'],
    ['fast', 'tavily', 'quiet harbor', 'tavily'],
    ['auto', 'anysearch', 'quiet harbor site:example.com', 'keenable'],
    ['quality', 'anysearch', 'quiet harbor site:example.com', 'keenable'],
    ['auto', 'exa', 'quiet harbor after:2026-01-01 before:2026-01-31', 'keenable'],
    ['quality', 'exa', 'quiet harbor after:2026-01-01 before:2026-01-31', 'keenable'],
    ['fast', 'anysearch', 'quiet harbor site:example.com', 'anysearch'],
    ['fast', 'exa', 'quiet harbor after:2026-01-01 before:2026-01-31', 'exa'],
    ['auto', 'anysearch', constrained, 'keenable'],
    ['quality', 'anysearch', constrained, 'keenable'],
    ['fast', 'anysearch', constrained, 'anysearch'],
  ];
  const providersFor = (calls: string[]): Record<string, StubProvider> =>
    Object.fromEntries(
      SEARCH_PROVIDERS.map((name): [string, StubProvider] => [
        name,
        fakeSearch(
          { sources: [sourceAt(`https://example.com/${name}`, { publishedAt: '2026-01-15T00:00:00.000Z' })], truncated: false },
          calls,
          name,
        ),
      ]),
    );
  for (const [mode, primary, query, expected] of rows) {
    const calls: string[] = [];
    const router = new AutoSearchProvider({
      settings: () =>
        searchSettings({
          searchMode: mode,
          intentRouting: false,
          fastPrimaryProvider: primary,
          fastMaxFallbacks: 1,
          qualityMaxEngines: 1,
          searchCacheMaxEntries: 0,
        }),
      providers: providersFor(calls),
    });
    const result = await router.search({ query, maxResults: 1 });
    same(calls, [expected], `${mode} ${query} called the wrong providers`);
    same(
      result.sources.map((source) => source.url),
      [`https://example.com/${expected}`],
      `${mode} ${query} returned the wrong sources`,
    );
  }
}

async function c192cFastFallbackCapConsequences() {
  type Outcome = 'ok' | 'fail' | 'skip';
  const providersFor = (outcomes: Readonly<Record<string, Outcome>>) => (called: string[]) => {
    const providers: Record<string, StubProvider> = {};
    for (const [name, outcome] of Object.entries(outcomes)) {
      providers[name] = stubProvider(
        name,
        async () => {
          called.push(name);
          if (outcome === 'fail') throw webError(`${name} boom`, 'WEB_PROVIDER_ERROR');
          return { sources: [sourceAt(`https://${name}.example/`)], truncated: false };
        },
        { ready: async () => outcome !== 'skip' },
      );
    }
    return providers;
  };
  const allFail: Record<string, Outcome> = Object.fromEntries(SEARCH_PROVIDERS.map((name): [string, Outcome] => [name, 'fail']));
  const fallbackOk: Readonly<Record<string, Outcome>> = { keenable: 'fail', anysearch: 'ok' };
  const skippedFallback: Readonly<Record<string, Outcome>> = { keenable: 'skip', anysearch: 'fail', tavily: 'ok' };
  const exhausted: Readonly<Record<string, Outcome>> = { keenable: 'skip', anysearch: 'fail', tavily: 'fail', exa: 'fail' };
  const rows: ReadonlyArray<
    readonly [string, number, Readonly<Record<string, Outcome>>, readonly string[], readonly string[], string | undefined]
  > = [
    ['cap0 all fail', 0, allFail, ['keenable'], [], 'WEB_PROVIDER_ERROR'],
    ['cap1 all fail', 1, allFail, ['keenable', 'anysearch'], [], 'WEB_PROVIDER_ERROR'],
    ['cap5 all fail', 5, allFail, ['keenable', 'anysearch'], [], 'WEB_PROVIDER_ERROR'],
    ['cap1 fallback answers', 1, fallbackOk, ['keenable', 'anysearch'], ['anysearch'], undefined],
    ['cap5 fallback answers', 5, fallbackOk, ['keenable', 'anysearch'], ['anysearch'], undefined],
    ['cap0 skips unavailable primary', 0, { keenable: 'skip', anysearch: 'ok' }, ['anysearch'], ['anysearch'], undefined],
    ['cap1 skips unavailable primary', 1, skippedFallback, ['anysearch', 'tavily'], ['tavily'], undefined],
    ['cap5 skips unavailable primary', 5, skippedFallback, ['anysearch', 'tavily'], ['tavily'], undefined],
    ['cap5 skips unavailable primary and exhausts', 5, exhausted, ['anysearch', 'tavily'], [], 'WEB_PROVIDER_ERROR'],
  ];
  for (const [label, cap, outcomes, expectedCalls, expectedSources, expectedError] of rows) {
    const result = await fastAttempts('keenable', cap, providersFor(outcomes));
    same(result.called, expectedCalls, `${label}: calls`);
    same(
      result.sources,
      expectedSources.map((name) => `https://${name}.example/`),
      `${label}: sources`,
    );
    equal(result.errorCode, expectedError, `${label}: error`);
  }
}

async function c189DirectHttpPrecedesCloudFetch() {
  const routes: string[] = [];
  const providers: FetchProviders = {};
  for (const name of ['http', 'exa']) {
    providers[name] = fetchProviderFixture(name, async (request) => {
      routes.push(name);
      return { url: request.url, status: 200, body: { kind: 'text', content: `${name} body` } };
    });
  }
  const router = new AutoFetchProvider({
    settings: () => routerSettings({ fetchMode: 'fast', fetchOrder: ['exa', 'http'], exa: { fetchEnabled: false } }),
    providers,
  });
  const result = await router.fetch({ url: 'https://example.com/page' }, undefined, { order: ['exa', 'http'] });
  same(routes, ['http'], 'direct HTTP did not run before cloud fetch');
  equal(result.body.content, 'http body', 'the direct HTTP result did not answer the fetch');

  routes.length = 0;
  providers.http.fetch = asFetchCall(async (request) => {
    routes.push('http');
    return { url: request.url, status: 200, body: { kind: 'text', content: '' }, truncated: false };
  });
  const cloud = new AutoFetchProvider({
    settings: () => routerSettings({ fetchMode: 'fast', fetchOrder: ['exa', 'http'] }),
    providers,
  });
  const fallback = await cloud.fetch({ url: 'https://example.com/page' }, undefined, { order: ['exa', 'http'] });
  same(routes, ['http', 'exa'], 'weak direct HTTP did not fall through to the enabled cloud provider');
  equal(fallback.body.content, 'exa body', 'the cloud fallback did not answer after weak direct content');
}

async function d34EnrichmentFetcherUsesDefaultOrder() {
  const response = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const config = {
    searchMode: 'quality',
    fetchMode: 'clean',
    intentRouting: false,
    languageRouting: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: true,
    enrichTopN: 1,
    qualityExcludedProviders: 'keenable,tavily,firecrawl,crawl4ai,exa,zhihu,zhihu-site,http',
    defaultSearchOrder: 'anysearch',
    chineseSearchOrder: 'anysearch',
    fetchOrder: 'exa',
    cleanExtractProviders: 'anysearch',
    cleanFetchOrder: 'anysearch',
    httpEnabled: false,
  };
  const expectedCalls = [
    ['POST', 'https://api.anysearch.com/v1/search', null],
    ['POST', 'https://api.anysearch.com/v1/extract', 'https://93.184.216.34/article'],
  ];
  const assertCalls = (calls: RecordedFetchCall[], label: string) => {
    same(
      calls.map(({ method, url, body }) => [method, url, body?.url ?? null]),
      expectedCalls,
      `the enrichment fetcher did not follow the exact clean-mode fetch sequence for ${label}`,
    );
  };
  const run = async (abortAtExtract: boolean) => {
    const controller = new AbortController();
    let extractSignal: AbortSignal | null | undefined;
    const recorded = await withRecordingFetch(
      async () => {
        const { search } = mountPlugin({ config, credentials: { resolve: async () => undefined } });
        const auto = search.get('auto');
        assert(auto?.search !== undefined, 'auto search provider must be registered');
        try {
          const result = await auto.search({ query: 'deepseek harness', maxResults: 1 }, controller.signal);
          return { result, error: undefined };
        } catch (error) {
          return { result: undefined, error };
        }
      },
      {
        responder(url, init) {
          const target = new URL(url);
          if (target.pathname === '/v1/search') {
            return response({
              code: 0,
              data: { results: [{ url: 'https://93.184.216.34/article', title: 'Synthetic', snippet: 'short' }] },
            });
          }
          if (target.pathname === '/v1/extract') {
            if (abortAtExtract) {
              extractSignal = init?.signal;
              controller.abort(new DOMException('caller cancelled', 'AbortError'));
              throw controller.signal.reason;
            }
            return response({
              code: 0,
              data: { url: 'https://93.184.216.34/article', title: 'Synthetic', content: 'deepseek harness enrichment text '.repeat(40) },
            });
          }
          throw new Error(`D34 unexpected fetch ${url}`);
        },
      },
    );
    return { calls: recorded.calls, ...recorded.value, extractSignal };
  };

  const normal = await run(false);
  assertCalls(normal.calls, 'the normal path');
  equal(normal.error, undefined, 'the normal enrichment search failed');
  assert(normal.result !== undefined, 'the normal enrichment search returned no result');
  same(
    normal.result.sources.map((source) => source.url),
    ['https://93.184.216.34/article'],
    'the normal enrichment search did not return exactly the synthetic source',
  );
  const summary = normal.result.sources[0]?.summary;
  ok(
    typeof summary === 'string' && summary.includes('deepseek harness enrichment text '),
    'the enriched source summary did not include the extracted body fragment',
  );

  const aborted = await run(true);
  assertCalls(aborted.calls, 'the aborted path');
  equal(aborted.extractSignal?.aborted, true, 'the caller cancellation did not reach the enrichment fetch signal');
  equal(errorCode(aborted.error), 'WEB_ABORTED', 'the public enrichment search did not report the expected cancellation');
}
async function c41RetainedOperatorVocabulary() {
  const ids: string[] = PROVIDER_CATALOG.map((entry) => entry.id);
  for (const retired of ['aihot', 'bing', 'github', 'bilibili', 'x', 'xhs']) {
    equal(ids.includes(retired), false, `${retired} remains in the operator catalog`);
  }
  const declared = new Set<string>();
  for (const entry of PROVIDER_CATALOG) {
    for (const operator of entry.operators) declared.add(operator);
  }
  for (const operator of ['site', 'lang', 'date', 'language', 'news']) {
    equal(declared.has(operator), true, `${operator} is declared by no retained provider`);
  }
}

async function c42ZhihuHostRouting() {
  const zhihuHosts = ['zhihu.com', 'www.zhihu.com', 'zhihu.com/', 'zhihu.com/path', 'ZHIHU.COM', 'zhuanlan.zhihu.com'];
  for (const host of zhihuHosts) ok(isZhihuHost(host) === true, `${host} is no longer read as a Zhihu host`);
  for (const host of ['notzhihu.com', 'zhihu.com.evil.com', 'zhihu.co', 'example.com', '', undefined]) {
    ok(isZhihuHost(host) === false, `${host} is wrongly read as a Zhihu host`);
  }
  const runZhihuSearch = async (query: string, settings = ZHIHU_SETTINGS) => {
    const run = await withRecordingFetch(
      async (calls) => {
        const provider = new ZhihuProvider({ settings, resolveKey: fakeResolveKey() });
        const result = await provider.search({ query, maxResults: 4 });
        return { calls, result };
      },
      {
        responder: () =>
          new Response(JSON.stringify({ Code: 0, Message: 'success', Data: { Items: [] } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      },
    );
    return run.value;
  };
  const siteQueries = ['www.zhihu.com', 'ZHIHU.COM', 'zhuanlan.zhihu.com', 'm.zhihu.com'];
  for (const host of siteQueries) {
    const settings = ZHIHU_SETTINGS();
    const before = JSON.stringify(settings.zhihu);
    const { calls } = await runZhihuSearch(`site:${host} 怎么评价 DeepSeek`, () => settings);
    const paths = calls.map((call) => new URL(call.url).pathname);
    same(paths, ['/api/v1/content/zhihu_search'], `site:${host} did not switch this request to Zhihu site search`);
    equal(new URL(calls[0].url).searchParams.get('Filter'), null, `site:${host} still sent a host filter to site search`);
    equal(new URL(calls[0].url).searchParams.get('Query'), '怎么评价 DeepSeek', `site:${host} left the operator in the query text`);
    equal(JSON.stringify(settings.zhihu), before, 'the search mutated the user settings instead of routing this request only');
  }
  for (const [host, expected] of [
    ['github.com', 'host=="github.com"'],
    ['zhihu.com.evil.com', 'host=="zhihu.com.evil.com"'],
    ['notzhihu.com', 'host=="notzhihu.com"'],
  ]) {
    const settings = ZHIHU_SETTINGS();
    const { calls } = await runZhihuSearch(`site:${host} node timeout`, () => settings);
    const global = calls.find((call) => new URL(call.url).pathname.endsWith('/global_search'));
    assert(global !== undefined, `site:${host} left global search, so the suffix match is too loose`);
    equal(new URL(global.url).searchParams.get('Filter'), expected, `site:${host} built the wrong host filter`);
    equal(new URL(global.url).searchParams.get('Query'), 'node timeout', `site:${host} left the operators in the query text`);
  }
  const dated = await runZhihuSearch('site:zhihu.com after:2026-01-01 怎么评价 DeepSeek');
  same(
    dated.calls.map((call) => new URL(call.url).pathname),
    ['/api/v1/content/zhihu_search'],
    'a dated Zhihu site query left site search',
  );
  equal(
    new URL(dated.calls[0].url).searchParams.get('Query'),
    '怎么评价 DeepSeek',
    'a dated Zhihu site query kept the operators in the text',
  );
  ok(/after:|before:.*not applied|date/iu.test(dated.result.content ?? ''), 'the dropped date operator was not reported on the result');
}

async function c43KeenableExaOperators() {
  const keenableSettings = (): KeenableSettings => ({
    ...resolveSettings(),
    keenable: { ...resolveSettings().keenable, baseURL: 'https://keenable.gate.invalid' },
  });
  const lookalike = JSON.stringify({
    results: [
      { title: 'root', url: 'https://github.com/a' },
      { title: 'io', url: 'https://github.io/a' },
      { title: 'lookalike', url: 'https://github.com.evil.example/a' },
      { title: 'prefix', url: 'https://mygithub.com/a' },
    ],
  });
  const builds: Array<[string, (settings: () => KeenableSettings) => KeenableProvider]> = [
    ['Keenable', (settings) => new KeenableProvider({ settings, resolveKey: fakeResolveKey() })],
  ];
  for (const [name, build] of builds) {
    const settings = keenableSettings;
    const run = await withRecordingFetch(
      async (calls) => {
        const provider = build(settings);
        const result = await provider.search({ query: 'site:github.com after:2026-01-01 before:2026 deepseek', maxResults: 3 });
        return { calls, result };
      },
      { responder: () => new Response(lookalike, { status: 200, headers: { 'content-type': 'application/json' } }) },
    );
    const body = run.value.calls[0].body;
    assert(body !== undefined, `${name} must send a JSON body`);
    equal(body.query, 'deepseek', `${name} left an operator it translated in the query text`);
    same(
      run.value.result.sources.map((source) => source.url),
      ['https://github.com/a'],
      `${name} kept a lookalike host, so the site filter is not a domain-suffix match`,
    );
    ok(
      body.site === 'github.com' || JSON.stringify(body.includeDomains) === '["github.com"]',
      `${name} did not translate site: into a request parameter`,
    );
  }

  const mapped = mapExaMcpSearch('Title: Example\nURL: https://example.com/result\nPublished: N/A\nAuthor: N/A\nHighlights:\nresult');
  same(
    mapped.sources.map((source) => source.url),
    ['https://example.com/result'],
    'Exa MCP result mapping lost the source',
  );
}

async function c44OperatorStrippingAtEveryConstructionPoint() {
  const probe = 'deepseek site:example.com lang:zh after:2026-01-01 before:2026-06-30';
  const bodyQuery = (call: RecordedFetchCall): unknown => {
    assert(call.body !== undefined, 'search request must carry a JSON body');
    return call.body.query;
  };
  const points: OperatorPoint[] = [
    {
      name: 'anysearch.search',
      run: () => rawSearch('anysearch', { query: probe, maxResults: 5 }),
      payload: bodyQuery,
      translated: [],
    },
    {
      name: 'keenable.search',
      run: () => rawSearch('keenable', { query: probe, maxResults: 5 }),
      payload: bodyQuery,
      translated: ['site', 'date'],
    },
    {
      name: 'tavily.search',
      run: () => rawSearch('tavily', { query: probe, maxResults: 5 }),
      payload: bodyQuery,
      translated: ['site', 'lang', 'date'],
    },
    {
      name: 'tavily.searchWithDomains',
      run: () => rawSearchWithDomains('tavily', { query: 'deepseek site:github.com', maxResults: 3 }, ['github.com']),
      payload: bodyQuery,
      translated: ['site'],
    },
    {
      name: 'firecrawl.search',
      run: () => rawSearch('firecrawl', { query: probe, maxResults: 5 }),
      payload: bodyQuery,
      translated: ['site', 'lang', 'date'],
    },
    {
      name: 'tinyfish.search',
      run: () => rawSearch('tinyfish', { query: probe, maxResults: 5 }),
      payload: (call) => new URL(call.url).searchParams.get('query'),
      translated: ['site', 'lang', 'date'],
    },
    {
      name: 'zhihu.search(global)',
      run: () =>
        new ZhihuProvider({ settings: ZHIHU_SETTINGS, resolveKey: fakeResolveKey() }).search({
          query: 'site:github.com after:2026-01-01 node timeout',
          maxResults: 4,
        }),
      payload: (call) => new URL(call.url).searchParams.get('Query'),
      translated: ['site', 'date'],
    },
    {
      name: 'zhihu-site.search',
      run: () =>
        new ZhihuSiteProvider({ settings: ZHIHU_SETTINGS, resolveKey: fakeResolveKey() }).search({
          query: 'site:zhihu.com 怎么评价 DeepSeek',
          maxResults: 4,
        }),
      payload: (call) => new URL(call.url).searchParams.get('Query'),
      translated: ['site'],
    },
  ];
  for (const point of points) {
    const run = await withRecordingFetch(
      async (calls) => {
        await point.run();
        return calls;
      },
      { responder: () => new Response(JSON_BODY, { status: 200, headers: { 'content-type': 'application/json' } }) },
    );
    ok(run.calls.length > 0, `${point.name} sent no request`);
    const reading = point.payload(run.calls[0], run.calls);
    const readingText = typeof reading === 'string' ? reading : '';
    ok(typeof reading === 'string', `${point.name} sent no query field this gate can read`);
    for (const operator of point.translated) {
      ok(!new RegExp(`(?:^|\\s)${operator}:`, 'u').test(readingText), `${point.name} left ${operator}: in the query it sent`);
    }
  }
  const stripped: Array<[string, QuerySyntaxFixture, string, string]> = [
    ['deepseek harness', { site: undefined, after: undefined }, 'deepseek harness', 'a query can change without operators'],
    ['deepseek site:github.com harness', { site: 'github.com' }, 'deepseek harness', 'site: no longer leaves the query text'],
    [
      'deepseek site:github.com after:2026-01-01 before:2026-06-30',
      { site: 'github.com', after: '2026-01-01', before: '2026-06-30' },
      'deepseek',
      'the date operators no longer leave the query text',
    ],
    ['site:github.com', { site: 'github.com' }, 'site:github.com', 'a query that is only operators lost its fallback'],
  ];
  for (const [query, operators, expected, message] of stripped)
    same(queryWithoutOperators(query, asQuerySyntax(operators)), expected, message);
  const notes: Array<[string, QuerySyntaxFixture, readonly OperatorKind[], string | undefined, string]> = [
    [
      'AnySearch',
      { site: 'example.com' },
      ['lang'],
      'Note: AnySearch search takes no site: filter, so site: was not applied to this request.',
      'the operator note no longer names the dropped operator',
    ],
    [
      'AnySearch',
      { site: 'example.com', after: '2026-01-01', before: '2026-06-30' },
      ['lang'],
      'Note: AnySearch search takes no site:, after: and before: filter, so site:, after: and before: were not applied to this request.',
      'the operator note no longer lists every dropped operator',
    ],
    [
      'Tavily',
      { site: 'example.com', lang: 'zh', after: '2026-01-01' },
      ['site', 'lang', 'date'],
      undefined,
      'a fully applied request still carries a note',
    ],
  ];
  for (const [name, operators, supported, expected, message] of notes)
    equal(operatorNote(name, asQuerySyntax(operators), supported), expected, message);
}

const PROBES = {
  site: 'DeepSeek site:example.com',
  date: 'DeepSeek after:2026-01-01',
  lang: 'DeepSeek lang:ja',
  language: 'DeepSeek 搜索引擎',
  news: 'DeepSeek 最新 发布 新闻',
};

const OPERATOR_WIRE: Partial<Record<string, Partial<Record<string, OperatorWireRow>>>> = {
  anysearch: { language: { probe: PROBES.language, field: 'language', value: 'zh' } },
  keenable: {
    site: { probe: PROBES.site, field: 'site', value: 'example.com' },
    date: { probe: PROBES.date, field: 'published_after', value: '2026-01-01' },
  },
  tavily: {
    site: { probe: PROBES.site, field: 'include_domains', value: 'example.com' },
    lang: { probe: PROBES.lang, field: 'language', value: 'ja' },
    date: { probe: PROBES.date, field: 'start_date', value: '2026-01-01' },
    language: { probe: PROBES.language, field: 'language', value: 'zh' },
    news: { probe: PROBES.news, field: 'topic', value: 'news' },
  },
  firecrawl: {
    site: { probe: PROBES.site, field: 'includeDomains', value: 'example.com' },
    date: { probe: PROBES.date, field: 'tbs', value: '01/01/2026' },
    news: { probe: PROBES.news, field: 'sources', value: 'news' },
  },
  tinyfish: {
    site: { probe: PROBES.site, field: 'include_domains', value: 'example.com' },
    lang: { probe: PROBES.lang, field: 'language', value: 'ja' },
    date: { probe: PROBES.date, field: 'after_date', value: '2026-01-01' },
    language: { probe: PROBES.language, field: 'language', value: 'zh' },
    news: { probe: PROBES.news, field: 'domain_type', value: 'news' },
  },
  exa: {
    site: { probe: PROBES.site, applied: false },
    date: { probe: PROBES.date, applied: false },
  },
  zhihu: {
    site: { probe: PROBES.site, field: 'Filter', value: 'host=="example.com"' },
    date: { probe: PROBES.date, field: 'Filter', value: 'publish_time>=1767225600' },
    news: { probe: PROBES.news, field: 'SearchDB', value: 'realtime' },
  },
};

async function c46DeclaredOperatorReachesRequest() {
  const operatorKinds: readonly OperatorVocabulary[] = ['site', 'date', 'lang', 'language', 'news'];
  for (const kind of operatorKinds) {
    const declaring = PROVIDER_CATALOG.filter((entry) => entry.operators.some((operator) => operator === kind));
    ok(declaring.length > 0, `no provider declares the ${kind} operator, so the map is stale`);
    for (const entry of declaring) {
      const row = OPERATOR_WIRE[entry.id]?.[kind];
      assert(row !== undefined, `${entry.id} declares ${kind} but the wire map has no row for it`);
      if (entry.id === 'exa') {
        ok('applied' in row && row.applied === false, `Exa row for ${kind} must be marked as unsupported`);
        continue;
      }
      assert('field' in row && 'value' in row, `${entry.id} ${kind} row must declare field and value`);
      const run = await withRecordingFetch(
        async (calls) => {
          await rawSearch(entry.id, { query: row.probe, maxResults: 5 });
          return calls;
        },
        { responder: () => new Response(JSON_BODY, { status: 200, headers: { 'content-type': 'application/json' } }) },
      );
      ok(run.calls.length > 0, `${entry.id} sent no request for ${row.probe}`);
      const call = run.calls[0];
      const reading =
        call.body !== undefined && call.body[row.field] !== undefined
          ? JSON.stringify(call.body[row.field])
          : (new URL(call.url).searchParams.get(row.field) ?? '');
      ok(reading.includes(row.value), `${entry.id} does not send ${kind} as ${row.field}=${row.value} (read ${reading})`);
    }
  }
}

async function c45SingleDateBoundaryImplementation() {
  const rows: Array<[DateBoundaryArgs, string | undefined, string]> = [
    [['2026'], '2026-01-01', 'a bare year no longer bounds at its first day'],
    [['2026', { endOfPeriod: true }], '2026-12-31', 'a bare year no longer bounds at its last day'],
    [['2026-02-28'], '2026-02-28', 'a full date was rewritten'],
    [[undefined], undefined, 'an absent value produced a boundary'],
    [[20260101], undefined, 'a number produced a boundary'],
  ];
  for (const [args, expected, message] of rows) equal(dateBoundary(...args), expected, message);
}

async function c47RetiredSiteAdaptersFallThrough() {
  for (const table of [SEARCH_ROLES.zh, SEARCH_ROLES.en]) {
    for (const row of Object.values(table)) {
      assert(row !== undefined, 'search role rows must be defined');
      ok(!row.quality.includes('x'), 'X joined a quality role row');
      ok(!row.quality.includes('xhs'), 'Xiaohongshu joined a quality role row');
      for (const retired of ['aihot', 'bing', 'bilibili', 'github']) {
        ok(!row.quality.includes(retired), `${retired} joined a quality role row`);
      }
      if (row.fast !== null) ok(!row.fast.includes('x'), 'X joined a fast role row');
      if (row.fast !== null) ok(!row.fast.includes('xhs'), 'Xiaohongshu joined a fast role row');
      if (row.fast !== null) {
        for (const retired of ['aihot', 'bing', 'bilibili', 'github']) {
          ok(!row.fast.includes(retired), `${retired} joined a fast role row`);
        }
      }
    }
  }
  for (const [key, order] of Object.entries(DEFAULT_SEARCH_ORDERS)) {
    ok(!order.includes('x'), `X joined ${key}`);
    ok(!order.includes('xhs'), `Xiaohongshu joined ${key}`);
    for (const retired of ['aihot', 'bing', 'bilibili', 'github']) {
      ok(!order.includes(retired), `${retired} joined ${key}`);
    }
  }
  const providerIds: readonly string[] = PROVIDER_IDS;
  for (const retired of ['x', 'xhs', 'aihot', 'bing', 'bilibili', 'github']) {
    equal(providerIds.includes(retired), false, `the removed ${retired} provider is still registered`);
  }
  equal(Object.hasOwn(DEFAULT_SETTINGS, 'xTools'), false, 'removed X settings still exist');
  equal(Object.hasOwn(DEFAULT_SETTINGS, 'xhsTools'), false, 'removed Xiaohongshu settings still exist');

  const makeRouter = (mode: string) => {
    const trails = recordingSink();
    const requests: Array<{ name: string; request: WebSearchRequest }> = [];
    const recordingProvider = (name: string, result: WebSearchResult) => {
      const provider = fakeSearch(result, [], name);
      return {
        ...provider,
        async search(request: WebSearchRequest, signal?: AbortSignal) {
          requests.push({ name, request });
          return provider.search(request, signal);
        },
      };
    };
    return {
      trails,
      requests,
      router: new AutoSearchProvider({
        settings: () =>
          routerSettings({
            searchMode: mode,
            intentRouting: true,
            defaultSearchOrder: ['keenable', 'anysearch'],
            chineseSearchOrder: ['keenable', 'anysearch'],
            keenable: { enabled: true },
            anysearch: { enabled: true },
          }),
        providers: {
          keenable: recordingProvider('keenable', {
            sources: [sourceAt('https://x.com/post'), sourceAt('https://xiaohongshu.com/post')],
            truncated: false,
          }),
          anysearch: recordingProvider('anysearch', {
            sources: [sourceAt('https://anysearch.example/')],
            truncated: false,
          }),
        },
        debug: trails.debug,
      }),
    };
  };
  const tried = (sink: ReturnType<typeof recordingSink>) =>
    sink.trails.find((trail) => trail.fields?.capability === 'search')?.fields?.tried ?? [];
  for (const query of ['site:x.com AI', 'site:xiaohongshu.com AI']) {
    const { router, trails, requests } = makeRouter('fast');
    const result = await router.search({ query });
    same(
      result.sources.map((source) => source.url),
      [query.startsWith('site:x.com ') ? 'https://x.com/post' : 'https://xiaohongshu.com/post'],
      'only on-site results should survive',
    );
    same(tried(trails), ['keenable'], `${query} skipped the ordinary fast head`);
    same(
      requests.map(({ name }) => name),
      ['keenable'],
      `${query} used a removed dedicated provider`,
    );
    equal(requests[0].request.query, query, `${query} was rewritten before ordinary search`);
  }
  for (const query of ['site:x.com AI', 'site:xiaohongshu.com AI']) {
    const { router, trails, requests } = makeRouter('quality');
    await router.search({ query });
    ok(tried(trails).length > 0, `${query} called no ordinary quality provider`);
    ok(
      requests.every(({ name }) => ['keenable', 'anysearch'].includes(name)),
      `${query} reached a removed dedicated provider`,
    );
    ok(
      requests.every(({ request }) => request.query === query),
      `${query} was not passed unchanged to every ordinary provider`,
    );
  }
  equal(
    parseQuerySyntax('site:x.com.evil.com AI').site,
    'x.com.evil.com',
    'the site value of a lookalike host is no longer read as a host',
  );
  for (const key of ['bilibiliTools', 'xTools', 'xhsTools', 'siliconflow']) {
    equal(Object.hasOwn(DEFAULT_SETTINGS, key), false, `removed ${key} settings still exist`);
  }
}

async function c51FirecrawlDateShapes() {
  const dropped = ['3 months ago', '2026-11-30junk', '2026-13-45', '', 'yesterday'];
  for (const date of dropped) {
    const result = mapFirecrawlSearch({ success: true, data: { news: [{ title: 'N', url: 'https://n.example/1', snippet: 's', date }] } });
    equal(result.sources[0].publishedAt, undefined, `the relative or malformed date ${JSON.stringify(date)} became publishedAt`);
  }
  for (const date of ['2026-11-30', '2026-11-30T08:00:00.000Z']) {
    const result = mapFirecrawlSearch({ success: true, data: { news: [{ title: 'N', url: 'https://n.example/2', snippet: 's', date }] } });
    equal(result.sources[0].publishedAt, date, `the complete ISO date ${date} was dropped`);
  }
  const mapped = mapFirecrawlSearch({
    success: true,
    data: { web: [{ title: 'F', url: 'https://f.example/', description: 'description' }] },
  });
  equal(mapped.sources[0].snippet, 'description', 'a web result lost its description');
  let threw: unknown;
  try {
    mapFirecrawlSearch({ success: false, error: 'bad request' });
  } catch (error) {
    threw = error;
  }
  ok(threw !== undefined && /bad request/u.test(errorText(threw)), 'a failed Firecrawl envelope no longer throws its message');
}

async function c52ResearchDepthDerivation() {
  const scenarios: Array<[string, boolean]> = [
    ['2026年11月 AI 行业新闻', false],
    ['DeepSeek Harness 最新版本', false],
    ['BGE 向量模型怎么用', true],
    ['react useEffect 报错', true],
    ['how to configure nginx', true],
    ['quiet harbor', false],
    ['怎么做红烧肉', false],
    ['为什么天空是蓝色的', false],
    ['react 教程', true],
  ];
  const now = Date.now();
  const defaultBudget = Number(resolveSettings().enrichTopN);
  const configuredFive = Number(resolveSettings({ enrichTopN: 5 }).enrichTopN);
  for (const [query, doubled] of scenarios) {
    equal(researchDepth(query, defaultBudget, now), doubled ? 2 : 1, `default researchDepth(${query})`);
    equal(researchDepth(query, configuredFive, now), doubled ? 10 : 5, `configured researchDepth(${query})`);
  }
  const zeroBudget = Number(resolveSettings({ enrichTopN: 0 }).enrichTopN);
  equal(researchDepth('react useEffect 报错', zeroBudget, now), 0, 'a zero budget became a positive one');
  equal(researchDepth(undefined, defaultBudget, now), 1, 'a missing query changed the default budget');
}

async function officialDocsRow({ queryHits, hasOfficialSource, withSite, withDate }: OfficialDocsInput, options: OfficialDocsOptions = {}) {
  const supplement: string[] = [];
  const query = `${queryHits ? 'node.js fs promises' : 'quiet harbor'}${withSite ? ' site:example.com' : ''}${withDate ? ' after:2026-01-01' : ''}`;
  const sources =
    options.sources ??
    (hasOfficialSource ? [sourceAt('https://nodejs.org/api/fs.html')] : [sourceAt('https://stackoverflow.com/questions/1')]);
  const settings = () =>
    qualitySettings({
      officialDocsEnabled: options.enabled ?? true,
      anysearch: { enabled: true },
      tavily: { enabled: true },
      searchCacheMaxEntries: 0,
    });
  const providers = {
    anysearch: fakeSearch({ sources, truncated: false }, [], 'anysearch'),
    tavily: stubProvider('tavily', async () => ({ sources: [], truncated: false }), {
      async searchWithDomains() {
        supplement.push('official-docs');
        return { sources: options.supplementSources ?? [], truncated: false };
      },
    }),
  };
  const engine = makeEngine({ settings, providers, candidateOrder: ['anysearch'] });
  await engine.search({ query, maxResults: 10 });
  return supplement;
}

async function c48OfficialDocsFourConditions() {
  let rows = 0;
  for (const queryHits of [true, false]) {
    for (const hasOfficialSource of [true, false]) {
      for (const withSite of [true, false]) {
        for (const withDate of [true, false]) {
          const expected = queryHits && !hasOfficialSource && !withSite && !withDate;
          const supplement = await officialDocsRow({ queryHits, hasOfficialSource, withSite, withDate });
          equal(
            supplement.length,
            expected ? 1 : 0,
            `official-docs supplement with queryHits=${queryHits} hasOfficialSource=${hasOfficialSource} withSite=${withSite} withDate=${withDate}`,
          );
          rows += 1;
        }
      }
    }
  }
  equal(rows, 16, 'the official-docs truth table did not cover all sixteen rows');
  const disabled = await officialDocsRow(
    { queryHits: true, hasOfficialSource: false, withSite: false, withDate: false },
    { enabled: false },
  );
  equal(disabled.length, 0, 'officialDocsEnabled: false did not switch the supplement off');
  const deprecated = await officialDocsRow(
    { queryHits: true, hasOfficialSource: false, withSite: false, withDate: false },
    {
      sources: [sourceAt('https://nodejs.org/download/release/v8.0.0/')],
      supplementSources: [sourceAt('https://nodejs.org/api/fs.html')],
    },
  );
  equal(deprecated.length, 1, 'a deprecated Node.js page counted as an existing official source');
}

async function newsFreshnessRow({
  enabled,
  isNews,
  isAi,
  withDate,
  freshCount,
}: {
  enabled: boolean;
  isNews: boolean;
  isAi: boolean;
  withDate: boolean;
  freshCount: number;
}) {
  const supplement: string[] = [];
  const base = isNews ? (isAi ? '2026年11月 AI 行业新闻' : '2026年11月 行业新闻') : 'quiet harbor';
  const query = `${base}${withDate ? ' after:2026-01-01' : ''}`;
  const publishedAt = new Date().toISOString();
  const sources = Array.from({ length: Math.max(freshCount, 1) }, (_, index) =>
    sourceAt(`https://www.sohu.com/a/${index + 1}`, { publishedAt: index < freshCount ? publishedAt : '2020-01-01T00:00:00Z' }),
  );
  const settings = () =>
    qualitySettings({
      newsFreshnessEnabled: enabled,
      keenable: { enabled: true },
      anysearch: { enabled: true },
      tavily: { enabled: true },
      qualityMaxEngines: 1,
      qualityExcludedProviders: ['anysearch'],
      searchCacheMaxEntries: 0,
    });
  const providers = {
    keenable: fakeSearch({ sources, truncated: false }, [], 'keenable'),
    anysearch: fakeSearch({ sources: [], truncated: false }, [], 'anysearch'),
    tavily: stubProvider('tavily', async () => {
      supplement.push('news-freshness');
      return { sources: [sourceAt('https://www.sohu.com/a/fresh', { publishedAt })], truncated: false };
    }),
  };
  await makeEngine({ settings, providers }).search({ query, maxResults: 10 });
  return supplement;
}

async function c49NewsFreshnessFiveGates() {
  let rows = 0;
  for (const enabled of [true, false]) {
    for (const isNews of [true, false]) {
      for (const isAi of [true, false]) {
        for (const withDate of [true, false]) {
          for (const freshCount of [0, 3]) {
            const expected = enabled && isNews && !isAi && !withDate && freshCount < 3;
            const supplement = await newsFreshnessRow({ enabled, isNews, isAi, withDate, freshCount });
            equal(
              supplement.length,
              expected ? 1 : 0,
              `news supplement with enabled=${enabled} isNews=${isNews} isAi=${isAi} withDate=${withDate} fresh=${freshCount}`,
            );
            rows += 1;
          }
        }
      }
    }
  }
  equal(rows, 32, 'the news-freshness truth table did not cover all thirty-two rows');
  equal(NEWS_FRESHNESS_MIN_DATED, 3, 'the fresh-source threshold changed');

  const publishedAt = new Date().toISOString();
  const supplementUrl = 'https://www.sohu.com/a/fresh';
  const fresh = (url: string, extra: Record<string, unknown> = {}) => sourceAt(url, { publishedAt, ...extra });
  const runCase = async ({ query, groups, languageRouting = false }: NewsCaseInput) => {
    const calls: string[] = [];
    const settings = () =>
      qualitySettings({
        newsFreshnessEnabled: true,
        languageRouting,
        keenable: { enabled: true },
        anysearch: { enabled: true },
        tavily: { enabled: true },
        qualityMaxEngines: query.includes('site:') ? 1 : 2,
        searchCacheMaxEntries: 0,
      });
    const providers = {
      keenable: fakeSearch({ sources: groups.keenable ?? [], truncated: false }, [], 'keenable'),
      anysearch: fakeSearch({ sources: groups.anysearch ?? [], truncated: false }, [], 'anysearch'),
      tavily: {
        id: 'tavily',
        available: () => true,
        ready: async () => true,
        async search() {
          calls.push('news-freshness');
          return { sources: [sourceAt(supplementUrl, { publishedAt })], truncated: false };
        },
      },
    };
    const outcome = await makeEngine({ settings, providers }).search({ query, maxResults: 10 });
    return { calls, outcome };
  };

  const duplicate = await runCase({
    query: '2026年11月 行业新闻',
    groups: {
      keenable: [fresh('https://www.sohu.com/a/story?utm_source=keenable'), fresh('https://www.sohu.com/a/other')],
      anysearch: [fresh('https://www.sohu.com/a/story#fragment')],
    },
  });
  assert(duplicate.outcome !== undefined, 'the news supplement query must return a result');
  equal(duplicate.calls.length, 1, 'two normalized news URLs did not trigger the supplement');
  same(
    duplicate.outcome.sources.map((source) => source.url),
    ['https://www.sohu.com/a/story#fragment', supplementUrl, 'https://www.sohu.com/a/other'],
    'the news supplement did not appear after cross-provider URL deduplication',
  );

  const cases: Array<[string, number, string, TestSource[], boolean?]> = [
    [
      'three independent URLs',
      0,
      '2026年11月 行业新闻',
      [fresh('https://www.sohu.com/a/one'), fresh('https://www.sohu.com/a/two'), fresh('https://www.sohu.com/a/three')],
    ],
    [
      'language filter',
      1,
      'November 2026 industry news',
      [
        fresh('https://www.reuters.com/technology/one'),
        fresh('https://www.sohu.com/a/one'),
        fresh('https://www.sohu.com/a/two'),
        fresh('https://www.sohu.com/a/three'),
      ],
      true,
    ],
    [
      'language fallback',
      1,
      'November 2026 industry news',
      [
        fresh('https://www.sohu.com/a/one'),
        fresh('https://www.sohu.com/a/two'),
        fresh('https://www.sohu.com/a/three'),
        fresh('https://example.com/old', { title: '旧闻', publishedAt: '2020-01-01T00:00:00Z' }),
      ],
      true,
    ],
    ['site filter', 1, '2026年11月 行业新闻 site:reuters.com', [fresh('https://www.sohu.com/a/one'), fresh('https://www.sohu.com/a/two')]],
  ];
  for (const [label, expected, query, sources, languageRouting = false] of cases) {
    const { calls } = await runCase({ query, groups: { keenable: sources }, languageRouting });
    equal(calls.length, expected, `news ${label} case`);
  }
}

async function c50SupplementFailuresDegrade() {
  const officialFailing = makeEngine({
    settings: () => qualitySettings({ officialDocsEnabled: true }),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://stackoverflow.com/questions/1')], truncated: false }, [], 'keenable'),
      tavily: stubProvider('tavily', null, {
        async searchWithDomains() {
          throw new Error('tavily down');
        },
      }),
    },
  });
  const kept = await officialFailing.search({ query: 'node.js fs promises', maxResults: 10 });
  assert(kept !== undefined, 'a failing official-docs supplement discarded the whole search');
  same(
    kept.sources.map((source) => source.url),
    ['https://stackoverflow.com/questions/1'],
    'a failing supplement lost the merged sources',
  );

  const newsFailing = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://www.sohu.com/a/free')], truncated: false }, [], 'keenable'),
      tavily: stubProvider('tavily', async () => {
        throw new Error('tavily down');
      }),
    },
  });
  const news = await newsFailing.search({ query: '2026年11月 行业新闻', maxResults: 10 });
  assert(news !== undefined, 'a failing news supplement discarded the whole search');
  same(
    news.sources.map((source) => source.url),
    ['https://www.sohu.com/a/free'],
    'a failing news supplement lost the free sources',
  );

  const exhausted = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      keenable: fakeSearch(undefined, [], 'keenable', { fail: true }),
      anysearch: fakeSearch(undefined, [], 'anysearch', { fail: true }),
      zhihu: fakeSearch(undefined, [], 'zhihu', { fail: true }),
    },
  });
  equal(await exhausted.search({ query: '普通查询' }, undefined), undefined, 'an all-failed quality search did not return undefined');
}

async function c55SiteRecheckAndSupplementTrail() {
  const dropping = makeEngine({
    settings: () => qualitySettings({ qualityMaxEngines: 5 }),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://github.com/deepseek-ai/DeepSeek-V3')], truncated: false }, [], 'keenable'),
      anysearch: fakeSearch(
        {
          sources: [sourceAt('https://github.com/deepseek-ai/DeepSeek-R1'), sourceAt('https://deepseek-harness.github.io/guide')],
          truncated: false,
        },
        [],
        'anysearch',
      ),
    },
  });
  const outcome = await dropping.search({ query: 'deepseek harness site:github.com', maxResults: 10 });
  assert(outcome !== undefined, 'site filtering must return a result');
  same(
    outcome.sources.map((source) => source.url),
    ['https://github.com/deepseek-ai/DeepSeek-V3', 'https://github.com/deepseek-ai/DeepSeek-R1'],
    'the merge step let an off-domain source through a site: query',
  );

  const emptyNarrowing = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      anysearch: fakeSearch({ sources: [sourceAt('https://deepseek-harness.github.io/guide')], truncated: false }, [], 'anysearch'),
    },
  });
  const narrowed = await emptyNarrowing.search({ query: 'deepseek harness site:github.com', maxResults: 10 });
  same(narrowed?.sources, [], 'a fully filtered site: result kept an off-domain source');
  ok(narrowed?.content?.includes('站外') === true, 'a fully filtered site: result dropped the exclusion explanation');

  const runOfficialDocsTrail = async (
    supplementSources: TestSource[],
    settingsOverrides: RouterSettingsFixture = {},
    firstSourceUrl = 'https://stackoverflow.com/questions/8752138',
  ): Promise<TrailFields> => {
    const sink = recordingSink();
    const engine = makeEngine({
      settings: () => qualitySettings({ officialDocsEnabled: true, ...settingsOverrides }),
      providers: {
        keenable: fakeSearch({ sources: [sourceAt(firstSourceUrl)], truncated: false }, [], 'keenable'),
        tavily: stubProvider('tavily', null, {
          async searchWithDomains() {
            return { sources: supplementSources, truncated: false };
          },
        }),
      },
      debug: sink.debug,
    });
    await engine.search({ query: 'node.js fs promises', maxResults: 10 });
    const trail = sink.trails.find((entry) => entry.fields?.capability === 'search');
    assert(trail?.fields !== undefined, 'the official-docs search must record trail fields');
    return trail.fields;
  };
  const emptyTrail = await runOfficialDocsTrail([]);
  same(emptyTrail.tried, ['keenable', 'tavily', 'official-docs'], 'a supplement that ran and found nothing left the trail');
  same(emptyTrail.answered, ['keenable'], 'a zero-yield supplement was recorded as an answerer');

  const answeredTrail = await runOfficialDocsTrail([sourceAt('https://nodejs.org/api/fs.html')]);
  same(answeredTrail.tried, ['keenable', 'tavily', 'official-docs'], 'the official-docs supplement left the trail');
  same(answeredTrail.answered, ['keenable', 'official-docs'], 'the official-docs supplement was not recorded as an answerer');

  const skippedTrail = await runOfficialDocsTrail([], { tavily: { enabled: false } }, 'https://stackoverflow.com/questions/1');
  same(skippedTrail.tried, ['keenable'], 'a supplement skipped before any call was recorded as tried');
}

async function d28NewsYearTableRebuilds() {
  const june2026 = Date.UTC(2026, 5, 1);
  const june2027 = Date.UTC(2027, 5, 1);
  const lastYear = classifyIntent('2025 行业盘点', june2026);
  equal(lastYear, 'news', 'the previous year no longer counts as a news year in the year it follows');
  const twoYearsBack = classifyIntent('2025 行业盘点', june2027);
  ok(twoYearsBack !== 'news', 'the news year table did not rebuild after the year rolled over');
  const currentInTwoYears = classifyIntent('2026 行业盘点', june2027);
  equal(currentInTwoYears, 'news', 'the year the table rebuilt from no longer counts as news');
  const current = classifyIntent('2026 行业盘点', june2026);
  equal(current, 'news', 'the current year does not count as a news year');
  const stale = classifyIntent('2019 行业盘点', june2026);
  ok(stale !== 'news', 'a year outside the two-year window counts as news');
}

async function d18ProviderOrder() {
  const urls = ['example.org/a', 'example.org/b', 'example.org/c', 'docs.python.org/api', 'www.reuters.com/news'].map(
    (path) => 'https://' + path,
  );
  const providers = {
    keenable: fakeSearch({ sources: urls.map((url) => sourceAt(url)), truncated: false }, [], 'keenable'),
  };
  const settings = () => qualitySettings({ newsFreshnessEnabled: false, officialDocsEnabled: false });
  for (const query of ['quiet harbor', 'industry news']) {
    const result = await makeEngine({ settings, providers }).search({ query, maxResults: urls.length });
    assert(result !== undefined, `${query} must return a result`);
    same(
      result.sources.map(({ url }) => url),
      urls,
      query + ' changed the provider order',
    );
  }
  const extra = ['https://example.org/a?utm_source=test', 'https://other.example/2'];
  const anysearch = fakeSearch({ sources: extra.map((url) => sourceAt(url)), truncated: false }, [], 'anysearch');
  const merged = await makeEngine({ settings, providers: { ...providers, anysearch } }).search({ query: 'quiet harbor', maxResults: 4 });
  assert(merged !== undefined, 'the merged search must return a result');
  same(
    merged.sources.map(({ url }) => url),
    [extra[0], extra[1], urls[1], urls[2]],
    'deduplication must preserve round-robin order',
  );
  equal(merged.truncated, true, 'the merged list must be truncated after deduplication');
}

async function d19TruncatedFromCandidateCount() {
  const sources = Array.from({ length: 12 }, (_, index) => sourceAt(`https://freshgreens.net/log-${index}`));
  for (const enrichEnabled of [false, true]) {
    const engine = makeEngine({
      settings: () => qualitySettings({ enrichEnabled, enrichTopN: 1 }),
      providers: { keenable: fakeSearch({ sources, truncated: false }, [], 'keenable') },
      fetcher: enrichEnabled ? { fetch: async () => ({ body: { kind: 'text', content: 'short' } }) } : undefined,
    });
    const outcome = await engine.search({ query: 'quiet harbor', maxResults: 5 });
    assert(outcome !== undefined, 'the truncated search must return a result');
    equal(outcome.sources.length, 5, 'the engine returned the wrong number of sources');
    equal(outcome.truncated, true, `truncated is not derived from candidates > target (enrichEnabled=${enrichEnabled})`);
  }
  const few = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://a.example/'), sourceAt('https://b.example/')], truncated: false }, [], 'keenable'),
    },
  });
  const outcome = await few.search({ query: 'quiet harbor', maxResults: 5 });
  assert(outcome !== undefined, 'the untruncated search must return a result');
  equal(outcome.truncated, false, 'a result set under the target is still reported as truncated');
}

function prose(count: number) {
  return Array.from({ length: count }, (_, index) => `The orbital station log entry number ${index} recorded the daily supply run.`).join(
    '\n',
  );
}

function pageFetcher(content: string): SourceFetcher {
  return asSourceFetcher({ fetch: async () => ({ body: { kind: 'text', content } }) });
}

async function d23EnrichmentThresholds() {
  const source = [sourceAt('https://freshgreens.net/log', { title: 'Garden log', summary: 'old' })];
  const shortBody = await enrichSources({
    sources: source,
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5 },
    fetcher: pageFetcher('Orbital station log is empty today.'),
    now: Date.now(),
  });
  equal(shortBody[0], source[0], 'a body under 200 characters still replaced the summary');

  const shortSummary = await enrichSources({
    sources: source,
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5, enrichSummaryMinChars: 1, enrichSummaryMaxChars: 400 },
    fetcher: pageFetcher(prose(30)),
    now: Date.now(),
  });
  equal(shortSummary[0], source[0], 'a candidate summary under 200 characters still replaced the summary');

  const first = await enrichSources({
    sources: source,
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5 },
    fetcher: pageFetcher(prose(60)),
    now: Date.now(),
  });
  const firstSummary = first[0]?.summary;
  assert(firstSummary !== undefined, 'a long body must produce a summary');
  ok(firstSummary !== 'old', 'a long body no longer replaces the summary at all');
  const sameLength = 'y'.repeat(firstSummary.length);
  const equalLength = await enrichSources({
    sources: [sourceAt('https://freshgreens.net/log', { title: 'Garden log', summary: sameLength })],
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5 },
    fetcher: pageFetcher(prose(60)),
    now: Date.now(),
  });
  ok(equalLength[0].summary === sameLength, 'a summary of equal length replaced the original, so the rule is not strictly-longer');
  const requested: string[] = [];
  const pages = [599, 600, 601].map((length) => sourceAt(`https://freshgreens.net/${length}`, { summary: 'x'.repeat(length) }));
  const results = await enrichSources({
    sources: pages,
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 3, enrichSummaryMinChars: 200, enrichSummaryMaxChars: 600 },
    fetcher: asSourceFetcher({
      async fetch({ url }) {
        requested.push(url);
        return { body: { kind: 'text', content: 'y'.repeat(600) } };
      },
    }),
    now: Date.now(),
  });
  same(requested, [pages[0].url], 'fetch only when a longer summary can fit');
  equal(results[0].summary, 'y'.repeat(600), 'one extra character still qualifies');
  equal(results[1], pages[1], 'preserve sources at the limit');
  equal(results[2], pages[2], 'preserve sources above the limit');

  const nanBound = await enrichSources({
    sources: source,
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5, enrichSummaryMinChars: Number.NaN },
    fetcher: pageFetcher(prose(400)),
    now: Date.now(),
  });
  const nanSummary = nanBound[0]?.summary;
  ok(
    nanSummary !== undefined && nanSummary !== 'old' && nanSummary.length <= 1_500,
    'a NaN min bound must fall back to the module default: every NaN comparison is false, so an untruncated summary would pass the acceptance ladder and overwrite the provider summary',
  );
}

async function d24NewsNumbers() {
  equal(NEWS_FRESHNESS_WINDOW_DAYS, 7, 'the freshness window changed');
  equal(NEWS_FRESHNESS_MIN_DATED, 3, 'the fresh-source threshold changed');
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
  equal(countFreshSources([sourceAt('https://a.example/', { publishedAt: now })], Date.now()), 1, 'a source published now is not fresh');
  equal(
    countFreshSources([sourceAt('https://a.example/', { publishedAt: old })], Date.now()),
    0,
    'a source older than the window is still fresh',
  );
  equal(countFreshSources([sourceAt('https://a.example/')], Date.now()), 0, 'a source without a date is counted as fresh');
}

async function c82RoleTablesResolveRetainedProviders() {
  const searchProviders = providersWithCapability('search');
  for (const table of [SEARCH_ROLES.zh, SEARCH_ROLES.en]) {
    for (const row of Object.values(table)) {
      assert(row !== undefined, 'search role rows must be defined');
      for (const id of row.quality) {
        ok(providerEntry(id) !== undefined, `${id} sits in a quality role row without a catalog entry`);
        ok(searchProviders.includes(id), `${id} sits in a quality role row but cannot search`);
      }
      if (row.fast === null) continue;
      for (const id of row.fast) {
        ok(providerEntry(id) !== undefined, `${id} sits in a fast role row without a catalog entry`);
        ok(searchProviders.includes(id), `${id} sits in a fast role row but cannot search`);
      }
    }
  }
}

async function c83ChineseRowsKeepZhihu() {
  ok(SEARCH_ROLES.zh['chinese-community'].quality.includes('zhihu'), 'the Chinese community row lost Zhihu');
  ok(SEARCH_ROLES.en.general.quality.includes('zhihu') === false, 'the English general row gained Zhihu');
  equal(SEARCH_ROLES.zh['ai-news'].quality[0], 'anysearch', 'the Chinese AI-news row no longer leads with AnySearch');
  equal(SEARCH_ROLES.en['ai-news'].quality[0], 'anysearch', 'the English AI-news row no longer leads with AnySearch');
  equal(
    searchRole('zh', 'chinese-community'),
    SEARCH_ROLES.zh['chinese-community'],
    'the Chinese community intent no longer maps to its own row',
  );
  equal(
    searchRole('en', 'chinese-community'),
    SEARCH_ROLES.en['chinese-community'],
    'the English community intent no longer maps to its own row',
  );
}

async function c84DefaultOrdersEndWithPaidTail() {
  const tails: Record<string, readonly string[]> = {
    chineseSearchOrder: paidSearchFallback(),
    defaultSearchOrder: paidSearchFallback(),
    fetchOrder: paidFetchFallback(),
    cleanFetchOrder: paidFetchFallback(),
  };
  const fetchProviders = providersWithCapability('fetch');
  for (const [key, order] of Object.entries(DEFAULT_SEARCH_ORDERS)) {
    const tail = tails[key];
    assert(tail !== undefined, `${key} must declare a paid tail`);
    same(Object.keys(tails), Object.keys(DEFAULT_SEARCH_ORDERS), `${key} has no declared paid tail`);
    same(order.slice(-tail.length).toSorted(), tail.toSorted(), `${key} does not end with its catalog paid tail`);
    for (const id of order.slice(0, -tail.length)) {
      const tier = providerEntry(id)?.tier;
      ok(tier !== undefined && ['free', 'keyless'].includes(tier), `${key} puts ${id} (tier ${tier}) before the paid tail`);
    }
  }
  for (const id of DEFAULT_SEARCH_ORDERS.fetchOrder) ok(fetchProviders.includes(id), `${id} in fetchOrder cannot fetch`);
  for (const id of DEFAULT_SEARCH_ORDERS.cleanFetchOrder) ok(fetchProviders.includes(id), `${id} in cleanFetchOrder cannot fetch`);
}

async function c85RetainedOrderPreservesZhihu() {
  for (const [key, order] of [
    ['chineseSearchOrder', DEFAULT_SEARCH_ORDERS.chineseSearchOrder],
    ['defaultSearchOrder', DEFAULT_SEARCH_ORDERS.defaultSearchOrder],
  ]) {
    ok(order.indexOf('anysearch') < order.indexOf('keenable'), `${key} no longer places AnySearch before Keenable`);
    ok(order.indexOf('keenable') < order.indexOf('exa'), `${key} no longer places Keenable before Exa`);
  }
  equal(DEFAULT_SEARCH_ORDERS.chineseSearchOrder.includes('zhihu'), true, 'the Chinese order lost Zhihu');
  equal(DEFAULT_SEARCH_ORDERS.defaultSearchOrder.includes('zhihu'), false, 'the default order gained Zhihu');
}

async function c86OrdersDeriveFromRoleTable() {
  const resolved = resolveSettings();
  equal(resolved.searchMode, 'auto', 'the default search mode moved away from auto');
  equal(resolved.fetchOrder[0], 'http', 'public pages should try direct HTTP first');
  const called: string[] = [];
  const providers: Record<string, StubProvider> = {};
  for (const entry of PROVIDER_CATALOG) {
    providers[entry.id] = stubProvider(entry.id, async () => {
      called.push(entry.id);
      return { sources: [sourceAt('https://first.example/')], truncated: false };
    });
  }
  const router = new AutoSearchProvider({ settings: () => resolved, providers });
  await router.search({ query: 'DeepSeek 插件开发' });
  equal(called[0], resolved.chineseSearchOrder[0], 'default Chinese routing did not start from the resolved Chinese order');
  called.length = 0;
  await router.search({ query: 'quiet harbor news' });
  equal(called[0], resolved.defaultSearchOrder[0], 'default English routing did not start from the resolved default order');
}

async function c87SixCellOrderTable() {
  const called: string[] = [];
  const make = (settings: RouterSettings) =>
    new AutoSearchProvider({
      settings: () => settings,
      providers: {
        keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, called, 'keenable'),
        anysearch: fakeSearch({ sources: [sourceAt('https://anysearch.example/')], truncated: false }, called, 'anysearch'),
        zhihu: fakeSearch({ sources: [sourceAt('https://zhihu.example/')], truncated: false }, called, 'zhihu'),
        exa: fakeSearch({ sources: [sourceAt('https://exa.example/')], truncated: false }, called, 'exa'),
        tavily: fakeSearch({ sources: [sourceAt('https://tavily.example/')], truncated: false }, called, 'tavily'),
      },
    });
  const providerSettingsFor = {
    keenable: { enabled: true },
    anysearch: { enabled: true },
    zhihu: { enabled: true },
    exa: { enabled: true },
    tavily: { enabled: true },
  };
  const cell = async (label: string, settings: RouterSettings, query: string, expectedFirst: string) => {
    called.length = 0;
    await make({ ...settings, ...providerSettingsFor }).search({ query });
    same(called.slice(0, 1), [expectedFirst], `the ${label} cell routed to the wrong provider chain`);
  };
  const settingsOrders = ['keenable', 'anysearch'];
  const flippedSearches = ['anysearch', 'zhihu'];
  const cells: Array<[string, RouterSettings, string, string]> = [
    [
      'fast / intentRouting off / Chinese',
      routerSettings({ searchMode: 'fast', intentRouting: false, chineseSearchOrder: settingsOrders, defaultSearchOrder: flippedSearches }),
      'DeepSeek 插件开发',
      'keenable',
    ],
    [
      'fast / intentRouting off / English',
      routerSettings({ searchMode: 'fast', intentRouting: false, chineseSearchOrder: settingsOrders, defaultSearchOrder: flippedSearches }),
      'quiet harbor',
      'anysearch',
    ],
    [
      'fast / intentRouting on / general intent',
      routerSettings({ searchMode: 'fast', intentRouting: true, chineseSearchOrder: settingsOrders, defaultSearchOrder: settingsOrders }),
      'quiet harbor',
      'keenable',
    ],
    [
      'fast / intentRouting on / technical intent',
      routerSettings({ searchMode: 'fast', intentRouting: true, chineseSearchOrder: settingsOrders, defaultSearchOrder: settingsOrders }),
      'react useEffect 闭包陷阱',
      'anysearch',
    ],
    [
      'fast / intentRouting on / AI news',
      routerSettings({ searchMode: 'fast', intentRouting: true, chineseSearchOrder: settingsOrders, defaultSearchOrder: settingsOrders }),
      '2026年11月 AI 行业新闻',
      'anysearch',
    ],
    [
      'quality / general',
      qualitySettings({ officialDocsEnabled: false, newsFreshnessEnabled: false, enrichEnabled: false }),
      'quiet harbor',
      'anysearch',
    ],
  ];
  for (const [label, settings, query, expectedFirst] of cells) await cell(label, settings, query, expectedFirst);
  equal(called.includes('zhihu'), false, 'quality general routing unexpectedly called Zhihu');
}

async function c88CatalogOrderIsRegistrationOrder() {
  const providers = createProviders({ settings: () => resolveSettings(), resolveKey: asKeyResolver(fakeResolveKey()) });
  same(Object.keys(providers), PROVIDER_IDS, 'the registered provider order drifted from the catalog order');
  for (const id of PROVIDER_IDS) ok(providers[id] !== undefined, `${id} is in the catalog but never registered`);
}

async function c90RoutingIsPure() {
  const variants = [
    resolveSettings(),
    { ...resolveSettings(), chineseSearchOrder: ['tavily', 'exa'], defaultSearchOrder: ['exa', 'tavily'] },
    { ...resolveSettings(), intentRouting: false },
  ];
  const queries = ['DeepSeek 插件开发', '怎么评价 DeepSeek', '2026年11月 AI 最新新闻', 'Node.js fetch timeout', 'USD CNY exchange rate'];
  const outputs = (query: string, settings: RouterSettings) => {
    const intent = classifyIntent(query, Date.now());
    return { intent, fastOrder: fastOrder(query, settings, intent), qualityPair: qualityPair(query, intent) };
  };
  const baseline = variants.map((settings) => {
    const pristine = JSON.stringify(settings);
    const snapshot = queries.map((query) => outputs(query, settings));
    equal(JSON.stringify(settings), pristine, 'routing mutated the settings it was handed');
    return structuredClone(snapshot);
  });
  const originalNow = Date.now;
  const originalRandom = Math.random;
  let tick = 0;
  Date.now = () => 1_800_000_000_000 + (tick += 1) * 79_193;
  Math.random = () => 0.123_456_789;
  try {
    variants.forEach((settings, variantIndex) => {
      queries.forEach((query, queryIndex) => {
        same(
          outputs(query, settings),
          baseline[variantIndex][queryIndex],
          `routing output for ${query} depends on the clock or randomness`,
        );
      });
    });
  } finally {
    Date.now = originalNow;
    Math.random = originalRandom;
  }
  for (const settings of variants) {
    for (const query of queries) {
      same(outputs(query, settings), outputs(query, settings), `routing output for ${query} is not stable across calls`);
    }
  }
}

async function c91TechnicalVocabulary() {
  const positives = [
    'react',
    'vue',
    'css grid',
    'sql 索引',
    'docker compose',
    'k8s 部署',
    'nginx 配置',
    'git rebase',
    'regex 语法',
    'useMemo 依赖',
  ];
  for (const query of positives) ok(isTechnicalQuery(query) === true, `${query} is no longer technical`);
  for (const query of ['digital marketing tips', 'a success story', 'recommend a restaurant', 'legitimate business', '这个数字怎么读']) {
    ok(isTechnicalQuery(query) === false, `${query} is wrongly technical, so a short word lost its word boundary`);
  }
  equal(classifyIntent('react useEffect 闭包陷阱', Date.now()), 'technical', 'a front-end query no longer classifies as technical');
  equal(classifyIntent('docker compose 网络', Date.now()), 'technical', 'an ops query no longer classifies as technical');
  for (const query of ['这个数字怎么读', 'recommend a restaurant', '今天天气怎么样']) {
    ok(classifyIntent(query, Date.now()) !== 'technical', `${query} wrongly classifies as technical`);
  }
  ok(wantsGithub('facebook/react') === true, 'a repo slug no longer routes to GitHub');
  ok(wantsGithub('input/output format') === false, 'a generic slash pair wrongly routes to GitHub');
  ok(wantsGithub('node.js/utf-8') === false, 'a file path wrongly routes to GitHub');
  ok(isTechnicalQuery('user manual') === false, 'a lowercase use-prefixed word triggered the hook branch');
  ok(looksLikeErrorText('ERR_MODULE_NOT_FOUND') === true, 'a Node ERR_ error code no longer reads as an error');
  ok(wantsGithub('utf-8') === false, 'a standard spec id wrongly routes to GitHub');
  ok(wantsGithub('dsh-reach') === true, 'a bare package name no longer routes to GitHub');
}

async function c580AutoAvailabilityUsesEnabledProviders() {
  const ids = ['anysearch', 'keenable', 'exa', 'tinyfish', 'crawl4ai'];
  const makeRouter = (enabledId: string) => {
    const providers = Object.fromEntries(
      ids.map((id) => [
        id,
        stubProvider(id, async () => ({ sources: [], truncated: false }), {
          available: () => id === enabledId,
        }),
      ]),
    );
    const settings = routerSettings({
      searchMode: 'auto',
      anysearch: { enabled: enabledId === 'anysearch' },
      keenable: { enabled: enabledId === 'keenable' },
      exa: { enabled: enabledId === 'exa' },
      tinyfish: { enabled: enabledId === 'tinyfish' },
      'crawl4ai': { enabled: enabledId === 'crawl4ai' },
    });
    return new AutoSearchProvider({ settings: () => settings, providers });
  };
  for (const id of ['tinyfish', 'crawl4ai']) {
    const router = makeRouter(id);
    equal(router.available(), true, `only ${id} enabled must keep auto search available`);
    equal(await router.ready(), true, `only ${id} enabled must keep auto search ready`);
  }
  equal(makeRouter('none').available(), false, 'auto search must stay unavailable when every search provider is disabled');
}

function qualityProviderSettings(enabledIds: string[]) {
  const enabledKeys = new Set(enabledIds.map((id) => settingsKeyForProvider(id)));
  const keys = [...new Set(providersWithCapability('search').map((id) => settingsKeyForProvider(id)))];
  return Object.fromEntries(keys.map((key) => [key, { enabled: enabledKeys.has(key) }]));
}

function qualitySearchStubs(calls: string[]) {
  return Object.fromEntries(
    providersWithCapability('search').map((id, index) => [
      id,
      fakeSearch({ sources: [sourceAt(`https://example.com/${index + 1}`)], truncated: false }, calls, id),
    ]),
  );
}

function onlyQualitySearchSettings(enabledIds: string[], overrides: RouterSettingsFixture = {}) {
  return qualitySettings({
    intentRouting: true,
    languageRouting: true,
    ...qualityProviderSettings(enabledIds),
    ...overrides,
  });
}

async function qualityTechnicalSearch(enabledIds: string[], overrides: RouterSettingsFixture = {}) {
  const calls: string[] = [];
  const outcome = await makeEngine({
    settings: () => onlyQualitySearchSettings(enabledIds, overrides),
    providers: qualitySearchStubs(calls),
  }).search({ query: 'react useEffect 闭包陷阱', maxResults: 10 });
  return { calls, outcome };
}

async function qualityRequestBound() {
  for (const fail of [false, true]) {
    for (const limit of [1, 2]) {
      const calls: string[] = [];
      const names = ['anysearch', 'keenable'];
      const settings = onlyQualitySearchSettings(names, { qualityMaxEngines: limit });
      const providers = Object.fromEntries(names.map((id) => [id, fakeSearch({ sources: [], truncated: false }, calls, id, { fail })]));
      const router = new AutoSearchProvider({ settings: () => settings, providers });
      const result = await router.search({ query: 'quiet harbor' }).catch(() => undefined);
      same(calls, names.slice(0, limit), 'failed or empty quality responses must not repeat a provider or exceed the configured limit');
      if (!fail) equal(result?.sources.length, 0, 'an empty answer must remain an empty answer');
      else equal(result, undefined, 'failed sources did not produce a successful search');
    }
  }
}

async function cloudAttemptedSkipBound() {
  const names = ['anysearch', 'keenable', 'exa', 'firecrawl', 'tinyfish'];
  for (const [fetchMode, status, expected] of [
    ['fast', 429, ['keenable']],
    ['fast', 401, ['keenable', 'exa']],
    ['fast', 403, ['keenable']],
    ['auto', 429, ['keenable', 'exa']],
    ['quality', 429, ['keenable', 'exa', 'firecrawl']],
  ] satisfies [string, number, string[]][]) {
    const calls: string[] = [];
    const settings = routerSettings({ fetchMode, fetchOrder: names, cleanExtractProviders: names });
    const providers = Object.fromEntries(
      names.map((id) => [
        id,
        fetchProviderFixture(id, async () => {
          if (id === 'anysearch') throw new ProviderSkipError('unconfigured');
          calls.push(id);
          throw new ProviderSkipError('already called', {
            attempted: true,
            status,
            code: status === 429 ? 'WEB_RATE_LIMITED' : 'WEB_PROVIDER_ERROR',
            message: 'rejected',
          });
        }),
      ]),
    );
    const router = new AutoFetchProvider({ settings: () => settings, providers });
    const result = await router.fetch({ url: 'https://example.com/page' }, undefined, { order: names }).catch(() => undefined);
    equal(result, undefined, 'a rejected cloud call returned content');
    same(calls, expected, `${fetchMode} must count attempted skips and ignore providers skipped before dispatch`);
  }
}

async function qualitySupplementReadinessErrors() {
  const failures = [Object.assign(new Error('cancelled'), { name: 'AbortError' }), webError('cancelled', 'WEB_ABORTED')];
  for (const failure of failures) {
    for (const point of ['available', 'ready'] as const) {
      const calls: string[] = [];
      const settings = qualitySettings({
        qualityMaxEngines: 1,
        officialDocsEnabled: true,
        newsFreshnessEnabled: true,
        intentRouting: false,
        languageRouting: false,
      });
      const providers = {
        anysearch: fakeSearch({ sources: [sourceAt('https://example.com/a')], truncated: false }, calls, 'anysearch'),
        tavily: stubProvider(
          'tavily',
          async () => {
            calls.push('news');
            return { sources: [], truncated: false };
          },
          {
            async searchWithDomains() {
              calls.push('domains');
              return { sources: [], truncated: false };
            },
            ...(point === 'available'
              ? {
                  available: () => {
                    throw failure;
                  },
                }
              : {
                  ready: async () => {
                    throw failure;
                  },
                }),
          },
        ),
      };
      const router = new AutoSearchProvider({ settings: () => settings, providers });
      const result = await router.search({ query: 'python docs release news', maxResults: 5 });
      ok(result !== undefined && result.sources.length > 0, `${point} ${failure.name} must preserve the main result`);
      same(calls, ['anysearch'], `${point} ${failure.name} must not dispatch a supplement request`);
    }
  }
}

async function qualitySupplementCallerCancellation() {
  const failure = new Error('provider failed after caller cancellation');
  for (const supplement of ['official-docs', 'news-freshness'] as const) {
    for (const point of ['available', 'ready', 'dispatch'] as const) {
      const controller = new AbortController();
      const calls: string[] = [];
      const cancel = () => controller.abort(new DOMException('caller cancelled', 'AbortError'));
      const settings = qualitySettings({
        qualityMaxEngines: 1,
        officialDocsEnabled: supplement === 'official-docs',
        newsFreshnessEnabled: supplement === 'news-freshness',
        intentRouting: true,
        languageRouting: true,
      });
      const extra: ProviderStubExtra = {};
      if (point === 'available') {
        extra.available = () => {
          cancel();
          throw failure;
        };
      } else if (point === 'ready') {
        extra.ready = async () => {
          cancel();
          throw failure;
        };
      }
      if (supplement === 'official-docs') {
        extra.searchWithDomains = async () => {
          calls.push('domains');
          if (point === 'dispatch') {
            cancel();
            throw failure;
          }
          return { sources: [], truncated: false };
        };
      }
      const providers = {
        anysearch: fakeSearch(
          {
            sources: [
              supplement === 'official-docs'
                ? sourceAt('https://stackoverflow.com/questions/1')
                : sourceAt('https://www.sohu.com/a/free', { publishedAt: '2020-01-01T00:00:00Z' }),
            ],
            truncated: false,
          },
          calls,
          'anysearch',
        ),
        tavily: stubProvider(
          'tavily',
          supplement === 'news-freshness'
            ? async () => {
                calls.push('news');
                if (point === 'dispatch') {
                  cancel();
                  throw failure;
                }
                return { sources: [], truncated: false };
              }
            : null,
          extra,
        ),
      };
      const router = new AutoSearchProvider({ settings: () => settings, providers });
      let thrown: unknown;
      try {
        await router.search(
          {
            query: supplement === 'official-docs' ? 'node.js fs promises' : '2026年11月 行业新闻',
            maxResults: 5,
          },
          controller.signal,
        );
      } catch (error) {
        thrown = error;
      }
      equal(errorCode(thrown), 'WEB_ABORTED', `${supplement} ${point} must preserve caller cancellation`);
      equal(
        calls.includes('domains') || calls.includes('news'),
        point === 'dispatch',
        `${supplement} ${point} must only dispatch the supplement when the provider call starts`,
      );
    }

    for (const point of ['available', 'ready', 'dispatch'] as const) {
      const controller = new AbortController();
      const calls: string[] = [];
      const cancel = () => controller.abort(new DOMException('caller cancelled', 'AbortError'));
      const settings = qualitySettings({
        qualityMaxEngines: 1,
        officialDocsEnabled: supplement === 'official-docs',
        newsFreshnessEnabled: supplement === 'news-freshness',
        intentRouting: true,
        languageRouting: true,
      });
      const extra: ProviderStubExtra = {};
      if (point === 'available') {
        extra.available = () => {
          cancel();
          return false;
        };
      } else if (point === 'ready') {
        extra.ready = async () => {
          cancel();
          return false;
        };
      }
      if (supplement === 'official-docs') {
        extra.searchWithDomains = async () => {
          calls.push('domains');
          if (point === 'dispatch') cancel();
          return { sources: [{ url: 'https://docs.python.org/', title: 'Python' }], truncated: false };
        };
      }
      const providers = {
        anysearch: fakeSearch(
          {
            sources: [
              supplement === 'official-docs'
                ? sourceAt('https://stackoverflow.com/questions/1')
                : sourceAt('https://www.sohu.com/a/free', { publishedAt: '2020-01-01T00:00:00Z' }),
            ],
            truncated: false,
          },
          calls,
          'anysearch',
        ),
        tavily: stubProvider(
          'tavily',
          supplement === 'news-freshness'
            ? async () => {
                calls.push('news');
                if (point === 'dispatch') cancel();
                return { sources: [{ url: 'https://news.example/item', title: 'News' }], truncated: false };
              }
            : null,
          extra,
        ),
      };
      const router = new AutoSearchProvider({ settings: () => settings, providers });
      let thrown: unknown;
      try {
        await router.search(
          {
            query: supplement === 'official-docs' ? 'node.js fs promises' : '2026年11月 行业新闻',
            maxResults: 5,
          },
          controller.signal,
        );
      } catch (error) {
        thrown = error;
      }
      equal(
        errorCode(thrown),
        'WEB_ABORTED',
        `${supplement} ${point} must preserve caller cancellation when the provider succeeds or reports not ready`,
      );
      equal(
        calls.includes('domains') || calls.includes('news'),
        point === 'dispatch',
        `${supplement} ${point} must not dispatch a supplement before readiness`,
      );
    }
  }
}

async function cleanFetchCandidatesAreUnique() {
  const calls: string[] = [];
  const names = ['keenable', 'anysearch', 'exa'];
  const settings = routerSettings({
    fetchMode: 'clean',
    http: { enabled: false },
    keenable: { enabled: false },
    anysearch: { enabled: false },
    exa: { enabled: true },
    tavily: { enabled: true },
    firecrawl: { enabled: true },
    crawl4ai: { enabled: false },
    tinyfish: { enabled: false },
    zhihu: { enabled: false },
    cleanExtractProviders: names,
    fallbackFailureClasses: ['unknown'],
    cleanFetchOrder: ['http', ...names, 'tavily', 'firecrawl', 'crawl4ai', 'tinyfish'],
  });
  const providers = Object.fromEntries(
    ['exa', 'tavily', 'firecrawl'].map((id) => [
      id,
      fetchProviderFixture(id, async () => {
        calls.push(id);
        if (id === 'exa') throw webError('exa failed', 'WEB_PROVIDER_ERROR');
        return { url: 'https://example.com/', statusCode: 200, body: { kind: 'text', content: 'clean content' }, truncated: false };
      }),
    ]),
  );
  const router = new AutoFetchProvider({ settings: () => settings, providers });
  same(router.defaultOrder(settings), ['http', 'exa', 'tavily', 'firecrawl'], 'clean candidates must preserve order without duplicates');
  const result = await router.fetch({ url: 'https://example.com/' });
  same(calls, ['exa', 'tavily'], 'clean fallback must not spend a second attempt on the same provider');
  ok(result.body.content === 'clean content', 'the next clean provider must still read the page');
}

async function credentialCacheInputs() {
  const names = ['anysearch', 'keenable', 'tavily'];
  const reads: string[] = [];
  let concurrent = 0;
  let high = 0;
  const slots = ['first', 'second'];
  const resolveKey = Object.assign(async () => undefined, {
    all: async (reference: string | undefined) => {
      reads.push(reference ?? '');
      concurrent += 1;
      high = Math.max(concurrent, high);
      await Promise.resolve();
      concurrent -= 1;
      return reference === 'CACHE_KEENABLE' ? slots : ['value-' + reference];
    },
  });
  const calls: string[] = [];
  const settings = routerSettings({
    ...Object.fromEntries(
      names.map((id) => [
        id,
        {
          ...providerSettings(DEFAULT_SETTINGS, id),
          enabled: true,
          apiKeyEnv: 'CACHE_' + id.toUpperCase(),
          searchEnabled: id !== 'anysearch',
        },
      ]),
    ),
    defaultSearchOrder: names,
  });
  const providers = Object.fromEntries(
    names.map((id) => [id, fakeSearch({ sources: [sourceAt('https://example.org/' + id)], truncated: false }, calls, id)]),
  );
  const router = new AutoSearchProvider({ settings: () => settings, providers, resolveKey });
  await router.search({ query: 'quiet harbor' });
  await router.search({ query: 'quiet harbor' });
  same(
    reads,
    ['CACHE_KEENABLE', 'CACHE_TAVILY', 'CACHE_KEENABLE', 'CACHE_TAVILY'],
    'do not read the disabled capability, recheck active accounts on a cache hit',
  );
  equal(high, 2, 'resolve different provider identities concurrently');
  equal(calls.length, 1, 'consistent accounts should reuse the first search');
  slots.reverse();
  await router.search({ query: 'quiet harbor' });
  equal(calls.length, 2, 'a new first account must not reuse the previous result');
  slots.push('first');
  await router.search({ query: 'quiet harbor' });
  equal(calls.length, 2, 'a duplicate slot must not change the effective account order');
}

async function qualityTerminalFailure() {
  for (const code of ['WEB_PRIVATE_URL', 'WEB_INVALID_URL', 'WEB_ABORTED']) {
    for (const names of [['keenable'], ['anysearch', 'keenable'], ['anysearch', 'keenable', 'tinyfish']]) {
      const calls: string[] = [];
      const sink = recordingSink();
      const settings = onlyQualitySearchSettings(names, { defaultSearchOrder: names, qualityMaxEngines: 4 });
      const terminal = webError('stop', code);
      const providers = {
        anysearch: fakeSearch({ sources: [], truncated: false }, calls, 'anysearch'),
        keenable: fakeSearch(
          () => {
            throw terminal;
          },
          calls,
          'keenable',
        ),
        tinyfish: fakeSearch({ sources: [sourceAt('https://tinyfish.example/hit')], truncated: false }, calls, 'tinyfish'),
      };
      const router = new AutoSearchProvider({ settings: () => settings, providers, debug: sink.debug });
      const outcome = await router.search({ query: 'quiet harbor' }).then(() => 'resolved', errorCode);
      equal(outcome, code, 'the public quality search must surface a terminal failure from the initial batch');
      const expected = names.length === 1 ? ['keenable'] : ['anysearch', 'keenable'];
      same(calls, expected, 'a terminal provider must stop further requests');
      equal(sink.trails.length, 1, 'a stopped quality search must record one trail');
      same(sink.trails[0]?.fields, { capability: 'search', tried: expected, answered: [] }, 'report only the attempted batch');
    }
  }
}

async function qualityEmptyFailure() {
  for (const code of ['recoverable', 'WEB_PRIVATE_URL', 'WEB_ABORTED']) {
    const calls: string[] = [];
    const names = ['anysearch', 'tinyfish'];
    const settings = onlyQualitySearchSettings(names, {
      defaultSearchOrder: names,
      qualityMaxEngines: 4,
    });
    const providers = {
      anysearch: fakeSearch({ sources: [], truncated: false }, calls, 'anysearch'),
      tinyfish: fakeSearch(
        () => {
          if (code === 'recoverable') throw new Error('failed');
          throw webError('stopped', code);
        },
        calls,
        'tinyfish',
      ),
    };
    const router = new AutoSearchProvider({ settings: () => settings, providers });
    const result = await router.search({ query: 'quiet harbor' }).then(
      (r) => r.sources.length,
      (e: unknown) => (e && typeof e === 'object' && 'code' in e ? e.code : 'unknown'),
    );
    same(calls, names, 'do not retry a provider when an empty result is supplemented');
    equal(
      result,
      code === 'recoverable' ? 0 : code,
      'a failed supplement may preserve an empty answer but must not swallow a terminal error',
    );
  }
}

async function qualityEmptySupplement() {
  for (const limit of [1, 4]) {
    const calls: string[] = [];
    const names = ['anysearch', 'tinyfish'];
    const settings = onlyQualitySearchSettings(names, { defaultSearchOrder: names, qualityMaxEngines: limit });
    const providers = {
      anysearch: fakeSearch({ sources: [], truncated: false }, calls, 'anysearch'),
      tinyfish: fakeSearch({ sources: [sourceAt('https://tinyfish.example/hit')], truncated: false }, calls, 'tinyfish'),
    };
    const router = new AutoSearchProvider({ settings: () => settings, providers });
    const answer = await router.search({ query: 'quiet harbor' });
    same(calls, limit === 1 ? ['anysearch'] : names, 'quality should spend the remaining budget on the untried source');
    equal(answer.sources.length, limit === 1 ? 0 : 1, 'honor an empty result only after trying eligible sources');
  }
}

async function qualityNoDuplicateNews() {
  for (const empty of [true, false]) {
    const calls: string[] = [];
    const names = ['keenable', 'tavily'];
    const settings = onlyQualitySearchSettings(names, { newsFreshnessEnabled: true, qualityMaxEngines: 4 });
    const providers = Object.fromEntries(
      names.map((id) => [
        id,
        fakeSearch(
          {
            sources: empty && id === 'tavily' ? [] : [sourceAt('https://www.sohu.com/a/old', { publishedAt: '2020-01-01T00:00:00Z' })],
            truncated: false,
          },
          calls,
          id,
        ),
      ]),
    );
    const router = new AutoSearchProvider({ settings: () => settings, providers });
    await router.search({ query: '2026年11月 行业新闻' });
    equal(calls.filter((name) => name === 'tavily').length, 1, 'do not repeat identical Tavily news query');
  }
}

async function qualityAttemptedSkipBound() {
  const calls: string[] = [];
  const names = ['tinyfish', 'crawl4ai', 'firecrawl', 'tavily'];
  const settings = onlyQualitySearchSettings(names, { defaultSearchOrder: names, qualityMaxEngines: 4 });
  const providers = Object.fromEntries(
    names.map((id) => [
      id,
      fakeSearch(
        () => {
          throw new ProviderSkipError('already called', { attempted: true, code: 'WEB_RATE_LIMITED', message: 'quota' });
        },
        calls,
        id,
      ),
    ]),
  );
  const router = new AutoSearchProvider({ settings: () => settings, providers });
  const result = await router.search({ query: 'quiet harbor' }).catch(() => undefined);
  equal(result, undefined, 'attempted skips did not produce a successful search');
  same(calls, names.slice(0, 2), 'quality fallback must count attempted skips against its two-call limit');
}

async function constrainedProgressiveResults() {
  for (const mode of ['auto', 'fast']) {
    const calls: string[] = [];
    const names = ['keenable', 'exa'];
    const settings = onlyQualitySearchSettings(names, { searchMode: mode, intentRouting: false, defaultSearchOrder: names });
    const providers = {
      keenable: fakeSearch({ sources: [1, 2, 3].map((i) => sourceAt('https://example.org/' + i)), truncated: false }, calls, 'keenable'),
      exa: fakeSearch({ sources: [1, 2, 3].map((i) => sourceAt('https://docs.example.com/' + i)), truncated: false }, calls, 'exa'),
    };
    const router = new AutoSearchProvider({ settings: () => settings, providers });
    const result = await router.search({ query: 'quiet harbor site:docs.example.com', maxResults: 1 });
    same(calls, names, mode + ' stopped before applying the site constraint');
    same(
      result.sources.map((source) => source.url),
      ['https://docs.example.com/1'],
      mode + ' must honor constraints and maxResults together',
    );
    equal(result.truncated, true, mode + ' must tell the caller that more matches exist');
  }
}

async function rankedSourceSelection() {
  const calls: string[] = [];
  const names = ['keenable', 'exa'];
  const settings = onlyQualitySearchSettings(names, {
    searchMode: 'auto',
    officialDocsEnabled: true,
    intentRouting: false,
    defaultSearchOrder: names,
  });
  const hit = 'https://www.typescriptlang.org/docs/handbook/2/narrowing.html';
  const providers = {
    keenable: fakeSearch(
      { sources: [1, 2, 3].map((i) => sourceAt('https://forum.example.org/' + i)), truncated: false },
      calls,
      'keenable',
    ),
    exa: fakeSearch({ sources: [sourceAt(hit), sourceAt(hit + '?utm_campaign=docs')], truncated: false }, calls, 'exa'),
  };
  const router = new AutoSearchProvider({ settings: () => settings, providers });
  const result = await router.search({ query: 'TypeScript narrowing official documentation', maxResults: 3 });
  same(calls, names, 'three unofficial hits should not end a request for official documentation');
  equal(result.sources[0]?.url, hit, 'the matching official domain should precede community copies');
  equal(result.sources.length, 3, 'ranked source selection must honor maxResults');
  equal(
    result.sources.filter((source) => new URL(source.url).hostname === 'www.typescriptlang.org').length,
    1,
    'tracking variants are duplicates',
  );
}

async function usableSearchSlots() {
  for (const mode of ['auto', 'quality']) {
    const calls: string[] = [];
    const settings = onlyQualitySearchSettings(['anysearch', 'keenable', 'exa', 'firecrawl'], {
      searchMode: mode,
      qualityMaxEngines: 1,
      defaultSearchOrder: ['anysearch', 'keenable', 'exa', 'firecrawl'],
    });
    const providers = qualitySearchStubs(calls);
    for (const id of ['anysearch', 'keenable', 'exa']) providers[id].ready = async () => false;
    const router = new AutoSearchProvider({ settings: () => settings, providers });
    const outcome = await router.search({ query: 'react useEffect cleanup', maxResults: 1 });
    same(calls, ['firecrawl'], mode + ' spent the search budget on unready sources');
    equal(outcome.sources.length, 1, mode + ' lost the only available result');
  }
}

async function singleEnabledAccount() {
  for (const mode of ['fast', 'auto', 'quality']) {
    const calls: string[] = [];
    const settings = onlyQualitySearchSettings(['tinyfish'], { searchMode: mode });
    const router = new AutoSearchProvider({ settings: () => settings, providers: qualitySearchStubs(calls) });
    const outcome = await router.search({ query: 'quiet harbor', maxResults: 1 });
    same(calls, ['tinyfish'], mode + ' failed to use a single enabled account outside the role table');
    equal(outcome.sources.length, 1, mode + ' discarded the only enabled source');
  }
}

async function c581QualityIncludesFifthEnabledProvider() {
  const { calls, outcome } = await qualityTechnicalSearch(['crawl4ai'], { qualityMaxEngines: 4 });
  ok(outcome !== undefined, 'C581 the lone enabled fifth technical provider produced no result');
  same(calls, ['crawl4ai'], 'C581 the lone enabled fifth technical provider was not called');
  ok((outcome?.sources.length ?? 0) > 0, 'C581 the fifth technical provider returned no sources');
}

async function c582QualityIncludesSeventhEnabledProvider() {
  const { calls, outcome } = await qualityTechnicalSearch(['tinyfish'], { qualityMaxEngines: 4 });
  ok(outcome !== undefined, 'C582 the lone enabled seventh technical provider produced no result');
  same(calls, ['tinyfish'], 'C582 the lone enabled seventh technical provider was not called');
  ok((outcome?.sources.length ?? 0) > 0, 'C582 the seventh technical provider returned no sources');
}

async function c583QualityTruncatesAfterEnabledFilter() {
  const { calls, outcome } = await qualityTechnicalSearch(['anysearch', 'crawl4ai'], { qualityMaxEngines: 1 });
  ok(outcome !== undefined, 'C583 the filtered quality candidate produced no result');
  same(calls, ['anysearch'], 'C583 qualityMaxEngines=1 did not choose anysearch before a later enabled provider');
  ok((outcome?.sources.length ?? 0) > 0, 'C583 the first enabled technical provider returned no sources');
}

const ROUTING_SCENARIOS: CheckEntry[] = [
  ['A23', a23ExtraEntrypointsDeclared],
  ['A13', a13FallbackWhitelistTruthTable],
  ['A22', a22CatalogDeclaresFiveFields],
  ['C23', c23WeakSearchBudget],
  ['C24', c24WeakFetchShapes],
  ['C25', c25WeakUsesEnabledFallback],
  ['C28', c28TrailShapeSnapshot],
  ['C30', c30EmptyWhitelistAbortsEverything],
  ['C33', c33DisallowedClassSkipsBreakerAndChain],
  ['C34', c34InternalDeadlineDegrades],
  ['C35', c35FastHeadBudget],
  ['C35B', c35bFloorProviderKeepsCallerSignal],
  ['C36', c36DeadlineConstantsAndDateBounds],
  ['C37', c37CallerCancellationAtEveryStage],
  ['C186', c186SearchHandsInternalDeadlineToRunner],
  ['C187', c187FastFallbackCapStandsAlone],
  ['C188', c188RealtimeDistinguishesInternalDeadlineFromCancel],
  ['C189', c189DirectHttpPrecedesCloudFetch],
  ['C191', c191FallbackCapCountsOnlyRealAttempts],
  ['C192', c192DefaultConfigHonorsFastFallbackCap],
  ['C192B', c192bFastPrimaryOnlyAffectsFastMode],
  ['C192C', c192cFastFallbackCapConsequences],
  ['C580', c580AutoAvailabilityUsesEnabledProviders],
  ['quality-request-bound', qualityRequestBound],
  ['quality-empty-supplement', qualityEmptySupplement],
  ['quality-empty-failure', qualityEmptyFailure],
  ['quality-terminal-failure', qualityTerminalFailure],
  ['credential-cache-inputs', credentialCacheInputs],
  ['quality-news-dedupe', qualityNoDuplicateNews],
  [
    'official-topics',
    () =>
      same(
        officialDomainsForQuery('python react vue rust'),
        ['react.dev', 'vuejs.org', 'docs.python.org', 'doc.rust-lang.org'],
        'prioritize one domain per matching topic',
      ),
  ],
  ['quality-skip-bound', qualityAttemptedSkipBound],
  ['quality-supplement-abort', qualitySupplementReadinessErrors],
  ['quality-supplement-cancel', qualitySupplementCallerCancellation],
  ['cloud-skip-bound', cloudAttemptedSkipBound],
  ['clean-fetch-unique', cleanFetchCandidatesAreUnique],
  ['constrained-search', constrainedProgressiveResults],
  ['official-ranking', rankedSourceSelection],
  ['search-ready-slots', usableSearchSlots],
  ['search-one-account', singleEnabledAccount],
  ['C581', c581QualityIncludesFifthEnabledProvider],
  ['C582', c582QualityIncludesSeventhEnabledProvider],
  ['C583', c583QualityTruncatesAfterEnabledFilter],
  ['C41', c41RetainedOperatorVocabulary],
  ['C42', c42ZhihuHostRouting],
  ['C43', c43KeenableExaOperators],
  ['C44', c44OperatorStrippingAtEveryConstructionPoint],
  ['C45', c45SingleDateBoundaryImplementation],
  ['C46', c46DeclaredOperatorReachesRequest],
  ['C47', c47RetiredSiteAdaptersFallThrough],
  ['C48', c48OfficialDocsFourConditions],
  ['C49', c49NewsFreshnessFiveGates],
  ['C50', c50SupplementFailuresDegrade],
  ['C51', c51FirecrawlDateShapes],
  ['C52', c52ResearchDepthDerivation],
  ['C54', c54RouterOmittedWhitelistDoesNotFallBack],
  ['C55', c55SiteRecheckAndSupplementTrail],
  ['C82', c82RoleTablesResolveRetainedProviders],
  ['C83', c83ChineseRowsKeepZhihu],
  ['C84', c84DefaultOrdersEndWithPaidTail],
  ['C85', c85RetainedOrderPreservesZhihu],
  ['C86', c86OrdersDeriveFromRoleTable],
  ['C87', c87SixCellOrderTable],
  ['C88', c88CatalogOrderIsRegistrationOrder],
  ['C90', c90RoutingIsPure],
  ['C91', c91TechnicalVocabulary],
  ['C97', c97TierAndOperatorsDeclared],
  ['C98', c98FallbackListsMatchCatalogTiers],
  ['D5', d5FallbackIdsResolve],
  ['D12', d12CapabilitySwitchHonoursFlags],
  ['D15', d15RemainingMsFloor],
  ['D18', d18ProviderOrder],
  ['D19', d19TruncatedFromCandidateCount],
  ['D23', d23EnrichmentThresholds],
  ['D24', d24NewsNumbers],
  ['D26', d26RetainedFetchTargets],
  ['D26B', d26bCloudFetchOrderFiltersRetiredProviders],
  ['D28', d28NewsYearTableRebuilds],
  ['D34', d34EnrichmentFetcherUsesDefaultOrder],
];

await runChecks(ROUTING_SCENARIOS, { skip: true, failure: 'full' });
