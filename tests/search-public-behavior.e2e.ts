import { expect, test } from 'e2e';
import { apply } from '../src/index.ts';

const anySearchUrl = 'https://api.anysearch.com/v1/search';
const keenableSearchUrl = 'https://api.keenable.ai/v1/search';
const tavilyUrl = 'https://api.tavily.com/search';
const exaSearchUrl = 'https://api.exa.ai/search';
const exaContentsUrl = 'https://api.exa.ai/contents';
const articleUrl = 'https://8.8.8.8/articles/deep-dive';
const query = 'typescript generics';
const longSummary = 'TypeScript generics guide ' + 'generic type parameter constraints inference '.repeat(22) + 'typescript generics';

interface RequestRecord {
  url: string;
  body: unknown;
}

interface RegisteredFetch {
  readonly id: string;
  fetch(request: { readonly url: string }): Promise<{
    readonly statusCode: number;
    readonly url: string;
    readonly body: { readonly kind: string; readonly content: string };
    readonly truncated: boolean;
  }>;
}

function registerAutoFetch(config: Record<string, unknown>): RegisteredFetch {
  const providers = new Map<string, RegisteredFetch>();
  apply(
    {
      credentials: {
        resolve: async (reference: unknown) => ({
          value: String(reference).startsWith('EXA_API_KEY') ? 'fixture-exa-key' : 'fixture-http-key',
        }),
      },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: () => undefined,
        registerFetchProvider: (provider: RegisteredFetch) => providers.set(provider.id, provider),
      },
    } as never,
    {
      fetchMode: 'fast',
      httpEnabled: false,
      anysearchEnabled: false,
      keenableEnabled: false,
      exaEnabled: false,
      tavilyEnabled: false,
      firecrawlEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
      zhihuEnabled: false,
      ...config,
    } as never,
  );
  const auto = providers.get('auto');
  if (auto === undefined) throw new Error('auto fetch was not registered by the plugin');
  return auto;
}

async function withResponses<T>(responses: Record<string, unknown>, run: () => Promise<T>, pages: Record<string, string> = {}) {
  const original = globalThis.fetch;
  const requests: RequestRecord[] = [];
  const pageRequests: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (init?.method === 'GET') {
      if (!Object.hasOwn(pages, url)) throw new Error('Unexpected page request');
      pageRequests.push(url);
      return new Response(pages[url], { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ url, body });
    if (!Object.hasOwn(responses, url) || init?.method !== 'POST') throw new Error('Unexpected provider request');
    return Response.json(responses[url]);
  };
  try {
    return { result: await run(), requests, pageRequests };
  } finally {
    globalThis.fetch = original;
  }
}

function directFetch(html: string, requests: string[]) {
  const fetcher = registerAutoFetch({ httpEnabled: true, fetchViaHostProxy: true, fetchOrder: 'http' });
  return {
    async fetch(request: { readonly url: string }) {
      try {
        const { result } = await withResponses({}, () => fetcher.fetch(request), { [request.url]: html });
        return result;
      } finally {
        requests.push(request.url);
      }
    },
  };
}

async function officialSearch(query: string, initial: string[], supplement: string[]) {
  const { output, requests } = await searchThroughHost(
    { searchMode: 'quality', qualityMaxEngines: 1, anysearchEnabled: true, tavilyEnabled: true },
    {
      [anySearchUrl]: { code: 0, data: { results: initial.map((url) => ({ url, title: 'Primary source' })) } },
      [tavilyUrl]: { results: supplement.map((url) => ({ url, title: 'Supplement' })) },
    },
    query,
  );
  return { urls: output.sources.map((source) => source.url), requests };
}

