import { AsyncLocalStorage } from 'node:async_hooks';
import { registerTurns, trackOutcome, trackPage } from './turn.ts';
import type { CacheEligibility } from './cache.ts';

import z from '@deepseek-ai/schemastery';
import type { Context } from '@deepseek-ai/cordis';
import { WebError } from '@deepseek-ai/dsh-web';
import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

import { failureStatus, PROBE_PAUSED_LOCALLY_MESSAGE, retryAfterMilliseconds, setWebErrorClass } from './errors.ts';
import { untrustedFetchProvider, untrustedSearchProvider } from './clean.ts';
import { CloudFetchGuard } from './cloudPolicy.ts';
import { createKeyResolver, resolveCredentialSlots } from './credentials.ts';
import type { KeyResolver } from './credentials.ts';
import { createAccountGuard } from './freeBudget.ts';
import { PROVIDER_IDS, providersWithCapability } from './catalog.ts';
import { assertNever, isOfficialEndpoint, providerSettings, SETTINGS_SPEC, resolveSettings, settingDefault } from './settings.ts';
import type { SettingsSpec } from './settings.ts';
import { AnySearchProvider } from './providers/anysearch.ts';
import { KeenableProvider } from './providers/keenable.ts';
import { ExaProvider } from './providers/exa.ts';
import { TavilyProvider } from './providers/tavily.ts';
import { FirecrawlProvider } from './providers/firecrawl.ts';
import { TinyFishProvider } from './providers/tinyfish.ts';
import { crawl4aiProvider } from './providers/crawl4ai.ts';
import { ZhihuProvider, ZhihuSiteProvider } from './providers/zhihu.ts';
import { HttpFetchProvider } from './providers/http.ts';
import { AutoFetchProvider, AutoSearchProvider } from './providers/router.ts';
import { registerSearchHealthRoute } from './health.ts';
import { registerManagementRoutes } from './routes.ts';
import { createMultiKeyProvider, ENTER_KEY_SLOT } from './keyring.ts';
import { providerCapabilityEnabled, ProviderSkipError } from './providerRunner.ts';
import type { AttemptContext, AttemptGuard, AttemptPermit, ProviderSkipFailure } from './providerRunner.ts';
import { quotaIdentityFor } from './quotaIdentity.ts';
import { recordProviderUsage } from './quotaStore.ts';
import { isPublicFetchRequest, isPublicSearchRequest } from './cacheKey.ts';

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
  readonly cacheEligibility?: CacheEligibility;
};

