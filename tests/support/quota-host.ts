import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { applyWebSearchTool } from '@deepseek-ai/dsh-tool-web';
import { apply, Config, inject, name as pluginName } from '../../src/index.ts';

export type Provider = 'tavily' | 'firecrawl' | 'tinyfish' | 'zhihu' | 'zhihu-site';
type NetworkMode = 'auto' | 'host' | 'direct';
type CredentialSource = ((reference: string) => string | undefined) | Readonly<Record<string, string | undefined>>;
type CredentialReader = (reference: string) => string | undefined;

export interface RegisterOptions {
  readonly onQuotaSettled?: (completed: boolean) => void;
  readonly searchProvider?: Provider;
  readonly mode?: NetworkMode;
  readonly zhihuBaseURL?: string;
  readonly credentialReference?: string;
}

interface RouteRegistration {
  readonly kind: 'exact';
  readonly path: string;
  handler(req: IncomingMessage, res: ServerResponse): Promise<void> | void;
}

interface WebServerService {
  register(route: RouteRegistration): () => void;
}

interface RegisteredTool {
  readonly name: string;
  execute(args: Record<string, unknown>, context: Record<string, unknown>): Promise<unknown>;
}

interface ToolRegistry {
  getAll(): readonly RegisteredTool[];
}

interface HttpHostServer {
  readonly webServer: WebServerService;
  post(path: string, payload: unknown): Promise<unknown>;
  request(path: string, payload: unknown, options?: HttpRequestOptions): Promise<HttpEndpointResult>;
  close(): Promise<void>;
}

export interface SearchResult {
  readonly sources: readonly { readonly url?: string }[];
}

export interface HttpRequestOptions {
  readonly signal?: AbortSignal;
}

