import { AsyncLocalStorage } from 'node:async_hooks';

import z from '@deepseek-ai/schemastery';
import type { Context } from '@deepseek-ai/cordis';
import { WebError } from '@deepseek-ai/dsh-web';
import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

import { setWebErrorClass } from './errors.ts';
import { untrustedFetchProvider, untrustedSearchProvider } from './clean.ts';
import { CloudFetchGuard } from './cloudPolicy.ts';
import { createKeyResolver } from './credentials.ts';
import type { KeyResolver } from './credentials.ts';
import {
  createKeenableKeyPreflight,
  createPrepaidKeyPreflight,
  createTavilyKeyPreflight,
  createZhihuKeyPreflight,
  FreeBudgetGuard,
  type PrepaidReading,
} from './freeBudget.ts';
import { PROVIDER_IDS, providersWithCapability } from './catalog.ts';
import { assertNever, MAX_KEY_REFS, providerSettings, SETTINGS_SPEC, resolveSettings, settingDefault } from './settings.ts';
import type { SettingsSpec } from './settings.ts';
import { AnySearchProvider } from './providers/anysearch.ts';
import { KeenableProvider } from './providers/keenable.ts';
import { ExaProvider } from './providers/exa.ts';
import {
  TavilyProvider,
  type TavilyExtractOptions,
  type TavilyExtractOutcome,
  type TavilySearchAdvancedOptions,
} from './providers/tavily.ts';
import { FirecrawlProvider } from './providers/firecrawl.ts';
import { TinyFishProvider } from './providers/tinyfish.ts';
import { crawl4aiProvider } from './providers/crawl4ai.ts';
import { ZhihuProvider, ZhihuSiteProvider } from './providers/zhihu.ts';
import { HttpFetchProvider } from './providers/http.ts';
import { AutoFetchProvider, AutoSearchProvider } from './providers/router.ts';
import { registerProviderManagementRoutes, registerSearchHealthRoute } from './health.ts';
import { createMultiKeyProvider } from './keyring.ts';
import { ProviderSkipError } from './providerRunner.ts';
import type { AttemptContext, AttemptGuard, AttemptPermit } from './providerRunner.ts';
import {
  CRAWL4AI_OFFICIAL_BASE_URL,
  quotaIdentityFor,
  TINYFISH_OFFICIAL_FETCH_BASE_URL,
  TINYFISH_OFFICIAL_SEARCH_BASE_URL,
} from './quotaIdentity.ts';
import { fetchProviderQuota, quotaSlotRef } from './quota.ts';
import { recordProviderUsage } from './quotaStore.ts';
import { isPublicSearchRequest } from './cacheKey.ts';

export const name = 'web-search-router';

export const inject = ['web', 'credentials'];

type ResolveKey = (reference: string | undefined) => Promise<string | undefined>;

type ProviderId = (typeof PROVIDER_IDS)[number];

type KeyedProvider = Parameters<typeof createMultiKeyProvider>[0]['provider'];

type PluginConfig = ReturnType<typeof Config>;

type FetchRegistry = ConstructorParameters<typeof AutoFetchProvider>[0]['providers'];

type ConfigField = ReturnType<typeof configField>;

type ReaderSettings<O> = O extends { settings: () => infer Settings } ? Settings : never;

type ClassSettings<C> = ReaderSettings<C extends abstract new (...args: never[]) => unknown ? ConstructorParameters<C>[0] : never>;

type DeclaredSettings = ClassSettings<typeof AnySearchProvider> &
  ClassSettings<typeof KeenableProvider> &
  ClassSettings<typeof ExaProvider> &
  ClassSettings<typeof TavilyProvider> &
  ClassSettings<typeof FirecrawlProvider> &
  ClassSettings<typeof TinyFishProvider> &
  ClassSettings<typeof crawl4aiProvider> &
  ClassSettings<typeof ZhihuProvider> &
  ClassSettings<typeof ZhihuSiteProvider> &
  ClassSettings<typeof HttpFetchProvider> &
  ClassSettings<typeof AutoFetchProvider> &
  ClassSettings<typeof AutoSearchProvider>;

