import assert from 'node:assert/strict';
import { test } from 'e2e';
import { apply } from '../src/index.ts';

const EXA_URL = 'https://api.exa.ai/search';
const TAVILY_URL = 'https://api.tavily.com/search';
const COMMUNITY_URL = 'https://blog.example.com/typescript-guide';
const OFFICIAL_URL = 'https://www.typescriptlang.org/docs/handbook/intro.html';

interface RecordedRequest {
  readonly provider: 'exa' | 'tavily';
  readonly body: Record<string, unknown>;
}

interface RegisteredSearch {
  readonly id: string;
  search(request: { query: string; maxResults?: number }): Promise<{ sources: readonly { url: string }[] }>;
}

function installNetwork() {
  const requests: RecordedRequest[] = [];
  const original = globalThis.fetch;
  let tavilyStatus = 503;
  const tavilyQueue: number[] = [];
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (url === EXA_URL) {
      assert.equal(headers.get('x-api-key'), 'fixture-exa-key');
      requests.push({ provider: 'exa', body });
      return Response.json({
        results: [
          {
            url: COMMUNITY_URL,
            title: 'Community TypeScript guide',
            text: 'Community summary with examples for TypeScript documentation.',
          },
        ],
      });
    }
    if (url === TAVILY_URL) {
      assert.equal(headers.get('authorization'), 'Bearer fixture-tavily-key');
      requests.push({ provider: 'tavily', body });
      const queuedStatus = tavilyQueue.shift();
      const status = queuedStatus === undefined ? tavilyStatus : queuedStatus;
      if (status !== 200)
        return new Response(JSON.stringify({ error: 'upstream unavailable' }), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      return Response.json({
        results: [
          {
            url: OFFICIAL_URL,
            title: 'TypeScript Handbook',
            content: 'Official TypeScript documentation for the handbook.',
          },
        ],
      });
    }
    throw new Error('Unexpected provider request: ' + url);
  };
  return {
    requests,
    setTavilyStatus(status: number) {
      tavilyStatus = status;
    },
    pushTavilyStatuses(...statuses: number[]) {
      tavilyQueue.push(...statuses);
    },
    restore() {
      globalThis.fetch = original;
    },
  };
}

function registerSearch(extraSettings: Record<string, unknown> = {}) {
  const searches: RegisteredSearch[] = [];
  apply(
    {
      credentials: {
        resolve: async (reference: unknown) => {
          if (reference === 'DSH_E2E_QUALITY_TAVILY_KEY') return { value: 'fixture-tavily-key' };
          if (reference === 'DSH_E2E_QUALITY_EXA_KEY') return { value: 'fixture-exa-key' };
          return undefined;
        },
      },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: (provider: RegisteredSearch) => searches.push(provider),
        registerFetchProvider: () => undefined,
      },
    } as never,
    {
      searchMode: 'quality',
      qualityMaxEngines: 1,
      languageRouting: false,
      officialDocsEnabled: true,
      newsFreshnessEnabled: true,
      enrichEnabled: false,
      httpEnabled: false,
      anysearchEnabled: false,
      keenableEnabled: false,
      exaEnabled: true,
      exaApiKeyEnv: 'DSH_E2E_QUALITY_EXA_KEY',
      exaNetworkMode: 'host',
      tavilyEnabled: true,
      tavilyApiKeyEnv: 'DSH_E2E_QUALITY_TAVILY_KEY',
      tavilyNetworkMode: 'host',
      ...extraSettings,
      firecrawlEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
      zhihuEnabled: false,
    } as never,
  );
  const search = searches.findLast((provider) => provider.id === 'auto');
  assert.ok(search);
  return search;
}

async function tripTavily(search: RegisteredSearch) {
  for (let index = 0; index < 3; index += 1) {
    const failed = await search.search({ query: 'global market news update ' + index, maxResults: 1 }).then(
      () => false,
      () => true,
    );
    assert.equal(failed, true);
  }
}

test('插件搜索在 Tavily 熔断冷却时跳过官方文档补充且不发出 searchWithDomains', { platforms: ['node'], tags: ['good'] }, async () => {
  const network = installNetwork();
  try {
    const search = registerSearch();
    await tripTavily(search);
    assert.deepEqual(
      network.requests.map((request) => request.provider),
      ['tavily', 'tavily', 'tavily'],
    );
    const before = network.requests.length;
    const result = await search.search({ query: 'TypeScript official documentation', maxResults: 1 });
    assert.deepEqual(
      network.requests.slice(before).map((request) => request.provider),
      ['exa'],
    );
    assert.deepEqual(
      result.sources.map((source) => source.url),
      [COMMUNITY_URL],
    );
  } finally {
    network.restore();
  }
});

