import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { expect } from 'e2e';
import { Context } from '@deepseek-ai/cordis';
import { apply, Config, inject, name } from '../../src/index.ts';

export const plugin = { name, Config, inject, apply };

interface RegisteredProvider {
  readonly id: string;
  available?(): boolean;
}

export async function createConfigHost(resolveCredential: () => Promise<undefined> = async () => undefined) {
  const root = new Context();
  const search: RegisteredProvider[] = [];
  const fetch: RegisteredProvider[] = [];
  await root.plugin(
    {
      name: 'config-loading-fixture',
      apply(ctx: unknown) {
        const provide = (ctx as { provide(name: string, value: unknown): void }).provide.bind(ctx);
        provide('credentials', { resolve: resolveCredential });
        provide('web', {
          config: { searchProvider: { get: () => undefined }, fetchProvider: { get: () => undefined } },
          registerSearchProvider(provider: RegisteredProvider) {
            search.push(provider);
          },
          registerFetchProvider(provider: RegisteredProvider) {
            fetch.push(provider);
          },
        });
        provide('tools', { get: () => undefined });
        provide('systemPrompt', { getSectionOrder: () => 100, section: () => undefined });
      },
    } as never,
    {} as never,
  );
  return { root, search, fetch };
}

export async function sentCredential(baseURL: string) {
  const original = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.stringify([String(url), Array.from(new Headers(init?.headers)), init?.body]));
    return Response.json({ results: [] });
  };
  try {
    const providers: RegisteredSearchProvider[] = [];
    apply(
      {
        credentials: { resolve: async () => ({ value: 'fixture-credential' }) },
        get: () => undefined,
        inject: () => undefined,
        web: {
          registerFetchProvider: () => undefined,
          registerSearchProvider: (provider: RegisteredSearchProvider) => providers.push(provider),
        },
      } as never,
      {
        anysearchEnabled: false,
        keenableEnabled: false,
        exaEnabled: false,
        firecrawlEnabled: false,
        tinyfishEnabled: false,
        crawl4aiEnabled: false,
        zhihuEnabled: false,
        httpEnabled: false,
        tavilyEnabled: true,
        tavilyApiKeyEnv: 'DSH_E2E_SAFETY_TAVILY_KEY',
        tavilyBaseURL: baseURL,
        tavilyNetworkMode: 'host',
        searchMode: 'fast',
        intentRouting: false,
        languageRouting: false,
        officialDocsEnabled: false,
        newsFreshnessEnabled: false,
        enrichEnabled: false,
      } as never,
    );
    const provider = providers.find((entry) => entry.id === 'tavily');
    if (provider === undefined) throw new Error('apply did not register Tavily search');
    let rejected = false;
    try {
      await provider.search({ query: 'public reference' });
    } catch {
      rejected = true;
    }
    const credentialSent = sent.some((entry) => entry.includes('fixture-credential'));
    if (baseURL.replace(/\/+$/u, '') === 'https://api.tavily.com') {
      expect(sent.length).toBe(1);
      expect(rejected).toBe(false);
      expect(credentialSent).toBe(true);
    } else {
      expect(sent.length).toBe(0);
      expect(rejected).toBe(true);
      expect(credentialSent).toBe(false);
    }
    return credentialSent;
  } finally {
    globalThis.fetch = original;
  }
}

interface RegisteredFetchProvider {
  readonly id: string;
  fetch(request: { url: string }): Promise<{ statusCode: number; url: string; body: { content: string } }>;
}

interface RegisteredSearchProvider {
  readonly name?: string;
  readonly id: string;
  search(request: { query: string; maxResults?: number }): Promise<{ sources: Array<{ url: string }> }>;
}

interface OutboundNetwork {
  readonly direct: string[];
  readonly cloud: string[];
  readonly requests: Array<{ url: string; body: unknown }>;
}

interface OutboundOptions {
  readonly fetch?: (url: string, init: RequestInit | undefined, network: OutboundNetwork) => Promise<Response>;
}

const WEAK_HTML = '<html><body><div id="root"></div><script src="app.js"></script></body></html>';
export const PUBLIC_FETCH_BASE = 'https://93.184.216.34';
export const PUBLIC_ARTICLE =
  'Public article covering web privacy and confidentiality of authenticated requests and safe cloud extraction.';

