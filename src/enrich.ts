import type { WebFetchProvider, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { isInternalDeadline } from './deadline.ts';
import { isAbortLike } from './errors.ts';
import { isOfficialDocHost } from './authority.ts';
import { cleanMarkdown, evidenceUrl, htmlToMarkdown } from './clean.ts';
import { queryTerms, summarizeContent, summarizeTechnicalContent } from './summarize.ts';
import { isTechnicalText } from './technical.ts';
import { DEFAULT_SETTINGS, positiveInteger } from './settings.ts';
import { researchDepth } from './intent.ts';

export type SourceFetcher = Pick<WebFetchProvider, 'fetch'>;

export interface EnrichSettings {
  enrichEnabled: boolean;
  enrichTopN: number;
  enrichSummaryMinChars?: number;
  enrichSummaryMaxChars?: number;
}

interface EnrichBase {
  query: string;
  signal?: AbortSignal;
}

interface EnrichContext extends EnrichBase {
  minChars: number;
  maxChars: number;
  terms: readonly string[];
  fetcher: SourceFetcher;
}

interface EnrichPass extends EnrichBase {
  settings: EnrichSettings;
  sources: WebSearchSource[];
  fetcher?: SourceFetcher;
  now: number;
}

function isTechnicalSource(source: WebSearchSource): boolean {
  try {
    const host = new URL(source.url).hostname.toLowerCase();
    if (isOfficialDocHost(host)) return true;
  } catch {}
  return isTechnicalText(`${source.title ?? ''} ${source.url}`);
}

function summaryBounds(settings: EnrichSettings): { minChars: number; maxChars: number } {
  const minChars = positiveInteger(settings.enrichSummaryMinChars, DEFAULT_SETTINGS.enrichSummaryMinChars);
  const maxChars = Math.max(positiveInteger(settings.enrichSummaryMaxChars, DEFAULT_SETTINGS.enrichSummaryMaxChars), minChars);
  return { minChars, maxChars };
}

function flattenText(text: unknown): string {
  return String(text ?? '')
    .replace(/\s+/gu, ' ')
    .trim();
}

function sameResourceUrl(candidate: string, fetched: string): boolean {
  const candidateHref = URL.parse(candidate)?.href;
  return candidateHref !== undefined && candidateHref === URL.parse(fetched)?.href;
}

function termsFoundIn(text: string, terms: readonly string[], endChars: number): string[] {
  const found = new Set(queryTerms(text, endChars));
  return terms.filter((term) => found.has(term));
}

async function enrichSource(
  source: WebSearchSource,
  { query, minChars, maxChars, terms, fetcher, signal }: EnrichContext,
): Promise<WebSearchSource> {
  const startChars = Math.max(200, minChars);
  const originalLength = typeof source.summary === 'string' ? source.summary.length : 0;
  const required = Math.max(200, minChars, originalLength + 1);
  if (required > maxChars) return source;
  const originalText = flattenText(source.summary);
  const originalTerms = termsFoundIn(originalText, terms, startChars);
  const needsVisibleGain = originalText.length >= startChars && originalTerms.length > 0 && originalTerms.length < terms.length;
  if (
    terms.length > 0 &&
    originalText.length >= startChars &&
    !/(?:…|\.{3,})$/u.test(originalText) &&
    originalTerms.length === terms.length
  ) {
    return source;
  }
  if (isInternalDeadline(signal)) return source;
  try {
    const result = await fetcher.fetch({ url: source.url }, signal);
    if (!(result.statusCode >= 200 && result.statusCode < 300) || !sameResourceUrl(source.url, evidenceUrl(result))) return source;
    let content = result?.body?.content;
    if (typeof content !== 'string') return source;
    if (result.body.kind === 'html' || /<html|<!doctype|<body|<div|<script/iu.test(content)) {
      content = htmlToMarkdown(content, source.url);
    } else {
      content = cleanMarkdown(content, source.url);
    }
    if (content.length < required) return source;
    const summary = isTechnicalSource(source)
      ? summarizeTechnicalContent(content, query, minChars, maxChars)
      : summarizeContent(content, query, minChars, maxChars);
    if (summary.length < required) return source;
    const summaryTerms = termsFoundIn(flattenText(summary), terms, startChars);
    if (needsVisibleGain && summaryTerms.length <= originalTerms.length) return source;
    return originalTerms.every((term) => summaryTerms.includes(term)) ? { ...source, summary } : source;
  } catch (error) {
    if (isInternalDeadline(signal)) return source;
    if (isAbortLike(error)) throw error;
    return source;
  }
}

export async function enrichSources({ sources, query, settings, fetcher, signal, now }: EnrichPass): Promise<WebSearchSource[]> {
  const normalized = sources.map((source) => {
    const hasSummary = typeof source.summary === 'string' && source.summary.trim() !== '';
    const hasSnippet = typeof source.snippet === 'string' && source.snippet.trim() !== '';
    return hasSummary || !hasSnippet ? source : { ...source, summary: source.snippet };
  });
  if (settings.enrichEnabled === false || fetcher === undefined) return normalized;
  const topN = Math.min(researchDepth(query, Math.max(Number(settings.enrichTopN), 0), now), normalized.length);
  if (topN === 0) return normalized;
  const { minChars, maxChars } = summaryBounds(settings);
  const terms = queryTerms(query);
  return Promise.all(
    normalized.map((source, index) =>
      index < topN ? enrichSource(source, { query, minChars, maxChars, terms, fetcher, signal }) : source,
    ),
  );
}
