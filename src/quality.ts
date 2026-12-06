import type { WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { isAbortLike, webError } from './errors.ts';
import { hostMatchesDomain, normalizeHostname } from './host.ts';
import { sortByAuthority } from './authority.ts';
import { isAiQuery, qualityPair } from './intent.ts';
import { filterOfficialDocs, officialDomainsForQuery } from './officialDocs.ts';
import { countFreshSources, filterNewsLanguage, newsDomainLanguage, NEWS_FRESHNESS_MIN_DATED } from './news.ts';
import { resolveRouting } from './routing.ts';
import type { RoutingRequest } from './routing.ts';
import { providerSettings } from './settings.ts';
import { PROVIDER_CATALOG } from './catalog.ts';
import { enrichSources } from './enrich.ts';
import type { EnrichSettings, SourceFetcher } from './enrich.ts';
import { ProviderSkipError } from './providerRunner.ts';
import type { SiliconFlowEmbeddings } from './embeddings.ts';
import { wantsGithub } from './technical.ts';
import { wantsBilibili, wantsX, wantsXhs } from './query.ts';

interface QualitySearchRequest extends RoutingRequest, WebSearchRequest {}

export interface QualitySettings extends EnrichSettings {
  languageRouting: boolean;
  qualityMaxEngines: number;
  qualityExcludedProviders: readonly string[];
  officialDocsEnabled: boolean;
  newsFreshnessEnabled: boolean;
  semanticDedupThreshold: number;
  xTools: { enabled: boolean };
  bilibiliTools: { enabled: boolean };
  xhsTools: { enabled: boolean };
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
  embeddings?: SiliconFlowEmbeddings;
  fetcher?: SourceFetcher;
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

function fanOutNames(pair: string[], query: string, settings: QualitySettings): string[] {
  const withGithub = wantsGithub(query) && !pair.includes('github') ? [...pair, 'github'] : pair;
  const bili = settings.bilibiliTools?.enabled === true && wantsBilibili(query);
  const xhs = settings.xhsTools?.enabled === true && wantsXhs(query);
  const lead = bili ? 'bilibili' : xhs ? 'xhs' : settings.xTools?.enabled === true && wantsX(query) ? 'x' : null;
  return lead === null ? withGithub : [lead, ...withGithub.filter((name) => name !== lead)];
}

function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    const host = normalizeHostname(parsed.hostname);
    if (host.includes('.')) parsed.hostname = host;
    parsed.pathname = parsed.pathname.replace(/\/+$/u, '');
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_|spm$|scm$|from$|source$|ref$)/iu.test(key)) parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

function mergeRoundRobin(results: WebSearchResult[]): WebSearchSource[] {
  const lists = results.map((result) => result.sources ?? []);
  const maxRank = lists.reduce((max, list) => Math.max(max, list.length), 0);
  const seen = new Set<string>();
  const merged: WebSearchSource[] = [];
  for (let rank = 0; rank < maxRank; rank += 1) {
    for (const list of lists) {
      const source = list[rank];
      if (source === undefined) continue;
      const key = normalizeUrl(source.url);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(source);
    }
  }
  return merged;
}

function firstContent(results: WebSearchResult[]): string | undefined {
  for (const result of results) {
    if (typeof result.content === 'string' && result.content.length > 0) return result.content;
  }
  return undefined;
}

function isInternalDeadline(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true && signal.reason?.name === 'TimeoutError';
}

