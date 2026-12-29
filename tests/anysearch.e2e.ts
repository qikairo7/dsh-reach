import { expect, test } from 'e2e';
import { createEvalRuntime } from './agent-eval/runtime.ts';
import type { EvalRuntime } from './agent-eval/runtime.ts';
import type { EvalCase } from './agent-eval/types.ts';

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
}

type SearchTool = {
  readonly execute?: (input: Record<string, unknown>, context: Record<string, unknown>) => Promise<unknown>;
};

function searchScenario(body: unknown): EvalCase {
  return {
    id: 'dsh-anysearch-public-results',
    title: 'AnySearch public result rendering',
    cluster: 'provider',
    sourceNote: 'Offline AnySearch HTTP fixture',
    environment: 'dsh',
    prompt: 'Search for the requested item.',
    profile: 'baseline',
    dshWebConfig: { searchProvider: 'auto', fetchProvider: 'http' },
    pluginConfig: {
      httpEnabled: false,
      anysearchEnabled: true,
      anysearchApiKeyEnv: 'DSH_E2E_ANYSEARCH_KEY',
      anysearchBaseURL: 'https://api.anysearch.com',
      anysearchNetworkMode: 'host',
      keenableEnabled: false,
      exaEnabled: false,
      tavilyEnabled: false,
      firecrawlEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
      zhihuEnabled: false,
      intentRouting: false,
      languageRouting: false,
      officialDocsEnabled: false,
      newsFreshnessEnabled: false,
      enrichEnabled: false,
      searchMode: 'fast',
      fastMaxFallbacks: 0,
      maxSnippetChars: 800,
    },
    fixtures: [
      {
        url: 'https://api.anysearch.com/v1/search',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: body as Record<string, unknown>,
      },
    ],
    graders: [],
  };
}

async function withResponse(
  body: unknown,
  run: (calls: CapturedRequest[], search: (query: string, maxResults?: number) => Promise<string>) => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  let runtime: EvalRuntime | undefined;
  let fixtureFetch: typeof fetch | undefined;
  const calls: CapturedRequest[] = [];
  try {
    runtime = await createEvalRuntime(searchScenario(body), { id: 'baseline', description: '' });
    const restoreFetch = globalThis.fetch;
    fixtureFetch = restoreFetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: input instanceof Request ? input.url : String(input),
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return restoreFetch(input, init);
    }) as typeof fetch;
    const searchTool = runtime.tools.web_search as SearchTool | undefined;
    if (searchTool === undefined) throw new Error('web_search tool was not registered');
    const execute: NonNullable<SearchTool['execute']> | undefined = searchTool.execute;
    if (typeof execute !== 'function') throw new Error('web_search tool was not registered');
    const search = async (query: string, maxResults?: number) => {
      const result = await execute.call(
        searchTool,
        {
          queries: [query],
          ...(maxResults === undefined ? {} : { maxResults }),
        },
        { toolCallId: 'anysearch-public', messages: [] },
      );
      if (typeof result !== 'string') throw new Error('web_search returned a non-text tool result');
      return result;
    };
    await run(calls, search);
  } finally {
    if (fixtureFetch !== undefined) globalThis.fetch = fixtureFetch;
    if (runtime !== undefined) await runtime.dispose();
    globalThis.fetch = originalFetch;
  }
}

test.describe('AnySearch 公开搜索结果', { platforms: ['node'], tags: ['providers', 'anysearch'] }, () => {
  test('无 URL 和非法 URL 结果不消耗正文预算，搜索请求保留数量与操作符限制', { tags: ['smoke'] }, async () => {
    const marker = '有效结果摘要';
    await withResponse(
      {
        code: 0,
        data: {
          results: [
            { title: '非法链接', url: 'javascript:alert(1)', content: marker },
            { title: '无链接', snippet: '不应公开', content: '无链接正文'.repeat(35_000) },
            { title: '空链接', url: '', content: '无'.repeat(200_000) },
            {
              title: '有效结果',
              url: 'https://example.com/valid',
              snippet: '公开摘要',
              content: `${marker}\n${'正文'.repeat(55_000)}`,
              published_at: '2026-12-26',
            },
          ],
        },
      },
      async (calls, search) => {
        const result = await search(`${marker} site:example.com lang:zh after:2026-01-01`, 50);
        expect(calls).toHaveLength(1);
        const [call] = calls;
        if (!call) throw new Error('未收到搜索请求');
        expect(JSON.parse(call.body)).toEqual({ query: marker, max_results: 10, language: 'zh' });
        expect(call.headers.get('authorization')).toEqual(null);
        expect(result).toContain('https://example.com/valid');
        expect(result).toContain('有效结果');
        expect(result).toContain('2026-12-26');
        expect(result).toContain(marker);
        expect(result).toContain('site:');
        expect(result).toContain('after:');
        expect(result.includes('javascript:alert(1)')).toBe(false);
        expect(result.includes('无链接')).toBe(false);
        expect(result.includes('不应公开')).toBe(false);
        expect(result.includes('无链接正文')).toBe(false);
      },
    );
  });

  test('有效结果共享 200000 字符预算，后续结果按剩余预算截断', async () => {
    const marker = '超出预算';
    await withResponse(
      {
        code: 0,
        data: {
          results: [
            { title: '第一项', url: 'https://example.com/one', content: '甲'.repeat(199_997) },
            { title: '第二项', url: 'https://example.com/two', content: `乙乙乙${marker}` },
          ],
        },
      },
      async (_calls, search) => {
        const result = await search('budget truncation');
        expect(result).toContain('甲'.repeat(800));
        expect(result).toContain('乙乙乙');
        expect(result.includes(marker)).toBe(false);
      },
    );
  });
});
