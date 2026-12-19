import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { canFallbackFailure, errorMessage, failureStatus, hasErrorCode, internalErrorMark, webError } from '../errors.ts';
import { ProviderRunner, ProviderSkipError } from '../providerRunner.ts';
import type { ProviderSkipFailure, RunnerSettings } from '../providerRunner.ts';
import { CacheWaitInterrupted, ResultCache } from '../cache.ts';
import type { CacheSettings } from '../cache.ts';
import { providerEntry } from '../catalog.ts';
import { htmlToText } from '../clean.ts';
import { classifyIntent, fastOrder } from '../intent.ts';
import type { SearchIntent } from '../intent.ts';
import { routingFacts } from '../routing.ts';
import type { RoutingFacts } from '../routing.ts';
import { QualityEngine } from '../quality.ts';
import type { QualitySettings } from '../quality.ts';
import type { SourceFetcher } from '../enrich.ts';
import { fetchCacheKey, searchCacheKey } from '../cacheKey.ts';
import { realtimeSearch } from '../realtime.ts';
import type { RealtimeSettings } from '../realtime.ts';
import type { KeyResolver } from '../credentials.ts';
import { KEENABLE_OFFICIAL_BASE_URL, quotaFamily, quotaIdentityFor, TAVILY_OFFICIAL_BASE_URL } from '../quotaIdentity.ts';
import { providerSettings } from '../settings.ts';
import { fetchDeadlineMs, internalDeadlineMs, isInternalDeadline, remainingMs } from '../deadline.ts';
import {
  activeCloudFetchOrder,
  activeFetchOrder,
  constrainSearchResult,
  isChallengeOrLoginError,
  isChallengeOrLoginResult,
  normalizeRouteMode,
  searchProviderOrder,
} from '../routingPolicy.ts';
import type { RouteMode } from '../routingPolicy.ts';
import { mergeSearchResults } from '../searchResults.ts';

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
  cloudFetchEnabled?: boolean;
  http: { enabled?: boolean };
}

interface AutoSearchProviderOptions {
  settings: () => RouterSettings;
  providers: Record<string, SearchRegistryEntry>;
  resolveKey?: KeyResolver;
  fetcher?: SourceFetcher;
  debug?: unknown;
}

interface AutoFetchProviderOptions {
  settings: () => RouterSettings;
  providers: Record<string, FetchRegistryEntry>;
  resolveKey?: KeyResolver;
  debug?: unknown;
}

const MAX_WEAK_FALLBACKS = 1;
const AUTO_MAX_ENGINES = 3;

function isFreeTier(name: string): boolean {
  return providerEntry(name)?.tier !== 'paid';
}

function isWeakSearch(result: WebSearchResult): boolean {
  return (result?.sources?.length ?? 0) === 0;
}

function isWeakFetch(result: WebFetchResult): boolean {
  const content = result?.body?.content;
  const text = result?.body?.kind === 'html' ? htmlToText(content) : content;
  return typeof text !== 'string' || text.trim().length === 0;
}

const WEAK_SEARCH = { isWeak: isWeakSearch, isFree: isFreeTier, maxFallbacks: MAX_WEAK_FALLBACKS };

interface CloudFailure {
  readonly provider: string;
  readonly status?: number;
  readonly upstreamNetworkRestriction: boolean;
}

function cloudFailureSummary(failure: CloudFailure): string {
  const outcome = failure.status === undefined ? 'request failed' : `HTTP ${failure.status}`;
  const hint = failure.upstreamNetworkRestriction ? ' (upstream rejected anonymous request from a suspected VPN or proxy exit)' : '';
  return `${failure.provider}: ${outcome}${hint}`;
}

function stopsCloudFetchFallback(error: unknown): boolean {
  return internalErrorMark(error)?.source === 'fetch-target-access' || hasErrorCode(error, 'WEB_BLOCKED_URL');
}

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

function searchRoute(
  query: string,
  intent: SearchIntent,
  syntax: RoutingFacts['syntax'],
  mode: RouteMode,
  baseOrder: readonly string[],
  settings: RouterSettings,
): string[] {
  return searchProviderOrder({ query, intent, syntax, mode, baseOrder, settings });
}

