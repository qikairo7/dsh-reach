import type { WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { mergeSearchResults, normalizeSourceUrl } from './searchResults.ts';

const RRF_K = 60;

export function fuseSearchRankings(results: readonly WebSearchResult[]): WebSearchSource[] {
  const canonical = mergeSearchResults(results).sources;
  const scores = new Map<string, number>();
  for (const result of results) {
    const seen = new Set<string>();
    for (const [index, source] of result.sources.entries()) {
      const key = normalizeSourceUrl(source.url, true);
      if (seen.has(key)) continue;
      seen.add(key);
      scores.set(key, (scores.get(key) ?? 0) + 1 / (RRF_K + index + 1));
    }
  }
  return canonical
    .map((source, order) => ({ source, order, score: scores.get(normalizeSourceUrl(source.url, true)) ?? 0 }))
    .sort((left, right) => right.score - left.score || left.order - right.order)
    .map(({ source }) => source);
}
