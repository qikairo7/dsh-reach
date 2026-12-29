import { expect } from 'e2e';
import { apply } from '../../src/index.ts';

export const anySearchUrl = 'https://api.anysearch.com/v1/search';
export const keenableSearchUrl = 'https://api.keenable.ai/v1/search';
export const tavilyUrl = 'https://api.tavily.com/search';
export const exaSearchUrl = 'https://api.exa.ai/search';
export const exaContentsUrl = 'https://api.exa.ai/contents';
export const articleUrl = 'https://8.8.8.8/articles/deep-dive';
export const query = 'typescript generics';
export const longSummary =
  'TypeScript generics guide ' + 'generic type parameter constraints inference '.repeat(22) + 'typescript generics';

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

export async function withResponses<T>(responses: Record<string, unknown>, run: () => Promise<T>, pages: Record<string, string> = {}) {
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

export function directFetch(html: string, requests: string[]) {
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

export async function officialSearch(query: string, initial: string[], supplement: string[]) {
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

export async function blocked(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error)) throw error;
    expect(error.code).toBe('WEB_BLOCKED_URL');
    return error.message;
  }
  throw new Error('抓取应拒绝返回正文');
}

export function exaFetch() {
  return registerAutoFetch({ httpEnabled: false, exaEnabled: true, exaNetworkMode: 'host', fetchOrder: 'exa' });
}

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

export async function searchThroughHost(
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