test.describe('官方文档补搜与质量排序', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('React 查询保留首轮来源，仅接纳目标域名的补搜结果并将其排在首位', async () => {
    const official = 'https://react.dev/reference/react';
    const node = 'https://nodejs.org/api/fs.html';
    for (const primary of ['https://example.com/react-guide', node]) {
      const { urls, requests } = await officialSearch(
        'react official documentation',
        [primary],
        ['https://react.dev.evil.example/reference', node, 'https://blog.example.com/react', official],
      );
      expect(requests.map((request) => request.url)).toEqual([anySearchUrl, tavilyUrl]);
      expect(requests[1]?.body).toMatchObject({ include_domains: ['react.dev'] });
      expect(urls).toEqual([official, primary]);
    }
  });

  test('TypeScript 官方主机与子域名阻止冗余补搜，伪造后缀无法阻止补搜', async () => {
    const query = 'TypeScript official documentation';
    const lookalike = 'https://typescriptlang.org.evil.example/docs';
    const handbook = 'https://WWW.TypeScriptLang.org/docs/handbook';
    const docs = 'https://docs.typescriptlang.org/guide';
    for (const source of [handbook, docs]) {
      const { urls, requests } = await officialSearch(query, [lookalike, source], []);
      expect(requests.map((request) => request.url)).toEqual([anySearchUrl]);
      expect(urls).toEqual([source, lookalike]);
    }
    const { urls, requests } = await officialSearch(query, [lookalike], [handbook, docs]);
    expect(requests.map((request) => request.url)).toEqual([anySearchUrl, tavilyUrl]);
    expect(requests[1]?.body).toMatchObject({ include_domains: ['typescriptlang.org'] });
    expect(urls).toEqual([handbook, docs, lookalike]);
  });

  test('Node.js 旧版文档、发布博客与下载页不占用当前文档名额，保留首轮社区文章', async () => {
    const obsolete = [
      'https://nodejs.org/docs/v18/api/fs.html',
      'https://nodejs.org/en/blog/release/v20.0.0/',
      'https://nodejs.org/download/release/v20.0.0/',
    ];
    const community = 'https://blog.example.com/node';
    const current = 'https://nodejs.org/api/fs.html';
    const { urls, requests } = await officialSearch('Node.js official documentation', [community], [...obsolete, current]);
    expect(requests.map((request) => request.url)).toEqual([anySearchUrl, tavilyUrl]);
    expect(requests[1]?.body).toMatchObject({ include_domains: ['nodejs.org'] });
    expect(urls).toEqual([current, community]);
    const ranked = await officialSearch('Node.js official documentation', [...obsolete, community], [current]);
    expect(ranked.urls).toEqual([current, community, ...obsolete]);
  });
});

async function blocked(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error)) throw error;
    expect(error.code).toBe('WEB_BLOCKED_URL');
    return error.message;
  }
  throw new Error('抓取应拒绝返回正文');
}

function exaFetch() {
  return registerAutoFetch({ httpEnabled: false, exaEnabled: true, exaNetworkMode: 'host', fetchOrder: 'exa' });
}

test.describe('抓取正文与来源核验', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('Exa 返回原地址或仅补尾斜杠时保留完整正文句子，清除独立导航标签', async () => {
    const sentences = [
      'sign in with Google using your email',
      'sign up for our newsletter today',
      'reload the page to continue reading',
      'navigation menu on the left contains links',
    ];
    const labels = ['Sign in', 'Sign up', 'Navigation menu', 'Skip to content', '[Sign in]', '[Sign in with Google]', 'Reload'];
    const text = [...labels, ...sentences].join('\n');
    for (const url of [articleUrl, articleUrl + '/']) {
      const { result, requests } = await withResponses({ [exaContentsUrl]: { results: [{ url, text }] } }, () =>
        exaFetch().fetch({ url: articleUrl }),
      );
      expect(requests.map((request) => request.url)).toEqual([exaContentsUrl]);
      expect(requests[0]?.body).toMatchObject({ urls: [articleUrl] });
      expect(result.url).toBe(articleUrl);
      expect(result.body).toEqual({ kind: 'text', content: sentences.join('\n') });
    }
  });

  test('Exa 返回不同主机或路径时拒绝正文，错误信息不包含返回地址或正文', async () => {
    const text = 'Body text from Exa content endpoint.';
    for (const url of ['https://evil.example/phishing', 'https://other.example/articles/deep-dive', 'https://example.com/other-page']) {
      const { result, requests } = await withResponses({ [exaContentsUrl]: { results: [{ url, text }] } }, () =>
        blocked(() => exaFetch().fetch({ url: articleUrl })),
      );
      expect(requests.map((request) => request.url)).toEqual([exaContentsUrl]);
      expect(requests[0]?.body).toMatchObject({ urls: [articleUrl] });
      expect(result).not.toContain(url);
      expect(result).not.toContain(text);
    }
  });

  test('属性中的标签文本不吞掉正文，实际脚本、样式、模板和备用提示不混入文章', async () => {
    for (const html of [
      '<div data-x="<script>">safe</div>',
      '<div data-x="<style>">safe</style></div>',
      '<div data-x="<template>">safe</template></div>',
    ]) {
      const requests: string[] = [];
      const fetcher = directFetch('<article>' + html + '<p>important body</p></article>', requests);
      const page = await fetcher.fetch({ url: articleUrl });
      expect(page.body.kind).toBe('text');
      expect(page.body.content).toContain('safe');
      expect(page.body.content).toContain('important body');
      expect(requests).toEqual([articleUrl]);
    }
    const hidden = '<script>alert(1)</script><style>.hidden{color:red}</style><template><p>hidden template</p></template>';
    const article = '<article><p>visible body</p></article>';
    const requests: string[] = [];
    const page = await directFetch(hidden + '<noscript><p>Enable JavaScript</p></noscript>' + article, requests).fetch({ url: articleUrl });
    expect(page.body).toEqual({ kind: 'text', content: 'visible body' });
    const gated = directFetch('<noscript><p>Verify you are human</p></noscript>' + article, requests);
    await blocked(() => gated.fetch({ url: articleUrl }));
    expect(requests).toEqual([articleUrl, articleUrl]);
  });
});

