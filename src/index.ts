import { AsyncLocalStorage } from 'node:async_hooks';

import z from '@deepseek-ai/schemastery';
import type { Context } from '@deepseek-ai/cordis';
import { WebError } from '@deepseek-ai/dsh-web';
import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

import { setWebErrorClass } from './errors.ts';
import { untrustedFetchProvider, untrustedSearchProvider } from './clean.ts';
import { createKeyResolver } from './credentials.ts';
import type { KeyResolver } from './credentials.ts';
import { PROVIDER_IDS, providersWithCapability } from './catalog.ts';
import { assertNever, providerSettings, SETTINGS_SPEC, resolveSettings, settingDefault } from './settings.ts';
import type { SettingsSpec } from './settings.ts';
import { AnySearchProvider } from './providers/anysearch.ts';
import { KeenableProvider } from './providers/keenable.ts';
import { ExaProvider } from './providers/exa.ts';
import { BingProvider } from './providers/bing.ts';
import { GithubProvider } from './providers/github.ts';
import { XProvider } from './providers/x.ts';
import { BilibiliProvider } from './providers/bilibili.ts';
import { XhsProvider } from './providers/xhs.ts';
import { TavilyProvider } from './providers/tavily.ts';
import { FirecrawlProvider } from './providers/firecrawl.ts';
import { crawl4aiProvider } from './providers/crawl4ai.ts';
import { ZhihuProvider, ZhihuSiteProvider } from './providers/zhihu.ts';
import { AihotProvider } from './providers/aihot.ts';
import { HttpFetchProvider } from './providers/http.ts';
import { AutoFetchProvider, AutoSearchProvider } from './providers/router.ts';
import { SiliconFlowEmbeddings } from './embeddings.ts';
import { registerProviderManagementRoutes, registerSearchHealthRoute } from './health.ts';
import { verifyXTool } from './tools/x/verify.ts';
import { createMultiKeyProvider } from './keyring.ts';
import { recordProviderUsage } from './quotaStore.ts';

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
  ClassSettings<typeof BingProvider> &
  ClassSettings<typeof GithubProvider> &
  ClassSettings<typeof XProvider> &
  ClassSettings<typeof BilibiliProvider> &
  ClassSettings<typeof XhsProvider> &
  ClassSettings<typeof TavilyProvider> &
  ClassSettings<typeof FirecrawlProvider> &
  ClassSettings<typeof crawl4aiProvider> &
  ClassSettings<typeof ZhihuProvider> &
  ClassSettings<typeof ZhihuSiteProvider> &
  ClassSettings<typeof AihotProvider> &
  ClassSettings<typeof HttpFetchProvider> &
  ClassSettings<typeof AutoFetchProvider> &
  ClassSettings<typeof AutoSearchProvider> &
  ClassSettings<typeof SiliconFlowEmbeddings> &
  ReaderSettings<Parameters<typeof registerSearchHealthRoute>[1]>;

type Settings = { [Key in keyof DeclaredSettings]: DeclaredSettings[Key] };

interface ProviderEntry {
  readonly id: string;
  available(): boolean;
  ready(): Promise<boolean>;
  search?(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  fetch?(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>;
}

type SearchProvider = ProviderEntry & Required<Pick<ProviderEntry, 'search'>>;

type FetchProvider = ProviderEntry & Required<Pick<ProviderEntry, 'fetch'>>;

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
  const factories: Record<ProviderId, (resolver: ResolveKey) => ProviderEntry> = {
    anysearch: (resolver) => new AnySearchProvider({ settings, resolveKey: resolver }),
    keenable: (resolver) =>
      new KeenableProvider({
        settings,
        resolveKey: resolver,
        onUsage: (usage, observed) => recordProviderUsage('keenable', usage, observed, Date.now()),
      }),
    tavily: (resolver) => new TavilyProvider({ settings, resolveKey: resolver }),
    firecrawl: (resolver) => new FirecrawlProvider({ settings, resolveKey: resolver }),
    crawl4ai: (resolver) => new crawl4aiProvider({ settings, resolveKey: resolver }),
    zhihu: (resolver) => new ZhihuProvider({ settings, resolveKey: resolver }),
    'zhihu-site': (resolver) => new ZhihuSiteProvider({ settings, resolveKey: resolver }),
    aihot: () => new AihotProvider({ settings }),
    exa: (resolver) => new ExaProvider({ settings, resolveKey: resolver }),
    bing: () => new BingProvider({ settings }),
    github: (resolver) => new GithubProvider({ settings, resolveKey: resolver }),
    x: (resolver) => new XProvider({ settings, resolveKey: resolver }),
    bilibili: (resolver) => new BilibiliProvider({ settings, resolveKey: resolver }),
    xhs: (resolver) => new XhsProvider({ settings, resolveKey: resolver }),
    http: () => new HttpFetchProvider({ settings }),
  };
  return Object.fromEntries(
    PROVIDER_IDS.map((id): [string, ProviderEntry] => {
      const factory = factories[id];
      const provider = factory(resolveKey);
      if (!isProviderEntry(provider)) throw new TypeError(`${id}: provider is missing its identity`);
      if (id === 'aihot' || id === 'http' || id === 'bing' || id === 'x' || id === 'bilibili' || id === 'xhs') return [id, provider];
      const resolveKeys = async () => {
        const reference = providerSettings(settings(), id)?.apiKeyEnv;
        if (typeof reference !== 'string' || reference.trim().length === 0) return [];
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
          const instance = factory(async () => key);
          if (!isKeyedProvider(instance)) throw new TypeError(`${id}: keyed provider cannot rotate keys`);
          return instance;
        },
        resolveKeys,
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

  const settings = (): Settings => readSettings(config);
  const resolveKey = createKeyResolver(ctx);
  const providers = createProviders({ settings, resolveKey });
  const keenable = providers.keenable;
  if (!isSearchProvider(keenable)) throw new TypeError('keenable: provider does not support search');
  const healthProviders = { ...providers, keenable };
  registerSearchHealthRoute(ctx, { providers: healthProviders, settings, verifyX: () => verifyXTool(settings, resolveKey) });
  registerProviderManagementRoutes(ctx, { settings, resolveKey, providers: healthProviders });
  for (const name of providersWithCapability('search')) {
    const provider = providers[name];
    if (!isSearchProvider(provider)) throw new TypeError(`${name}: provider does not support search`);
    ctx.web.registerSearchProvider(untrustedSearchProvider(provider));
  }
  for (const name of providersWithCapability('fetch')) {
    const provider = providers[name];
    if (!isFetchProvider(provider)) throw new TypeError(`${name}: provider does not support fetch`);
    ctx.web.registerFetchProvider(untrustedFetchProvider(provider));
  }

  const embeddings = new SiliconFlowEmbeddings({ settings, resolveKey });
  const trailSink = createTrailSink(ctx);
  const fetchRegistry = providers as FetchRegistry;
  const autoFetch = new AutoFetchProvider({ settings, providers: fetchRegistry, debug: trailSink });
  const enrichmentFetcher = {
    fetch: (request: WebFetchRequest, signal?: AbortSignal) => autoFetch.fetch(request, signal),
  };
  ctx.web.registerSearchProvider(
    untrustedSearchProvider(
      new AutoSearchProvider({
        settings,
        providers,
        embeddings,
        fetcher: enrichmentFetcher,
        debug: trailSink,
      }),
    ),
  );
  ctx.web.registerFetchProvider(untrustedFetchProvider(autoFetch));
  warnIfToolWebMissing(ctx);
}
