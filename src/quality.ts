import type { WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { isAbortLike, isRecoverable, webError } from './errors.ts';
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
import { ProviderSkipError } from './providerRunner.ts';
import type { AttemptOptions } from './providerRunner.ts';
import { rankSearchResult } from './searchResults.ts';
import { fuseSearchRankings } from './rankFusion.ts';

interface QualitySearchRequest extends RoutingRequest, WebSearchRequest {}

export interface QualitySettings extends EnrichSettings {
  languageRouting: boolean;
  qualityMaxEngines: number;
  qualityExcludedProviders: readonly string[];
  officialDocsEnabled: boolean;
  newsFreshnessEnabled: boolean;
}

interface QualityRunner {
  candidates(capability: 'search', order?: string[]): string[];
  attempt(
    name: string,
    capability: 'search',
    request: QualitySearchRequest,
    signal?: AbortSignal,
    options?: AttemptOptions,
  ): Promise<WebSearchResult>;
  recordTrail(capability: 'search', tried: string[], answered: Array<string | undefined>): void;
}

interface QualityEngineOptions {
  settings: () => QualitySettings;
  runner: QualityRunner;
  fetcher?: SourceFetcher;
  clock: Clock;
}

interface SuccessEntry {
  name: string;
  result: WebSearchResult;
}

type SupplementKind = 'official-docs' | 'news-freshness';

type SupplementOutcome =
  | { readonly status: 'answered'; readonly name: string; readonly result: WebSearchResult }
  | { readonly status: 'empty' | 'failed' }
  | { readonly status: 'skipped' };

interface SupplementContext {
  readonly request: QualitySearchRequest;
  readonly signal?: AbortSignal;
  readonly settings: QualitySettings;
  readonly runner: QualityRunner;
  readonly tried: string[];
  readonly attempted?: Set<string>;
}

function isQualityExcludedProvider(name: string, settings: QualitySettings): boolean {
  return Array.isArray(settings.qualityExcludedProviders) && settings.qualityExcludedProviders.includes(name);
}

function resolveCandidates(results: WebSearchResult[], isNews: boolean, language: string | undefined): WebSearchSource[] | undefined {
  const merged = fuseSearchRankings(results);
  if (merged.length === 0) return [];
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

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true && !isInternalDeadline(signal)) {
    throw webError('Web search aborted', 'WEB_ABORTED', { cause: signal.reason });
  }
}

function supplementProviderId(kind: SupplementKind): string | undefined {
  const entry =
    kind === 'official-docs'
      ? PROVIDER_CATALOG.find((candidate) => candidate.capabilities.includes('domainSearch'))
      : PROVIDER_CATALOG.find((candidate) => 'newsSupplement' in candidate && candidate.newsSupplement === true);
  return entry?.id;
}

async function runSupplement(
  kind: SupplementKind,
  context: SupplementContext,
  domains: readonly string[] = [],
): Promise<SupplementOutcome> {
  const providerId = supplementProviderId(kind);
  if (providerId === undefined) return { status: 'skipped' };
  const { request, signal, settings, runner, tried, attempted } = context;
  if (isQualityExcludedProvider(providerId, settings) || tried.includes(providerId)) return { status: 'skipped' };
  throwIfAborted(signal);
  let outcome: SupplementOutcome;
  try {
    const options: AttemptOptions | undefined = domains.length > 0 ? { domains: [...domains] } : undefined;
    const result = await runner.attempt(providerId, 'search', request, signal, options);
    const sources =
      kind === 'official-docs'
        ? filterOfficialDocs(result.sources).filter((source) => domains.some((domain) => hostMatchesDomain(source.url, domain)))
        : result.sources;
    const filtered = { ...result, sources };
    outcome = sources.length > 0 ? { status: 'answered', name: providerId, result: filtered } : { status: 'empty' };
  } catch (error) {
    throwIfAborted(signal);
    if (error instanceof ProviderSkipError && error.failure?.attempted !== true) return { status: 'skipped' };
    if (isAbortLike(error) && !isInternalDeadline(signal)) throw error;
    outcome = { status: 'failed' };
  }
  if (!tried.includes(providerId)) tried.push(providerId);
  attempted?.add(providerId);
  return outcome;
}

export function qualityEngineLimit(settings: QualitySettings): number {
  return Number.isSafeInteger(settings.qualityMaxEngines) && settings.qualityMaxEngines > 0 ? settings.qualityMaxEngines : 4;
}

