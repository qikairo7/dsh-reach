import assert from 'node:assert/strict';
import type { OutboundRecord } from '../agent-eval/network.ts';
import type {
  CapturedFetchRequest,
  HostToolDefinition,
  WebFetchToolResult,
  WebSearchSourceResult,
  WebSearchToolResult,
} from './network-security-runtime.ts';

export const PUBLIC_PAGE_TEXT =
  'Cloud extraction returned a sufficiently long public article body with concrete details, dates, and explanatory context.';
export const PUBLIC_TARGET = 'https://example.org/article';

type ProviderSettings = Partial<Record<string, boolean | number | string>>;

export const DISABLED_PROVIDERS: ProviderSettings = {
  httpEnabled: false,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  searchMode: 'fast',
  fetchMode: 'fast',
  fastMaxFallbacks: 0,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  fetchViaHostProxy: false,
  minDirectHtmlChars: 100,
  requestTimeoutMs: 5_000,
  maxFetchChars: 20_000,
  maxSnippetChars: 2_000,
  fetchCacheTtlMs: 1,
  fetchCacheMaxEntries: 100,
  searchCacheTtlMs: 1,
  searchCacheMaxEntries: 100,
  breakerFailureThreshold: 100,
};

export const KEY_ENVS = {
  anysearch: 'E2E_NET_ANYSEARCH_KEY',
  keenable: 'E2E_NET_KEENABLE_KEY',
  exa: 'E2E_NET_EXA_KEY',
  tavily: 'E2E_NET_TAVILY_KEY',
  firecrawl: 'E2E_NET_FIRECRAWL_KEY',
  tinyfish: 'E2E_NET_TINYFISH_KEY',
  crawl4ai: 'E2E_NET_CRAWL4AI_KEY',
  zhihu: 'E2E_NET_ZHIHU_KEY',
} as const;

export type CloudProvider = 'anysearch' | 'keenable' | 'exa' | 'tavily' | 'firecrawl' | 'tinyfish' | 'crawl4ai';
export type KeyedProvider = CloudProvider | 'zhihu';

export function providerKeySettings(provider: KeyedProvider, keyEnv: string): Record<string, string> {
  if (provider === 'anysearch') return { anysearchApiKeyEnv: keyEnv };
  if (provider === 'keenable') return { keenableApiKeyEnv: keyEnv };
  if (provider === 'exa') return { exaApiKeyEnv: keyEnv };
  if (provider === 'tavily') return { tavilyApiKeyEnv: keyEnv };
  if (provider === 'firecrawl') return { firecrawlApiKeyEnv: keyEnv };
  if (provider === 'tinyfish') return { tinyfishApiKeyEnv: keyEnv };
  if (provider === 'crawl4ai') return { crawl4aiApiKeyEnv: keyEnv };
  return { zhihuApiKeyEnv: keyEnv };
}

export function cloudConfig(provider: CloudProvider, baseURL: string, keyEnv: string, overrides: ProviderSettings = {}): ProviderSettings {
  return {
    ...DISABLED_PROVIDERS,
    [provider + 'Enabled']: true,
    [provider + 'BaseURL']: baseURL,
    [provider + 'NetworkMode']: 'host',
    ...providerKeySettings(provider, keyEnv),
    fetchOrder: provider,
    cleanFetchOrder: provider,
    ...overrides,
  };
}

export function httpConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...DISABLED_PROVIDERS,
    httpEnabled: true,
    fetchOrder: 'http',
    cleanFetchOrder: 'http',
    ...overrides,
  };
}

export function providerFixture(provider: 'tavily' | 'firecrawl' | 'anysearch'): Record<string, unknown> {
  if (provider === 'tavily') {
    return { results: [{ url: PUBLIC_TARGET, title: 'Doc', content: PUBLIC_PAGE_TEXT, raw_content: PUBLIC_PAGE_TEXT }] };
  }
  if (provider === 'firecrawl') {
    return {
      success: true,
      data: {
        web: [{ url: PUBLIC_TARGET, title: 'Doc', description: PUBLIC_PAGE_TEXT }],
        markdown: PUBLIC_PAGE_TEXT,
        metadata: { url: PUBLIC_TARGET, statusCode: 200 },
      },
    };
  }
  return {
    code: 0,
    data: {
      url: PUBLIC_TARGET,
      title: 'Doc',
      content: PUBLIC_PAGE_TEXT,
      results: [{ url: PUBLIC_TARGET, title: 'Doc', snippet: PUBLIC_PAGE_TEXT }],
      metadata: { total_results: 1 },
    },
  };
}

