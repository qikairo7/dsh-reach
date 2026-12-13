import type { WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { isAbortLike, webError } from './errors.ts';
import { isInternalDeadline } from './deadline.ts';
import type { Clock } from './deadline.ts';
import { hostMatchesDomain } from './domains.ts';
import { isAiQuery, qualityPair } from './intent.ts';
import { filterOfficialDocs, officialDomainsForQuery } from './officialDocs.ts';
import { countFreshSources, filterNewsLanguage, newsDomainLanguage, NEWS_FRESHNESS_MIN_DATED } from './news.ts';
import { resolveRouting } from './routing.ts';
import type { RoutingRequest } from './routing.ts';
import { constrainSearchResult, searchProviderOrder } from './routingPolicy.ts';
import { PROVIDER_CATALOG } from './catalog.ts';
import { enrichSources } from './enrich.ts';
import type { EnrichSettings, SourceFetcher } from './enrich.ts';
import { providerCapabilityEnabled, ProviderSkipError } from './providerRunner.ts';
import { mergeSearchResults, normalizeSourceUrl as normalizeUrl } from './searchResults.ts';

export { normalizeUrl };

interface QualitySearchRequest extends RoutingRequest, WebSearchRequest {}

export interface QualitySettings extends EnrichSettings {
  languageRouting: boolean;
  qualityMaxEngines: number;
  qualityExcludedProviders: readonly string[];
  officialDocsEnabled: boolean;
  newsFreshnessEnabled: boolean;
}

interface QualityProvider {
  available(): boolean;
  ready(): Promise<boolean>;
  search?(request: QualitySearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  searchWithDomains?(request: QualitySearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
}

interface QualityRunner {
  candidates(capability: 'search', order?: string[]): string[];
  attempt(name: string, capability: 'search', request: QualitySearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  recordTrail(capability: 'search', tried: string[], answered: Array<string | undefined>): void;
}

interface QualityEngineOptions {
  settings: () => QualitySettings;
  providers: Record<string, QualityProvider>;
  runner: QualityRunner;
  fetcher?: SourceFetcher;
  clock: Clock;
}

interface SuccessEntry {
  name: string;
  result: WebSearchResult;
}

interface SupplementOptions {
  request: QualitySearchRequest;
  signal?: AbortSignal;
  settings: QualitySettings;
  providers: Record<string, QualityProvider>;
}

interface OfficialDocsOptions extends SupplementOptions {
  domains: string[];
}

export function isQualityExcludedProvider(name: string, settings: QualitySettings): boolean {
  return Array.isArray(settings.qualityExcludedProviders) && settings.qualityExcludedProviders.includes(name);
}

function mergeRoundRobin(results: WebSearchResult[]): WebSearchSource[] {
  return [...mergeSearchResults(results).sources];
}

function resolveCandidates(results: WebSearchResult[], isNews: boolean, language: string | undefined): WebSearchSource[] | undefined {
  const merged = mergeRoundRobin(results);
  if (merged.length === 0) return undefined;
  if (!isNews || language === undefined) return merged;
  const filtered = filterNewsLanguage(merged, language);
  if (filtered.length > 0) return filtered;
  const fallback = merged.filter((source) => newsDomainLanguage(source.url) === undefined);
  return fallback.length === 0 ? undefined : fallback;
}

function firstContent(results: WebSearchResult[]): string | undefined {
  for (const result of results) {
    if (typeof result.content === 'string' && result.content.length > 0) return result.content;
  }
  return undefined;
}

function hasOfficialSource(successes: SuccessEntry[], domains: string[]): boolean {
  return successes.some(({ result }) =>
    filterOfficialDocs(result.sources).some((source) => domains.some((domain) => hostMatchesDomain(source.url, domain))),
  );
}

function supplementStopped(signal: AbortSignal | undefined): boolean {
  if (signal?.aborted !== true) return false;
  if (isInternalDeadline(signal)) return true;
  throw webError('Web search aborted', 'WEB_ABORTED', { cause: signal.reason });
}

async function searchOfficialDocs({
  request,
  signal,
  settings,
  providers,
  domains,
}: OfficialDocsOptions): Promise<WebSearchResult | undefined> {
  const entry = PROVIDER_CATALOG.find((candidate) => candidate.capabilities.includes('domainSearch'));
  if (entry === undefined) return undefined;
  const provider = providers[entry.id];
  if (
    provider === undefined ||
    typeof provider.searchWithDomains !== 'function' ||
    isQualityExcludedProvider(entry.id, settings) ||
    !providerCapabilityEnabled(settings, entry.id, 'search')
  ) {
    return undefined;
  }
  if (supplementStopped(signal)) return undefined;
  try {
    if (!provider.available() || !(await provider.ready())) {
      return undefined;
    }
    if (supplementStopped(signal)) return undefined;
    const result = await provider.searchWithDomains(request, domains, signal);
    return { ...result, sources: filterOfficialDocs(result.sources) };
  } catch (error) {
    if (isAbortLike(error) && !isInternalDeadline(signal)) throw error;
    return { sources: [], truncated: false };
  }
}

async function searchNewsSupplement({ request, signal, settings, providers }: SupplementOptions): Promise<WebSearchResult | undefined> {
  const entry = PROVIDER_CATALOG.find((candidate) => 'newsSupplement' in candidate && candidate.newsSupplement === true);
  if (entry === undefined) return undefined;
  const provider = providers[entry.id];
  if (
    provider === undefined ||
    typeof provider.search !== 'function' ||
    isQualityExcludedProvider(entry.id, settings) ||
    !providerCapabilityEnabled(settings, entry.id, 'search')
  ) {
    return undefined;
  }
  if (supplementStopped(signal)) return undefined;
  try {
    if (!provider.available() || !(await provider.ready())) {
      return undefined;
    }
    if (supplementStopped(signal)) return undefined;
    return await provider.search(request, signal);
  } catch (error) {
    if (isAbortLike(error) && !isInternalDeadline(signal)) throw error;
    return { sources: [], truncated: false };
  }
}

export class QualityEngine {
  declare settings: () => QualitySettings;
  declare providers: Record<string, QualityProvider>;
  declare runner: QualityRunner;
  declare fetcher: SourceFetcher | undefined;
  declare clock: Clock;

  constructor({ settings, providers, runner, fetcher, clock }: QualityEngineOptions) {
    this.settings = settings;
    this.providers = providers;
    this.runner = runner;
    this.fetcher = fetcher;
    this.clock = clock;
  }

  async search(request: QualitySearchRequest, signal?: AbortSignal): Promise<WebSearchResult | undefined> {
    const settings = this.settings();
    const now = this.clock();
    const { intent, syntax, language } = resolveRouting(request, settings, now);
    const hasDateBounds = syntax.after !== undefined || syntax.before !== undefined;
    const maxEngines = Number.isSafeInteger(settings.qualityMaxEngines) && settings.qualityMaxEngines > 0 ? settings.qualityMaxEngines : 4;
    const names = searchProviderOrder({
      query: request.query,
      intent,
      syntax,
      mode: 'quality',
      baseOrder: qualityPair(request.query, intent),
      settings,
    }).slice(0, maxEngines);
    const selected = this.runner.candidates('search', names);
    if (selected.length === 0) return undefined;

    const tasks = selected.map((name) => ({
      name,
      promise: this.runner.attempt(name, 'search', request, signal),
    }));

    const settled = await Promise.allSettled(tasks.map((task) => task.promise));
    if (signal?.aborted === true && !isInternalDeadline(signal)) {
      throw webError('Web search aborted', 'WEB_ABORTED', { cause: signal.reason });
    }
    const successes = settled
      .map((entry, index) => (entry.status === 'fulfilled' ? { name: tasks[index].name, result: entry.value } : undefined))
      .filter((entry) => entry !== undefined);

    const officialDomains =
      settings.officialDocsEnabled === false || syntax.site !== undefined || hasDateBounds
        ? []
        : officialDomainsForQuery(request.query).filter((domain): domain is string => typeof domain === 'string');
    const supplementTried: string[] = [];
    if (officialDomains.length > 0 && !hasOfficialSource(successes, officialDomains)) {
      const official = await searchOfficialDocs({
        request,
        signal,
        settings,
        providers: this.providers,
        domains: officialDomains,
      });
      if (official !== undefined) {
        supplementTried.push('official-docs');
        if (official.sources.length > 0) {
          successes.push({ name: 'official-docs', result: official });
        }
      }
    }
    if (successes.length === 0) return undefined;

    const isNews = intent === 'news';
    let candidates = resolveCandidates(
      successes.map((entry) => entry.result),
      isNews,
      language,
    );
    if (settings.newsFreshnessEnabled !== false && isNews && !isAiQuery(request.query) && !hasDateBounds) {
      if (countFreshSources(candidates ?? [], now) < NEWS_FRESHNESS_MIN_DATED) {
        const supplement = await searchNewsSupplement({
          request,
          signal,
          settings,
          providers: this.providers,
        });
        if (supplement !== undefined) {
          supplementTried.push('news-freshness');
          if (supplement.sources.length > 0) {
            successes.push({ name: 'news-freshness', result: supplement });
            candidates = resolveCandidates(
              successes.map((entry) => entry.result),
              isNews,
              language,
            );
          }
        }
      }
    }

    const tried = [
      ...tasks
        .filter((_task, index) => !(settled[index].status === 'rejected' && settled[index].reason instanceof ProviderSkipError))
        .map((task) => task.name),
      ...supplementTried,
    ];
    this.runner.recordTrail(
      'search',
      tried,
      successes.map(({ name }) => name),
    );

    const target =
      request.maxResults !== undefined && Number.isSafeInteger(request.maxResults) && request.maxResults > 0 ? request.maxResults : 10;

    if (candidates === undefined) return undefined;
    if (!candidates.length) return constrainSearchResult({ sources: [], truncated: false }, syntax);

    const content = firstContent(successes.map((entry) => entry.result));
    const constrained = constrainSearchResult(
      {
        ...(content === undefined ? {} : { content }),
        sources: candidates,
        truncated: candidates.length > target,
      },
      syntax,
    );
    if (!constrained.sources.length) return constrained;
    const finalSources = await enrichSources({
      sources: constrained.sources.slice(0, target),
      query: request.query,
      settings,
      fetcher: this.fetcher,
      signal,
      now,
    });
    return constrainSearchResult(
      {
        ...(constrained.content === undefined ? {} : { content: constrained.content }),
        sources: finalSources,
        truncated: constrained.truncated,
      },
      syntax,
    );
  }
}