interface HostSearchSource {
  readonly url: string;
  readonly title?: string;
  readonly snippet?: string;
  readonly summary?: string;
  readonly publishedAt?: string;
}

interface HostSearchOutput {
  readonly content?: string;
  readonly sources: readonly HostSearchSource[];
  readonly truncated: boolean;
}

interface RegisteredSearch {
  readonly id: string;
  search(request: { readonly query: string; readonly maxResults?: number }): Promise<HostSearchOutput>;
}

const searchHostDefaults = {
  fetchMode: 'fast',
  searchMode: 'auto',
  qualityMaxEngines: 1,
  languageRouting: false,
  intentRouting: false,
  officialDocsEnabled: true,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  httpEnabled: false,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  anysearchNetworkMode: 'host',
  keenableNetworkMode: 'host',
  exaNetworkMode: 'host',
  tavilyNetworkMode: 'host',
};

function registerAutoSearch(config: Record<string, unknown>): RegisteredSearch {
  const providers = new Map<string, RegisteredSearch>();
  apply(
    {
      credentials: { resolve: async () => ({ value: 'fixture-search-key' }) },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: (provider: RegisteredSearch) => providers.set(provider.id, provider),
        registerFetchProvider: () => undefined,
      },
    } as never,
    { ...searchHostDefaults, ...config } as never,
  );
  const auto = providers.get('auto');
  if (auto === undefined) throw new Error('auto search was not registered by the plugin');
  return auto;
}

async function searchThroughHost(
  config: Record<string, unknown>,
  responses: Record<string, unknown>,
  query: string,
  maxResults = 10,
  pages: Record<string, string> = {},
) {
  const { result, requests, pageRequests } = await withResponses(
    responses,
    async () => {
      const output = await registerAutoSearch(config).search({ query, maxResults });
      return { output };
    },
    pages,
  );
  return { ...result, requests, pageRequests };
}

