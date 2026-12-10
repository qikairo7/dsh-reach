import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { errorMessage, hasErrorCode, webError } from '../errors.ts';
import { ProviderRunner, ProviderSkipError } from '../providerRunner.ts';
import type { RunnerSettings } from '../providerRunner.ts';
import { CacheWaitInterrupted, ResultCache } from '../cache.ts';
import type { CacheSettings } from '../cache.ts';
import { providerEntry } from '../catalog.ts';
import { htmlToText } from '../clean.ts';
import { classifyIntent, fastOrder } from '../intent.ts';
import type { SearchIntent } from '../intent.ts';
import { routingFacts } from '../routing.ts';
import type { RoutingFacts } from '../routing.ts';
import { SITE_BACKENDS } from '../query.ts';
import { QualityEngine } from '../quality.ts';
import type { QualitySettings } from '../quality.ts';
import type { SiliconFlowEmbeddings } from '../embeddings.ts';
import type { SourceFetcher } from '../enrich.ts';
import { fetchCacheKey, searchCacheKey } from '../cacheKey.ts';
import { realtimeSearch } from '../realtime.ts';
import type { RealtimeSettings } from '../realtime.ts';
import { assertPublicLiteralHost, bilibiliFetchTarget, githubFetchTarget } from '../host.ts';
import { fetchDeadlineMs, internalDeadlineMs, isInternalDeadline, remainingMs } from '../deadline.ts';

interface RoutedSearchRequest extends WebSearchRequest {
  routing?: RoutingFacts;
  fastHead?: { name: string; timeoutMs: number };
}

interface RoutedFetchRequest extends WebFetchRequest {
  readonly fetchDeadlineAt?: number;
}

interface SearchRegistryEntry {
  id: string;
  available(): boolean;
  ready(): Promise<boolean>;
  search?(request: RoutedSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
}

interface SearchBackend extends SearchRegistryEntry {
  search(request: RoutedSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
}

interface FetchRegistryEntry {
  id: string;
  available(): boolean;
  ready(): Promise<boolean>;
  fetch: (request: RoutedFetchRequest, signal?: AbortSignal) => Promise<WebFetchResult>;
}

interface RouterSettings extends QualitySettings, CacheSettings, RunnerSettings, RealtimeSettings {
  intentRouting?: boolean;
  chineseSearchOrder: readonly string[];
  defaultSearchOrder: readonly string[];
  searchMode: string;
  fetchMode: string;
  fastPrimaryProvider: string;
  fastMaxFallbacks: number;
  fetchOrder: string[];
  cleanFetchOrder: string[];
  cleanExtractProviders: readonly string[];
}

interface AutoSearchProviderOptions {
  settings: () => RouterSettings;
  providers: Record<string, SearchRegistryEntry>;
  embeddings?: SiliconFlowEmbeddings;
  fetcher?: SourceFetcher;
  debug?: unknown;
}

interface AutoFetchProviderOptions {
  settings: () => RouterSettings;
  providers: Record<string, FetchRegistryEntry>;
  debug?: unknown;
}

const MAX_WEAK_FALLBACKS = 1;

function isFreeTier(name: string): boolean {
  return providerEntry(name)?.tier !== 'paid';
}

function isWeakSearch(result: WebSearchResult): boolean {
  return (result?.sources?.length ?? 0) === 0;
}

function isWeakFetch(result: WebFetchResult): boolean {
  const body = result?.body;
  const content = typeof body?.content === 'string' ? body.content : '';
  const text = body?.kind === 'html' ? htmlToText(content) : content;
  return text.trim().length === 0;
}

const WEAK_SEARCH = { isWeak: isWeakSearch, isFree: isFreeTier, maxFallbacks: MAX_WEAK_FALLBACKS };
const WEAK_FETCH = { isWeak: isWeakFetch, isFree: isFreeTier, maxFallbacks: MAX_WEAK_FALLBACKS };

function fastHeadBudgetMs(settings: RouterSettings): number {
  return Math.max(1, Math.floor((settings.requestTimeoutMs ?? 30_000) / 2));
}

async function searchWithHeadBudget(
  provider: SearchBackend,
  name: string,
  request: RoutedSearchRequest,
  signal?: AbortSignal,
): Promise<WebSearchResult> {
  const head = request.fastHead;
  if (head === undefined || head.name !== name) return provider.search(request, signal);
  const budget = head.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budget);
  try {
    const boundedSignal = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]);
    const pending = provider.search(request, boundedSignal);
    pending.catch(() => {});
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => {
              if (signal?.aborted === true) return;
              reject(webError(`${name} search exceeded the fast head budget (${budget} ms)`, 'WEB_PROVIDER_ERROR'));
            },
            { once: true },
          );
        }),
      ]);
    } catch (error) {
      if (signal?.aborted === true || !controller.signal.aborted) throw error;
      throw webError(`${name} search exceeded the fast head budget (${budget} ms)`, 'WEB_PROVIDER_ERROR', { cause: error });
    }
  } finally {
    clearTimeout(timer);
  }
}