function emptySyntax(): RoutingFacts['syntax'] {
  return { site: undefined, lang: undefined, after: undefined, before: undefined };
}

function accessGateError(provider: string, cause: unknown) {
  const challenge = `${provider} fetch stopped at a challenge or login page; cloud fallback was not attempted`;
  const blocked = hasErrorCode(cause, 'WEB_BLOCKED_URL') && internalErrorMark(cause)?.source !== 'fetch-target-access';
  return webError(blocked ? `${provider} fetch blocked by safety policy. No cloud fallback was attempted.` : challenge, 'WEB_BLOCKED_URL', {
    cause,
  });
}

async function credentialSegmentFor(
  providers: Record<string, unknown>,
  resolveKey: KeyResolver | undefined,
  settings: RouterSettings,
): Promise<string> {
  if (resolveKey === undefined) return '';
  const segments: string[] = [];
  for (const providerId of ['zhihu', 'tavily', 'keenable'] as const) {
    const registered = providerId in providers || (providerId === 'zhihu' && 'zhihu-site' in providers);
    if (!registered) continue;
    const config = providerSettings(settings, providerId) as { readonly apiKeyEnv?: unknown; readonly baseURL?: unknown } | undefined;
    const reference = typeof config?.apiKeyEnv === 'string' ? config.apiKeyEnv.trim() : '';
    if (!reference) continue;
    const baseURL = typeof config?.baseURL === 'string' ? config.baseURL : '';
    if (providerId === 'tavily' && baseURL !== TAVILY_OFFICIAL_BASE_URL) continue;
    if (providerId === 'keenable' && baseURL !== KEENABLE_OFFICIAL_BASE_URL) continue;
    let values: readonly (string | undefined)[];
    try {
      values = typeof resolveKey.all === 'function' ? await resolveKey.all(reference) : [await resolveKey(reference)];
    } catch {
      continue;
    }
    const unique = [...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0))].sort();
    if (unique.length === 0) continue;
    segments.push(quotaIdentityFor(quotaFamily(providerId), baseURL, unique.join('\n')));
  }
  return segments.join('|');
}

export class AutoSearchProvider {
  declare settings: () => RouterSettings;
  declare providers: Record<string, SearchRegistryEntry>;
  declare resolveKey: KeyResolver | undefined;
  declare cache: ResultCache<WebSearchResult>;
  declare runner: ProviderRunner<RoutedSearchRequest, WebSearchResult>;
  declare engine: QualityEngine;

  constructor({ settings, providers, resolveKey, fetcher, debug }: AutoSearchProviderOptions) {
    this.settings = settings;
    this.providers = providers;
    this.resolveKey = resolveKey;
    this.cache = new ResultCache('search', Date.now);
    this.runner = new ProviderRunner({ settings, providers: headBudgetedProviders(providers), debug, clock: Date.now });
    this.engine = new QualityEngine({ settings, providers, runner: this.runner, fetcher, clock: Date.now });
  }

  get id(): string {
    return 'auto';
  }

  get title(): string {
    return '自动路由';
  }

  get description(): { en: string; zh: string } {
    return {
      en: 'Auto supplements progressively, Fast makes few calls, and Deep fans out within a fixed bound.',
      zh: '自动模式渐进补充，快速模式少调用，深度模式在固定上限内并行检索。',
    };
  }

  available(): boolean {
    return this.runner.available('search');
  }

  async ready(): Promise<boolean> {
    return this.runner.ready('search');
  }

  private async credentialSegment(settings: RouterSettings): Promise<string> {
    return credentialSegmentFor(this.providers, this.resolveKey, settings);
  }

