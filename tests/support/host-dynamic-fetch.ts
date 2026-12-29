import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import type { WebFetchProvider } from '@deepseek-ai/dsh-web/types';
import { apply, Config } from '../../src/index.ts';
import { readInstalledConfig } from './installed-config.ts';

export const BASE = 'https://203.0.113.42';
export const TARGET = BASE + '/article';
export const RENDER = BASE + '/render';
const FIRECRAWL_ENDPOINT = 'https://api.firecrawl.dev/v2/scrape';
const TAVILY_ENDPOINT = 'https://api.tavily.com/extract';
const FIRECRAWL_KEY_ENV = 'DSH_E2E_HOST_DYNAMIC_FETCH_FIRECRAWL_KEY';
const TAVILY_KEY_ENV = 'DSH_E2E_HOST_DYNAMIC_FETCH_TAVILY_KEY';
export const FIRECRAWL_TEXT = 'Rendered article from firecrawl with enough readable content for the public extraction policy.';
const TAVILY_TEXT = 'Rendered article from tavily with enough readable content for the public extraction policy.';
export const LOADED_TEXT = 'Loaded article with enough readable content for the public extraction policy.';
const HEADER_ONLY_TEXT = 'Page header only with enough readable content for the public extraction policy.';

export const dynamicBodies = [
  '<html><body><div id="root"></div><script>setTimeout(() => { document.getElementById("root").innerHTML = "<h1>Quotes to Scrape</h1><p>Quotes from the rendered page.</p>"; }, 100);</script></body></html>',
  '<html><body><main id="app"></main><script src="https://cdn.example.test/vue.js"></script><script>createApp({ template: "<h1>Quotes to Scrape</h1><p>Delayed rendered content.</p>" }).mount("#app");</script></body></html>',
  '<html><body><div id="__next"></div><script>window.__NEXT_DATA__ = {}; const root = createRoot(document.getElementById("__next")); root.render("<h1>JavaScript Rendering</h1><p>Rendered after the initial response.</p>");</script></body></html>',
  '<html><body><div id="root"></div><script>setTimeout(() => { document.getElementById("root").innerHTML = "<h1>Quotes to Scrape</h1><p>Quotes after a delayed response.</p>"; }, 50);</script></body></html>',
  '<html><body><main id="app"></main><script src="https://cdn.example.test/vue.js"></script><script>const mount = document.querySelector("#app"); mount.outerHTML = "<h1>Quotes to Scrape</h1><p>Rendered with an external script.</p>";</script></body></html>',
  '<html><head><title>Quotes to Scrape</title></head><body><div id="root"></div><script>document.getElementById("root").innerHTML = "<p>Rendered page.</p>";</script></body></html>',
  '<html><head><title>Quotes to Scrape</title></head><body><div id="quotes"></div><script>const rows = data.map((quote) => `<p>${quote.text}</p>`).join(""); for (const row of rows) { document.write(row); }</script></body></html>',
  '<html><body><div id="content"></div><script>setTimeout(() => { document.getElementById("content").innerHTML = "<h1>Quotes to Scrape</h1>"; }, 100);</script></body></html>',
  '<html><body><div id="products"></div><p>Enable JavaScript to see products</p><script>fetch("/api/products").then((response) => response.json()).then((products) => { document.getElementById("products").insertAdjacentHTML("beforeend", products.map((product) => `<p>${product.name}</p>`).join("")); });</script></body></html>',
];

export const lateArticle =
  '<div id="article"></div><script>const delay = 10000; setTimeout(function () { document.getElementById("article").innerHTML = "<p>Loaded article</p>"; }, delay);</script>';

const BASE_CONFIG = {
  ...readInstalledConfig(),
  searchMode: 'fast',
  fetchMode: 'fast',
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  httpEnabled: true,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  tavilyFetchEnabled: true,
  tavilySearchEnabled: false,
  tavilyNetworkMode: 'host',
  firecrawlFetchEnabled: true,
  firecrawlSearchEnabled: false,
  firecrawlNetworkMode: 'host',
  tavilyApiKeyEnv: TAVILY_KEY_ENV,
  firecrawlApiKeyEnv: FIRECRAWL_KEY_ENV,
  requestTimeoutMs: 30_000,
  fetchCacheTtlMs: 600_000,
  fetchCacheMaxEntries: 100,
};

interface DirectResponse {
  readonly status: number;
  readonly html: string;
}

interface FirecrawlPayload {
  readonly url: string;
  readonly formats: string[];
  readonly maxAge?: number;
  readonly waitFor?: number;
  readonly timeout?: number;
}

interface DynamicHost {
  readonly auto: WebFetchProvider;
  readonly events: string[];
  readonly firecrawlRequests: FirecrawlPayload[];
}

interface CloudOptions {
  readonly cancel?: AbortController;
  readonly rendered?: string;
  readonly state?: { interrupted: boolean };
  readonly text?: (request: FirecrawlPayload) => string;
}

function registerAuto(options: Record<string, unknown>) {
  const fetchers = new Map<string, WebFetchProvider>();
  apply(
    {
      credentials: { resolve: async () => undefined },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: () => undefined,
        registerFetchProvider: (provider: WebFetchProvider) => fetchers.set(provider.id, provider),
      },
    } as never,
    Config({ ...BASE_CONFIG, ...options } as never) as never,
  );
  const auto = fetchers.get('auto');
  assert.ok(auto);
  return auto;
}