export async function expectFailure(run: () => Promise<unknown>, code?: string): Promise<string> {
  let failure: unknown;
  try {
    await run();
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof Error);
  if (code !== undefined) {
    const failureCode =
      'code' in failure && typeof failure.code === 'string'
        ? failure.code
        : 'failure' in failure &&
            typeof failure.failure === 'object' &&
            failure.failure !== null &&
            'code' in failure.failure &&
            typeof failure.failure.code === 'string'
          ? failure.failure.code
          : undefined;
    assert.equal(failureCode, code);
  }
  return failure.message;
}

export function expectWebSearchResult(value: unknown): WebSearchToolResult {
  if (value === null || typeof value !== 'object') throw new Error('web_search result is not an object');
  if (!('sources' in value) || !Array.isArray(value.sources)) throw new Error('web_search result has no sources');
  if (!('truncated' in value) || typeof value.truncated !== 'boolean') throw new Error('web_search result has no truncated flag');
  if ('content' in value && value.content !== undefined && typeof value.content !== 'string') {
    throw new Error('web_search result content is not a string');
  }
  const sources: WebSearchSourceResult[] = [];
  for (const source of value.sources as readonly unknown[]) {
    if (source === null || typeof source !== 'object' || !('url' in source) || typeof source.url !== 'string') {
      throw new Error('web_search source has no URL');
    }
    sources.push({
      url: source.url,
      ...('title' in source && typeof source.title === 'string' ? { title: source.title } : {}),
      ...('snippet' in source && typeof source.snippet === 'string' ? { snippet: source.snippet } : {}),
      ...('summary' in source && typeof source.summary === 'string' ? { summary: source.summary } : {}),
      ...('publishedAt' in source && typeof source.publishedAt === 'string' ? { publishedAt: source.publishedAt } : {}),
    });
  }
  const content = 'content' in value && typeof value.content === 'string' ? value.content : undefined;
  return {
    ...(content === undefined ? {} : { content }),
    sources,
    truncated: value.truncated,
  };
}

export function expectWebFetchResult(value: unknown): WebFetchToolResult {
  if (value === null || typeof value !== 'object') throw new Error('web_fetch result is not an object');
  if (!('url' in value) || typeof value.url !== 'string') throw new Error('web_fetch result has no URL');
  if (!('statusCode' in value) || typeof value.statusCode !== 'number') throw new Error('web_fetch result has no status code');
  if (!('truncated' in value) || typeof value.truncated !== 'boolean') throw new Error('web_fetch result has no truncated flag');
  if (!('body' in value) || value.body === null || typeof value.body !== 'object') {
    throw new Error('web_fetch result has no body');
  }
  const body = value.body;
  if (!('kind' in body) || (body.kind !== 'html' && body.kind !== 'text')) {
    throw new Error('web_fetch result body has an invalid kind');
  }
  if (!('content' in body) || typeof body.content !== 'string') {
    throw new Error('web_fetch result body has no content');
  }
  return {
    url: value.url,
    statusCode: value.statusCode,
    body: { kind: body.kind, content: body.content },
    truncated: value.truncated,
  };
}

export function expectAbsent(value: string, needle: string): void {
  assert.equal(value.includes(needle), false);
}

export function expectContains(value: string, needle: string): void {
  assert.ok(value.includes(needle));
}

export function expectNoCredentialLeak(
  key: string,
  requests: readonly CapturedFetchRequest[],
  outbound: readonly OutboundRecord[],
  allowedPrefixes: readonly string[],
): void {
  for (const request of requests) {
    expectAbsent(request.url, key);
    expectAbsent(request.body, key);
    assert.equal(request.headers.get('authorization'), null);
    assert.equal(request.headers.get('x-api-key'), null);
    expectAbsent(JSON.stringify(Array.from(request.headers.entries())), key);
    assert.equal(
      allowedPrefixes.some((prefix) => request.url.startsWith(prefix)),
      true,
    );
  }
  for (const record of outbound) {
    expectAbsent(record.target, key);
    assert.equal(
      allowedPrefixes.some((prefix) => record.target.startsWith(prefix)),
      true,
    );
  }
}

export function expectRequestCount(requests: readonly CapturedFetchRequest[], outbound: readonly OutboundRecord[], expected: number): void {
  assert.equal(requests.length, expected);
  assert.equal(outbound.length, expected);
  assert.deepEqual(
    outbound.map((record) => record.target),
    requests.map((request) => request.url),
  );
}

export async function expectPublicToolFailure(tool: HostToolDefinition, input: Record<string, unknown>, code?: string): Promise<string> {
  return await expectFailure(
    () =>
      tool.execute(input, {
        agent: { session: { requestContext: () => ({ provider: 'eval' }) } },
        signal: new AbortController().signal,
      }),
    code,
  );
}
