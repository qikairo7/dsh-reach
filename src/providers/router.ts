import type { WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import type { RoutedFetchRequest } from './shared.ts';
import { httpExpiry, missingPageError, reusePublicDocument } from './http.ts';
import { currentFetchTurn, currentTurn, documentTarget, fingerprint } from '../turn.ts';
import { reuseMissing } from '../turnPolicy.ts';
import { canFallbackFailure, errorMessage, failureStatus, hasErrorCode, internalErrorMark, webError } from '../errors.ts';
import { providerCapabilityEnabled, ProviderRunner, ProviderSkipError } from '../providerRunner.ts';
import {
  attemptsAfterSkip,
  canAttempt,
  cloudFetchLimit,
  cloudLimitAfterRejection,
  fastSearchLimit,
  stopAfterCloudSkip,
} from '../attemptPolicy.ts';
import type { RunnerSettings } from '../providerRunner.ts';
import { CacheWaitInterrupted, ResultCache } from '../cache.ts';
import type { CacheSettings } from '../cache.ts';
import { PROVIDER_IDS } from '../catalog.ts';
import { htmlToText } from '../clean.ts';
import { classifyIntent, customSearchOrder, fastOrder } from '../intent.ts';
import type { SearchIntent } from '../intent.ts';
import { routingFacts } from '../routing.ts';
import type { RoutingFacts } from '../routing.ts';
import { QualityEngine, qualityEngineLimit } from '../quality.ts';
import type { QualitySettings } from '../quality.ts';
import type { SourceFetcher } from '../enrich.ts';
import { fetchCacheKey, searchCacheKey } from '../cacheKey.ts';
import type { KeyResolver } from '../credentials.ts';
import { quotaFamily, quotaIdentityFor } from '../quotaIdentity.ts';
import { isOfficialEndpoint, providerSettings } from '../settings.ts';
import { usesPresetOrder } from '../roles.ts';
import { hasHan } from '../text.ts';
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
import { officialDomainsForQuery } from '../officialDocs.ts';
import { matchesOfficialDomain, mergeSearchResults, rankSearchResult } from '../searchResults.ts';

interface RoutedSearchRequest extends WebSearchRequest {
  routing?: RoutingFacts;
  fastHead?: { name: string; timeoutMs: number };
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

interface RouterSettings extends QualitySettings, CacheSettings, RunnerSettings {
  requestTimeoutMs: number;
  intentRouting?: boolean;
  chineseSearchOrder: readonly string[];
  defaultSearchOrder: readonly string[];
  searchMode: string;
  fetchMode: string;
  fastPrimaryProvider: string;
  fastMaxFallbacks: number;
  fetchOrder: readonly string[];
  cleanFetchOrder: readonly string[];
  cleanExtractProviders: readonly string[];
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

function isWeakSearch(result: WebSearchResult): boolean {
  return (result?.sources?.length ?? 0) === 0;
}

function fetchResultText(result: WebFetchResult): string | undefined {
  const content = result?.body?.content;
  return result?.body?.kind === 'html' ? htmlToText(content) : content;
}

function isWeakFetch(result: WebFetchResult, precomputedText?: string): boolean {
  const text = precomputedText ?? fetchResultText(result);
  return typeof text !== 'string' || text.trim().length === 0;
}

const WEAK_SEARCH = { isWeak: isWeakSearch, maxFallbacks: MAX_WEAK_FALLBACKS };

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

function directFailureSummary(error: unknown): string {
  const status = failureStatus(error);
  if (status !== undefined && Number.isInteger(status) && status >= 400 && status <= 599)
    return `Direct HTTP fetch failed (HTTP ${status})`;
  if (hasErrorCode(error, 'WEB_FETCH_TIMEOUT')) return 'Direct HTTP fetch timed out';
  if (hasErrorCode(error, 'WEB_FETCH_TOO_LARGE')) return 'Direct HTTP response exceeded the size limit';
  if (hasErrorCode(error, 'WEB_UNSUPPORTED_CONTENT_TYPE')) return 'Direct HTTP fetch returned an unsupported content type';
  if (hasErrorCode(error, 'WEB_REDIRECT_BLOCKED')) return 'Direct HTTP fetch could not follow a redirect';
  if (internalErrorMark(error)?.source === 'fetch-target-dynamic') return 'Direct HTTP fetch returned a page that requires JavaScript';
  if (hasErrorCode(error, 'WEB_INVALID_RESPONSE')) return 'Direct HTTP fetch returned no readable content';
  return 'Direct HTTP fetch failed';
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

function headBudgetedProviders(providers: Record<string, SearchRegistryEntry>): Record<string, SearchRegistryEntry> {
  const wrapped: Record<string, SearchRegistryEntry> = {};
  for (const [name, provider] of Object.entries(providers)) {
    wrapped[name] = hasSearch(provider)
      ? {
          id: provider.id,
          available: () => provider.available(),
          ready: () => provider.ready(),
          search: (request, signal) => searchWithHeadBudget(provider, name, request, signal),
        }
      : provider;
  }
  return wrapped;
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

function fetchCacheAllowed(settings: RouterSettings): boolean {
  const eligibility = settings.cacheEligibility;
  if (eligibility === undefined) return true;
  if (typeof eligibility === 'boolean') return eligibility;
  return eligibility.fetch === true;
}

async function credentialSegments(
  providers: Record<string, unknown>,
  resolveKey: KeyResolver | undefined,
  settings: RouterSettings,
  capability: 'search' | 'fetch',
): Promise<Map<string, string>> {
  if (!resolveKey) return new Map();
  const accounts = await Promise.all(
    PROVIDER_IDS.map(async (providerId) => {
      if (providerId === 'http' || providerId === 'zhihu-site') return;
      const registered = providerId in providers || (providerId === 'zhihu' && 'zhihu-site' in providers);
      if (!registered || !providerCapabilityEnabled(settings, providerId, capability)) return;
      const config = providerSettings(settings, providerId);
      if (!config || !isOfficialEndpoint(providerId, config)) return;
      const reference = typeof config.apiKeyEnv === 'string' ? config.apiKeyEnv.trim() : '';
      if (!reference) return;
      const baseURL = typeof config.baseURL === 'string' ? config.baseURL : '';
      let values: readonly (string | undefined)[];
      try {
        values = typeof resolveKey.all === 'function' ? await resolveKey.all(reference) : [await resolveKey(reference)];
      } catch {
        return;
      }
      const unique = [...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0))];
      if (!unique.length) return;
      return { providerId, identity: quotaIdentityFor(quotaFamily(providerId), baseURL, unique.join('\n')) };
    }),
  );
  const segments = new Map<string, string>();
  for (const account of accounts) if (account) segments.set(account.providerId, account.identity);
  return segments;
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

  async search(request: RoutedSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    if (signal?.aborted === true) throw webError('Web search aborted', 'WEB_ABORTED', { cause: signal.reason });
    const settings = this.settings();
    const deadline = AbortSignal.timeout(internalDeadlineMs(settings));
    const requestSignal = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
    const mode = normalizeRouteMode(settings.searchMode);
    const intent = classifyIntent(request.query, Date.now());
    const accounts = await credentialSegments(this.providers, this.resolveKey, settings, 'search');
    const facts = routingFacts(request.query, settings, intent);
    const preferExa =
      accounts.has('exa') &&
      settings.intentRouting === true &&
      !customSearchOrder(request.query, settings) &&
      (intent === 'technical' || (intent === 'general' && officialDomainsForQuery(request.query).length > 0));
    const routed: RoutedSearchRequest = { ...request, routing: preferExa ? { ...facts, preferExa } : facts };
    const cacheKey = searchCacheKey(settings, request, [...accounts.values()].join('|'));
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
    const names = this.runner.candidates('search', order);
    const allowed = new Set(settings.fallbackFailureClasses ?? []);
    const results: WebSearchResult[] = [];
    let empty: WebSearchResult | undefined;
    const answered: string[] = [];
    const tried: string[] = [];
    const failures: string[] = [];
    const syntax = request.routing?.syntax ?? emptySyntax();
    const expectedDomains =
      settings.officialDocsEnabled !== false &&
      !syntax.site &&
      !syntax.after &&
      !syntax.before &&
      /(?:\bofficial\b|\bdocs?\b|\bdocumentation\b|官方|文档)/iu.test(request.query)
        ? officialDomainsForQuery(request.query)
        : [];
    const target = Math.min(
      request.maxResults !== undefined && Number.isSafeInteger(request.maxResults) && request.maxResults > 0 ? request.maxResults : 10,
      AUTO_MAX_ENGINES,
    );
    for (const name of names) {
      if (tried.length >= AUTO_MAX_ENGINES) break;
      try {
        const result = await this.runner.attempt(name, 'search', request, requestSignal);
        tried.push(name);
        if (isWeakSearch(result)) {
          empty ??= result;
        } else {
          results.push(result);
          answered.push(name);
        }
        const merged = mergeSearchResults(results);
        const eligible = constrainSearchResult(merged, syntax).sources;
        if (
          eligible.length >= target &&
          (expectedDomains.length === 0 || eligible.some((source) => matchesOfficialDomain(source, expectedDomains)))
        ) {
          this.runner.recordTrail('search', tried, answered);
          return merged;
        }
      } catch (error) {
        if (error instanceof ProviderSkipError) {
          if (error.failure?.attempted === true) tried.push(name);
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
    if (empty !== undefined && failures.length === 0) return empty;
    throw webError(
      `All search providers failed (${failures.length > 0 ? failures.join('; ') : 'no providers configured'})`,
      tried.length > 0 ? 'WEB_PROVIDER_ERROR' : 'WEB_PROVIDER_UNAVAILABLE',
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
    const configured = mode === 'auto' ? customSearchOrder(request.query, settings) : undefined;
    const priority = configured ?? fastOrder(request.query, settings, intent) ?? Object.keys(this.providers);
    const baseOrder = routed.routing?.preferExa ? ['exa', ...priority] : priority;
    const order = searchProviderOrder({
      query: request.query,
      intent,
      syntax: routed.routing?.syntax ?? emptySyntax(),
      mode: mode === 'quality' ? 'auto' : mode,
      baseOrder,
      settings,
      applyIntentPriority:
        mode === 'auto' &&
        settings.intentRouting === true &&
        (configured === undefined || usesPresetOrder(hasHan(request.query) ? 'chineseSearchOrder' : 'defaultSearchOrder', configured)),
    });
    let result: WebSearchResult | undefined;
    const syntax = routed.routing?.syntax ?? emptySyntax();
    const weak = {
      ...WEAK_SEARCH,
      isWeak: (answer: WebSearchResult) => isWeakSearch(constrainSearchResult(answer, syntax)),
    };
    if (mode === 'quality') {
      const attempted = new Set<string>();
      result = await this.engine.search(routed, requestSignal, attempted);
      if (result !== undefined && !isWeakSearch(result)) {
        this.cache.write(cacheKey, result, settings);
        return result;
      }
      const remaining = qualityEngineLimit(settings) - attempted.size;
      const fallbackOrder = order.filter((name) => !attempted.has(name));
      if (remaining <= 0 || this.runner.candidates('search', fallbackOrder).length === 0) {
        if (result !== undefined) return result;
        if (attempted.size > 0) throw webError('All quality search providers failed', 'WEB_PROVIDER_ERROR');
        throw webError('No search provider is available', 'WEB_PROVIDER_UNAVAILABLE');
      }
      try {
        result = await this.runner.run({
          capability: 'search',
          order: fallbackOrder,
          request: routed,
          signal: requestSignal,
          deadlineSignal: deadline,
          maxAttempts: Math.min(2, remaining),
          weak,
        });
      } catch (error) {
        if (
          result !== undefined &&
          !requestSignal.aborted &&
          (hasErrorCode(error, 'WEB_PROVIDER_UNAVAILABLE') || hasErrorCode(error, 'WEB_PROVIDER_ERROR'))
        )
          return result;
        throw error;
      }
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
        maxAttempts: fastSearchLimit(settings.fastMaxFallbacks ?? 1),
        weak,
      });
    } else {
      result = await this.progressiveSearch(order, routed, requestSignal, settings);
    }
    if (result === undefined) {
      throw webError('All search providers failed', 'WEB_PROVIDER_UNAVAILABLE');
    }
    const constrained = rankSearchResult(
      constrainSearchResult(result, syntax),
      request.query,
      request.maxResults,
      settings.officialDocsEnabled !== false,
    );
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
  private fetchCacheEnabled: boolean | undefined;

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
      en: 'Try direct HTTP first. Enabled services can extract public pages when needed.',
      zh: '先尝试 HTTP 直连。需要时，用已启用的抓取服务读取公开网页。',
    };
  }

  defaultOrder(settings: RouterSettings): string[] {
    const mode = normalizeRouteMode(settings.fetchMode);
    const configured =
      mode === 'quality'
        ? [...(settings.cleanExtractProviders ?? []), ...(settings.cleanFetchOrder ?? [])]
        : [...(settings.fetchOrder ?? [])];
    const direct = activeFetchOrder(['http'], settings);
    const cloud = activeCloudFetchOrder(configured, settings).filter((name) => providerCapabilityEnabled(settings, name, 'fetch'));
    return [...direct, ...cloud];
  }

  private effectiveOrder(order: readonly string[] | undefined, settings: RouterSettings): string[] {
    if (order === undefined) return this.defaultOrder(settings);
    return activeFetchOrder(order, settings).filter((name) => providerCapabilityEnabled(settings, name, 'fetch'));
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
    let maxAttempts = cloudFetchLimit(names.length > 0, mode, settings.cleanExtractProviders?.length ?? 0);
    const tried: string[] = [];
    const failures: CloudFailure[] = [];
    let safetySkip: ProviderSkipError | undefined;
    let attempts = 0;
    let weakResult: WebFetchResult | undefined;
    const allowed = new Set(settings.fallbackFailureClasses ?? []);
    for (const name of names) {
      if (!canAttempt(attempts, maxAttempts)) break;
      let result: WebFetchResult;
      try {
        result = await this.runner.attempt(name, 'fetch', request, signal);
      } catch (error) {
        if (error instanceof ProviderSkipError) {
          attempts = attemptsAfterSkip(attempts, error.failure?.attempted === true);
          if (stopAfterCloudSkip(error.failure !== undefined, error.failure?.attempted === true)) {
            safetySkip = error;
            break;
          }
          if (error.failure?.attempted === true) {
            maxAttempts = cloudLimitAfterRejection(mode, maxAttempts, error.failure.status ?? 0);
            tried.push(name);
            failures.push({
              provider: name,
              ...(error.failure.status === undefined ? {} : { status: error.failure.status }),
              upstreamNetworkRestriction: false,
            });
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
      const text = result.statusCode === 401 || result.statusCode === 403 ? undefined : fetchResultText(result);
      if (isChallengeOrLoginResult(result, text)) {
        this.runner.recordTrail('fetch', tried, [name]);
        throw accessGateError(name, result);
      }
      const weak = isWeakFetch(result, text);
      if (!weak) {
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
    if (safetySkip !== undefined) throw safetySkip;
    if (names.length > 0) {
      throw webError('No ready cloud fetch providers; no page was sent for cloud extraction', 'WEB_PROVIDER_UNAVAILABLE');
    }
    throw webError('All cloud fetch providers failed (no providers configured)', 'WEB_PROVIDER_UNAVAILABLE');
  }

  async fetch(request: RoutedFetchRequest, signal?: AbortSignal, { order }: { order?: string[] } = {}): Promise<WebFetchResult> {
    if (signal?.aborted === true) throw webError('Web fetch aborted', 'WEB_ABORTED', { cause: signal.reason });
    const settings = this.settings();
    const mode = normalizeRouteMode(settings.fetchMode);
    const allowed = new Set(settings.fallbackFailureClasses ?? []);
    const effectiveOrder = this.effectiveOrder(order, settings);
    const cacheAllowed = fetchCacheAllowed(settings);
    if (cacheAllowed && this.fetchCacheEnabled === false) {
      this.cache = new ResultCache('fetch', Date.now);
    }
    const target = !cacheAllowed && request.url.includes('#') ? documentTarget(request.url) : undefined;
    if (!target?.id || !currentFetchTurn()?.documents.has(target.key)) this.fetchCacheEnabled = cacheAllowed;
    const cache = this.cache;
    const cacheSettings = cacheAllowed ? settings : { ...settings, cacheEligibility: false };
    let cacheKey = '';
    if (cacheAllowed) {
      const accounts = await credentialSegments(this.providers, this.resolveKey, settings, 'fetch');
      cacheKey = fetchCacheKey(settings, request, effectiveOrder, [...accounts.values()].join('|'));
    }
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
        const turn = cacheAllowed && settings.fetchCacheMaxEntries > 0 ? currentTurn() : undefined;
        const key = turn ? fingerprint(cacheKey) : '';
        const prior = turn?.missing.get(key);
        if (turn && prior && reuseMissing(prior.status, Date.now() - prior.at, settings.fetchCacheTtlMs, requestSignal.aborted)) {
          turn.stats.missingHits++;
          throw missingPageError(prior.status);
        }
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
          const text = result.statusCode === 401 || result.statusCode === 403 ? undefined : fetchResultText(result);
          if (isChallengeOrLoginResult(result, text)) throw accessGateError('HTTP', result);
          const weak = isWeakFetch(result, text);
          if (!weak) {
            if (result.statusCode >= 200 && result.statusCode < 300 && !requestSignal.aborted)
              cache.write(cacheKey, result, cacheSettings, httpExpiry(result));
            return result;
          }
          weakResult = result;
        } else {
          const { error } = outcome;
          const status = failureStatus(error);
          if (error instanceof ProviderSkipError) {
            directError = error;
          } else if (status === 404 || status === 410) {
            if (turn?.active && !requestSignal.aborted && turn.missing.size < settings.fetchCacheMaxEntries) {
              turn.missing.set(key, { status, at: Date.now() });
            }
            throw error;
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
      const directMark = internalErrorMark(directError);
      const dynamicPage = directMark?.source === 'fetch-target-dynamic' ? directMark : undefined;
      if (order === undefined && mode !== 'quality' && dynamicPage && usesPresetOrder('fetchOrder', settings.fetchOrder)) {
        const index = cloudOrder.indexOf('firecrawl');
        if (index > 0) cloudOrder.unshift(...cloudOrder.splice(index, 1));
      }
      if (cloudOrder.length === 0) {
        if (weakResult !== undefined) return weakResult;
        if (directError !== undefined && !(directError instanceof ProviderSkipError)) throw directError;
        throw webError('No fetch provider is enabled; enable HTTP or a fetch service', 'WEB_PROVIDER_UNAVAILABLE');
      }
      try {
        const result = await this.cloudFetch(
          cloudOrder,
          { ...request, fetchDeadlineAt: deadlineAt, dynamicPage },
          requestSignal,
          settings,
          mode,
          weakResult,
        );
        const weak = isWeakFetch(result, fetchResultText(result));
        if (weak && weakResult !== undefined) return weakResult;
        if (!weak && result.statusCode >= 200 && result.statusCode < 300) cache.write(cacheKey, result, cacheSettings);
        return result;
      } catch (error) {
        if (error instanceof ProviderSkipError && error.failure !== undefined) {
          const { code, message } = error.failure;
          if (directError === undefined || directError instanceof ProviderSkipError) throw webError(message, code);
          throw webError(`${directFailureSummary(directError)}. Cloud fallback was blocked by the URL safety policy.`, code);
        }
        if (stopsCloudFetchFallback(error)) throw error;
        if (weakResult !== undefined) return weakResult;
        if (hasErrorCode(error, 'WEB_PROVIDER_UNAVAILABLE') && directError !== undefined && !(directError instanceof ProviderSkipError)) {
          throw directError;
        }
        throw error;
      }
    };
    try {
      let loaded = false;
      const result = await cache.run(
        cacheKey,
        cacheSettings,
        requestSignal,
        () => {
          loaded = true;
          return loadFetch();
        },
        httpExpiry,
      );
      if (!loaded && cacheAllowed && !requestSignal.aborted) reusePublicDocument(result, request.url, settings.fetchCacheMaxEntries);
      return result;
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