test.describe('多来源搜索结果与摘要合并', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('站点限定排除非法地址和伪造后缀，未限定时保留其他站点', async () => {
    const www = 'https://WWW.TypeScriptLang.org/docs/handbook';
    const subdomain = 'https://docs.typescriptlang.org/guide';
    const outside = 'https://typescriptlang.org.evil.example/docs';
    const responses = {
      [anySearchUrl]: {
        code: 0,
        data: { results: [outside, 'not-a-url', www, subdomain].map((url) => ({ url, title: 'Reference', snippet: 'Handbook entry.' })) },
      },
    };
    const config = { anysearchEnabled: true, searchMode: 'quality' };
    const filtered = await searchThroughHost(config, responses, 'handbook site:typescriptlang.org');
    expect(filtered.requests.map((request) => request.url)).toEqual([anySearchUrl]);
    expect(filtered.requests[0]?.body).toMatchObject({ query: 'handbook' });
    expect(filtered.output.sources.map((source) => source.url)).toEqual([www, subdomain]);
    expect(filtered.output.sources).toHaveLength(2);
    const unrestricted = await searchThroughHost(config, responses, 'handbook');
    expect(unrestricted.requests.map((request) => request.url)).toEqual([anySearchUrl]);
    expect(unrestricted.output.sources.map((source) => source.url)).toEqual([outside, www, subdomain]);
    expect(unrestricted.output.content).toBeUndefined();
  });

  test('自动搜索未找到官方文档时继续查询第三个来源，交错去重并保留首段非空回答和截断标志', async () => {
    const responses = {
      [anySearchUrl]: {
        code: 0,
        data: {
          results: [
            { url: 'https://example.com/a', title: 'A1', snippet: 'alpha' },
            { url: 'https://www.example.com/shared#top', title: 'Shared from first', snippet: 'shared first' },
          ],
        },
      },
      [tavilyUrl]: {
        answer: 'first non-empty content',
        results: [
          { url: 'https://example.com/shared', title: 'Shared from second', content: 'shared second content' },
          { url: 'https://example.com/b', title: 'B2', content: 'beta content' },
        ],
      },
      [exaSearchUrl]: { results: [{ url: 'https://example.com/c', title: 'C3', highlights: ['gamma content'] }] },
    };
    const config = {
      anysearchEnabled: true,
      tavilyEnabled: true,
      exaEnabled: true,
      searchMode: 'auto',
      defaultSearchOrder: 'anysearch,tavily,exa',
      tavilyIncludeAnswer: true,
    };
    const query = 'TypeScript generics official documentation lang:en';
    const complete = await searchThroughHost(config, responses, query);
    expect(complete.requests.map((request) => request.url)).toEqual([anySearchUrl, tavilyUrl, exaSearchUrl]);
    expect(complete.output.sources.map((source) => source.url)).toEqual([
      'https://example.com/a',
      'https://example.com/shared',
      'https://example.com/c',
      'https://example.com/b',
    ]);
    expect(complete.output.content).toBe('first non-empty content');
    expect(complete.output.content).toBe('first non-empty content');
    expect(complete.output.truncated).toBe(false);
    const limited = await searchThroughHost(config, responses, query, 3);
    expect(limited.requests.map((request) => request.url)).toEqual([anySearchUrl, tavilyUrl, exaSearchUrl]);
    expect(limited.output.sources.map((source) => source.url)).toEqual([
      'https://example.com/a',
      'https://example.com/shared',
      'https://example.com/c',
    ]);
    expect(limited.output.truncated).toBe(true);
  });

  test('质量搜索合并多来源长摘要并保留空结果来源，输出名额受限时标记截断', async () => {
    const responses = {
      [anySearchUrl]: {
        code: 0,
        data: {
          results: [
            { url: 'https://example.com/a?utm_source=x', title: 'First title', snippet: 'alpha' },
            { url: 'https://example.com/b', title: 'Other', snippet: 'other summary' },
          ],
        },
      },
      [keenableSearchUrl]: { results: [] },
      [exaSearchUrl]: {
        results: [{ url: 'https://example.com/a#top', title: 'Second title', highlights: [longSummary] }],
      },
    };
    const config = {
      anysearchEnabled: true,
      keenableEnabled: true,
      exaEnabled: true,
      searchMode: 'quality',
      qualityMaxEngines: 3,
      defaultSearchOrder: 'anysearch,keenable,exa',
    };
    const providerUrls = [anySearchUrl, keenableSearchUrl, exaSearchUrl].sort();
    const complete = await searchThroughHost(config, responses, query);
    expect(complete.requests.map((request) => request.url).sort()).toEqual(providerUrls);
    for (const request of complete.requests) expect(request.body).toMatchObject({ query });
    expect(complete.output.sources).toEqual([
      {
        url: 'https://example.com/a?utm_source=x',
        title: 'First title',
        snippet: longSummary,
        summary: longSummary,
      },
      { url: 'https://example.com/b', title: 'Other', snippet: 'other summary', summary: 'other summary' },
    ]);
    expect(complete.output.truncated).toBe(false);
    const limited = await searchThroughHost(config, responses, query, 1);
    expect(limited.requests.map((request) => request.url).sort()).toEqual(providerUrls);
    expect(limited.output.sources).toEqual([complete.output.sources[0]]);
    expect(limited.output.truncated).toBe(true);
  });

  test('快速搜索在名额截断前合并重复项，补齐缺失信息，保留等长字段和独立来源', async () => {
    const responses = {
      [anySearchUrl]: {
        code: 0,
        data: {
          results: [
            { url: 'https://example.com/only', title: 'Only', snippet: 'abc' },
            {
              url: 'https://example.com/keep',
              title: 'Keep title',
              snippet: 'short snippet',
              content: 'a much longer summary than later',
              published_at: '2025-01-01T00:00:00.000Z',
            },
            {
              url: 'https://example.com/keep?utm_source=again',
              title: 'Later title',
              snippet: 'a longer snippet from the later source',
              content: 'short',
            },
            { url: 'https://example.com/whitespace', title: 'WS', snippet: '   ' },
            { url: 'https://example.com/whitespace', content: 'non blank summary' },
            { url: 'https://example.com/fill', title: '   ' },
            {
              url: 'https://example.com/fill#top',
              title: 'Filled title',
              snippet: 'filled snippet',
              published_at: '2025-06-01T00:00:00.000Z',
            },
            { url: 'https://example.com/fill-2', snippet: 'kept' },
            { url: 'https://example.com/fill-2#top', title: '   ', snippet: '', published_at: '' },
            { url: 'https://example.com/equal', snippet: 'xy', content: 'abc' },
            { url: 'https://example.com/equal?utm_source=2', snippet: '   ', content: 'xyz' },
            { url: 'https://example.com/equal?utm_source=3', snippet: 'pq', content: '   ' },
            { url: 'https://example.com/a', title: 'First', snippet: 'alpha' },
            { url: 'https://example.com/a?utm_campaign=second', title: 'Second', content: longSummary },
          ],
        },
      },
    };
    const result = await searchThroughHost({ anysearchEnabled: true, searchMode: 'fast' }, responses, query, 7);
    expect(result.requests.map((request) => request.url)).toEqual([anySearchUrl]);
    expect(result.requests[0]?.body).toMatchObject({ query, max_results: 7 });
    expect(result.output.sources).toEqual([
      { url: 'https://example.com/only', title: 'Only', snippet: 'abc', summary: 'abc' },
      {
        url: 'https://example.com/keep',
        title: 'Keep title',
        snippet: 'a longer snippet from the later source',
        summary: 'a much longer summary than later',
        publishedAt: '2025-01-01T00:00:00.000Z',
      },
      { url: 'https://example.com/whitespace', title: 'WS', summary: 'non blank summary' },
      {
        url: 'https://example.com/fill',
        title: 'Filled title',
        snippet: 'filled snippet',
        summary: 'filled snippet',
        publishedAt: '2025-06-01T00:00:00.000Z',
      },
      { url: 'https://example.com/fill-2', snippet: 'kept', summary: 'kept' },
      { url: 'https://example.com/equal', snippet: 'xy', summary: 'abc' },
      { url: 'https://example.com/a', title: 'First', snippet: 'alpha', summary: longSummary },
    ]);
    expect(result.output.truncated).toBe(false);
  });
});

