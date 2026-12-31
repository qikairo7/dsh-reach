import type { WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { isDeprecatedDocUrl, officialDomainsForQuery } from './officialDocs.ts';
import { hostMatchesDomain, normalizeHostname } from './domains.ts';

const UNRESERVED_PERCENT = /^[A-Za-z0-9._~-]$/u;

function canonicalPercentEncoding(value: string): string {
  return value.replace(/%([0-9a-f]{2})/giu, (match, hex: string) => {
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return UNRESERVED_PERCENT.test(char) ? char : '%' + hex.toUpperCase();
  });
}

export function normalizeSourceUrl(url: string, preserveSection = false): string {
  try {
    const parsed = new URL(url);
    if (!preserveSection || !parsed.hash || parsed.hash === '#top') parsed.hash = '';
    else parsed.hash = canonicalPercentEncoding(parsed.hash);
    parsed.hostname = normalizeHostname(parsed.hostname);
    parsed.pathname = canonicalPercentEncoding(parsed.pathname).replace(/\/+$/u, '');
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(?:utm_[a-z0-9_-]+|spm|scm|gclid|fbclid|msclkid)$/iu.test(key)) parsed.searchParams.delete(key);
    }
    parsed.searchParams.sort();
    return parsed.toString();
  } catch {
    return url;
  }
}

function nonBlank(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function mergeSourceDetails(current: WebSearchSource, next: WebSearchSource): WebSearchSource {
  const currentTitle = nonBlank(current.title);
  const nextTitle = nonBlank(next.title);
  const title = currentTitle === undefined && nextTitle !== undefined ? nextTitle : undefined;

  const currentSummary = nonBlank(current.summary);
  const nextSummary = nonBlank(next.summary);
  const summary =
    nextSummary !== undefined && (currentSummary === undefined || nextSummary.trim().length > currentSummary.trim().length)
      ? nextSummary
      : undefined;

  const currentSnippet = nonBlank(current.snippet);
  const nextSnippet = nonBlank(next.snippet);
  const snippet =
    nextSnippet !== undefined && (currentSnippet === undefined || nextSnippet.trim().length > currentSnippet.trim().length)
      ? nextSnippet
      : undefined;

  const currentPublishedAt = nonBlank(current.publishedAt);
  const nextPublishedAt = nonBlank(next.publishedAt);
  const publishedAt = currentPublishedAt === undefined && nextPublishedAt !== undefined ? nextPublishedAt : undefined;

  if (title === undefined && summary === undefined && snippet === undefined && publishedAt === undefined) return current;
  return {
    ...current,
    ...(title === undefined ? {} : { title }),
    ...(summary === undefined ? {} : { summary }),
    ...(snippet === undefined ? {} : { snippet }),
    ...(publishedAt === undefined ? {} : { publishedAt }),
  };
}

export function dedupeSources(sources: readonly WebSearchSource[]): WebSearchSource[] {
  const indexByUrl = new Map<string, number>();
  const kept: WebSearchSource[] = [];
  for (const source of sources) {
    const key = normalizeSourceUrl(source.url, true);
    const existingIndex = indexByUrl.get(key);
    if (existingIndex === undefined) {
      indexByUrl.set(key, kept.length);
      kept.push(source);
    } else {
      kept[existingIndex] = mergeSourceDetails(kept[existingIndex], source);
    }
  }
  return kept;
}

export function mergeSearchResults(results: readonly WebSearchResult[]): WebSearchResult {
  const lists = results.map((result) => result.sources);
  const maxRank = lists.reduce((max, list) => Math.max(max, list.length), 0);
  const merged: WebSearchSource[] = [];
  for (let rank = 0; rank < maxRank; rank += 1) {
    for (const list of lists) {
      const source = list[rank];
      if (source !== undefined) merged.push(source);
    }
  }
  const content = results.find((result) => typeof result.content === 'string' && result.content.trim().length > 0)?.content;
  return {
    ...(content === undefined ? {} : { content }),
    sources: dedupeSources(merged),
    truncated: results.some((result) => result.truncated),
  };
}

export function matchesOfficialDomain(source: WebSearchSource, domains: readonly string[]): boolean {
  return domains.some((domain) => hostMatchesDomain(source.url, domain)) && !isDeprecatedDocUrl(source.url);
}

export function rankSearchResult(
  result: WebSearchResult,
  query: string,
  maxResults: number | undefined,
  preferOfficial: boolean,
): WebSearchResult {
  const limit = maxResults !== undefined && Number.isSafeInteger(maxResults) && maxResults > 0 ? maxResults : 10;
  const domains = preferOfficial ? officialDomainsForQuery(query) : [];
  const prioritizeCurrent = !/\bv?\d+(?:\.\d+){1,3}\b|release|发布|历史|旧版/iu.test(query);
  const score = (source: WebSearchSource) => {
    if (/^(?:access denied|just a moment|sign in to continue|请先登录|安全验证)[.!…。\s]*$/iu.test(source.title?.trim() ?? '')) return -2;
    if (domains.length && matchesOfficialDomain(source, domains) && !isDeprecatedDocUrl(source.url)) return 2;
    if (new Set(domains).has('nodejs.org') && prioritizeCurrent && isDeprecatedDocUrl(source.url)) return -1;
    return 0;
  };
  const noBound = maxResults === undefined;
  const unique = dedupeSources(result.sources);
  const ranked = unique.map((source) => ({ source, score: score(source) })).sort((a, b) => b.score - a.score);
  return {
    ...result,
    sources: ranked.slice(0, noBound ? ranked.length : limit).map(({ source }) => source),
    truncated: result.truncated || (!noBound && ranked.length > limit),
  };
}