test('插件搜索在 Tavily 未冷却时执行官方文档补充并合并官方来源', { platforms: ['node'] }, async () => {
  const network = installNetwork();
  try {
    network.setTavilyStatus(200);
    const search = registerSearch();
    const first = await search.search({ query: 'TypeScript official documentation', maxResults: 2 });
    assert.deepEqual(
      network.requests.map((request) => request.provider),
      ['exa', 'tavily'],
    );
    assert.deepEqual(network.requests[1]?.body.include_domains, ['typescriptlang.org']);
    const firstUrls = first.sources.map((source) => new URL(source.url).href).sort();
    assert.deepEqual(firstUrls, [new URL(COMMUNITY_URL).href, new URL(OFFICIAL_URL).href].sort());

    await search.search({ query: 'TypeScript handbook official documentation', maxResults: 1 });
    assert.deepEqual(
      network.requests.map((request) => request.provider),
      ['exa', 'tavily', 'exa', 'tavily'],
    );
    const supplements = network.requests.filter((request) => request.provider === 'tavily');
    assert.equal(supplements.length, 2);
    for (const supplement of supplements) assert.deepEqual(supplement.body.include_domains, ['typescriptlang.org']);
  } finally {
    network.restore();
  }
});

test('插件搜索在 Tavily 熔断冷却时跳过新闻新鲜度补充且不发出额外搜索', { platforms: ['node'], tags: ['good'] }, async () => {
  const network = installNetwork();
  try {
    const search = registerSearch();
    await tripTavily(search);
    network.setTavilyStatus(200);
    const before = network.requests.length;
    const result = await search.search({ query: 'global market news update', maxResults: 1 });
    assert.deepEqual(
      network.requests.slice(before).map((request) => request.provider),
      ['exa'],
    );
    assert.deepEqual(
      result.sources.map((source) => source.url),
      [COMMUNITY_URL],
    );
  } finally {
    network.restore();
  }
});

test('官方文档补充失败计入提供方熔断阈值，防止持续故障源反复重试', { platforms: ['node'] }, async () => {
  const network = installNetwork();
  try {
    network.pushTavilyStatuses(503, 503);
    const search = registerSearch({ breakerFailureThreshold: 2, breakerCooldownMs: 600_000 });
    for (const suffix of ['alpha', 'beta']) {
      await search.search({ query: 'TypeScript official documentation guide ' + suffix, maxResults: 1 });
    }
    assert.deepEqual(
      network.requests.map((request) => request.provider),
      ['exa', 'tavily', 'exa', 'tavily'],
    );
    const before = network.requests.length;
    const result = await search.search({ query: 'TypeScript official documentation guide gamma', maxResults: 1 });
    assert.deepEqual(
      network.requests.slice(before).map((request) => request.provider),
      ['exa'],
    );
    assert.deepEqual(
      result.sources.map((source) => source.url),
      [COMMUNITY_URL],
    );
  } finally {
    network.restore();
  }
});

test('官方文档补充成功清除提供方历史失败计数，避免残留失败误触熔断', { platforms: ['node'] }, async () => {
  const network = installNetwork();
  try {
    network.pushTavilyStatuses(503, 200, 503, 200);
    const search = registerSearch({ breakerFailureThreshold: 2, breakerCooldownMs: 600_000 });
    await search.search({ query: 'global market news update one', maxResults: 1 }).then(
      () => assert.fail('expected first news search to fail'),
      () => true,
    );
    assert.deepEqual(
      network.requests.map((request) => request.provider),
      ['tavily'],
    );

    network.requests.length = 0;
    await search.search({ query: 'TypeScript official documentation guide beta', maxResults: 2 });
    assert.deepEqual(
      network.requests.map((request) => request.provider),
      ['exa', 'tavily'],
    );

    network.requests.length = 0;
    await search.search({ query: 'global market news update three', maxResults: 1 }).then(
      () => assert.fail('expected third news search to fail'),
      () => true,
    );
    assert.deepEqual(
      network.requests.map((request) => request.provider),
      ['tavily'],
    );

    network.requests.length = 0;
    const result = await search.search({ query: 'TypeScript official documentation guide delta', maxResults: 2 });
    assert.deepEqual(
      network.requests.map((request) => request.provider),
      ['exa', 'tavily'],
    );
    assert.ok(
      result.sources.some((source) => new URL(source.url).href === new URL(OFFICIAL_URL).href),
      JSON.stringify(result.sources),
    );
  } finally {
    network.restore();
  }
});
