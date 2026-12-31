import { AsyncLocalStorage } from 'node:async_hooks';
import { registerTurns, trackPage } from './turn.ts';
import { createCallAnnotationTracker, sharedCallAnnotations } from './callAnnotations.ts';
import type { CacheEligibility } from './cache.ts';

import type { Context } from '@deepseek-ai/cordis';
import { WebError } from '@deepseek-ai/dsh-web';
import type { WebFetchRequest, WebFetchResult } from '@deepseek-ai/dsh-web/types';

import { setWebErrorClass } from './errors.ts';
import { untrustedFetchProvider, untrustedSearchProvider } from './clean.ts';
import { CloudFetchGuard } from './cloudPolicy.ts';
import { createKeyResolver } from './credentials.ts';
import { providersWithCapability } from './catalog.ts';
import { resolveSettings } from './settings.ts';
import { Config, validateOrderConfig } from './entryConfig.ts';
import { AutoFetchProvider, AutoSearchProvider } from './providers/router.ts';
import { registerSearchHealthRoute } from './health.ts';
import { registerManagementRoutes } from './routes.ts';
import { registerCallAnnotationRoute } from './callAnnotationRoute.ts';
import { isPublicFetchRequest, isPublicSearchRequest } from './cacheKey.ts';
import { registerWebGuidance, registerWebSkill, selectedProvider } from './webGuidance.ts';
import { createProviders } from './providers/registry.ts';
import { guardProvider, isFetchProvider, isSearchProvider } from './providers/guards.ts';
import { xSpecialistEnabled } from './providers/x.ts';
import { createSentryReporter } from './sentry.ts';
import type { FetchProvider, ProviderEntry, SearchProvider } from './providers/guards.ts';
import type { ProviderSettings as Settings } from './providers/registry.ts';

export const name = 'web-search-router';

export const inject = ['web', 'credentials'];

type PluginConfig = ReturnType<typeof Config>;

type FetchRegistry = ConstructorParameters<typeof AutoFetchProvider>[0]['providers'];

interface RuntimeContext {
  readonly searchCacheEligible?: boolean;
  readonly fetchCacheEligible?: boolean;
}

type RuntimeSettings = Settings & {
  readonly cacheEligibility?: CacheEligibility;
};

function startedBundles(profile: unknown): readonly string[] {
  if (typeof profile !== 'object' || profile === null || !('startedBundles' in profile)) return [];
  const bundles = profile.startedBundles;
  return Array.isArray(bundles) ? bundles.filter((bundle): bundle is string => typeof bundle === 'string') : [];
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

function readSettings(config: PluginConfig): Settings {
  return resolveSettings(config) as Settings;
}

export { Config };
export { createProviders };

export function apply(ctx: Context, config: PluginConfig): void {
  validateOrderConfig(config as unknown as Readonly<Record<string, unknown>> | undefined);
  setWebErrorClass(WebError);
  const annotations = createCallAnnotationTracker(ctx);
  sharedCallAnnotations.current = annotations;
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      annotations.clear();
      if (sharedCallAnnotations.current === annotations) sharedCallAnnotations.current = undefined;
    });
  }
  registerCallAnnotationRoute(ctx, annotations);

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
  const sentryReporter = createSentryReporter({
    settings: () => ({ sentryEnabled: config.sentryEnabled === true }),
  });
  if (typeof ctx.effect === 'function') ctx.effect(() => () => sentryReporter.close());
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
    available: () =>
      (settings().xSessionEnabled === true && routedAutoSearch.runner.available('search', ['x'])) || routedAutoSearch.available(),
    ready: async () =>
      (settings().xSessionEnabled === true && (await routedAutoSearch.runner.ready('search', ['x']))) || routedAutoSearch.ready(),
    search: async (request, signal) => {
      checkHostSelection();
      try {
        return await runtimeContext.run(
          {
            searchCacheEligible: isPublicSearchRequest(request),
            fetchCacheEligible: false,
          },
          () => routedAutoSearch.search(request, signal),
        );
      } catch (error) {
        sentryReporter.captureError(error, { capability: 'search' });
        throw error;
      }
    },
  };
  const routedFetch: FetchProvider = {
    id: autoFetch.id,
    title: autoFetch.title,
    description: autoFetch.description,
    available: () => (xSpecialistEnabled(settings()) && autoFetch.runner.available('fetch', ['x'])) || autoFetch.available(),
    ready: async () => (xSpecialistEnabled(settings()) && (await autoFetch.runner.ready('fetch', ['x']))) || autoFetch.ready(),
    fetch: async (request, signal) => {
      checkHostSelection();
      try {
        return await fetchPage(request, signal, 'fetch');
      } catch (error) {
        sentryReporter.captureError(error, { capability: 'fetch' });
        throw error;
      }
    },
  };
  ctx.web.registerSearchProvider(untrustedSearchProvider(routedSearch));
  ctx.web.registerFetchProvider(untrustedFetchProvider(routedFetch));
  ctx.inject?.(['tools', 'systemPrompt'], (host) => registerWebGuidance(ctx, host));
  ctx.inject?.(['skills'], (host) => registerWebSkill(host));
  checkHostSelection();
}