function hasSearch(provider: SearchRegistryEntry): provider is SearchBackend {
  return typeof provider.search === 'function';
}

function headBudgetedProvider(provider: SearchBackend, name: string): SearchRegistryEntry {
  return {
    id: provider.id,
    available: () => provider.available(),
    ready: () => provider.ready(),
    search: (request, signal) => searchWithHeadBudget(provider, name, request, signal),
  };
}

function headBudgetedProviders(providers: Record<string, SearchRegistryEntry>): Record<string, SearchRegistryEntry> {
  const wrapped: Record<string, SearchRegistryEntry> = {};
  for (const [name, provider] of Object.entries(providers)) {
    wrapped[name] = hasSearch(provider) ? headBudgetedProvider(provider, name) : provider;
  }
  return wrapped;
}

export class AutoSearchProvider {
  declare settings: () => RouterSettings;
  declare providers: Record<string, SearchRegistryEntry>;
  declare cache: ResultCache<WebSearchResult>;
  declare runner: ProviderRunner<RoutedSearchRequest, WebSearchResult>;
  declare engine: QualityEngine;

  constructor({ settings, providers, embeddings, fetcher, debug }: AutoSearchProviderOptions) {
    this.settings = settings;
    this.providers = providers;
    this.cache = new ResultCache('search', Date.now);
    this.runner = new ProviderRunner({ settings, providers: headBudgetedProviders(providers), debug, clock: Date.now });
    this.engine = new QualityEngine({ settings, providers, runner: this.runner, embeddings, fetcher, clock: Date.now });
  }

  get id(): string {
    return 'auto';
  }

  get title(): string {
    return '自动路由';
  }

  get description(): { en: string; zh: string } {
    return {
      en: 'Quality mode queries the free set for the query language (Chinese adds Zhihu) and ranks the merged results; fast mode uses one provider with fallback.',
      zh: '质量模式按查询语言选择免费组合（中文加知乎），合并后排序；快速模式单后端优先并自动回退。',
    };
  }

  available(): boolean {
    return this.runner.available('search');
  }

  async ready(): Promise<boolean> {
    return this.runner.ready('search');
  }

  async search(request: RoutedSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    if (signal?.aborted === true) throw webError('Web search aborted', 'WEB_ABORTED', { cause: signal.reason });
    const settings = this.settings();
    const deadline = AbortSignal.timeout(internalDeadlineMs(settings));
    const requestSignal = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
    const mode = settings.searchMode ?? 'fast';
    const intent = classifyIntent(request.query, Date.now());
    const routed: RoutedSearchRequest = { ...request, routing: routingFacts(request.query, settings, intent) };
    const cacheKey = searchCacheKey(settings, request);
    try {
      return await this.cache.run(cacheKey, settings, requestSignal, () =>
        this.loadSearch(request, routed, settings, cacheKey, requestSignal, deadline, mode, intent, signal),
      );
    } catch (caught) {
      if (caught instanceof CacheWaitInterrupted) {
        const cause = caught.cause;
        if (isInternalDeadline(requestSignal)) {
          throw webError('Web search timed out while waiting for an in-flight request', 'WEB_FETCH_TIMEOUT', { cause });
        }
        throw webError('Web search aborted', 'WEB_ABORTED', { cause });
      }
      throw caught;
    }
  }