function hasOfficialSource(successes: SuccessEntry[], domains: string[]): boolean {
  return successes.some(({ result }) => result.sources.some((source) => domains.some((domain) => hostMatchesDomain(source.url, domain))));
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
  const config = providerSettings(settings, entry.id);
  if (provider === undefined || typeof provider.searchWithDomains !== 'function' || config?.enabled === false) {
    return undefined;
  }
  try {
    if (!provider.available() || !(await provider.ready())) {
      return undefined;
    }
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
  const config = providerSettings(settings, entry.id);
  if (provider === undefined || typeof provider.search !== 'function' || config?.enabled === false) {
    return undefined;
  }
  try {
    if (!provider.available() || !(await provider.ready())) {
      return undefined;
    }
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
  declare embeddings: SiliconFlowEmbeddings | undefined;
  declare fetcher: SourceFetcher | undefined;

  constructor({ settings, providers, runner, embeddings, fetcher }: QualityEngineOptions) {
    this.settings = settings;
    this.providers = providers;
    this.runner = runner;
    this.embeddings = embeddings;
    this.fetcher = fetcher;
  }

  async search(request: QualitySearchRequest, signal?: AbortSignal): Promise<WebSearchResult | undefined> {
    const settings = this.settings();
    const { intent, syntax, language } = resolveRouting(request, settings);
    const hasDateBounds = syntax.after !== undefined || syntax.before !== undefined;
    const pair = qualityPair(request.query, intent);
    const excluded = new Set(Array.isArray(settings.qualityExcludedProviders) ? settings.qualityExcludedProviders : []);
    const maxEngines = Number.isSafeInteger(settings.qualityMaxEngines) && settings.qualityMaxEngines > 0 ? settings.qualityMaxEngines : 4;
    const names = fanOutNames(pair, request.query, settings)
      .filter((name) => !excluded.has(name))
      .slice(0, maxEngines);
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

    const aiNews = intent === 'news' && isAiQuery(request.query);
    if (
      settings.newsFreshnessEnabled !== false &&
      intent === 'news' &&
      !aiNews &&
      !hasDateBounds &&
      successes.reduce((total, { result }) => total + countFreshSources(result.sources), 0) < NEWS_FRESHNESS_MIN_DATED
    ) {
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
    const providerByUrl = new Map<string, string>();
    for (const { name, result } of successes) {
      for (const source of result.sources) {
        if (!providerByUrl.has(source.url)) providerByUrl.set(source.url, name);
      }
    }

    const merged = mergeRoundRobin(successes.map((entry) => entry.result));
    if (merged.length === 0) return undefined;
    let candidates = syntax.site === undefined ? merged : merged.filter((source) => hostMatchesDomain(source.url, syntax.site));
    if (candidates.length === 0) {
      return { sources: [], truncated: false };
    }
    if (intent === 'news' && language !== undefined) {
      const filtered = filterNewsLanguage(candidates, language);
      if (filtered.length > 0) {
        candidates = filtered;
      } else {
        candidates = candidates.filter((source) => newsDomainLanguage(source.url) === undefined);
        if (candidates.length === 0) return undefined;
      }
    }
    if (this.embeddings !== undefined) {
      try {
        candidates = await this.embeddings.dedupe(candidates, settings.semanticDedupThreshold ?? 0.95, signal);
      } catch (error) {
        if (!isInternalDeadline(signal)) throw error;
      }
    }

    const sortOptions: { news: boolean; language?: string; providerBoost?: (source: WebSearchSource) => number } = {
      news: intent === 'news',
      language,
      ...(aiNews
        ? {
            providerBoost: (source: WebSearchSource) => {
              const entry = PROVIDER_CATALOG.find((candidate) => 'newsBoost' in candidate && candidate.newsBoost !== undefined);
              return entry !== undefined && 'newsBoost' in entry && providerByUrl.get(source.url) === entry.id ? entry.newsBoost : 0;
            },
          }
        : {}),
    };

    const ranked = sortByAuthority(
      candidates.map((source, index) => ({ source, score: 0, index })),
      sortOptions,
    ).map((entry) => entry.source);

    const content = firstContent(successes.map((entry) => entry.result));
    let finalSources: WebSearchSource[];
    try {
      finalSources = await enrichSources({
        sources: ranked.slice(0, target),
        query: request.query,
        settings,
        fetcher: this.fetcher,
        signal,
      });
    } catch (error) {
      if (!isInternalDeadline(signal)) throw error;
      finalSources = ranked.slice(0, target);
    }
    return {
      ...(content === undefined ? {} : { content }),
      sources: finalSources,
      truncated: candidates.length > target,
    };
  }
}