export class QualityEngine {
  declare settings: () => QualitySettings;
  declare runner: QualityRunner;
  declare fetcher: SourceFetcher | undefined;
  declare clock: Clock;

  constructor({ settings, runner, fetcher, clock }: QualityEngineOptions) {
    this.settings = settings;
    this.runner = runner;
    this.fetcher = fetcher;
    this.clock = clock;
  }

  async search(request: QualitySearchRequest, signal?: AbortSignal, attempted?: Set<string>): Promise<WebSearchResult | undefined> {
    const settings = this.settings();
    const now = this.clock();
    const { intent, syntax, language } = resolveRouting(request, settings, now);
    const hasDateBounds = syntax.after !== undefined || syntax.before !== undefined;
    const maxEngines = qualityEngineLimit(settings);
    const preferred = qualityPair(request.query, intent);
    const order = searchProviderOrder({
      query: request.query,
      intent,
      syntax,
      mode: 'quality',
      baseOrder: request.routing?.preferExa ? ['exa', ...preferred] : preferred,
      settings,
    });
    const pending = this.runner.candidates('search', order);
    if (pending.length === 0) return undefined;
    const tried: string[] = [];
    const successes: SuccessEntry[] = [];
    let terminal: unknown;
    while (pending.length > 0 && tried.length < maxEngines && !signal?.aborted && terminal === undefined) {
      const batch = pending.splice(0, maxEngines - tried.length);
      const settled = await Promise.allSettled(batch.map((name) => this.runner.attempt(name, 'search', request, signal)));
      for (const [index, entry] of settled.entries()) {
        if (entry.status === 'rejected' && entry.reason instanceof ProviderSkipError && !entry.reason.failure?.attempted) continue;
        const name = batch[index];
        tried.push(name);
        attempted?.add(name);
        if (entry.status === 'fulfilled') successes.push({ name, result: entry.value });
        else if (!isRecoverable(entry.reason) && !(isAbortLike(entry.reason) && isInternalDeadline(signal))) {
          terminal ??= entry.reason;
        }
      }
    }
    throwIfAborted(signal);
    if (terminal !== undefined) {
      this.runner.recordTrail('search', tried, []);
      throw terminal;
    }
    const context: SupplementContext = { request, signal, settings, runner: this.runner, tried, attempted };
    const officialDomains =
      settings.officialDocsEnabled === false || syntax.site !== undefined || hasDateBounds ? [] : officialDomainsForQuery(request.query);
    if (officialDomains.length > 0 && !hasOfficialSource(successes, officialDomains)) {
      const official = await runSupplement('official-docs', context, officialDomains);
      if (official.status === 'answered') successes.push({ name: official.name, result: official.result });
    }
    if (successes.length === 0) {
      this.runner.recordTrail('search', tried, []);
      return undefined;
    }

    const isNews = intent === 'news';
    let candidates = resolveCandidates(
      successes.map((entry) => entry.result),
      isNews,
      language,
    );
    if (settings.newsFreshnessEnabled !== false && isNews && !isAiQuery(request.query) && !hasDateBounds) {
      if (countFreshSources(candidates ?? [], now) < NEWS_FRESHNESS_MIN_DATED) {
        const supplement = await runSupplement('news-freshness', context);
        if (supplement.status === 'answered') {
          successes.push({ name: supplement.name, result: supplement.result });
          candidates = resolveCandidates(
            successes.map((entry) => entry.result),
            isNews,
            language,
          );
        }
      }
    }

    this.runner.recordTrail(
      'search',
      tried,
      successes.map(({ name }) => name),
    );

    const target =
      request.maxResults !== undefined && Number.isSafeInteger(request.maxResults) && request.maxResults > 0 ? request.maxResults : 10;

    if (candidates === undefined) return undefined;

    const content = firstContent(successes.map((entry) => entry.result));
    const constrained = constrainSearchResult(
      {
        ...(content === undefined ? {} : { content }),
        sources: candidates,
        truncated: successes.some(({ result }) => result.truncated),
      },
      syntax,
    );
    if (!constrained.sources.length) return constrained;
    const ranked = rankSearchResult(constrained, request.query, target, settings.officialDocsEnabled !== false);
    const finalSources = await enrichSources({
      sources: [...ranked.sources],
      query: request.query,
      settings,
      fetcher: this.fetcher,
      signal,
      now,
    });
    return { ...ranked, sources: finalSources };
  }
}
