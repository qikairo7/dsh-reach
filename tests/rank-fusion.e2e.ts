import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const ANYSEARCH_URL = 'https://api.anysearch.com/v1/search';
const KEENABLE_URL = 'https://api.keenable.ai/v1/search/public';
const QUERY = 'quasar observatory instrumentation';

interface SourceInput {
  readonly url: string;
  readonly title?: string;
  readonly snippet?: string;
  readonly publishedAt?: string;
}

interface ProviderResults {
  readonly anysearch?: readonly SourceInput[];
  readonly keenable?: readonly SourceInput[];
}

function source(url: string, label = url): SourceInput {
  return { url, title: label, snippet: label };
}

async function searchWith(results: ProviderResults, maxResults = 10, config: Record<string, unknown> = {}) {
  return await withPublicToolRuntime(
    {
      pluginConfig: {
        searchMode: 'quality',
        qualityMaxEngines: 3,
        languageRouting: false,
        intentRouting: false,
        officialDocsEnabled: false,
        newsFreshnessEnabled: false,
        enrichEnabled: false,
        httpEnabled: false,
        anysearchEnabled: true,
        anysearchNetworkMode: 'host',
        keenableEnabled: true,
        keenableNetworkMode: 'host',
        tavilyEnabled: false,
        firecrawlEnabled: false,
        tinyfishEnabled: false,
        crawl4aiEnabled: false,
        zhihuEnabled: false,
        ...config,
      },
      fixtures: [
        { url: ANYSEARCH_URL, method: 'POST', body: { code: 0, data: { results: results.anysearch ?? [] } } },
        { url: KEENABLE_URL, method: 'POST', body: { results: results.keenable ?? [] } },
      ],
    },
    async ({ execute, requests, runtime }) => {
      const output = await execute('web_search', { queries: [config.officialDocsEnabled ? 'Node.js fs docs' : QUERY], maxResults });
      expect(output.startsWith('Error:')).toBe(false);
      const urls = [...output.matchAll(/^- \[.*?\]\((https?:\/\/[^\s)]+)\)/gmu)].map((match) => match[1] as string);
      expect(new Set(urls).size).toBe(urls.length);
      expect(requests.map((request) => request.url).sort()).toEqual(runtime.outbound.map((record) => record.target).sort());
      return { output, requests, urls, truncated: output.includes('(Showing the first ') };
    },
  );
}

test('质量搜索按 RRF 融合各来源原始排名，不把靠后的结果交错到前列', { platforms: ['node'] }, async () => {
  const ranked = await searchWith({
    anysearch: [source('https://a.example/a1'), source('https://a.example/a2'), source('https://a.example/a3')],
    keenable: [source('https://b.example/b1'), source('https://b.example/b2'), source('https://b.example/b3')],
  });
  expect(ranked.requests.map((r) => r.url).sort()).toEqual([ANYSEARCH_URL, KEENABLE_URL].sort());
  expect(ranked.urls).toEqual([
    'https://a.example/a1',
    'https://b.example/b1',
    'https://a.example/a2',
    'https://b.example/b2',
    'https://a.example/a3',
    'https://b.example/b3',
  ]);
});

test('质量搜索优先提升多个来源共同支持的原始排名', { platforms: ['node'] }, async () => {
  const consensus = await searchWith({
    anysearch: [source('https://a.example/a1'), source('https://shared.example/consensus'), source('https://a.example/a3')],
    keenable: [source('https://shared.example/consensus'), source('https://b.example/b2'), source('https://b.example/b3')],
  });
  expect(consensus.urls).toEqual([
    'https://shared.example/consensus',
    'https://a.example/a1',
    'https://b.example/b2',
    'https://a.example/a3',
    'https://b.example/b3',
  ]);
});

test('质量搜索同一来源的重复 URL 只按首次排名贡献融合分数', { platforms: ['node'] }, async () => {
  const output = await searchWith({
    anysearch: [
      source('https://a.example/a1'),
      source('https://repeat.example/repeat?utm_source=first', 'First repeat title'),
      source('https://repeat.example/repeat#top', 'Later repeat title'),
      source('https://repeat.example/repeat?utm_source=last', 'Last repeat title'),
    ],
    keenable: [source('https://b.example/b1'), source('https://b.example/b2'), source('https://b.example/b3')],
  });
  expect(output.urls).toEqual([
    'https://a.example/a1',
    'https://b.example/b1',
    'https://repeat.example/repeat?utm_source=first',
    'https://b.example/b2',
    'https://b.example/b3',
  ]);
  expect(output.output).toContain('[First repeat title](https://repeat.example/repeat?utm_source=first) — First repeat title');
  expect(output.output).not.toContain('Later repeat title');
  expect(output.output).not.toContain('Last repeat title');
});

test('质量搜索同分保留原始顺序，空来源不贡献权重，截断标志保持不变', { platforms: ['node'] }, async () => {
  const tied = await searchWith({
    anysearch: [source('https://a.example/a1')],
    keenable: [source('https://b.example/b1')],
  });
  expect(tied.urls).toEqual(['https://a.example/a1', 'https://b.example/b1']);
  const empty = await searchWith({ anysearch: [source('https://a.example/a1')], keenable: [] }, 1);
  expect(empty.urls).toEqual(['https://a.example/a1']);
  expect(empty.truncated).toBe(false);
});

test('质量搜索保留官方文档优先级，并降低登录页与过期 Node.js 文档排名', { platforms: ['node'] }, async () => {
  const lookalike = 'https://nodejs.org.example.com/reference';
  const blocked = { ...source('https://blog.example.com/blocked'), title: 'Sign in to continue' };
  const current = 'https://nodejs.org/api/fs.html';
  const obsolete = 'https://nodejs.org/docs/v18/api/fs.html';
  const result = await searchWith(
    { anysearch: [source(lookalike), blocked, source(obsolete)], keenable: [source(lookalike), source(current)] },
    10,
    { officialDocsEnabled: true },
  );
  expect(result.urls).toEqual([current, lookalike, obsolete, blocked.url]);
});