test.describe('质量搜索与正文补抓', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('单路短摘要触发一次 HTTP 补抓，同页跨来源合并完整长摘要后不再请求原文', async () => {
    const url = 'https://8.8.8.8/a?utm_source=x';
    const title = 'First title';
    const content = 'Fetched page summary covering typescript generics in depth. '.repeat(18).trim();
    expect(longSummary.length > 800 && longSummary.length < 1500).toBe(true);
    const responses = {
      [anySearchUrl]: { code: 0, data: { results: [{ url, title, snippet: 'alpha' }] } },
      [exaSearchUrl]: { results: [{ url: 'https://8.8.8.8/a#top', title: 'Second title', highlights: [longSummary] }] },
    };
    for (const qualityMaxEngines of [1, 2]) {
      const { output, requests, pageRequests } = await searchThroughHost(
        {
          searchMode: 'quality',
          qualityMaxEngines,
          defaultSearchOrder: 'anysearch,exa',
          officialDocsEnabled: false,
          enrichEnabled: true,
          enrichTopN: 2,
          anysearchEnabled: true,
          exaEnabled: true,
          httpEnabled: true,
          fetchViaHostProxy: true,
          fetchOrder: 'http',
        },
        responses,
        query,
        10,
        { [url]: '<article><p>' + content + '</p></article>' },
      );
      expect(requests.map((request) => request.url).sort()).toEqual(
        qualityMaxEngines === 1 ? [anySearchUrl] : [anySearchUrl, exaSearchUrl],
      );
      expect(pageRequests).toEqual(qualityMaxEngines === 1 ? [url] : []);
      expect(output.sources).toEqual([
        qualityMaxEngines === 1
          ? { url, title, snippet: 'alpha', summary: content }
          : { url, title, snippet: longSummary, summary: longSummary },
      ]);
      expect(output.truncated).toBe(false);
    }
  });
});