export async function withOutbound(options: OutboundOptions, run: (network: OutboundNetwork) => Promise<void>) {
  const previousPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  const previousAnySearch = process.env.ANYSEARCH_API_KEY;
  const previousExa = process.env.EXA_API_KEY;
  const originalFetch = globalThis.fetch;
  const originalHttp = http.request;
  const originalHttps = https.request;
  const network: OutboundNetwork = { direct: [], cloud: [], requests: [] };
  const directResponse = () =>
    Object.assign(Readable.from([Buffer.from(WEAK_HTML)]), {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  try {
    delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    delete process.env.ANYSEARCH_API_KEY;
    delete process.env.EXA_API_KEY;
    http.request = ((_options: http.RequestOptions, callback: (message: unknown) => void) => {
      network.direct.push('http');
      queueMicrotask(() => callback(directResponse()));
      const request = {
        on() {
          return request;
        },
        end: () => undefined,
      };
      return request;
    }) as unknown as typeof http.request;
    https.request = ((_options: https.RequestOptions, callback: (message: unknown) => void) => {
      network.direct.push('http');
      queueMicrotask(() => callback(directResponse()));
      const request = {
        on() {
          return request;
        },
        end: () => undefined,
      };
      return request;
    }) as unknown as typeof https.request;
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      network.cloud.push(url);
      network.requests.push({ url, body });
      if (options.fetch === undefined) throw new Error('Unexpected outbound request: ' + url);
      return options.fetch(url, init, network);
    };
    await run(network);
  } finally {
    globalThis.fetch = originalFetch;
    http.request = originalHttp;
    https.request = originalHttps;
    if (previousPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousPrivate;
    if (previousAnySearch === undefined) delete process.env.ANYSEARCH_API_KEY;
    else process.env.ANYSEARCH_API_KEY = previousAnySearch;
    if (previousExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = previousExa;
  }
}

export function registerHost(
  config: object,
  resolve: () => Promise<{ value: string } | undefined>,
): { fetch?: RegisteredFetchProvider; search?: RegisteredSearchProvider } {
  const fetchers = new Map<string, RegisteredFetchProvider>();
  const searchers = new Map<string, RegisteredSearchProvider>();
  apply(
    {
      credentials: { resolve },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerFetchProvider: (provider: RegisteredFetchProvider) => fetchers.set(provider.id, provider),
        registerSearchProvider: (provider: RegisteredSearchProvider) => searchers.set(provider.id, provider),
      },
    } as never,
    config as never,
  );
  return { fetch: fetchers.get('auto'), search: searchers.get('auto') };
}

const disabledHostProviders = {
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
} as const;

export const hostFetchConfig = {
  ...disabledHostProviders,
  httpEnabled: true,
  anysearchEnabled: true,
  anysearchFetchEnabled: true,
  anysearchSearchEnabled: false,
  anysearchNetworkMode: 'host',
  fetchOrder: 'http,anysearch',
  cleanFetchOrder: 'http,anysearch',
  fetchMode: 'fast',
  fetchViaHostProxy: false,
  minDirectHtmlChars: 2048,
  fetchCacheTtlMs: 600_000,
  fetchCacheMaxEntries: 100,
  enrichEnabled: false,
  officialDocsEnabled: false,
  languageRouting: false,
} as const;

export const hostSearchConfig = {
  ...disabledHostProviders,
  anysearchEnabled: true,
  anysearchSearchEnabled: true,
  anysearchFetchEnabled: false,
  anysearchNetworkMode: 'host',
  httpEnabled: false,
  searchMode: 'quality',
  qualityMaxEngines: 1,
  languageRouting: false,
  officialDocsEnabled: true,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  searchCacheTtlMs: 600_000,
  searchCacheMaxEntries: 100,
} as const;

export async function resolveInHost(reference: string) {
  const references: unknown[] = [];
  const providers: { id: string; search(request: { query: string }): Promise<unknown> }[] = [];
  apply(
    {
      credentials: {
        resolve: async (ref: unknown) => {
          references.push(ref);
          return { value: 'fixture-credential' };
        },
      },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: { registerSearchProvider: (p: (typeof providers)[number]) => providers.push(p), registerFetchProvider: () => undefined },
    } as never,
    { tavilyEnabled: true, tavilyApiKeyEnv: reference, tavilyNetworkMode: 'host' } as never,
  );
  const provider = providers.find((p) => p.id === 'tavily');
  if (!provider) throw new Error('missing Tavily provider');
  const original = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = async (_, init) => {
    sent.push(new Headers(init?.headers).get('authorization') ?? '');
    return Response.json({ results: [] });
  };
  try {
    await provider.search({ query: 'integration reference' });
    return { references, sent };
  } finally {
    globalThis.fetch = original;
  }
}