  private async loadSearch(
    request: RoutedSearchRequest,
    routed: RoutedSearchRequest,
    settings: RouterSettings,
    cacheKey: string,
    requestSignal: AbortSignal,
    deadline: AbortSignal,
    mode: string,
    intent: SearchIntent,
    signal: AbortSignal | undefined,
  ): Promise<WebSearchResult> {
    const realtime = await realtimeSearch(request.query, settings, requestSignal);
    if (realtime !== undefined) {
      this.cache.write(cacheKey, realtime, settings);
      return realtime;
    }

    let result: WebSearchResult | undefined;
    if (mode === 'quality') {
      result = await this.engine.search(routed, requestSignal);
    }
    let fastProviders: readonly string[] = fastOrder(request.query, settings, intent) ?? Object.keys(this.providers);
    const primary = typeof settings.fastPrimaryProvider === 'string' ? settings.fastPrimaryProvider.trim() : '';
    if (primary.length > 0 && fastProviders.includes(primary)) {
      fastProviders = [primary, ...fastProviders.filter((name) => name !== primary)];
    }
    for (const site of SITE_BACKENDS) {
      if (settings[site.settingsKey]?.enabled === true && site.wants(request.query)) {
        fastProviders = [site.id, ...fastProviders.filter((name) => name !== site.id)];
      }
    }
    if (mode === 'fast') {
      for (const name of this.runner.candidates('search', fastProviders)) {
        if ((await this.runner.inspect(name, 'search')).provider !== undefined) {
          routed.fastHead = { name, timeoutMs: fastHeadBudgetMs(settings) };
          break;
        }
      }
    }
    result ??= await this.runner.run({
      capability: 'search',
      order: fastProviders,
      request: routed,
      signal,
      deadlineSignal: deadline,
      maxAttempts: 1 + (settings.fastMaxFallbacks ?? 1),
      weak: WEAK_SEARCH,
    });

    if (result.sources.length > 0) {
      this.cache.write(cacheKey, result, settings);
    }
    return result;
  }
}

export class AutoFetchProvider {
  declare settings: () => RouterSettings;
  declare providers: Record<string, FetchRegistryEntry>;
  declare cache: ResultCache<WebFetchResult>;
  declare runner: ProviderRunner<RoutedFetchRequest, WebFetchResult>;

  constructor({ settings, providers, debug }: AutoFetchProviderOptions) {
    this.settings = settings;
    this.providers = providers;
    this.cache = new ResultCache('fetch', Date.now);
    this.runner = new ProviderRunner({ settings, providers, debug, clock: Date.now });
  }

  get id(): string {
    return 'auto';
  }

  get title(): string {
    return '自动路由';
  }

  get description(): { en: string; zh: string } {
    return {
      en: 'Fast mode uses Keenable and direct HTTP first; clean mode prefers free extraction (Keenable/AnySearch/Exa), with Tavily/Firecrawl fallback.',
      zh: '快速模式 Keenable / 直连 HTTP 优先；质量模式优先 Keenable / AnySearch / Exa 免费抽取，Tavily/Firecrawl 兜底。',
    };
  }

  defaultOrder(settings: RouterSettings): string[] {
    if ((settings.fetchMode ?? 'fast') !== 'clean') return settings.fetchOrder;
    const preferred = Array.isArray(settings.cleanExtractProviders) ? settings.cleanExtractProviders : [];
    return [...preferred, ...settings.cleanFetchOrder.filter((name) => !preferred.includes(name))];
  }

  available(): boolean {
    return this.runner.available('fetch', this.defaultOrder(this.settings()));
  }

  async ready(): Promise<boolean> {
    return this.runner.ready('fetch', this.defaultOrder(this.settings()));
  }