function installDirectTransport(events: string[], respond: (url: string) => DirectResponse) {
  const originalHttp = http.request;
  const originalHttps = https.request;
  const requested: string[] = [];
  http.request = (() => {
    events.push('unexpected-http');
    throw new Error('Unexpected direct HTTP request');
  }) as unknown as typeof http.request;
  https.request = ((options: https.RequestOptions, callback?: (message: unknown) => void) => {
    const url = `https://${String(options.hostname)}${String(options.path)}`;
    events.push('http');
    requested.push(url);
    const reply = respond(url);
    const message = Object.assign(Readable.from([Buffer.from(reply.html)]), {
      statusCode: reply.status,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    if (callback !== undefined) queueMicrotask(() => callback(message));
    const request = {
      on() {
        return request;
      },
      end: () => undefined,
    };
    return request;
  }) as unknown as typeof https.request;
  return {
    requested,
    restore() {
      http.request = originalHttp;
      https.request = originalHttps;
    },
  };
}

function installCloudTransport(events: string[], options: CloudOptions = {}) {
  const original = globalThis.fetch;
  const firecrawlRequests: FirecrawlPayload[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (url === FIRECRAWL_ENDPOINT) {
      events.push('firecrawl');
      const request: FirecrawlPayload = {
        url: typeof payload.url === 'string' ? payload.url : '',
        formats: Array.isArray(payload.formats) ? payload.formats.filter((item): item is string => typeof item === 'string') : [],
        ...(typeof payload.maxAge === 'number' ? { maxAge: payload.maxAge } : {}),
        ...(typeof payload.waitFor === 'number' ? { waitFor: payload.waitFor } : {}),
        ...(typeof payload.timeout === 'number' ? { timeout: payload.timeout } : {}),
      };
      firecrawlRequests.push(request);
      if (options.cancel !== undefined) {
        options.cancel.abort();
        if (options.state !== undefined) options.state.interrupted = init?.signal?.aborted === true;
        init?.signal?.throwIfAborted();
        throw new Error('Missing abort signal');
      }
      const markdown = options.text?.(request) ?? HEADER_ONLY_TEXT;
      const returnedUrl = request.maxAge === 0 ? request.url : 'http://203.0.113.42/article';
      const output = options.rendered !== undefined && request.formats.includes('html') ? { html: options.rendered } : { markdown };
      return Response.json({ success: true, data: { ...output, metadata: { url: returnedUrl } } });
    }
    if (url === TAVILY_ENDPOINT) {
      events.push('tavily');
      const urls = Array.isArray(payload.urls) ? payload.urls.filter((item): item is string => typeof item === 'string') : [];
      return Response.json({ results: [{ url: urls[0] ?? TARGET, raw_content: TAVILY_TEXT }] });
    }
    throw new Error(`Unexpected network request: ${url}`);
  }) as typeof fetch;
  return {
    firecrawlRequests,
    restore() {
      globalThis.fetch = original;
    },
  };
}

async function withDynamicHost<T>(
  options: Record<string, unknown>,
  respond: (url: string) => DirectResponse,
  run: (host: DynamicHost) => Promise<T>,
  cloud: CloudOptions = {},
): Promise<T> {
  const previousFirecrawl = process.env[FIRECRAWL_KEY_ENV];
  const previousTavily = process.env[TAVILY_KEY_ENV];
  const previousPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  process.env[FIRECRAWL_KEY_ENV] = '';
  process.env[TAVILY_KEY_ENV] = '';
  delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  const events: string[] = [];
  const direct = installDirectTransport(events, respond);
  const cloudTransport = installCloudTransport(events, cloud);
  try {
    const auto = registerAuto(options);
    return await run({ auto, events, firecrawlRequests: cloudTransport.firecrawlRequests });
  } finally {
    direct.restore();
    cloudTransport.restore();
    if (previousFirecrawl === undefined) delete process.env[FIRECRAWL_KEY_ENV];
    else process.env[FIRECRAWL_KEY_ENV] = previousFirecrawl;
    if (previousTavily === undefined) delete process.env[TAVILY_KEY_ENV];
    else process.env[TAVILY_KEY_ENV] = previousTavily;
    if (previousPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousPrivate;
  }
}

export async function scrapeScenario(html: string, requestTimeoutMs: number, cancel = false, rendered?: string) {
  const controller = new AbortController();
  const state = { interrupted: false };
  return withDynamicHost(
    { requestTimeoutMs, firecrawlEnabled: true },
    () => ({ status: 200, html }),
    async ({ auto, firecrawlRequests }) => {
      try {
        const result = await auto.fetch({ url: TARGET }, controller.signal);
        return { requests: firecrawlRequests, content: result.body.content, url: result.url };
      } catch (error) {
        if (!cancel || !state.interrupted || !(error instanceof Error) || !('code' in error) || error.code !== 'WEB_ABORTED') {
          throw error;
        }
        return { requests: firecrawlRequests, content: 'cancelled', url: undefined };
      }
    },
    {
      ...(cancel ? { cancel: controller } : {}),
      ...(rendered === undefined ? {} : { rendered }),
      state,
      text: (request) =>
        request.waitFor !== undefined && request.waitFor >= 10_000 && request.maxAge === 0 ? LOADED_TEXT : HEADER_ONLY_TEXT,
    },
  );
}

export async function fetchScenario(
  body: string | ((url: string) => string),
  options: { status?: number; order?: string; cloud?: boolean; firecrawl?: boolean; tavily?: boolean } = {},
  run: (host: DynamicHost) => Promise<void>,
) {
  const cloudEnabled = options.cloud !== false;
  const firecrawlEnabled = cloudEnabled && options.firecrawl !== false;
  const tavilyEnabled = cloudEnabled && (options.tavily === true || options.firecrawl === false);
  return withDynamicHost(
    {
      ...(options.order === undefined ? {} : { fetchOrder: options.order }),
      firecrawlEnabled,
      tavilyEnabled,
    },
    (url) => ({ status: options.status ?? 200, html: typeof body === 'string' ? body : body(url) }),
    run,
    { text: () => FIRECRAWL_TEXT },
  );
}