type Settings = { [Key in keyof DeclaredSettings]: DeclaredSettings[Key] };

interface RuntimeContext {
  readonly searchCacheEligible?: boolean;
  readonly fetchCacheEligible?: boolean;
}

type RuntimeSettings = Settings & {
  readonly cacheEligibility?: {
    readonly search: boolean;
    readonly fetch: boolean;
  };
};

interface ProviderEntry {
  readonly id: string;
  readonly title?: string;
  readonly description?: { readonly en: string; readonly zh: string };
  readonly probeUrl?: string;
  lastKeySlot?(): number | undefined;
  available(): boolean;
  ready(): Promise<boolean>;
  search?(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  searchWithDomains?(request: WebSearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
  searchAdvanced?(options: TavilySearchAdvancedOptions, signal?: AbortSignal): Promise<WebSearchResult>;
  extractMany?(urls: string[], options: TavilyExtractOptions, signal?: AbortSignal): Promise<TavilyExtractOutcome>;
  fetch?(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>;
}

type SearchProvider = ProviderEntry & Required<Pick<ProviderEntry, 'search'>>;

type FetchProvider = ProviderEntry & Required<Pick<ProviderEntry, 'fetch'>>;

async function guardedCall<Request, Result>(
  providerId: string,
  capability: 'search' | 'fetch',
  request: Request,
  signal: AbortSignal | undefined,
  settings: object,
  guards: readonly AttemptGuard<Request, Result>[],
  call: (request: Request, signal?: AbortSignal) => Promise<Result>,
): Promise<Result> {
  let guardedRequest = request;
  const context: AttemptContext<Request> = { provider: providerId, capability, request, signal, settings };
  const acquired: Array<{ guard: AttemptGuard<Request, Result>; permit: AttemptPermit }> = [];
  try {
    for (const guard of guards) {
      const decision = await guard.begin({ ...context, request: guardedRequest });
      if ('skip' in decision) throw new ProviderSkipError(`${providerId}: ${decision.skip}`);
      acquired.push({ guard, permit: decision.permit });
      if (decision.request !== undefined) guardedRequest = decision.request;
    }
    let result = await call(guardedRequest, signal);
    for (const { guard, permit } of [...acquired].reverse()) {
      if (guard.commit !== undefined) result = await guard.commit(permit, result, { ...context, request: guardedRequest });
    }
    return result;
  } catch (error) {
    for (const { guard, permit } of [...acquired].reverse()) {
      try {
        await guard.fail?.(permit, error, { ...context, request: guardedRequest });
      } catch {}
    }
    throw error;
  }
}

function guardProvider(
  provider: ProviderEntry,
  settings: () => object,
  searchGuards: readonly AttemptGuard<WebSearchRequest, WebSearchResult>[],
  fetchGuards: readonly AttemptGuard<WebFetchRequest, WebFetchResult>[],
): ProviderEntry {
  return {
    id: provider.id,
    ...(provider.title === undefined ? {} : { title: provider.title }),
    ...(provider.description === undefined ? {} : { description: provider.description }),
    ...(provider.probeUrl === undefined ? {} : { probeUrl: provider.probeUrl }),
    ...(provider.lastKeySlot === undefined ? {} : { lastKeySlot: provider.lastKeySlot.bind(provider) }),
    available: () => provider.available(),
    ready: () => provider.ready(),
    ...(provider.search === undefined
      ? {}
      : {
          search: (request, signal) =>
            guardedCall(provider.id, 'search', request, signal, settings(), searchGuards, provider.search!.bind(provider)),
        }),
    ...(provider.searchWithDomains === undefined
      ? {}
      : {
          searchWithDomains: (request, domains, signal) =>
            guardedCall(provider.id, 'search', request, signal, settings(), searchGuards, (guardedRequest, guardedSignal) =>
              provider.searchWithDomains!(guardedRequest, domains, guardedSignal),
            ),
        }),
    ...(provider.fetch === undefined
      ? {}
      : {
          fetch: (request, signal) =>
            guardedCall(provider.id, 'fetch', request, signal, settings(), fetchGuards, provider.fetch!.bind(provider)),
        }),
  };
}

function isProviderEntry(value: unknown): value is ProviderEntry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'available' in value &&
    typeof value.available === 'function' &&
    'ready' in value &&
    typeof value.ready === 'function'
  );
}

function isKeyedProvider(value: unknown): value is KeyedProvider {
  return isProviderEntry(value);
}

function isSearchProvider(value: ProviderEntry): value is SearchProvider {
  return typeof value.search === 'function';
}

function isFetchProvider(value: ProviderEntry): value is FetchProvider {
  return typeof value.fetch === 'function';
}

function startedBundles(profile: unknown): readonly string[] {
  if (typeof profile !== 'object' || profile === null || !('startedBundles' in profile)) return [];
  const bundles = profile.startedBundles;
  return Array.isArray(bundles) ? bundles.filter((bundle): bundle is string => typeof bundle === 'string') : [];
}

function maybeVolatile(field: ConfigField) {
  return typeof field.volatile === 'function' ? field.volatile() : field;
}

function configField(spec: SettingsSpec) {
  const kind = spec.kind;
  switch (spec.kind) {
    case 'enum':
      return z.union(spec.values).default(settingDefault(spec));
    case 'boolean':
      return z.boolean().default(settingDefault(spec));
    case 'order':
      return z.string().default(settingDefault(spec).join(','));
    case 'failure-classes':
      return z.array(z.union(spec.values)).default([...settingDefault(spec)]);
    case 'string': {
      const schema = spec.role === undefined ? z.string() : z.string().role(spec.role);
      return schema.default(settingDefault(spec));
    }
    case 'number': {
      let schema = z.number();
      if (spec.step !== undefined) schema = schema.step(spec.step);
      if (spec.min !== undefined) schema = schema.min(spec.min);
      if (spec.max !== undefined) schema = schema.max(spec.max);
      return schema.default(settingDefault(spec));
    }
    default:
      return assertNever(spec, `unknown setting kind: ${kind}`);
  }
}

export const Config = z.object(Object.fromEntries(SETTINGS_SPEC.map((spec) => [spec.key, maybeVolatile(configField(spec))])));

function readSettings(config: PluginConfig): Settings {
  return resolveSettings(config) as Settings;
}

export function createProviders({
  settings,
  resolveKey,
}: {
  settings: () => Settings;
  resolveKey: KeyResolver;
}): Record<string, ProviderEntry> {
  const zhihuPreflight = createZhihuKeyPreflight({ settings, clock: Date.now });
  const tavilyPreflight = createTavilyKeyPreflight({ settings, clock: Date.now, resolveDetailed: resolveKey.resolveDetailed });
  const keenablePreflight = createKeenableKeyPreflight({ settings, clock: Date.now });
  const readPrepaidBalance =
    (providerId: string) =>
    async (key: string, signal: AbortSignal): Promise<PrepaidReading> =>
      (await fetchProviderQuota(providerId, {
        settings,
        resolveKey: Object.assign(async () => key, { all: async () => [key] }),
        providers: undefined,
        signal,
        now: Date.now,
        cacheTtlMs: 0,
      })) as PrepaidReading;
  const crawl4aiPreflight = createPrepaidKeyPreflight({
    providerId: 'crawl4ai',
    settings,
    clock: Date.now,
    validateBaseURL: (current) => {
      const config = providerSettings(current, 'crawl4ai');
      const baseURL = typeof config?.baseURL === 'string' ? config.baseURL.replace(/\/+$/u, '') : '';
      return baseURL === CRAWL4AI_OFFICIAL_BASE_URL ? baseURL : null;
    },
    readBalance: readPrepaidBalance('crawl4ai'),
  });
  const tinyfishPreflight = createPrepaidKeyPreflight({
    providerId: 'tinyfish',
    settings,
    clock: Date.now,
    validateBaseURL: (current) => {
      const config = providerSettings(current, 'tinyfish');
      const baseURL = typeof config?.baseURL === 'string' ? config.baseURL.replace(/\/+$/u, '') : '';
      const fetchBaseURL = typeof config?.fetchBaseURL === 'string' ? config.fetchBaseURL.replace(/\/+$/u, '') : '';
      if (baseURL !== TINYFISH_OFFICIAL_SEARCH_BASE_URL || fetchBaseURL !== TINYFISH_OFFICIAL_FETCH_BASE_URL) return null;
      return baseURL;
    },
    readBalance: readPrepaidBalance('tinyfish'),
  });
  const factories: Record<ProviderId, (resolver: ResolveKey, apiKey?: string) => ProviderEntry> = {
    anysearch: (resolver) => new AnySearchProvider({ settings, resolveKey: resolver }),
    keenable: (resolver, apiKey) =>
      new KeenableProvider({
        settings,
        resolveKey: resolver,
        apiKey,
        onUsage: (usage, observed) =>
          recordProviderUsage('keenable', usage, observed, Date.now(), quotaIdentityFor('keenable', settings().keenable.baseURL)),
      }),
    tavily: (resolver) => new TavilyProvider({ settings, resolveKey: resolver }),
    firecrawl: (resolver) => new FirecrawlProvider({ settings, resolveKey: resolver }),
    tinyfish: (resolver) => new TinyFishProvider({ settings, resolveKey: resolver }),
    crawl4ai: (resolver) => new crawl4aiProvider({ settings, resolveKey: resolver }),
    zhihu: (resolver) => new ZhihuProvider({ settings, resolveKey: resolver }),
    'zhihu-site': (resolver) => new ZhihuSiteProvider({ settings, resolveKey: resolver }),
    exa: (resolver) => new ExaProvider({ settings, resolveKey: resolver }),
    http: () => new HttpFetchProvider({ settings }),
  };
  const keyedFallback = (entry: ProviderEntry) => async (method: string, args: readonly unknown[]) => {
    switch (method) {
      case 'search':
        return entry.search!(args[0] as never, args[1] as never);
      case 'searchWithDomains':
        return entry.searchWithDomains!(args[0] as never, args[1] as never, args[2] as never);
      case 'searchAdvanced':
        return entry.searchAdvanced!(args[0] as never, args[1] as never);
      case 'extractMany':
        return entry.extractMany!(args[0] as never, args[1] as never, args[2] as never);
      case 'fetch':
        return entry.fetch!(args[0] as never, args[1] as never);
      default:
        throw new TypeError(`${entry.id}: unsupported keyed method ${method}`);
    }
  };
  return Object.fromEntries(
    PROVIDER_IDS.map((id): [string, ProviderEntry] => {
      const factory = factories[id];
      const provider = factory(resolveKey);
      if (!isProviderEntry(provider)) throw new TypeError(`${id}: provider is missing its identity`);
      if (id === 'http' || id === 'exa') return [id, provider];
      const resolveKeys = async () => {
        const reference = providerSettings(settings(), id)?.apiKeyEnv;
        if (typeof reference !== 'string' || reference.trim().length === 0) return [];
        if (id === 'tavily') {
          const keys: string[] = [];
          for (let slot = 1; slot <= MAX_KEY_REFS; slot += 1) {
            const value = await resolveKey(quotaSlotRef(reference.trim(), slot));
            if (value !== undefined) keys.push(value);
          }
          return keys;
        }
        if (typeof resolveKey.all === 'function') return resolveKey.all(reference);
        const value = await resolveKey(reference);
        return value === undefined ? [] : [value];
      };
      if (!isKeyedProvider(provider)) throw new TypeError(`${id}: provider cannot rotate keys`);
      const keyed = createMultiKeyProvider({
        slots: new AsyncLocalStorage<{ slot: number | undefined }>(),
        clock: Date.now,
        provider,
        factory: (key) => {
          const instance =
            id === 'tavily' ? new TavilyProvider({ settings, resolveKey: async () => key, apiKey: key }) : factory(async () => key, key);
          if (!isKeyedProvider(instance)) throw new TypeError(`${id}: keyed provider cannot rotate keys`);
          return instance;
        },
        resolveKeys,
        ...(id === 'zhihu' || id === 'zhihu-site'
          ? { beforeKey: (key: string, method: string, args: readonly unknown[]) => zhihuPreflight.beforeKey(id, key, method, args) }
          : {}),
        ...(id === 'tavily'
          ? {
              beforeKey: (key: string, method: string, args: readonly unknown[]) => tavilyPreflight.beforeKey(key, method, args),
              fallback: keyedFallback(provider),
            }
          : {}),
        ...(id === 'keenable'
          ? {
              beforeKey: (key: string, method: string, args: readonly unknown[]) => keenablePreflight.beforeKey(key, method, args),
              fallback: keyedFallback(provider),
            }
          : {}),
        ...(id === 'tinyfish'
          ? {
              beforeKey: (key: string, method: string, args: readonly unknown[]) => tinyfishPreflight.beforeKey(key, method, args),
              fallback: async () => {
                throw new ProviderSkipError('TinyFish: prepaid balance unavailable');
              },
            }
          : {}),
        ...(id === 'crawl4ai'
          ? {
              beforeKey: (key: string, method: string, args: readonly unknown[]) => crawl4aiPreflight.beforeKey(key, method, args),
              fallback: async () => {
                throw new ProviderSkipError('Crawl4AI: prepaid balance unavailable');
              },
            }
          : {}),
      });
      if (!isProviderEntry(keyed)) throw new TypeError(`${id}: keyed provider has no identity`);
      return [id, keyed];
    }),
  );
}

function warnIfToolWebMissing(ctx: Context): void {
  if (typeof ctx.get !== 'function') return;
  let profile: unknown;
  try {
    profile = ctx.get('profileContext');
  } catch {
    return;
  }
  if (profile === undefined || profile === null) return;
  const providesToolWeb = startedBundles(profile).some(
    (bundle) => bundle === '@deepseek-ai/dsh-tool-web' || bundle === '@deepseek-ai/dsh-base' || bundle === '@deepseek-ai/dsh-web-app',
  );
  if (providesToolWeb) return;
  const message =
    'The loaded profile does not declare @deepseek-ai/dsh-tool-web (or a standard bundle that provides it); add it to dsh.profile.bundles, otherwise web_search/web_fetch and AnySearch Extract are unavailable';
  if (typeof ctx.logger === 'function') {
    const logger = ctx.logger('web-search-router');
    if (typeof logger?.warn === 'function') {
      logger.warn(message);
      return;
    }
  }
  console.warn(`[web-search-router] ${message}`);
}

function createTrailSink(ctx: Context): ((message: string, fields: unknown) => void) | undefined {
  if (typeof ctx.logger !== 'function') return undefined;
  let logger: ReturnType<Context['logger']>;
  try {
    logger = ctx.logger('web-search-router');
  } catch {
    return undefined;
  }
  if (typeof logger?.debug !== 'function') return undefined;
  return (message, fields) => logger.debug(`${message} ${JSON.stringify(fields)}`);
}

export function apply(ctx: Context, config: PluginConfig): void {
  setWebErrorClass(WebError);

  const baseSettings = (): RuntimeSettings => readSettings(config) as RuntimeSettings;
  const runtimeContext = new AsyncLocalStorage<RuntimeContext>();
  const settings = (): RuntimeSettings => {
    const base = baseSettings();
    const context = runtimeContext.getStore();
    return {
      ...base,
      cacheEligibility: {
        search: context?.searchCacheEligible === true,
        fetch: context?.fetchCacheEligible === true,
      },
    };
  };
  const resolveKey = createKeyResolver(ctx);
  const createdProviders = createProviders({ settings, resolveKey });
  const freeSearch = new FreeBudgetGuard<WebSearchRequest, WebSearchResult>({ settings, clock: Date.now });
  const freeFetch = new FreeBudgetGuard<WebFetchRequest, WebFetchResult>({ settings, clock: Date.now });
  const cloudFetch = new CloudFetchGuard<WebFetchRequest, WebFetchResult>({ settings });
  const policyProviders = Object.fromEntries(
    Object.entries(createdProviders).map(([id, provider]): [string, ProviderEntry] => [
      id,
      guardProvider(provider, settings, [freeSearch], [freeFetch, cloudFetch]),
    ]),
  ) as Record<string, ProviderEntry>;
  const keenable = policyProviders.keenable;
  if (!isSearchProvider(keenable)) throw new TypeError('keenable: provider does not support search');
  const healthProviders = { ...policyProviders, keenable };
  registerSearchHealthRoute(ctx, { providers: healthProviders, settings });
  registerProviderManagementRoutes(ctx, { settings, resolveKey, providers: healthProviders });
  for (const name of providersWithCapability('search')) {
    const provider = policyProviders[name];
    if (!isSearchProvider(provider)) throw new TypeError(`${name}: provider does not support search`);
    ctx.web.registerSearchProvider(untrustedSearchProvider(provider));
  }
  for (const name of providersWithCapability('fetch')) {
    const provider = policyProviders[name];
    if (!isFetchProvider(provider)) throw new TypeError(`${name}: provider does not support fetch`);
    ctx.web.registerFetchProvider(untrustedFetchProvider(provider));
  }

  const trailSink = createTrailSink(ctx);
  const fetchRegistry = policyProviders as FetchRegistry;
  const autoFetch = new AutoFetchProvider({ settings, providers: fetchRegistry, resolveKey, debug: trailSink });
  const enrichmentFetcher = {
    fetch: (request: WebFetchRequest, signal?: AbortSignal) => autoFetch.fetch(request, signal),
  };
  const routedAutoSearch = new AutoSearchProvider({
    settings,
    providers: policyProviders,
    resolveKey,
    fetcher: enrichmentFetcher,
    debug: trailSink,
  });
  const routedSearch: SearchProvider = {
    id: routedAutoSearch.id,
    title: routedAutoSearch.title,
    description: routedAutoSearch.description,
    available: () => routedAutoSearch.available(),
    ready: () => routedAutoSearch.ready(),
    search: (request, signal) => {
      return runtimeContext.run(
        {
          searchCacheEligible: isPublicSearchRequest(request),
          fetchCacheEligible: false,
        },
        () => routedAutoSearch.search(request, signal),
      );
    },
  };
  const routedFetch: FetchProvider = {
    id: autoFetch.id,
    title: autoFetch.title,
    description: autoFetch.description,
    available: () => autoFetch.available(),
    ready: () => autoFetch.ready(),
    fetch: (request, signal) => {
      return runtimeContext.run(
        {
          searchCacheEligible: false,
          fetchCacheEligible: false,
        },
        () => autoFetch.fetch(request, signal),
      );
    },
  };
  ctx.web.registerSearchProvider(untrustedSearchProvider(routedSearch));
  ctx.web.registerFetchProvider(untrustedFetchProvider(routedFetch));
  warnIfToolWebMissing(ctx);
}
