import type { WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { normalizeHostname } from './domains.ts';

export function normalizeSourceUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    parsed.hostname = normalizeHostname(parsed.hostname);
    parsed.pathname = parsed.pathname.replace(/\/+$/u, '');
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_|spm$|scm$|from$|source$|ref$)/iu.test(key)) parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

export function dedupeSources(sources: readonly WebSearchSource[]): WebSearchSource[] {
  const seen = new Set<string>();
  const kept: WebSearchSource[] = [];
  for (const source of sources) {
    const key = normalizeSourceUrl(source.url);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(source);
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
