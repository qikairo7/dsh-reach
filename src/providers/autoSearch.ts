import type { WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { fastSearchLimit } from '../attemptPolicy.ts';
import { CacheWaitInterrupted, ResultCache } from '../cache.ts';
import { searchCacheKey } from '../cacheKey.ts';
import { trackerCredentials, withCredentialTracker } from '../keyring.ts';
import { ProviderRunner } from '../providerRunner.ts';
import { combineDeadlineSignal, internalDeadlineMs, internalDeadlineSignal, isInternalDeadline } from '../deadline.ts';
import { classifyIntent, customSearchOrder, fastOrder } from '../intent.ts';
import type { SearchIntent } from '../intent.ts';
import { routingFacts } from '../routing.ts';
import { officialDomainsForQuery } from '../officialDocs.ts';
import { matchesOfficialDomain, mergeSearchResults, rankSearchResult } from '../searchResults.ts';
import { QualityEngine, qualityEngineLimit } from '../quality.ts';
import { usesPresetOrder } from '../roles.ts';
import { hasHan } from '../text.ts';
import { constrainSearchResult, normalizeRouteMode, searchProviderOrder } from '../routingPolicy.ts';
import { canFallbackFailure, errorMessage, hasErrorCode, webError } from '../errors.ts';
import { ProviderSkipError } from '../providerRunner.ts';
import { isXSearchQuery, validateXSearchInput } from './x.ts';
import {
  AUTO_MAX_ENGINES,
  WEAK_SEARCH,
  credentialSegments,
  emptySyntax,
  fastHeadBudgetMs,
  headBudgetedProviders,
  isWeakSearch,
  currentPreferredCredentials,
  segmentOfCredentials,
  cacheCandidateSegments,
  rememberWrittenSegment,
} from './routerSupport.ts';
import type { AutoSearchProviderOptions, RouterSettings, SearchRegistryEntry } from './routerSupport.ts';
import type { RoutedSearchRequest } from './guards.ts';
import type { RouteMode } from '../routingPolicy.ts';
import type { KeyResolver } from '../credentials.ts';

export class AutoSearchProvider {
  declare settings: () => RouterSettings;
  declare providers: Record<string, SearchRegistryEntry>;
  declare resolveKey: KeyResolver | undefined;
  declare cache: ResultCache<WebSearchResult>;
  declare private writtenCredentials: Map<string, Map<string, string>[]>;
  declare runner: ProviderRunner<RoutedSearchRequest, WebSearchResult>;
  declare engine: QualityEngine;

  constructor({ settings, providers, resolveKey, fetcher, debug }: AutoSearchProviderOptions) {
    this.settings = settings;
    this.providers = providers;
    this.resolveKey = resolveKey;
    this.cache = new ResultCache('search', Date.now);
    this.writtenCredentials = new Map();
    this.runner = new ProviderRunner({ settings, providers: headBudgetedProviders(providers), debug, clock: Date.now });
    this.engine = new QualityEngine({ settings, runner: this.runner, fetcher, clock: Date.now });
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
    const xSessionOnly = settings.xSessionEnabled === true && isXSearchQuery(request.query);
    if (xSessionOnly) validateXSearchInput(request);
    const deadline = internalDeadlineSignal(internalDeadlineMs(settings));
    const requestSignal = combineDeadlineSignal(signal, deadline);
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
    const poolSegment = [...accounts.values()].join('|');
    const baseKey = searchCacheKey(settings, request, poolSegment);
    const current = await currentPreferredCredentials(this.providers, settings, Object.keys(this.providers), 'search');
    const { readCandidates, runFallbackSegment } = cacheCandidateSegments(poolSegment, current, this.writtenCredentials.get(baseKey) ?? []);
    try {
      if (xSessionOnly) {
        return await this.loadSearch(request, routed, settings, requestSignal, deadline, mode, intent);
      }
      let runKey = searchCacheKey(settings, request, runFallbackSegment);
      for (const segment of readCandidates) {
        const probeKey = searchCacheKey(settings, request, segment);
        if (this.cache.read(probeKey, settings) !== undefined) {
          runKey = probeKey;
          break;
        }
      }
      return await this.cache.run(
        runKey,
        settings,
        requestSignal,
        () =>
          withCredentialTracker(async (tracker) => {
            const value = await this.loadSearch(request, routed, settings, requestSignal, deadline, mode, intent);
            if (value.sources.length > 0) {
              const answered = trackerCredentials(tracker);
              if (answered !== undefined) {
                this.cache.write(searchCacheKey(settings, request, segmentOfCredentials(answered, poolSegment)), value, settings);
                rememberWrittenSegment(this.writtenCredentials, baseKey, answered, settings.searchCacheMaxEntries);
              }
            }
            return value;
          }),
        undefined,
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
    if (settings.xSessionEnabled === true && isXSearchQuery(request.query)) {
      const sessionResult = await this.runner.run({
        capability: 'search',
        order: ['x'],
        request: routed,
        signal: requestSignal,
        deadlineSignal: deadline,
        maxAttempts: 1,
      });
      return constrainSearchResult(sessionResult, syntax);
    }
    if (mode === 'quality') {
      const attempted = new Set<string>();
      result = await this.engine.search(routed, requestSignal, attempted);
      if (result !== undefined && !isWeakSearch(result)) {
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
        if ('call' in (await this.runner.inspect(name, 'search'))) {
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
    return constrained;
  }
}
