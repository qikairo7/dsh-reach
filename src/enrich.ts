import type { WebFetchProvider, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { isAbortLike } from './errors.ts';
import { isOfficialDocHost } from './authority.ts';
import { cleanMarkdown, htmlToText } from './clean.ts';
import { summarizeContent, summarizeTechnicalContent } from './summarize.ts';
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

interface EnrichContext {
  query: string;
  settings: EnrichSettings;
  fetcher: SourceFetcher;
  signal?: AbortSignal;
}

interface EnrichPass extends Omit<EnrichContext, 'fetcher'> {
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

async function enrichSource(source: WebSearchSource, { query, settings, fetcher, signal }: EnrichContext): Promise<WebSearchSource> {
  try {
    const result = await fetcher.fetch({ url: source.url }, signal);
    let content = result?.body?.content;
    if (typeof content !== 'string') return source;
    if (result.body.kind === 'html' || /<html|<!doctype|<body|<div|<script/iu.test(content)) {
      content = htmlToText(content);
    }
    content = cleanMarkdown(content, source.url);
    if (content.length < 200) return source;
    const { minChars, maxChars } = summaryBounds(settings);
    const summary = isTechnicalSource(source)
      ? summarizeTechnicalContent(content, query, minChars, maxChars)
      : summarizeContent(content, query, minChars, maxChars);
    if (summary.length < 200) return source;
    const originalSummary = typeof source.summary === 'string' ? source.summary : '';
    if (summary.length < minChars || summary.length <= originalSummary.length) return source;
    return { ...source, summary };
  } catch (error) {
    if (isAbortLike(error)) throw error;
    return source;
  }
}

export async function enrichSources({ sources, query, settings, fetcher, signal, now }: EnrichPass): Promise<WebSearchSource[]> {
  if (settings.enrichEnabled === false || fetcher === undefined) return sources;
  const topN = Math.min(researchDepth(query, Math.max(Number(settings.enrichTopN), 0), now), sources.length);
  if (topN === 0) return sources;
  return Promise.all(sources.map((source, index) => (index < topN ? enrichSource(source, { query, settings, fetcher, signal }) : source)));
}