  async search(request: RoutedSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    if (signal?.aborted === true) throw webError('Web search aborted', 'WEB_ABORTED', { cause: signal.reason });
    const settings = this.settings();
    const deadline = AbortSignal.timeout(internalDeadlineMs(settings));
    const requestSignal = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
    const mode = normalizeRouteMode(settings.searchMode);
    const intent = classifyIntent(request.query, Date.now());
    const routed: RoutedSearchRequest = { ...request, routing: routingFacts(request.query, settings, intent) };
    const cacheKey = searchCacheKey(settings, request, await this.credentialSegment(settings));
    try {
      return await this.cache.run(cacheKey, settings, requestSignal, () =>
        this.loadSearch(request, routed, settings, cacheKey, requestSignal, deadline, mode, intent),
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

  private async progressiveSearch(
    order: readonly string[],
    request: RoutedSearchRequest,
    requestSignal: AbortSignal,
    settings: RouterSettings,
  ): Promise<WebSearchResult> {
    const names = this.runner.candidates('search', order).slice(0, AUTO_MAX_ENGINES);
    const allowed = new Set(settings.fallbackFailureClasses ?? []);
    const results: WebSearchResult[] = [];
    const answered: string[] = [];
    const tried: string[] = [];
    const failures: string[] = [];
    const target = Math.min(
      request.maxResults !== undefined && Number.isSafeInteger(request.maxResults) && request.maxResults > 0 ? request.maxResults : 10,
      AUTO_MAX_ENGINES,
    );
    for (const name of names) {
      try {
        const result = await this.runner.attempt(name, 'search', request, requestSignal);
        tried.push(name);
        if (!isWeakSearch(result)) {
          results.push(result);
          answered.push(name);
        }
        const merged = mergeSearchResults(results);
        if (merged.sources.length >= target) {
          this.runner.recordTrail('search', tried, answered);
          return merged;
        }
      } catch (error) {
        if (error instanceof ProviderSkipError) {
          failures.push(error.reason);
          continue;
        }
        if (requestSignal.aborted && isInternalDeadline(requestSignal) && results.length > 0) {
          return mergeSearchResults(results);
        }
        if (!canFallbackFailure(error, allowed)) throw error;
        tried.push(name);
        failures.push(`${name}: ${errorMessage(error)}`);
      }
    }
    if (results.length > 0) {
      this.runner.recordTrail('search', tried, answered);
      return mergeSearchResults(results);
    }
    this.runner.recordTrail('search', tried, []);
    throw webError(
      `All search providers failed (${failures.length > 0 ? failures.join('; ') : 'no providers configured'})`,
      'WEB_PROVIDER_ERROR',
    );
  }

  private async loadSearch(
    request: RoutedSearchRequest,
    routed: RoutedSearchRequest,
    settings: RouterSettings,
    cacheKey: string,
    requestSignal: AbortSignal,
    deadline: AbortSignal,
    mode: RouteMode,
    intent: SearchIntent,
  ): Promise<WebSearchResult> {
    const realtime = await realtimeSearch(request.query, settings, requestSignal);
    if (realtime !== undefined) {
      const constrained = constrainSearchResult(realtime, routed.routing?.syntax ?? emptySyntax());
      this.cache.write(cacheKey, constrained, settings);
      return constrained;
    }

    const baseOrder = fastOrder(request.query, settings, intent) ?? Object.keys(this.providers);
    const order = searchRoute(request.query, intent, routed.routing?.syntax ?? emptySyntax(), mode, baseOrder, settings);
    let result: WebSearchResult | undefined;
    if (mode === 'quality') {
      result = await this.engine.search(routed, requestSignal);
    } else if (mode === 'fast') {
      for (const name of this.runner.candidates('search', order)) {
        if ((await this.runner.inspect(name, 'search')).provider !== undefined) {
          routed.fastHead = { name, timeoutMs: fastHeadBudgetMs(settings) };
          break;
        }
      }
      result = await this.runner.run({
        capability: 'search',
        order,
        request: routed,
        signal: requestSignal,
        deadlineSignal: deadline,
        maxAttempts: 1 + Math.min(settings.fastMaxFallbacks ?? 1, 1),
        countAttemptedSkips: true,
        weak: WEAK_SEARCH,
      });
    } else {
      result = await this.progressiveSearch(order, routed, requestSignal, settings);
    }
    if (result === undefined && mode === 'quality') {
      result = await this.runner.run({
        capability: 'search',
        order,
        request: routed,
        signal: requestSignal,
        deadlineSignal: deadline,
        maxAttempts: 2,
        weak: WEAK_SEARCH,
      });
    }
    if (result === undefined) {
      throw webError('All search providers failed', 'WEB_PROVIDER_UNAVAILABLE');
    }
    const constrained = constrainSearchResult(result, routed.routing?.syntax ?? emptySyntax());
    if (constrained.sources.length > 0) this.cache.write(cacheKey, constrained, settings);
    return constrained;
  }
}

export class AutoFetchProvider {
  declare settings: () => RouterSettings;
  declare providers: Record<string, FetchRegistryEntry>;
  declare resolveKey: KeyResolver | undefined;
  declare cache: ResultCache<WebFetchResult>;
  declare runner: ProviderRunner<RoutedFetchRequest, WebFetchResult>;

  constructor({ settings, providers, resolveKey, debug }: AutoFetchProviderOptions) {
    this.settings = settings;
    this.providers = providers;
    this.resolveKey = resolveKey;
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
      en: 'Direct HTTP is attempted first. Public cloud extraction requires cloudFetchEnabled.',
      zh: '先尝试 HTTP 直连。公开云抓取需开启 cloudFetchEnabled。',
    };
  }

  defaultOrder(settings: RouterSettings): string[] {
    const mode = normalizeRouteMode(settings.fetchMode);
    const configured =
      mode === 'quality'
        ? [...(settings.cleanExtractProviders ?? []), ...(settings.cleanFetchOrder ?? [])]
        : [...(settings.fetchOrder ?? [])];
    const direct = activeFetchOrder(['http'], settings);
    const cloud = settings.cloudFetchEnabled === true ? activeCloudFetchOrder(configured, settings) : [];
    return [...direct, ...cloud];
  }

  private effectiveOrder(order: readonly string[] | undefined, settings: RouterSettings): string[] {
    const requested = order ?? this.defaultOrder(settings);
    const direct = activeFetchOrder(requested, settings).filter((name) => name === 'http');
    const cloud = settings.cloudFetchEnabled === true ? activeCloudFetchOrder(requested, settings) : [];
    return [...direct, ...cloud];
  }

  available(): boolean {
    const settings = this.settings();
    return this.runner.available('fetch', this.defaultOrder(settings));
  }

  async ready(): Promise<boolean> {
    const settings = this.settings();
    return this.runner.ready('fetch', this.defaultOrder(settings));
  }

  private async cloudFetch(
    order: readonly string[],
    request: RoutedFetchRequest,
    signal: AbortSignal,
    settings: RouterSettings,
    mode: RouteMode,
    directWeak: WebFetchResult | undefined,
  ): Promise<WebFetchResult> {
    const names = this.runner.candidates('fetch', order);
    const maxAttempts = mode === 'fast' ? 1 : mode === 'auto' ? 2 : Math.min(Math.max(settings.cleanExtractProviders.length, 1), 3);
    const tried: string[] = [];
    const failures: CloudFailure[] = [];
    let safetySkip: ProviderSkipFailure | undefined;
    let attempts = 0;
    let weakResult: WebFetchResult | undefined;
    const allowed = new Set(settings.fallbackFailureClasses ?? []);
    for (const name of names) {
      if (attempts >= maxAttempts) break;
      let result: WebFetchResult;
      try {
        result = await this.runner.attempt(name, 'fetch', request, signal);
      } catch (error) {
        if (error instanceof ProviderSkipError) {
          if (error.failure?.attempted === true) {
            tried.push(name);
            failures.push({
              provider: name,
              ...(error.failure.status === undefined ? {} : { status: error.failure.status }),
              upstreamNetworkRestriction: false,
            });
            continue;
          }
          if (error.failure !== undefined) {
            safetySkip = error.failure;
            break;
          }
          continue;
        }
        attempts += 1;
        tried.push(name);
        if (stopsCloudFetchFallback(error)) {
          this.runner.recordTrail('fetch', tried, []);
          throw accessGateError(name, error);
        }
        if (!canFallbackFailure(error, allowed)) {
          this.runner.recordTrail('fetch', tried, []);
          throw error;
        }
        const status = failureStatus(error);
        failures.push({
          provider: name,
          ...(status === undefined ? {} : { status }),
          upstreamNetworkRestriction: internalErrorMark(error)?.source === 'upstream-network-restriction',
        });
        if (signal.aborted) {
          this.runner.recordTrail('fetch', tried, []);
          if (weakResult !== undefined) return weakResult;
          if (directWeak !== undefined) return directWeak;
          throw error;
        }
        continue;
      }
      attempts += 1;
      tried.push(name);
      if (isChallengeOrLoginResult(result)) {
        this.runner.recordTrail('fetch', tried, [name]);
        throw accessGateError(name, result);
      }
      if (!isWeakFetch(result)) {
        this.runner.recordTrail('fetch', tried, [name]);
        return result;
      }
      weakResult = result;
    }
    this.runner.recordTrail('fetch', tried, weakResult === undefined ? [] : [tried.at(-1) ?? 'cloud']);
    if (weakResult !== undefined) return weakResult;
    if (directWeak !== undefined) return directWeak;
    if (failures.length > 0) {
      throw webError(`All cloud fetch providers failed (${failures.map(cloudFailureSummary).join('; ')})`, 'WEB_PROVIDER_ERROR');
    }
    if (safetySkip !== undefined) throw webError(safetySkip.message, safetySkip.code);
    if (names.length > 0) {
      throw webError('No ready cloud fetch providers; no page was sent for cloud extraction', 'WEB_PROVIDER_UNAVAILABLE');
    }
    throw webError('All cloud fetch providers failed (no providers configured)', 'WEB_PROVIDER_UNAVAILABLE');
  }

  private async credentialSegment(settings: RouterSettings): Promise<string> {
    return credentialSegmentFor(this.providers, this.resolveKey, settings);
  }

  async fetch(request: RoutedFetchRequest, signal?: AbortSignal, { order }: { order?: string[] } = {}): Promise<WebFetchResult> {
    if (signal?.aborted === true) throw webError('Web fetch aborted', 'WEB_ABORTED', { cause: signal.reason });
    const settings = this.settings();
    const mode = normalizeRouteMode(settings.fetchMode);
    const allowed = new Set(settings.fallbackFailureClasses ?? []);
    const effectiveOrder = this.effectiveOrder(order, settings);
    const cacheKey = fetchCacheKey(settings, request, effectiveOrder, await this.credentialSegment(settings));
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
      let weakResult: WebFetchResult | undefined;
      let directError: unknown;
      if (effectiveOrder.includes('http')) {
        let outcome: { readonly ok: true; readonly result: WebFetchResult } | { readonly ok: false; readonly error: unknown };
        try {
          outcome = {
            ok: true,
            result: await this.runner.attempt('http', 'fetch', { ...request, fetchDeadlineAt: deadlineAt }, requestSignal),
          };
        } catch (error) {
          outcome = { ok: false, error };
        }
        this.runner.recordTrail('fetch', ['http'], outcome.ok ? ['http'] : []);
        if (outcome.ok) {
          const result = outcome.result;
          if (isChallengeOrLoginResult(result)) throw accessGateError('HTTP', result);
          if (!isWeakFetch(result)) {
            this.cache.write(cacheKey, result, settings);
            return result;
          }
          weakResult = result;
        } else {
          const { error } = outcome;
          if (error instanceof ProviderSkipError) {
            directError = error;
          } else if (internalErrorMark(error)?.source === 'fetch-target-access' || isChallengeOrLoginError(error)) {
            throw accessGateError('HTTP', error);
          } else if (!canFallbackFailure(error, allowed)) {
            throw error;
          } else {
            directError = error;
          }
        }
      }
      const cloudOrder = effectiveOrder.filter((name) => name !== 'http');
      if (cloudOrder.length === 0) {
        if (weakResult !== undefined) return weakResult;
        if (directError !== undefined && !(directError instanceof ProviderSkipError)) throw directError;
        throw webError('No fetch provider is enabled; enable HTTP or set cloudFetchEnabled', 'WEB_PROVIDER_UNAVAILABLE');
      }
      try {
        const result = await this.cloudFetch(
          cloudOrder,
          { ...request, fetchDeadlineAt: deadlineAt },
          requestSignal,
          settings,
          mode,
          weakResult,
        );
        if (isWeakFetch(result) && weakResult !== undefined) return weakResult;
        if (!isWeakFetch(result)) this.cache.write(cacheKey, result, settings);
        return result;
      } catch (error) {
        if (stopsCloudFetchFallback(error)) throw error;
        if (weakResult !== undefined) return weakResult;
        throw error;
      }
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