export interface HttpEndpointResult {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

export interface QuotaHost {
  health(payload: unknown): Promise<HttpEndpointResult>;
  quota(provider: Provider, slot?: number): Promise<Record<string, unknown>>;
  search(provider?: Provider, query?: string): Promise<SearchResult>;
  management(payload: unknown, options?: HttpRequestOptions): Promise<HttpEndpointResult>;
}

interface RuntimeOptions {
  readonly clock: { now: number };
  readonly credential: CredentialReader;
  readonly config: Record<string, unknown>;
  readonly webServer?: WebServerService;
  readonly withSearchTool?: boolean;
}

interface RuntimeHandle {
  readonly search?: (query: string) => Promise<SearchResult>;
  readonly close: () => Promise<void>;
}

export const resultUrl = 'https://example.org/quota-result';
let nextQuotaDay = 1;
const QUOTA_PATH = '/dsh-reach/quotas';
const REFERENCE = 'DSH_E2E_QUOTA_BEHAVIOR';

async function startHttpHost(onQuotaSettled: RegisterOptions['onQuotaSettled']): Promise<HttpHostServer> {
  const routes = new Map<string, RouteRegistration>();
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const route = routes.get(pathname);
    if (route === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    const settled = pathname === QUOTA_PATH ? onQuotaSettled : undefined;
    void Promise.resolve()
      .then(() => route.handler(req, res))
      .then(
        () => settled?.(true),
        () => {
          settled?.(false);
          if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
          if (!res.writableEnded) res.end('error');
        },
      );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('quota host server did not expose a loopback port');
  const port = address.port;
  const origin = 'http://127.0.0.1:' + port;
  const request = (path: string, payload: unknown, options: HttpRequestOptions = {}) =>
    new Promise<HttpEndpointResult>((resolve, reject) => {
      const body = JSON.stringify(payload);
      const outgoing = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path,
          method: 'POST',
          headers: {
            host: '127.0.0.1:' + port,
            origin,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
            connection: 'close',
          },
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer | string) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          });
          response.on('end', () => {
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
          response.on('error', reject);
        },
      );
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  return {
    webServer: {
      register(route) {
        routes.set(route.path, route);
        return () => {
          if (routes.get(route.path) === route) routes.delete(route.path);
        };
      },
    },
    request,
    async post(path, payload) {
      return JSON.parse((await request(path, payload)).body);
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error !== undefined) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}

function credentialReader(source: CredentialSource): CredentialReader {
  if (typeof source === 'function') return (reference) => source(reference);
  return (reference) => source[reference];
}

function mainPluginConfig(reference: string, mode: NetworkMode, zhihuBaseURL: string): Record<string, unknown> {
  return {
    httpEnabled: false,
    anysearchEnabled: false,
    keenableEnabled: false,
    exaEnabled: false,
    crawl4aiEnabled: false,
    tavilyEnabled: true,
    tavilyApiKeyEnv: reference,
    tavilyNetworkMode: mode,
    firecrawlEnabled: true,
    firecrawlApiKeyEnv: reference,
    firecrawlNetworkMode: mode,
    tinyfishEnabled: true,
    tinyfishApiKeyEnv: reference,
    zhihuEnabled: true,
    zhihuApiKeyEnv: reference,
    zhihuBaseURL,
  };
}

function searchPluginConfig(provider: Provider, reference: string, mode: NetworkMode, zhihuBaseURL: string): Record<string, unknown> {
  return {
    ...mainPluginConfig(reference, mode, zhihuBaseURL),
    tavilyEnabled: provider === 'tavily',
    firecrawlEnabled: provider === 'firecrawl',
    tinyfishEnabled: provider === 'tinyfish',
    zhihuEnabled: provider === 'zhihu' || provider === 'zhihu-site',
    searchMode: 'fast',
    fastPrimaryProvider: provider,
    fastMaxFallbacks: 0,
    intentRouting: false,
    languageRouting: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    searchCacheTtlMs: 1,
    ...(provider === 'zhihu-site' ? { zhihuSearchMode: 'site' } : {}),
  };
}

async function createRuntime(options: RuntimeOptions): Promise<RuntimeHandle> {
  const root = new Context();
  const registries: ToolRegistry[] = [];
  const visibleNames = new Set<string>();
  const shim = await root.plugin(
    {
      name: 'quota-host-shim',
      apply(ctx: unknown) {
        const provide = (ctx as { provide: (name: string, value: unknown) => void }).provide.bind(ctx);
        provide('tools', {
          include(registry: ToolRegistry) {
            registries.push(registry);
            return () => {
              const index = registries.indexOf(registry);
              if (index >= 0) registries.splice(index, 1);
            };
          },
          get(name: string) {
            return visibleNames.has(name) ? { name } : undefined;
          },
        });
        provide('systemPrompt', {
          getSectionOrder: () => 100,
          section: () => () => undefined,
        });
        provide('credentials', {
          async resolve(reference: unknown) {
            const value = options.credential(typeof reference === 'string' ? reference : '');
            return value === undefined ? undefined : { value };
          },
        });
        provide('agents', {
          list: () => [],
          get: () => undefined,
          on: () => () => undefined,
        });
        if (options.webServer !== undefined) provide('webServer', options.webServer);
      },
    } as never,
    {} as never,
  );
  const web = await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
  const originalNow = Date.now;
  Date.now = () => options.clock.now;
  let plugin: { dispose(): Promise<void> } | undefined;
  try {
    plugin = await root.plugin({ name: pluginName, inject, Config, apply } as never, options.config as never);
  } finally {
    Date.now = originalNow;
  }
  if (plugin === undefined) throw new Error('plugin did not start');
  let searchTool: RegisteredTool | undefined;
  if (options.withSearchTool === true) {
    applyWebSearchTool(root, 10, 10, 4000, 30000, () => false);
    const tools = registries.flatMap((registry) => registry.getAll());
    for (const tool of tools) visibleNames.add(tool.name);
    searchTool = tools.find((tool) => tool.name === 'web_search');
    if (searchTool === undefined) throw new Error('web_search was not registered by DSH');
  }
  return {
    search:
      searchTool === undefined
        ? undefined
        : async (query) => {
            const result = await searchTool.execute(
              { queries: [query] },
              {
                agent: { session: { requestContext: () => ({ provider: 'eval' }) } },
                signal: new AbortController().signal,
              },
            );
            assert.ok(result !== null && typeof result === 'object' && 'sources' in result && Array.isArray(result.sources));
            return result as SearchResult;
          },
    close: async () => {
      await plugin.dispose();
      await web.dispose();
      await shim.dispose();
      await root.fiber.dispose();
    },
  };
}

export interface Scenario {
  now: number;
  readonly beijingMidnight: number;
  remaining: number;
  probes: string[];
  searches: string[];
  hold?: { started: () => void; reply: Promise<Response> };
  respond?: (call: NetworkCall) => Promise<Response> | Response | undefined;
}

export interface NetworkCall {
  readonly provider: Provider;
  readonly path: string;
  readonly key: string;
  readonly init: RequestInit | undefined;
}

const scenarioHosts = new WeakMap<Scenario, Set<() => Promise<void>>>();

function trackHost(state: Scenario, close: () => Promise<void>): void {
  let hosts = scenarioHosts.get(state);
  if (hosts === undefined) {
    hosts = new Set();
    scenarioHosts.set(state, hosts);
  }
  hosts.add(close);
}

async function closeScenarioHosts(state: Scenario): Promise<void> {
  const hosts = scenarioHosts.get(state);
  if (hosts === undefined) return;
  scenarioHosts.delete(state);
  await Promise.all([...hosts].map((close) => close()));
}

export async function register(state: Scenario, credential: CredentialSource, options: RegisterOptions = {}): Promise<QuotaHost> {
  const mode = options.mode ?? 'auto';
  const zhihuBaseURL = options.zhihuBaseURL ?? 'https://developer.zhihu.com';
  const reference = options.credentialReference ?? REFERENCE;
  const configuredSearchProvider = options.searchProvider ?? 'tavily';
  const reader = credentialReader(credential);
  const server = await startHttpHost(options.onQuotaSettled);
  const main = await createRuntime({
    clock: state,
    credential: reader,
    config: mainPluginConfig(reference, mode, zhihuBaseURL),
    webServer: server.webServer,
  });
  const searchRuntimes = new Map<Provider, Promise<RuntimeHandle>>();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    const pending = [...searchRuntimes.values()];
    searchRuntimes.clear();
    await Promise.allSettled(
      pending.map(async (pendingRuntime) => {
        const runtime = await pendingRuntime;
        await runtime.close();
      }),
    );
    await main.close();
    await server.close();
  };
  trackHost(state, close);
  return {
    health(payload) {
      return server.request('/dsh-reach/health', payload);
    },
    management(payload, options) {
      return server.request(QUOTA_PATH, payload, options);
    },
    async quota(provider, slot) {
      const response = await server.post(QUOTA_PATH, { providerIds: [provider], ...(slot === undefined ? {} : { slot }) });
      assert.ok(response !== null && typeof response === 'object' && 'ok' in response && response.ok === true && 'providers' in response);
      const providers = response.providers;
      assert.ok(providers !== null && typeof providers === 'object' && Object.hasOwn(providers, provider));
      const reading = Reflect.get(providers, provider);
      assert.ok(reading !== null && typeof reading === 'object' && 'providerId' in reading && reading.providerId === provider);
      if (slot !== undefined) assert.partialDeepStrictEqual(reading, { slot });
      return reading as Record<string, unknown>;
    },
    async search(provider = configuredSearchProvider, query = 'quota consumption') {
      let pending = searchRuntimes.get(provider);
      if (pending === undefined) {
        pending = createRuntime({
          clock: state,
          credential: reader,
          config: searchPluginConfig(provider, reference, mode, zhihuBaseURL),
          withSearchTool: true,
        });
        searchRuntimes.set(provider, pending);
        void pending.catch(() => searchRuntimes.delete(provider));
      }
      const runtime = await pending;
      if (runtime.search === undefined) throw new Error('web_search is unavailable');
      return runtime.search(query);
    },
  };
}

export function quotaBody(provider: Provider, remaining: number) {
  if (provider === 'tavily') return { key: { usage: 100 - remaining, limit: 100 }, account: { current_plan: 'free' } };
  if (provider === 'firecrawl') return { data: { remainingCredits: remaining, planCredits: 100 } };
  if (provider === 'tinyfish') return { available_balance: remaining, currency: 'USD' };
  return {
    Data: [
      { APIID: 'global_search', RemainingQuota: remaining, TotalQuota: 100, TotalUsed: 100 - remaining },
      { APIID: 'zhihu_search', RemainingQuota: 100, TotalQuota: 100, TotalUsed: 0 },
    ],
  };
}

export const endpoints = new Map<string, Provider>([
  ['/usage', 'tavily'],
  ['/v2/team/credit-usage', 'firecrawl'],
  ['/v1/wallet', 'tinyfish'],
  ['/api/v1/quota', 'zhihu'],
]);

export async function withNetwork(run: (state: Scenario) => Promise<void>) {
  const day = nextQuotaDay;
  nextQuotaDay += 2;
  const state: Scenario = {
    now: Date.UTC(2042, 0, day, 4),
    beijingMidnight: Date.UTC(2042, 0, day, 16),
    remaining: 100,
    probes: [],
    searches: [],
  };
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const headers = new Headers(init?.headers);
    const key = headers.get('authorization')?.replace(/^Bearer /u, '') ?? headers.get('x-api-key');
    assert.ok(typeof key === 'string' && key.startsWith('fixture-'));
    if (path === '/search' || path === '/api/v1/content/global_search' || path === '/api/v1/content/zhihu_search') {
      state.searches.push(`${path} ${key}`);
      return Response.json({
        results: [{ url: resultUrl, title: 'Quota', content: 'Quota result' }],
        Code: 0,
        Data: { Items: [{ Url: resultUrl, Title: 'Quota', ContentText: 'Quota result' }] },
      });
    }
    const provider = endpoints.get(path);
    assert.ok(provider);
    state.probes.push(`${path} ${key}`);
    if (state.hold) {
      const held = state.hold;
      state.hold = undefined;
      held.started();
      return held.reply;
    }
    if (state.respond !== undefined) {
      const response = await state.respond({ provider, path, key, init });
      if (response !== undefined) return response;
    }
    return Response.json(quotaBody(provider, state.remaining));
  };
  try {
    await run(state);
  } finally {
    try {
      await closeScenarioHosts(state);
    } finally {
      globalThis.fetch = original;
    }
  }
}

export function fresh(reading: object, remaining: number) {
  assert.partialDeepStrictEqual(reading, { ok: true, remaining });
  assert.equal(Reflect.get(reading, 'cached'), undefined);
}