  async attemptSiteFetch(
    name: string,
    request: RoutedFetchRequest,
    signal: AbortSignal,
    deadlineSignal: AbortSignal,
    callerSignal: AbortSignal | undefined,
  ): Promise<WebFetchResult | undefined> {
    try {
      const result = await this.runner.attempt(name, 'fetch', request, signal);
      this.runner.recordTrail('fetch', [name], [name]);
      return result;
    } catch (error) {
      if (error instanceof ProviderSkipError) return undefined;
      this.runner.recordTrail('fetch', [name], []);
      if (callerSignal?.aborted === true) throw error;
      if (deadlineSignal.aborted === true || hasErrorCode(error, 'WEB_ABORTED') || hasErrorCode(error, 'WEB_FETCH_TIMEOUT')) {
        return undefined;
      }
      throw error;
    }
  }

  async fetch(request: RoutedFetchRequest, signal?: AbortSignal, { order }: { order?: string[] } = {}): Promise<WebFetchResult> {
    if (signal?.aborted === true) throw webError('Web fetch aborted', 'WEB_ABORTED', { cause: signal.reason });
    assertPublicLiteralHost(request.url);
    const settings = this.settings();
    let effectiveOrder = order ?? this.defaultOrder(settings);
    let siteProvider: string | undefined;
    if (githubFetchTarget(request.url) !== undefined) {
      siteProvider = 'github';
      effectiveOrder = ['github', ...effectiveOrder.filter((name) => name !== 'github')];
    }
    if (this.providers.bilibili?.available() === true && bilibiliFetchTarget(request.url) !== undefined) {
      siteProvider = 'bilibili';
      effectiveOrder = ['bilibili', ...effectiveOrder.filter((name) => name !== 'bilibili')];
    }
    const cacheKey = fetchCacheKey(settings, request, effectiveOrder);
    const startedAt = Date.now();
    const deadlineMs = fetchDeadlineMs(settings);
    const deadlineAt = startedAt + deadlineMs;
    const deadlineController = new AbortController();
    const timer = setTimeout(
      () => {
        deadlineController.abort(new DOMException(`web fetch exceeded ${deadlineMs} ms`, 'TimeoutError'));
      },
      remainingMs(deadlineAt, Date.now()),
    );
    const requestSignal = signal === undefined ? deadlineController.signal : AbortSignal.any([signal, deadlineController.signal]);
    const loadFetch = async (): Promise<WebFetchResult> => {
      const siteResult =
        siteProvider === undefined
          ? undefined
          : await this.attemptSiteFetch(
              siteProvider,
              { ...request, fetchDeadlineAt: deadlineAt },
              requestSignal,
              deadlineController.signal,
              signal,
            );
      if (siteResult !== undefined) {
        if (!isWeakFetch(siteResult)) this.cache.write(cacheKey, siteResult, settings);
        return siteResult;
      }
      const result = await this.runner.run({
        capability: 'fetch',
        order: siteProvider === undefined ? effectiveOrder : effectiveOrder.filter((name) => name !== siteProvider),
        request: { ...request, fetchDeadlineAt: deadlineAt },
        signal: requestSignal,
        deadlineSignal: deadlineController.signal,
        weak: WEAK_FETCH,
      });
      if (!isWeakFetch(result)) {
        this.cache.write(cacheKey, result, settings);
      }
      return result;
    };
    try {
      return await this.cache.run(cacheKey, settings, requestSignal, loadFetch);
    } catch (caught) {
      const error = caught instanceof CacheWaitInterrupted ? caught.cause : caught;
      if (caught instanceof CacheWaitInterrupted && !isInternalDeadline(requestSignal)) {
        throw webError('Web fetch aborted', 'WEB_ABORTED', { cause: error });
      }
      if (isInternalDeadline(requestSignal) && !hasErrorCode(error, 'WEB_FETCH_TIMEOUT')) {
        throw webError(
          `Web fetch timed out after ${Date.now() - startedAt} ms (internal deadline ${deadlineMs} ms): ${errorMessage(error)}`,
          'WEB_FETCH_TIMEOUT',
          { cause: error },
        );
      }
      throw caught;
    } finally {
      clearTimeout(timer);
    }
  }
}
