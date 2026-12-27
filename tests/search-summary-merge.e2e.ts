import type { WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { expect, test } from 'e2e';
import { enrichSources } from '../src/enrich.ts';
import { dedupeSources, mergeSearchResults, rankSearchResult } from '../src/searchResults.ts';

const query = 'typescript generics';
const shortSummary = 'alpha';
const longSummary = `TypeScript generics guide ${'generic type parameter constraints inference '.repeat(22)}typescript generics`.trim();
const fetchedSummary = 'Fetched page summary covering typescript generics in depth. '.repeat(40);

function makeFetcher() {
  const fetchedUrls: string[] = [];
  return {
    fetchedUrls,
    fetch: async ({ url }: { url: string }) => {
      fetchedUrls.push(url);
      return {
        url,
        statusCode: 200,
        truncated: false,
        body: { kind: 'text' as const, content: fetchedSummary },
      };
    },
  };
}

const enrichSettings = {
  enrichEnabled: true,
  enrichTopN: 2,
  enrichSummaryMinChars: 800,
  enrichSummaryMaxChars: 1500,
};

test.describe('多来源去重摘要合并', { platforms: ['node'] }, () => {
  test('同规范化 URL 保留首个 url/title/顺序并采用更长 summary，不修改入参', () => {
    const first: WebSearchSource = {
      url: 'https://example.com/a?utm_source=x',
      title: 'First title',
      summary: shortSummary,
    };
    const second: WebSearchSource = {
      url: 'https://example.com/a#top',
      title: 'Second title',
      summary: longSummary,
    };
    const firstSnapshot = { ...first };
    const secondSnapshot = { ...second };
    const other: WebSearchSource = { url: 'https://example.com/b', title: 'Other', summary: 'other summary' };

    const merged = mergeSearchResults([
      { sources: [first, other], truncated: false },
      { sources: [second], truncated: true },
    ]);

    expect(longSummary.length).toBeGreaterThan(800);
    expect(longSummary.length).toBeLessThan(1500);
    expect(merged.sources).toHaveLength(2);
    expect(merged.sources.map((item) => item.url)).toEqual([first.url, other.url]);
    expect(merged.sources[0]?.title).toBe('First title');
    expect(merged.sources[0]?.summary).toBe(longSummary);
    expect(merged.truncated).toBe(true);
    expect(first).toEqual(firstSnapshot);
    expect(second).toEqual(secondSnapshot);
  });

  test('合并长摘要后 enrichSources 跳过重复抓取，未合并的短摘要会触发抓取', async () => {
    const now = Date.UTC(2026, 0, 1);
    const firstResult = {
      sources: [{ url: 'https://example.com/a?utm_source=x', title: 'First title', summary: shortSummary }],
      truncated: false,
    };
    const secondResult = {
      sources: [{ url: 'https://example.com/a#top', title: 'Second title', summary: longSummary }],
      truncated: false,
    };

    const unmergedFetcher = makeFetcher();
    const unmergedEnriched = await enrichSources({
      sources: [...firstResult.sources],
      query,
      settings: enrichSettings,
      fetcher: unmergedFetcher,
      now,
    });
    expect(unmergedFetcher.fetchedUrls).toEqual(['https://example.com/a?utm_source=x']);
    expect(unmergedEnriched[0]?.summary).not.toBe(shortSummary);

    const merged = mergeSearchResults([firstResult, secondResult]);
    const mergedFetcher = makeFetcher();
    const mergedEnriched = await enrichSources({
      sources: [...merged.sources],
      query,
      settings: enrichSettings,
      fetcher: mergedFetcher,
      now,
    });
    expect(mergedFetcher.fetchedUrls).toEqual([]);
    expect(mergedEnriched[0]?.summary).toBe(longSummary);
  });

  test('rankSearchResult 同样补齐同源长摘要', () => {
    const ranked = rankSearchResult(
      {
        sources: [
          { url: 'https://example.com/a', title: 'First', summary: shortSummary },
          { url: 'https://example.com/a?utm_campaign=second', title: 'Second', summary: longSummary },
        ],
        truncated: false,
      },
      query,
      10,
      false,
    );
    expect(ranked.sources).toHaveLength(1);
    expect(ranked.sources[0]?.title).toBe('First');
    expect(ranked.sources[0]?.summary).toBe(longSummary);
  });

  test('较短的后续字段不覆盖已有内容，空白摘要视为空并采用后续摘要', () => {
    const merged = dedupeSources([
      {
        url: 'https://example.com/keep',
        title: 'Keep title',
        summary: 'a much longer summary than later',
        snippet: 'short snippet',
        publishedAt: '2025-01-01T00:00:00.000Z',
      },
      {
        url: 'https://example.com/keep?utm_source=again',
        title: 'Later title',
        summary: 'short',
        snippet: 'a longer snippet from the later source',
      },
      { url: 'https://example.com/whitespace', title: 'WS', summary: '   ' },
      { url: 'https://example.com/whitespace', summary: 'non blank summary' },
    ]);

    expect(merged).toHaveLength(2);
    expect(merged[0]).toEqual({
      url: 'https://example.com/keep',
      title: 'Keep title',
      summary: 'a much longer summary than later',
      snippet: 'a longer snippet from the later source',
      publishedAt: '2025-01-01T00:00:00.000Z',
    });
    expect(merged[1]?.summary).toBe('non blank summary');
    expect(merged[1]?.title).toBe('WS');
  });

  test('首个来源缺少 title/snippet/publishedAt 时补齐，后续为空字段不写入', () => {
    const merged = dedupeSources([
      { url: 'https://example.com/fill', title: '' },
      {
        url: 'https://example.com/fill#top',
        title: 'Filled title',
        snippet: 'filled snippet',
        publishedAt: '2025-06-01T00:00:00.000Z',
      },
      { url: 'https://example.com/fill-2', summary: 'kept' },
      { url: 'https://example.com/fill-2#top', title: '   ', snippet: '', publishedAt: '' },
    ]);

    expect(merged[0]).toEqual({
      url: 'https://example.com/fill',
      title: 'Filled title',
      snippet: 'filled snippet',
      publishedAt: '2025-06-01T00:00:00.000Z',
    });
    expect(merged[1]).toEqual({ url: 'https://example.com/fill-2', summary: 'kept' });
  });

  test('无重复来源时不新建对象并原样返回引用，纯空白或相等长度字段不替换', () => {
    const only: WebSearchSource = { url: 'https://example.com/only', title: 'Only', summary: 'abc' };
    const unique = dedupeSources([only]);
    expect(unique).toEqual([only]);
    expect(unique[0]).toBe(only);

    const equalLength = dedupeSources([
      { url: 'https://example.com/equal', summary: 'abc', snippet: 'xy' },
      { url: 'https://example.com/equal?utm_source=2', summary: 'xyz', snippet: '   ' },
      { url: 'https://example.com/equal?utm_source=3', summary: '   ', snippet: 'pq' },
    ]);
    expect(equalLength).toHaveLength(1);
    expect(equalLength[0]).toEqual({ url: 'https://example.com/equal', summary: 'abc', snippet: 'xy' });
  });
});
