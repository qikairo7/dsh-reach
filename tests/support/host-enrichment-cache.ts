import https from 'node:https';
import { Readable } from 'node:stream';
import { Context } from '@deepseek-ai/cordis';
import type { WebFetchProvider, WebSearchProvider } from '@deepseek-ai/dsh-web/types';
import { apply, Config } from '../../src/index.ts';

export const PAGE_URL = 'https://203.0.113.42/enrichment-cache';
export const ENRICHMENT_MARKER = 'enrichment-marker';
export const OTHER_PAGE_TEXT =
  `A different version discusses TypeScript compiler options and module resolution reference without ${ENRICHMENT_MARKER}. ` +
  'Compiler options configure strict checking, module targets, libraries, and declaration output. '.repeat(8) +
  'Module resolution determines how TypeScript connects imports to source files and package declarations. '.repeat(8);
export const PAGE_TEXT =
  `TypeScript compiler options guide. ${ENRICHMENT_MARKER} TypeScript module resolution reference. ` +
  'Compiler options configure strict checking, module targets, libraries, and declaration output. '.repeat(8) +
  'Module resolution determines how TypeScript connects imports to source files and package declarations. '.repeat(8) +
  'The guide explains configuration inheritance and path mapping. The reference documents node and bundler resolution strategies. '.repeat(
    2,
  ) +
  'Public documentation remains deterministic for enrichment and cache verification.';

const CONFIG = {
  searchMode: 'quality',
  qualityMaxEngines: 1,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  anysearchEnabled: true,
  anysearchApiKeyEnv: 'DSH_E2E_HOST_ENRICHMENT_ANYSEARCH_API_KEY',
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  httpEnabled: true,
  fetchOrder: 'http',
  cleanFetchOrder: 'http',
  fetchMode: 'fast',
  enrichEnabled: true,
  enrichTopN: 1,
  enrichSummaryMinChars: 800,
  enrichSummaryMaxChars: 1_500,
  searchCacheTtlMs: 600_000,
  fetchCacheTtlMs: 600_000,
  fetchCacheMaxEntries: 100,
} as const;

export async function withHost(
  run: (host: { search: WebSearchProvider; fetch: WebFetchProvider; bus: Context; logs: string[] }) => Promise<void>,
  options: Record<string, unknown> = {},
) {
  const bus = new Context();
  const logs: string[] = [];
  const searchProviders: WebSearchProvider[] = [];
  const fetchProviders: WebFetchProvider[] = [];
  apply(
    {
      on: bus.on.bind(bus),
      credentials: { resolve: async () => undefined },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: (line: string) => logs.push(line) }),
      web: {
        registerSearchProvider: (provider: WebSearchProvider) => searchProviders.push(provider),
        registerFetchProvider: (provider: WebFetchProvider) => fetchProviders.push(provider),
      },
    } as never,
    Config({ ...CONFIG, ...options }) as never,
  );
  const search = searchProviders.findLast((provider) => provider.id === 'auto');
  const fetch = fetchProviders.findLast((provider) => provider.id === 'auto');
  if (search === undefined || fetch === undefined) throw new Error('apply did not register auto search and fetch providers');
  await run({ search, fetch, bus, logs });
}

export function installNetworkFixture(
  pageUrl = PAGE_URL,
  pageText: string | (() => string) = PAGE_TEXT,
  statusCode = 200,
  headers: Record<string, string> = {},
) {
  const originalFetch = globalThis.fetch;
  const originalRequest = https.request;
  const requestedUrls: string[] = [];
  let searchRequests = 0;
  const redirects = new Map<string, string>();
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== 'https://api.anysearch.com/v1/search') throw new Error(`Unexpected mocked request: ${url}`);
    if (new Headers(init?.headers).has('authorization')) throw new Error('Search request unexpectedly carried authorization');
    searchRequests += 1;
    return Response.json({
      code: 0,
      data: { results: [{ url: pageUrl, title: 'TypeScript documentation', snippet: 'Short search excerpt.' }] },
    });
  };
  https.request = ((options: https.RequestOptions, callback: (message: unknown) => void) => {
    requestedUrls.push(String(options.path));
    const path = String(options.path);
    const redirect = redirects.get(path);
    const content = typeof pageText === 'function' ? pageText() : pageText;
    const stream = Object.assign(
      Readable.from([Buffer.from(`<html><body><main>${redirect === undefined ? content : ''}</main></body></html>`)]),
      {
        statusCode: redirect === undefined ? statusCode : 302,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          ...headers,
          ...(redirect === undefined ? {} : { location: redirect }),
        },
      },
    );
    queueMicrotask(() => callback(stream));
    const request = {
      on() {
        return request;
      },
      end: () => undefined,
    };
    return request;
  }) as unknown as typeof https.request;
  return {
    requestedUrls,
    redirects,
    get searchRequests() {
      return searchRequests;
    },
    restore() {
      globalThis.fetch = originalFetch;
      https.request = originalRequest;
    },
  };
}

export function turnTools(bus: Context, logs: string[]) {
  const session = {};
  const event = (type: string, turn: number) => bus.emit('session/event' as never, session as never, { type, data: { turn } } as never);
  function execute<T>(name: string, next: () => Promise<T>) {
    return bus.waterfall('tools/execute' as never, { name, agent: { session } } as never, next as never) as Promise<T>;
  }
  const stats = () =>
    logs.filter((line) => line.startsWith('web turn ')).map((line) => JSON.parse(line.slice(9)) as Record<string, unknown>);
  return { event, execute, stats };
}