interface ProviderEntry {
  readonly id: string;
  readonly title?: string;
  readonly description?: { readonly en: string; readonly zh: string };
  readonly probeUrl?: string;
  [ENTER_KEY_SLOT]?(): void;
  lastKeySlot?(): number | undefined;
  available(): boolean;
  ready(): Promise<boolean>;
  search?(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  searchWithDomains?(request: WebSearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
  fetch?(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>;
}

type SearchProvider = ProviderEntry & Required<Pick<ProviderEntry, 'search'>>;

type FetchProvider = ProviderEntry & Required<Pick<ProviderEntry, 'fetch'>>;

async function guardedCall<Request, Result extends WebSearchResult | WebFetchResult>(
  providerId: string,
  capability: 'search' | 'fetch',
  request: Request,
  signal: AbortSignal | undefined,
  settings: object,
  guards: readonly AttemptGuard<Request, Result>[],
  call: (request: Request, signal?: AbortSignal) => Promise<Result>,
): Promise<Result> {
  if (!providerCapabilityEnabled(settings, providerId, capability)) {
    throw new ProviderSkipError(`${providerId}: ${capability} is disabled for this service`);
  }
  let guardedRequest = request;
  const context: AttemptContext<Request> = { provider: providerId, capability, request, signal, settings };
  const acquired: Array<{ guard: AttemptGuard<Request, Result>; permit: AttemptPermit }> = [];
  let dispatched = false;
  try {
    for (const guard of guards) {
      const decision = await guard.begin({ ...context, request: guardedRequest });
      if ('skip' in decision) throw new ProviderSkipError(`${providerId}: ${decision.skip}`, decision.failure);
      acquired.push({ guard, permit: decision.permit });
      if (decision.request !== undefined) guardedRequest = decision.request;
    }
    dispatched = true;
    let result = await call(guardedRequest, signal);
    for (const { guard, permit } of [...acquired].reverse()) {
      if (guard.commit !== undefined) result = await guard.commit(permit, result, { ...context, request: guardedRequest });
    }
    trackOutcome(providerId, capability, result);
    return result;
  } catch (error) {
    if (dispatched && !(error instanceof ProviderSkipError && !error.failure?.attempted)) trackOutcome(providerId, capability);
    for (const { guard, permit } of [...acquired].reverse()) {
      try {
        await guard.fail?.(permit, error, { ...context, request: guardedRequest });
      } catch {}
    }
    throw error;
  }
}

function safeKeyedFailure(providerId: string, method: string, error: unknown): ProviderSkipFailure {
  const status = failureStatus(error);
  const retryAfterMs = retryAfterMilliseconds(error);
  let code = 'WEB_PROVIDER_ERROR';
  if (error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code.startsWith('WEB_')) {
    code = error.code;
  }
  if (status === 429) code = 'WEB_RATE_LIMITED';
  const statusText = status === undefined ? '' : ` (HTTP ${status})`;
  return {
    attempted: true,
    code,
    message: `${providerId} ${method} failed${statusText}`,
    ...(status === undefined ? {} : { status }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  };
}

function keyedSkip(failure: ProviderSkipFailure) {
  return new ProviderSkipError(failure.message, failure);
}

function guardProvider(
  provider: ProviderEntry,
  settings: () => object,
  searchGuards: readonly AttemptGuard<WebSearchRequest, WebSearchResult>[],
  fetchGuards: readonly AttemptGuard<WebFetchRequest, WebFetchResult>[],
): ProviderEntry {
  const prepareKeySlot = provider[ENTER_KEY_SLOT]?.bind(provider);
  const search = provider.search?.bind(provider);
  const searchWithDomains = provider.searchWithDomains?.bind(provider);
  const fetch = provider.fetch?.bind(provider);
  return {
    id: provider.id,
    ...(provider.title === undefined ? {} : { title: provider.title }),
    ...(provider.description === undefined ? {} : { description: provider.description }),
    ...(provider.probeUrl === undefined ? {} : { probeUrl: provider.probeUrl }),
    ...(provider.lastKeySlot === undefined ? {} : { lastKeySlot: provider.lastKeySlot.bind(provider) }),
    available: () => {
      try {
        return provider.available();
      } catch (error) {
        if (error instanceof ProviderSkipError && !error.failure?.attempted) return false;
        throw error;
      }
    },
    ready: () => provider.ready(),
    ...(search === undefined
      ? {}
      : {
          search: (request, signal) => {
            prepareKeySlot?.();
            return guardedCall(provider.id, 'search', request, signal, settings(), searchGuards, search);
          },
        }),
    ...(searchWithDomains === undefined
      ? {}
      : {
          searchWithDomains: (request, domains, signal) => {
            prepareKeySlot?.();
            return guardedCall(provider.id, 'search', request, signal, settings(), searchGuards, (guardedRequest, guardedSignal) =>
              searchWithDomains(guardedRequest, domains, guardedSignal),
            );
          },
        }),
    ...(fetch === undefined
      ? {}
      : {
          fetch: (request, signal) => {
            prepareKeySlot?.();
            return guardedCall(provider.id, 'fetch', request, signal, settings(), fetchGuards, fetch);
          },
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
  const factories: Record<ProviderId, (settings: () => Settings, resolver: ResolveKey, apiKey?: string) => ProviderEntry> = {
    anysearch: (settings, _resolver, apiKey) => new AnySearchProvider({ settings, apiKey }),
    keenable: (settings, _resolver, apiKey) =>
      new KeenableProvider({
        settings,
        apiKey,
        onUsage: (usage, observed) =>
          recordProviderUsage('keenable', usage, observed, Date.now(), quotaIdentityFor('keenable', settings().keenable.baseURL, apiKey)),
      }),
    tavily: (settings, resolver, apiKey) => new TavilyProvider({ settings, resolveKey: resolver, apiKey }),
    firecrawl: (settings, resolver, apiKey) => new FirecrawlProvider({ settings, resolveKey: resolver, apiKey }),
    tinyfish: (settings, resolver) => new TinyFishProvider({ settings, resolveKey: resolver }),
    crawl4ai: (settings, resolver) => new crawl4aiProvider({ settings, resolveKey: resolver }),
    zhihu: (settings, resolver) => new ZhihuProvider({ settings, resolveKey: resolver }),
    'zhihu-site': (settings, resolver) => new ZhihuSiteProvider({ settings, resolveKey: resolver }),
    exa: (settings, _resolver, apiKey) => new ExaProvider({ settings, apiKey }),
    http: (settings) => new HttpFetchProvider({ settings }),
  };
  return Object.fromEntries(
    PROVIDER_IDS.map((id): [string, ProviderEntry] => {
      const factory = factories[id];
      const provider = factory(settings, async () => undefined);
      if (!isProviderEntry(provider)) throw new TypeError(`${id}: provider is missing its identity`);
      if (id === 'http') return [id, provider];
      const resolveKeys = async () => {
        const reference = providerSettings(settings(), id)?.apiKeyEnv;
        if (typeof reference !== 'string' || reference.trim().length === 0) return [];
        return resolveCredentialSlots(resolveKey, reference.trim());
      };
      if (!isKeyedProvider(provider)) throw new TypeError(`${id}: provider cannot rotate keys`);
      const accountSettings = () => {
        const current = settings();
        const config = providerSettings(current, id);
        if (!config || config.enabled === false || !isOfficialEndpoint(id, config)) {
          throw new ProviderSkipError(`${id}: official endpoint required`);
        }
        return current;
      };
      const keyed = createMultiKeyProvider({
        slots: new AsyncLocalStorage<{ slot: number | undefined }>(),
        clock: Date.now,
        provider,
        factory: (key) => {
          const instance = factory(accountSettings, async () => key, key);
          if (!isKeyedProvider(instance)) throw new TypeError(`${id}: keyed provider cannot rotate keys`);
          return instance;
        },
        resolveKeys,
        beforeKey: createAccountGuard(id, settings, Date.now),
        fallback: async (method, _args, context) => {
          if (context.skipReason === 'paused') {
            throw Object.assign(new ProviderSkipError(PROBE_PAUSED_LOCALLY_MESSAGE), { code: 'WEB_RATE_LIMITED' });
          }
          if (!context.attempted) throw new ProviderSkipError(`${id}: official endpoint required`);
          if (id === 'tinyfish' || id === 'crawl4ai') throw keyedSkip(safeKeyedFailure(id, method, context.lastError));
          throw context.lastError;
        },
      });
      if (!isProviderEntry(keyed)) throw new TypeError(`${id}: keyed provider has no identity`);
      return [id, keyed];
    }),
  );
}

function selectedProvider(web: unknown, key: 'searchProvider' | 'fetchProvider'): unknown {
  if (typeof web !== 'object' || web === null || !('config' in web)) return;
  const config = web.config;
  if (typeof config !== 'object' || config === null) return;
  const field: unknown = Reflect.get(config, key);
  if (typeof field !== 'object' || field === null || !('get' in field) || typeof field.get !== 'function') return;
  try {
    return field.get();
  } catch {
    return undefined;
  }
}

function hostDiagnostics(ctx: Context): () => void {
  const silent = () => undefined;
  if (typeof ctx.get !== 'function') return silent;
  let profile: unknown;
  try {
    profile = ctx.get('profileContext');
  } catch {
    return silent;
  }
  if (profile === undefined || profile === null) return silent;
  const warn = (message: string) => {
    const logger = typeof ctx.logger === 'function' ? ctx.logger('web-search-router') : undefined;
    if (typeof logger?.warn === 'function') logger.warn(message);
    else console.warn(`[web-search-router] ${message}`);
  };
  const providesToolWeb = startedBundles(profile).some(
    (bundle) => bundle === '@deepseek-ai/dsh-tool-web' || bundle === '@deepseek-ai/dsh-base' || bundle === '@deepseek-ai/dsh-web-app',
  );
  if (!providesToolWeb) {
    warn(
      'The loaded profile does not declare @deepseek-ai/dsh-tool-web (or a standard bundle that provides it); add it to dsh.profile.bundles, otherwise web_search/web_fetch and AnySearch Extract are unavailable',
    );
    return silent;
  }
  const warned = new Set<string>();
  return () => {
    for (const key of ['searchProvider', 'fetchProvider'] as const) {
      const id = selectedProvider(ctx.web, key);
      if (id !== (key === 'searchProvider' ? 'deepseek-official' : 'http') || warned.has(key)) continue;
      warned.add(key);
      warn(
        `DSH web.${key} is set to "${id}", so DSH-Reach auto routing is bypassed. Set web.${key} to "auto" to enable it. DSH-Reach has not changed this selection.`,
      );
    }
  };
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
        scope: 'request',
        search: context?.searchCacheEligible === true,
        fetch: context?.fetchCacheEligible === true,
      },
    };
  };
  const resolveKey = createKeyResolver(ctx);
  const checkHostSelection = hostDiagnostics(ctx);
  const createdProviders = createProviders({ settings, resolveKey });
  const cloudFetch = new CloudFetchGuard<WebFetchRequest, WebFetchResult>({ settings });
  const policyProviders = Object.fromEntries(
    Object.entries(createdProviders).map(([id, provider]): [string, ProviderEntry] => [
      id,
      guardProvider(provider, settings, [], [cloudFetch]),
    ]),
  ) as Record<string, ProviderEntry>;
  const keenable = policyProviders.keenable;
  if (!isSearchProvider(keenable)) throw new TypeError('keenable: provider does not support search');
  const healthProviders = { ...policyProviders, keenable };
  registerSearchHealthRoute(ctx, { providers: healthProviders, settings });
  registerManagementRoutes(ctx, { settings, resolveKey, providers: healthProviders });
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
  registerTurns(ctx, trailSink);
  const fetchRegistry = policyProviders as FetchRegistry;
  const autoFetch = new AutoFetchProvider({ settings, providers: fetchRegistry, resolveKey, debug: trailSink });
  const fetchPage = (request: WebFetchRequest, signal: AbortSignal | undefined, origin: 'search' | 'fetch') => {
    if (origin === 'search') trackPage(request.url);
    const publicContext = origin === 'fetch' || runtimeContext.getStore()?.searchCacheEligible === true;
    return runtimeContext.run({ searchCacheEligible: false, fetchCacheEligible: publicContext && isPublicFetchRequest(request) }, () =>
      autoFetch.fetch(request, signal),
    );
  };
  const routedAutoSearch = new AutoSearchProvider({
    settings,
    providers: policyProviders,
    resolveKey,
    fetcher: { fetch: (request, signal) => fetchPage(request, signal, 'search') },
    debug: trailSink,
  });
  const routedSearch: SearchProvider = {
    id: routedAutoSearch.id,
    title: routedAutoSearch.title,
    description: routedAutoSearch.description,
    available: () => routedAutoSearch.available(),
    ready: () => routedAutoSearch.ready(),
    search: (request, signal) => {
      checkHostSelection();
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
      checkHostSelection();
      return fetchPage(request, signal, 'fetch');
    },
  };
  ctx.web.registerSearchProvider(untrustedSearchProvider(routedSearch));
  ctx.web.registerFetchProvider(untrustedFetchProvider(routedFetch));
  ctx.inject?.(['tools', 'systemPrompt'], (host) => {
    host.systemPrompt.section({
      name: 'dsh-reach:citations',
      order: host.systemPrompt.getSectionOrder('TOOL_WEB_FETCH'),
      text: ({ scope }) =>
        host.tools.get('web_fetch', scope) && selectedProvider(ctx.web, 'fetchProvider') === 'auto'
          ? 'Copy the final URL from the Fetched header, preserving the edition and #fragment. Search snippets and failed fetches do not establish that a page was read. A preview missing the requested #fragment is not a section match. Follow exact links in an outline for the underlying text.'
          : '',
      retirement: 'The DSH-Reach citation guidance no longer applies.',
    });
  });
  checkHostSelection();
}
