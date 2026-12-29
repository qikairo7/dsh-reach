import assert from 'node:assert/strict';
import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const SEARCH_URL = 'https://api.anysearch.com/v1/search';
const PAGE_URL = 'https://example.org/manual';
const CONFIG = {
  searchMode: 'fast',
  fastMaxFallbacks: 0,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  anysearchEnabled: true,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  httpEnabled: true,
  fetchViaHostProxy: true,
  fetchOrder: 'http',
  cleanFetchOrder: 'http',
  fetchMode: 'fast',
  enrichEnabled: false,
  maxSnippetChars: 1500,
} as const;

const EARLY = 'Opening background';
const ENGLISH = 'Quantum flux calibration stabilizes quantum flux measurements during quantum flux calibration.';
const CHINESE = '量子通量校准用于稳定量子通量测量，并记录量子通量校准结果。';
const MIXED = '量子通量校准 uses quantum flux calibration to stabilize 量子通量 measurements and calibration results.';
const LATE = 'Late context';

function prose(repeats: number): string {
  return Array.from({ length: repeats }, (_, index) => `Filler sentence ${index} carries ordinary background information.`).join(' ');
}

async function searchContent(content: string, query: string): Promise<string> {
  return withPublicToolRuntime(
    {
      pluginConfig: CONFIG,
      fixtures: [
        {
          url: SEARCH_URL,
          method: 'POST',
          body: { code: 0, data: { results: [{ url: PAGE_URL, title: 'Passage ranking', content }] } },
        },
      ],
    },
    async ({ execute, runtime }) => {
      const result = await execute('web_search', { queries: [query], maxResults: 1 });
      expect(runtime.outbound).toEqual([{ target: SEARCH_URL, matched: true }]);
      return result;
    },
  );
}

test.describe('公开搜索结果的查询段落排序', { platforms: ['node'], tags: ['smoke', 'search', 'passage-ranking'] }, () => {
  test('英文长文优先保留后部的相关段落', async () => {
    const result = await searchContent([EARLY, prose(42), ENGLISH, prose(20), LATE].join(' '), 'quantum flux calibration');
    expect(result).toContain(ENGLISH);
    expect(result.indexOf(EARLY)).toBeLessThan(result.indexOf(ENGLISH));
    expect(result).not.toContain(LATE);
  });

  test('中文查询优先保留后部的相关段落', async () => {
    const result = await searchContent([EARLY, prose(42), CHINESE, prose(20), LATE].join(' '), '量子通量校准');
    expect(result).toContain(CHINESE);
    expect(result.indexOf(EARLY)).toBeLessThan(result.indexOf(CHINESE));
    expect(result).not.toContain(LATE);
  });

  test('中英混合查询同时覆盖中文和英文相关段落', async () => {
    const result = await searchContent(
      [EARLY, prose(20), ENGLISH, prose(20), CHINESE, prose(20), MIXED, prose(20), LATE].join('\n\n'),
      'quantum flux 量子通量校准',
    );
    expect(result).toContain(ENGLISH);
    expect(result).toContain(CHINESE);
    expect(result).toContain(MIXED);
    expect(result.indexOf(ENGLISH)).toBeLessThan(result.indexOf(CHINESE));
    expect(result.indexOf(CHINESE)).toBeLessThan(result.indexOf(MIXED));
    expect(result).not.toContain(LATE);
  });

  test('空白查询在公开入口被拒绝且不发起请求', async () => {
    await withPublicToolRuntime({ pluginConfig: CONFIG }, async ({ execute, runtime }) => {
      assert.match(await execute('web_search', { queries: [''], maxResults: 1 }), /error|non-empty|empty query/iu);
      expect(runtime.outbound).toEqual([]);
    });
  });

  test('无匹配词项时按原文顺序选择段落并遵守摘要长度上限', async () => {
    const opening = prose(45);
    const ending = LATE;
    const result = await searchContent([opening, ENGLISH, ending].join(' '), '?!');
    expect(result).toContain(prose(5));
    expect(result).not.toContain(ending);
    expect(result.length).toBeLessThan(1750);
    expect(result).not.toContain(ENGLISH);
  });

  test('章节读取仍保留对应正文和定位', async () => {
    const page =
      '<main><h1>Manual</h1><p>' +
      prose(20) +
      '</p><section id="calibration"><h2>Calibration</h2><p>' +
      ENGLISH +
      '</p></section><section id="appendix"><h2>Appendix</h2><p>Appendix details.</p></section></main>';
    await withPublicToolRuntime(
      {
        pluginConfig: CONFIG,
        fixtures: [{ url: PAGE_URL, method: 'GET', headers: { 'content-type': 'text/html; charset=utf-8' }, body: page }],
      },
      async ({ execute, requests }) => {
        const result = await execute('web_fetch', { url: PAGE_URL + '#calibration' });
        expect(result).toContain(ENGLISH);
        expect(result).toContain('Calibration');
        expect(result.includes('Appendix details.')).toBe(false);
        expect(requests.map((request) => request.url)).toEqual([PAGE_URL + '#calibration']);
      },
    );
  });

  test('不同查询在同一正文中选出各自相关的段落', async () => {
    const englishFirst = [EARLY, prose(20), ENGLISH, prose(20), CHINESE, prose(20), MIXED, prose(20), LATE].join('\n\n');
    const english = await searchContent(englishFirst, 'quantum flux calibration');
    const chinese = await searchContent(englishFirst, '量子通量校准');
    expect(english).toContain(ENGLISH);
    expect(english).not.toContain(CHINESE);
    expect(chinese).toContain(CHINESE);
    expect(chinese).not.toContain(ENGLISH);
  });
});
