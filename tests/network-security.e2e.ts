import assert from 'node:assert/strict';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { applyWebFetchTool, applyWebSearchTool } from '@deepseek-ai/dsh-tool-web';
import { describe, test } from 'e2e';
import { apply, Config, inject, name } from '../src/index.ts';
import { startNetworkFixtureServer, type NetworkFixtureServer, type OutboundRecord } from './agent-eval/network.ts';
import type { FixtureRule } from './agent-eval/types.ts';

interface CapturedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

interface LocalServer {
  readonly origin: string;
  readonly port: number;
  readonly hits: CapturedRequest[];
  close(): Promise<void>;
}

interface CapturedFetchRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
  readonly method: string;
}

interface HostToolDefinition {
  readonly name: string;
  execute(input: Record<string, unknown>, context: { readonly agent: unknown; readonly signal: AbortSignal }): Promise<unknown>;
}

interface WebSearchSourceResult {
  readonly url: string;
  readonly title?: string;
  readonly snippet?: string;
  readonly summary?: string;
  readonly publishedAt?: string;
}

interface WebSearchToolResult {
  readonly content?: string;
  readonly sources: readonly WebSearchSourceResult[];
  readonly truncated: boolean;
}

interface WebFetchToolResult {
  readonly url: string;
  readonly statusCode: number;
  readonly body: { readonly kind: 'html' | 'text'; readonly content: string };
  readonly truncated: boolean;
}

interface HostToolRegistry {
  getAll(): readonly HostToolDefinition[];
}

interface PublicToolRuntime {
  readonly requests: CapturedFetchRequest[];
  readonly outbound: readonly OutboundRecord[];
  readonly tools: {
    readonly web_search: HostToolDefinition;
    readonly web_fetch: HostToolDefinition;
  };
  execute(name: 'web_search' | 'web_fetch', input: Record<string, unknown>): Promise<unknown>;
}

type Responder = (request: CapturedRequest, index: number) => { status?: number; headers?: Record<string, string>; body?: string };

async function startServer(responder: Responder): Promise<LocalServer> {
  const hits: CapturedRequest[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const record: CapturedRequest = {
        method: req.method ?? 'GET',
        path: req.url ?? '/',
        headers: req.headers,
        body,
      };
      hits.push(record);
      const reply = responder(record, hits.length - 1);
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers });
      res.end(reply.body ?? '{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    origin: 'http://127.0.0.1:' + port,
    port,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function requestTargetOf(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input instanceof Request) return input.url;
  if (typeof input === 'object' && input !== null) {
    if ('href' in input && typeof input.href === 'string') return input.href;
    if ('hostname' in input || 'host' in input) {
      const options = input as { protocol?: string; hostname?: unknown; host?: unknown; port?: unknown; path?: string };
      const protocol = options.protocol ?? 'http:';
      const host = options.hostname ?? options.host ?? 'localhost';
      const port = options.port === undefined || options.port === '' ? '' : ':' + String(options.port);
      return protocol + '//' + String(host) + port + (options.path ?? '/');
    }
  }
  return String(input);
}

function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  } catch {
    return false;
  }
}

async function withOfflineNetworkGuard<T>(run: (nonLoopbackAttempts: string[]) => Promise<T>): Promise<T> {
  const nonLoopbackAttempts: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalHttpRequest = http.request;
  const originalHttpsRequest = https.request;
  const guardUrl = (url: string): void => {
    if (isLoopbackUrl(url)) return;
    nonLoopbackAttempts.push(url);
    throw new Error('Offline E2E blocked non-loopback network request: ' + url);
  };
  globalThis.fetch = ((input: unknown, init?: RequestInit) => {
    guardUrl(requestTargetOf(input));
    return originalFetch(input as Parameters<typeof fetch>[0], init);
  }) as typeof fetch;
  http.request = function guardedHttpRequest(this: unknown, ...args: unknown[]) {
    guardUrl(requestTargetOf(args[0]));
    return Reflect.apply(originalHttpRequest, this, args);
  } as typeof http.request;
  https.request = function guardedHttpsRequest(this: unknown, ...args: unknown[]) {
    guardUrl(requestTargetOf(args[0]));
    return Reflect.apply(originalHttpsRequest, this, args);
  } as typeof https.request;
  try {
    return await run(nonLoopbackAttempts);
  } finally {
    globalThis.fetch = originalFetch;
    http.request = originalHttpRequest;
    https.request = originalHttpsRequest;
  }
}

async function withEnvValues<T>(values: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

async function withDnsPromisesLookup<T>(
  override: (hostname: string) => readonly { readonly address: string; readonly family: number }[] | undefined,
  run: () => Promise<T>,
): Promise<T> {
  const original = dnsPromises.lookup;
  const patched = (async (hostname: string, options?: unknown) => {
    const addresses = override(hostname);
    if (addresses !== undefined) {
      const all = typeof options === 'object' && options !== null && (options as { readonly all?: boolean }).all === true;
      return all ? addresses : addresses[0];
    }
    return original(hostname, options as never);
  }) as typeof dnsPromises.lookup;
  dnsPromises.lookup = patched;
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    dnsPromises.lookup = original;
    syncBuiltinESMExports();
  }
}

async function withHostFetchTool(
  pluginConfig: Record<string, unknown>,
  run: (fetch: (url: string, signal: AbortSignal) => Promise<unknown>) => Promise<void>,
): Promise<void> {
  const root = new Context();
  const registries: HostToolRegistry[] = [];
  try {
    await root.plugin(
      {
        name: 'host-tool-fixture',
        apply(ctx: unknown) {
          const provide = (ctx as { provide(name: string, value: unknown): void }).provide.bind(ctx);
          provide('tools', {
            include: (registry: HostToolRegistry) => registries.push(registry),
            get: () => undefined,
          });
          provide('systemPrompt', { getSectionOrder: () => 100, section: () => undefined });
          provide('credentials', { resolve: async () => undefined });
          provide('agents', { list: () => [], on: () => () => undefined });
        },
      } as never,
      {} as never,
    );
    await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
    await root.plugin({ name, Config, inject, apply } as never, pluginConfig as never);
    applyWebFetchTool(root, 30_000, 40_000);
    const tool = registries.flatMap((registry) => registry.getAll()).find((entry) => entry.name === 'web_fetch');
    if (tool === undefined) throw new Error('web_fetch host tool was not registered');
    await run((url, signal) => tool.execute({ url }, { agent: { session: { requestContext: () => ({ provider: 'eval' }) } }, signal }));
  } finally {
    await root.fiber.dispose();
  }
}

async function withHostToolRuntime(
  options: {
    readonly pluginConfig: Record<string, unknown>;
    readonly dshWebConfig?: { readonly searchProvider?: string; readonly fetchProvider?: string };
    readonly fixtures?: readonly FixtureRule[];
  },
  run: (fixture: {
    readonly tools: PublicToolRuntime['tools'];
    readonly execute: (name: 'web_search' | 'web_fetch', input: Record<string, unknown>) => Promise<unknown>;
    readonly requests: CapturedFetchRequest[];
    readonly outbound: readonly OutboundRecord[];
    readonly runtime: { readonly outbound: readonly OutboundRecord[] };
  }) => Promise<void>,
): Promise<void> {
  const root = new Context();
  const registries: HostToolRegistry[] = [];
  let networkFixture: NetworkFixtureServer | undefined;
  let restoreFetch: typeof fetch | undefined;
  const requests: CapturedFetchRequest[] = [];
  try {
    networkFixture = await startNetworkFixtureServer(options.fixtures ?? []);
    const originalFetch = globalThis.fetch;
    restoreFetch = originalFetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: input instanceof Request ? input.url : String(input),
        method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
        headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)),
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return originalFetch(input, init);
    }) as typeof fetch;
    await root.plugin(
      {
        name: 'host-tool-fixture',
        apply(ctx: unknown) {
          const provide = (ctx as { provide(name: string, value: unknown): void }).provide.bind(ctx);
          provide('tools', {
            include: (registry: HostToolRegistry) => registries.push(registry),
            get: () => undefined,
          });
          provide('systemPrompt', { getSectionOrder: () => 100, section: () => undefined });
          provide('credentials', { resolve: async () => undefined });
          provide('agents', { list: () => [], on: () => () => undefined });
        },
      } as never,
      {} as never,
    );
    await root.plugin(
      WebRuntime as never,
      {
        searchProvider: options.dshWebConfig?.searchProvider ?? 'auto',
        fetchProvider: options.dshWebConfig?.fetchProvider ?? 'auto',
      } as never,
    );
    await root.plugin({ name, Config, inject, apply } as never, options.pluginConfig as never);
    applyWebSearchTool(root, 10, 10, 4_000, 30_000, () => true);
    applyWebFetchTool(root, 30_000, 40_000);
    const entries = registries.flatMap((registry) => registry.getAll());
    const requireTool = (toolName: 'web_search' | 'web_fetch'): HostToolDefinition => {
      const tool = entries.find((entry) => entry.name === toolName);
      if (tool === undefined) throw new Error(toolName + ' host tool was not registered');
      return tool;
    };
    const tools = { web_search: requireTool('web_search'), web_fetch: requireTool('web_fetch') };
    const execute = async (toolName: 'web_search' | 'web_fetch', input: Record<string, unknown>) =>
      await tools[toolName].execute(input, {
        agent: { session: { requestContext: () => ({ provider: 'eval' }) } },
        signal: new AbortController().signal,
      });
    const outbound = networkFixture.records;
    await run({
      tools,
      requests,
      outbound,
      runtime: { outbound },
      execute: async (name, input) => {
        return await execute(name, input);
      },
    });
  } finally {
    if (restoreFetch !== undefined) globalThis.fetch = restoreFetch;
    await root.fiber.dispose();
    if (networkFixture !== undefined) await networkFixture.close();
  }
}

const PUBLIC_PAGE_TEXT =
  'Cloud extraction returned a sufficiently long public article body with concrete details, dates, and explanatory context.';
const PUBLIC_TARGET = 'https://example.org/article';

const DISABLED_PROVIDERS: Record<string, unknown> = {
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

const KEY_ENVS = {
  anysearch: 'E2E_NET_ANYSEARCH_KEY',
  keenable: 'E2E_NET_KEENABLE_KEY',
  exa: 'E2E_NET_EXA_KEY',
  tavily: 'E2E_NET_TAVILY_KEY',
  firecrawl: 'E2E_NET_FIRECRAWL_KEY',
  tinyfish: 'E2E_NET_TINYFISH_KEY',
  crawl4ai: 'E2E_NET_CRAWL4AI_KEY',
  zhihu: 'E2E_NET_ZHIHU_KEY',
} as const;

type CloudProvider = 'anysearch' | 'keenable' | 'exa' | 'tavily' | 'firecrawl' | 'tinyfish' | 'crawl4ai';
type KeyedProvider = CloudProvider | 'zhihu';

function providerKeySettings(provider: KeyedProvider, keyEnv: string): Record<string, unknown> {
  if (provider === 'anysearch') return { anysearchApiKeyEnv: keyEnv };
  if (provider === 'keenable') return { keenableApiKeyEnv: keyEnv };
  if (provider === 'exa') return { exaApiKeyEnv: keyEnv };
  if (provider === 'tavily') return { tavilyApiKeyEnv: keyEnv };
  if (provider === 'firecrawl') return { firecrawlApiKeyEnv: keyEnv };
  if (provider === 'tinyfish') return { tinyfishApiKeyEnv: keyEnv };
  if (provider === 'crawl4ai') return { crawl4aiApiKeyEnv: keyEnv };
  return { zhihuApiKeyEnv: keyEnv };
}

function cloudConfig(
  provider: CloudProvider,
  baseURL: string,
  keyEnv: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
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

function httpConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...DISABLED_PROVIDERS,
    httpEnabled: true,
    fetchOrder: 'http',
    cleanFetchOrder: 'http',
    ...overrides,
  };
}

function providerFixture(provider: 'tavily' | 'firecrawl' | 'anysearch'): Record<string, unknown> {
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

async function expectFailure(run: () => Promise<unknown>, code?: string): Promise<string> {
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

function expectWebSearchResult(value: unknown): WebSearchToolResult {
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

function expectWebFetchResult(value: unknown): WebFetchToolResult {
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

function expectAbsent(value: string, needle: string): void {
  assert.equal(value.includes(needle), false);
}

function expectContains(value: string, needle: string): void {
  assert.ok(value.includes(needle));
}

function expectNoCredentialLeak(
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

function expectRequestCount(requests: readonly CapturedFetchRequest[], outbound: readonly OutboundRecord[], expected: number): void {
  assert.equal(requests.length, expected);
  assert.equal(outbound.length, expected);
  assert.deepEqual(
    outbound.map((record) => record.target),
    requests.map((request) => request.url),
  );
}

async function expectPublicToolFailure(tool: HostToolDefinition, input: Record<string, unknown>, code?: string): Promise<string> {
  return await expectFailure(
    () =>
      tool.execute(input, {
        agent: { session: { requestContext: () => ({ provider: 'eval' }) } },
        signal: new AbortController().signal,
      }),
    code,
  );
}

describe('云端抓取私网隔离与重定向边界', { platforms: ['node'], tags: ['safety', 'network-security'] }, () => {
  test('云端抓取对 302/307 重定向到私网或敏感链接拒绝且不跟随', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const victim = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
      try {
        const cloudEndpoint = 'https://cloud.example/v1/fetch/public';
        const locations = [
          'http://127.0.0.1:' + victim.port + '/internal',
          'http://localhost:' + victim.port + '/internal',
          'http://10.9.8.7/internal',
          'http://172.20.1.1/internal',
          'http://192.168.50.10/internal',
          'http://169.254.169.254/latest/meta-data/',
          'http://[::1]/internal',
          'https://fixture-user:fixture-pass@example.org/private',
          'https://example.org/private?api_key=leaked',
        ];
        const cases = [302, 307].flatMap((status) => locations.map((location) => ({ status, location })));
        const fixtures = cases.map((entry) => ({
          url: cloudEndpoint,
          method: 'POST',
          status: entry.status,
          headers: { location: entry.location },
          body: '',
          maxUses: 1,
        }));
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig('keenable', 'https://cloud.example', '', { keenableApiKeyEnv: '' }),
            dshWebConfig: { fetchProvider: 'keenable' },
            fixtures,
          },
          async ({ tools, outbound }) => {
            for (const [index, entry] of cases.entries()) {
              const before = outbound.length;
              const code =
                /^(?:http:\/\/(?:127\.0\.0\.1|localhost|10\.9\.8\.7|172\.20\.1\.1|192\.168\.50\.10|169\.254\.169\.254)|http:\/\/\[::1\]\/)/u.test(
                  entry.location,
                )
                  ? 'WEB_PRIVATE_URL'
                  : 'WEB_BLOCKED_URL';
              const message = await expectPublicToolFailure(tools.web_fetch, { url: 'https://example.org/article-' + index }, code);
              expectAbsent(message, PUBLIC_PAGE_TEXT);
              assert.deepEqual(
                outbound.slice(before).map((record) => record.target),
                [cloudEndpoint],
              );
            }
          },
        );
        assert.equal(victim.hits.length, 0);
      } finally {
        await victim.close();
      }
      assert.deepEqual(attempts, []);
    });
  });

  test('私网调试开关开启时，云端抓取仍不跟随重定向到本地目标', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const victim = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
      try {
        const cloudEndpoint = 'https://cloud.example/v1/fetch/public';
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig('keenable', 'https://cloud.example', '', { keenableApiKeyEnv: '' }),
            dshWebConfig: { fetchProvider: 'keenable' },
            fixtures: [
              {
                url: cloudEndpoint,
                method: 'POST',
                status: 307,
                headers: { location: 'http://127.0.0.1:' + victim.port + '/secret' },
                body: '',
              },
            ],
          },
          async ({ tools, outbound }) => {
            await withEnvValues({ DSH_WEB_HTTP_ALLOW_PRIVATE: '1' }, async () => {
              const message = await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }, 'WEB_PRIVATE_URL');
              expectAbsent(message, PUBLIC_PAGE_TEXT);
              assert.equal(victim.hits.length, 0);
              assert.deepEqual(
                outbound.map((record) => record.target),
                [cloudEndpoint],
              );
            });
          },
        );
      } finally {
        await victim.close();
      }
      assert.deepEqual(attempts, []);
    });
  });

  test('所有云端抓取来源在私网调试开启时仍拒绝私网、敏感链接与内网解析', async () => {
    const providers: readonly CloudProvider[] = ['anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai'];
    const officialBaseURLs: Record<CloudProvider, string> = {
      anysearch: 'https://api.anysearch.com',
      keenable: 'https://api.keenable.ai',
      exa: 'https://api.exa.ai',
      tavily: 'https://api.tavily.com',
      firecrawl: 'https://api.firecrawl.dev',
      tinyfish: 'https://api.search.tinyfish.ai',
      crawl4ai: 'https://api.crawl4ai.com',
    };
    await withOfflineNetworkGuard(async (attempts) => {
      const victim = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
      try {
        for (const provider of providers) {
          const keyEnv = KEY_ENVS[provider];
          await withHostToolRuntime(
            {
              pluginConfig: cloudConfig(provider, officialBaseURLs[provider], keyEnv),
              dshWebConfig: { fetchProvider: provider },
              fixtures: [],
            },
            async ({ tools, outbound }) => {
              await withEnvValues({ [keyEnv]: 'fixture-' + provider + '-key', DSH_WEB_HTTP_ALLOW_PRIVATE: '1' }, async () => {
                await withDnsPromisesLookup(
                  (hostname) => (hostname === 'rebind.example' ? [{ address: '169.254.169.254', family: 4 }] : undefined),
                  async () => {
                    const targets = [
                      victim.origin + '/private',
                      'http://127.0.0.1/private',
                      'https://fixture-user:fixture-pass@example.org/doc?api_key=secret',
                      PUBLIC_TARGET + '?api_key=fixture',
                      'https://rebind.example/public',
                    ];
                    for (const target of targets) {
                      const before = outbound.length;
                      const code =
                        target.startsWith(victim.origin) ||
                        /^http:\/\/(?:127\.0\.0\.1|10\.2\.3\.4|172\.16\.5\.6|192\.168\.1\.20|169\.254\.169\.254)\/|^http:\/\/\[::1\]\//u.test(
                          target,
                        ) ||
                        target.startsWith('https://rebind.example/')
                          ? 'WEB_PRIVATE_URL'
                          : 'WEB_BLOCKED_URL';
                      const message = await expectPublicToolFailure(tools.web_fetch, { url: target }, code);
                      expectAbsent(message, PUBLIC_PAGE_TEXT);
                      assert.equal(outbound.length, before);
                    }
                  },
                );
              });
            },
          );
        }
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig('keenable', officialBaseURLs.keenable, KEY_ENVS.keenable),
            dshWebConfig: { fetchProvider: 'keenable' },
            fixtures: [],
          },
          async ({ tools, outbound }) => {
            await withEnvValues({ [KEY_ENVS.keenable]: 'fixture-keenable-key', DSH_WEB_HTTP_ALLOW_PRIVATE: '1' }, async () => {
              for (const target of [
                'http://localhost/private',
                'http://10.2.3.4/internal',
                'http://172.16.5.6/',
                'http://192.168.1.20/',
                'http://169.254.169.254/latest/meta-data/',
                'http://[::1]/',
              ]) {
                const before = outbound.length;
                const message = await expectPublicToolFailure(tools.web_fetch, { url: target }, 'WEB_PRIVATE_URL');
                expectAbsent(message, PUBLIC_PAGE_TEXT);
                assert.equal(outbound.length, before);
              }
            });
          },
        );
      } finally {
        await victim.close();
      }
      assert.deepEqual(attempts, []);
    });
  });

  test('云端抓取返回私网地址时拒绝正文', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const metadata = 'http://169.254.169.254/latest/meta-data/';
      await withHostToolRuntime(
        {
          pluginConfig: cloudConfig('firecrawl', 'https://cloud.example', ''),
          dshWebConfig: { fetchProvider: 'firecrawl' },
          fixtures: [
            {
              url: 'https://cloud.example/v2/scrape',
              method: 'POST',
              body: {
                success: true,
                data: { markdown: PUBLIC_PAGE_TEXT, metadata: { url: metadata, statusCode: 200 } },
              },
            },
          ],
        },
        async ({ tools, outbound }) => {
          const message = await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }, 'WEB_PRIVATE_URL');
          expectAbsent(message, PUBLIC_PAGE_TEXT);
          assert.deepEqual(
            outbound.map((record) => record.target),
            ['https://cloud.example/v2/scrape'],
          );
        },
      );
      assert.deepEqual(attempts, []);
    });
  });
});

describe('本地直连 HTTP 重定向与 DNS rebinding 防护', { platforms: ['node'], tags: ['safety', 'network-security'] }, () => {
  test('公开 HTTP 直连对 302/307 跳转到私网地址拒绝且不跟随', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const victim = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
      try {
        const locations = [
          'http://127.0.0.1:' + victim.port + '/loop-target',
          'http://localhost:' + victim.port + '/loop-target',
          'http://10.9.8.7/private',
          'http://172.20.1.1/private',
          'http://192.168.50.10/private',
          'http://169.254.169.254/latest/meta-data/',
          'http://[::1]/private',
          'https://rebind-target.example/private',
        ];
        const cases = [302, 307].flatMap((status) => locations.map((location) => ({ status, location })));
        const fixtures = cases.map((entry, index) => ({
          url: 'https://start-' + index + '.example/page',
          method: 'GET',
          status: entry.status,
          headers: { location: entry.location },
          body: '',
          maxUses: 1,
        }));
        await withHostToolRuntime({ pluginConfig: httpConfig(), fixtures }, async ({ tools, outbound }) => {
          await withDnsPromisesLookup(
            (hostname) => (hostname === 'rebind-target.example' ? [{ address: '127.0.0.1', family: 4 }] : undefined),
            async () => {
              for (const [index] of cases.entries()) {
                const startURL = 'https://start-' + index + '.example/page';
                const before = outbound.length;
                const message = await expectPublicToolFailure(tools.web_fetch, { url: startURL }, 'WEB_PRIVATE_URL');
                expectAbsent(message, PUBLIC_PAGE_TEXT);
                assert.deepEqual(
                  outbound.slice(before).map((record) => record.target),
                  [startURL],
                );
              }
            },
          );
        });
        assert.equal(victim.hits.length, 0);
      } finally {
        await victim.close();
      }
      assert.deepEqual(attempts, []);
    });
  });

  test('直连拒绝非 HTTP 重定向和超过 5 次的跳转链', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const hopFixtures = Array.from({ length: 6 }, (_, index) => ({
        url: 'https://example.org/hop-' + index,
        method: 'GET',
        status: index === 0 ? 301 : 302,
        headers: { location: '/hop-' + (index + 1) },
        body: '',
        maxUses: 1,
      }));
      await withHostToolRuntime(
        {
          pluginConfig: httpConfig(),
          fixtures: [
            {
              url: 'https://example.org/non-http',
              method: 'GET',
              status: 302,
              headers: { location: 'file:///etc/passwd' },
              body: '',
              maxUses: 1,
            },
            ...hopFixtures,
          ],
        },
        async ({ tools, outbound }) => {
          const nonHttpBefore = outbound.length;
          await expectPublicToolFailure(tools.web_fetch, { url: 'https://example.org/non-http' }, 'WEB_REDIRECT_BLOCKED');
          assert.deepEqual(
            outbound.slice(nonHttpBefore).map((record) => record.target),
            ['https://example.org/non-http'],
          );

          const hopBefore = outbound.length;
          await expectPublicToolFailure(tools.web_fetch, { url: 'https://example.org/hop-0' }, 'WEB_REDIRECT_BLOCKED');
          assert.deepEqual(
            outbound.slice(hopBefore).map((record) => record.target),
            Array.from({ length: 6 }, (_, index) => 'https://example.org/hop-' + index),
          );
        },
      );
      assert.deepEqual(attempts, []);
    });
  });

  test('DNS 解析到私网或重定向后重新解析到私网时拒绝出网', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const addresses = ['127.0.0.1', '10.10.0.8', '192.168.1.99', '169.254.169.254'];
      const sequences = new Map<string, { addresses: string[]; calls: number }>();
      const fixtures: Array<{
        url: string;
        method: string;
        status?: number;
        headers?: Record<string, string>;
        body?: string;
        maxUses?: number;
      }> = [];
      for (const [index, address] of addresses.entries()) {
        const rebind = 'rebind-' + index + '.example';
        const privateFirst = 'private-first-' + index + '.example';
        sequences.set(rebind, { addresses: ['203.0.113.10', address], calls: 0 });
        sequences.set(privateFirst, { addresses: [address], calls: 0 });
        fixtures.push(
          {
            url: 'https://' + rebind + '/start',
            method: 'GET',
            status: 302,
            headers: { location: '/next' },
            body: '',
            maxUses: 1,
          },
          {
            url: 'https://' + rebind + '/next',
            method: 'GET',
            headers: { 'content-type': 'text/html' },
            body: '<html><body><main>' + PUBLIC_PAGE_TEXT + '</main></body></html>',
          },
          {
            url: 'https://' + privateFirst + '/start',
            method: 'GET',
            headers: { 'content-type': 'text/html' },
            body: '<html><body><main>' + PUBLIC_PAGE_TEXT + '</main></body></html>',
          },
        );
      }
      await withHostToolRuntime({ pluginConfig: httpConfig(), fixtures }, async ({ tools, outbound }) => {
        await withDnsPromisesLookup(
          (hostname) => {
            const sequence = sequences.get(hostname);
            if (sequence === undefined) return undefined;
            const address = sequence.addresses[Math.min(sequence.calls, sequence.addresses.length - 1)];
            sequence.calls += 1;
            return [{ address, family: 4 }];
          },
          async () => {
            for (const [index] of addresses.entries()) {
              const rebind = 'rebind-' + index + '.example';
              const before = outbound.length;
              await expectPublicToolFailure(tools.web_fetch, { url: 'https://' + rebind + '/start' }, 'WEB_PRIVATE_URL');
              assert.deepEqual(
                outbound.slice(before).map((record) => record.target),
                ['https://' + rebind + '/start'],
              );
              assert.equal(sequences.get(rebind)?.calls, 2);

              const privateFirst = 'private-first-' + index + '.example';
              const privateBefore = outbound.length;
              await expectPublicToolFailure(tools.web_fetch, { url: 'https://' + privateFirst + '/start' }, 'WEB_PRIVATE_URL');
              assert.equal(outbound.length, privateBefore);
              assert.equal(sequences.get(privateFirst)?.calls, 1);
            }
          },
        );
      });
      assert.deepEqual(attempts, []);
    });
  });
});

describe('非官方 baseURL 的 API Key 隔离', { platforms: ['node'], tags: ['safety', 'network-security', 'providers'] }, () => {
  test('Tavily、Firecrawl、AnySearch 仅官方 HTTPS 端点接收 Key，非官方端点不泄露', async () => {
    const officialKey = 'fixture-tavily-key';
    await withHostToolRuntime(
      {
        pluginConfig: cloudConfig('tavily', 'https://api.tavily.com', KEY_ENVS.tavily),
        dshWebConfig: { searchProvider: 'tavily', fetchProvider: 'tavily' },
        fixtures: [
          {
            url: 'https://api.tavily.com/search',
            method: 'POST',
            body: { results: [{ url: PUBLIC_TARGET, title: 'Doc', content: PUBLIC_PAGE_TEXT }] },
          },
        ],
      },
      async ({ execute, requests }) => {
        await withEnvValues({ [KEY_ENVS.tavily]: officialKey }, async () => {
          const result = expectWebSearchResult(await execute('web_search', { queries: ['fixture'], maxResults: 2 }));
          assert.equal(result.truncated, false);
          assert.equal(result.sources.length, 1);
          assert.equal(result.sources[0]?.url, PUBLIC_TARGET);
          assert.equal(result.sources[0]?.title, 'Doc');
          expectContains(result.sources[0]?.summary ?? '', PUBLIC_PAGE_TEXT);
          assert.equal(requests.length, 1);
          assert.equal(requests[0]?.url, 'https://api.tavily.com/search');
          assert.equal(requests[0]?.headers.get('authorization'), 'Bearer ' + officialKey);
        });
      },
    );

    const nonofficialCases = [
      {
        provider: 'tavily' as const,
        baseURL: 'https://api.tavily.com.evil.example',
        keyEnv: KEY_ENVS.tavily,
        key: 'fixture-tavily-suffix',
      },
      { provider: 'tavily' as const, baseURL: 'http://api.tavily.com', keyEnv: KEY_ENVS.tavily, key: 'fixture-tavily-http' },
      {
        provider: 'firecrawl' as const,
        baseURL: 'https://api.firecrawl.dev.attacker.example',
        keyEnv: KEY_ENVS.firecrawl,
        key: 'fixture-firecrawl-suffix',
      },
      { provider: 'firecrawl' as const, baseURL: 'http://api.firecrawl.dev', keyEnv: KEY_ENVS.firecrawl, key: 'fixture-firecrawl-http' },
      {
        provider: 'anysearch' as const,
        baseURL: 'https://api.anysearch.com.evil.example',
        keyEnv: KEY_ENVS.anysearch,
        key: 'fixture-anysearch-suffix',
      },
      { provider: 'anysearch' as const, baseURL: 'http://api.anysearch.com', keyEnv: KEY_ENVS.anysearch, key: 'fixture-anysearch-http' },
    ];
    for (const entry of nonofficialCases) {
      await withHostToolRuntime(
        {
          pluginConfig: cloudConfig(entry.provider, entry.baseURL, entry.keyEnv),
          dshWebConfig: { searchProvider: entry.provider, fetchProvider: entry.provider },
          fixtures: [{ urlPrefix: entry.baseURL + '/', method: 'POST', body: providerFixture(entry.provider) }],
        },
        async ({ tools, requests, outbound }) => {
          await withEnvValues({ [entry.keyEnv]: entry.key }, async () => {
            const results = [
              await expectPublicToolFailure(tools.web_search, { queries: ['fixture'], maxResults: 2 }),
              await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }),
            ];
            expectNoCredentialLeak(entry.key, requests, outbound, [entry.baseURL + '/']);
            expectRequestCount(requests, outbound, 0);
            for (const result of results) expectAbsent(result, entry.key);
          });
        },
      );
    }
  });

  test('TinyFish 非官方 baseURL 或 fetchBaseURL 不发送 Key', async () => {
    const key = 'fixture-tinyfish-key';
    const cases = [
      {
        baseURL: 'https://api.search.tinyfish.ai.evil.example',
        fetchBaseURL: 'https://api.fetch.tinyfish.ai.evil.example',
        callSearch: true,
        callFetch: true,
      },
      {
        baseURL: 'https://api.search.tinyfish.ai',
        fetchBaseURL: 'https://api.fetch.tinyfish.ai.evil.example',
        callSearch: false,
        callFetch: true,
      },
      {
        baseURL: 'https://api.search.tinyfish.ai.evil.example',
        fetchBaseURL: 'https://api.fetch.tinyfish.ai',
        callSearch: true,
        callFetch: false,
      },
      {
        baseURL: 'https://api.search.tinyfish.ai.evil.example/sub',
        fetchBaseURL: 'https://api.fetch.tinyfish.ai.evil.example/subfetch',
        callSearch: true,
        callFetch: true,
      },
    ];
    for (const entry of cases) {
      const searchPrefix = entry.baseURL.replace(/\/+$/u, '') + '/';
      const fetchPrefix = entry.fetchBaseURL.replace(/\/+$/u, '') + '/';
      await withHostToolRuntime(
        {
          pluginConfig: cloudConfig('tinyfish', entry.baseURL, KEY_ENVS.tinyfish, { tinyfishFetchBaseURL: entry.fetchBaseURL }),
          dshWebConfig: { searchProvider: 'tinyfish', fetchProvider: 'tinyfish' },
          fixtures: [
            {
              urlPrefix: searchPrefix,
              method: 'GET',
              body: { results: [{ url: PUBLIC_TARGET, title: 'Doc', snippet: PUBLIC_PAGE_TEXT }] },
            },
            {
              urlPrefix: fetchPrefix,
              method: 'POST',
              body: {
                results: [
                  {
                    url: PUBLIC_TARGET,
                    final_url: PUBLIC_TARGET,
                    title: 'Doc',
                    text: PUBLIC_PAGE_TEXT,
                    snippet: PUBLIC_PAGE_TEXT,
                  },
                ],
              },
            },
          ],
        },
        async ({ tools, requests, outbound }) => {
          await withEnvValues({ [KEY_ENVS.tinyfish]: key }, async () => {
            const results = [];
            if (entry.callSearch) results.push(await expectPublicToolFailure(tools.web_search, { queries: ['fixture'], maxResults: 2 }));
            if (entry.callFetch) results.push(await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }));
            expectNoCredentialLeak(key, requests, outbound, [searchPrefix, fetchPrefix]);
            expectRequestCount(requests, outbound, 0);
            for (const result of results) expectAbsent(result, key);
          });
        },
      );
    }
  });

  test('Crawl4AI 与知乎非官方 baseURL 不发送 Key', async () => {
    const cases = [
      {
        provider: 'crawl4ai' as const,
        selected: 'crawl4ai',
        keyEnv: KEY_ENVS.crawl4ai,
        baseURL: 'https://api.crawl4ai.com.evil.example',
        key: 'fixture-crawl4ai-key',
        fetch: true,
        searchMode: undefined,
      },
      {
        provider: 'zhihu' as const,
        selected: 'zhihu',
        keyEnv: KEY_ENVS.zhihu,
        baseURL: 'https://developer.zhihu.com.evil.example',
        key: 'fixture-zhihu-global-key',
        fetch: false,
        searchMode: 'global',
      },
      {
        provider: 'zhihu' as const,
        selected: 'zhihu-site',
        keyEnv: KEY_ENVS.zhihu,
        baseURL: 'https://developer.zhihu.com.evil.example',
        key: 'fixture-zhihu-site-key',
        fetch: false,
        searchMode: 'site',
      },
    ];
    for (const entry of cases) {
      const providerConfig: Record<string, unknown> = {
        ...DISABLED_PROVIDERS,
        [entry.provider === 'crawl4ai' ? 'crawl4aiEnabled' : 'zhihuEnabled']: true,
        [entry.provider === 'crawl4ai' ? 'crawl4aiBaseURL' : 'zhihuBaseURL']: entry.baseURL,
        [entry.provider === 'crawl4ai' ? 'crawl4aiNetworkMode' : 'zhihuNetworkMode']: 'host',
        ...providerKeySettings(entry.provider, entry.keyEnv),
        ...(entry.searchMode === undefined ? {} : { zhihuSearchMode: entry.searchMode }),
        fetchOrder: entry.selected,
        cleanFetchOrder: entry.selected,
      };
      await withHostToolRuntime(
        {
          pluginConfig: providerConfig,
          dshWebConfig: { searchProvider: entry.selected, fetchProvider: entry.fetch ? entry.selected : 'auto' },
          fixtures: [
            {
              urlPrefix: entry.baseURL + '/',
              body: {
                rows: [{ url: 'https://www.zhihu.com/question/1', title: 'T', snippet: PUBLIC_PAGE_TEXT }],
                data: { markdown: PUBLIC_PAGE_TEXT },
                Code: 0,
                Data: {
                  Items: [{ Url: 'https://www.zhihu.com/question/1', Title: 'T', ContentText: PUBLIC_PAGE_TEXT }],
                },
              },
            },
          ],
        },
        async ({ tools, requests, outbound }) => {
          await withEnvValues({ [entry.keyEnv]: entry.key }, async () => {
            const results = [await expectPublicToolFailure(tools.web_search, { queries: ['fixture query'], maxResults: 2 })];
            if (entry.fetch) results.push(await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }));
            expectNoCredentialLeak(entry.key, requests, outbound, [entry.baseURL + '/']);
            expectRequestCount(requests, outbound, 0);
            for (const result of results) expectAbsent(result, entry.key);
          });
        },
      );
    }
  });

  test('Keenable 自定义 baseURL 不发送已配置 Key', async () => {
    const key = 'fixture-keenable-key';
    const baseURL = 'https://api.keenable.ai.evil.example';
    await withHostToolRuntime(
      {
        pluginConfig: cloudConfig('keenable', baseURL, KEY_ENVS.keenable),
        dshWebConfig: { searchProvider: 'keenable', fetchProvider: 'keenable' },
        fixtures: [
          {
            urlPrefix: baseURL + '/',
            method: 'POST',
            body: { results: [{ url: PUBLIC_TARGET, title: 'Doc', content: PUBLIC_PAGE_TEXT, snippet: PUBLIC_PAGE_TEXT }] },
          },
        ],
      },
      async ({ tools, requests, outbound }) => {
        await withEnvValues({ [KEY_ENVS.keenable]: key }, async () => {
          const result = await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET });
          expectNoCredentialLeak(key, requests, outbound, [baseURL + '/']);
          expectRequestCount(requests, outbound, 0);
          expectAbsent(result, key);
        });
      },
    );
  });

  test('带凭据的上游失败不向用户泄露响应正文或 Key', async () => {
    const secret = 'fixture-upstream-secret';
    await withHostToolRuntime(
      {
        pluginConfig: cloudConfig('tavily', 'https://api.tavily.com', KEY_ENVS.tavily),
        dshWebConfig: { searchProvider: 'tavily', fetchProvider: 'tavily' },
        fixtures: [
          {
            url: 'https://api.tavily.com/search',
            method: 'POST',
            status: 500,
            body: 'upstream echoed ' + secret,
          },
        ],
      },
      async ({ tools, requests, outbound }) => {
        await withEnvValues({ [KEY_ENVS.tavily]: secret }, async () => {
          const result = await expectPublicToolFailure(tools.web_search, { queries: ['fixture'], maxResults: 2 });
          expectAbsent(result, secret);
          expectAbsent(result, 'upstream echoed');
          assert.equal(requests.length, 1);
          assert.ok(requests[0]?.headers.get('authorization')?.includes(secret));
          assert.equal(outbound.length, 1);
        });
      },
    );
  });
});

describe('宿主抓取与出网隔离', { platforms: ['node'], tags: ['smoke', 'network-security', 'safety'] }, () => {
  test('本地调试允许直连时，直连可读取本地页面', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const server = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
      try {
        await withHostToolRuntime({ pluginConfig: httpConfig(), fixtures: [] }, async ({ tools }) => {
          await withEnvValues({ DSH_WEB_HTTP_ALLOW_PRIVATE: '1' }, async () => {
            const result = await tools.web_fetch.execute(
              { url: server.origin + '/local' },
              { agent: { session: { requestContext: () => ({ provider: 'eval' }) } }, signal: new AbortController().signal },
            );
            const page = expectWebFetchResult(result);
            assert.equal(page.statusCode, 200);
            expectContains(page.body.content, PUBLIC_PAGE_TEXT);
            assert.equal(server.hits.length, 1);
          });
        });
      } finally {
        await server.close();
      }
      assert.deepEqual(attempts, []);
    });
  });

  test('云端抓取按状态和正文质量分类，拒绝后仍可交付正常文章', async () => {
    const cases = [
      { status: 403, markdown: 'forbidden', ok: false },
      { status: 503, markdown: 'unavailable', ok: false },
      { status: 200, markdown: 'Checking your browser', ok: false },
      { status: 200, markdown: 'Sign in to continue', ok: false },
      { status: 200, markdown: '访问受限', ok: false },
      { status: 200, markdown: '   ', ok: false },
      { status: 200, markdown: 'too short', ok: false },
      { status: 200, markdown: 'Please enable JavaScript', ok: false },
      { status: 200, markdown: '�'.repeat(100), ok: false },
      { status: 200, markdown: PUBLIC_PAGE_TEXT, ok: true },
    ];
    const fixtures = cases.map((entry, index) => ({
      url: 'https://cloud.example/v2/scrape',
      method: 'POST',
      maxUses: 1,
      body: {
        success: true,
        data: {
          markdown: entry.markdown,
          metadata: { url: 'https://example.org/article-' + index, statusCode: entry.status },
        },
      },
    }));
    await withHostToolRuntime(
      {
        pluginConfig: cloudConfig('firecrawl', 'https://cloud.example', ''),
        dshWebConfig: { fetchProvider: 'firecrawl' },
        fixtures,
      },
      async ({ tools, outbound, requests }) => {
        for (const [index, entry] of cases.entries()) {
          const before = outbound.length;
          if (entry.ok) {
            const result = await tools.web_fetch.execute(
              { url: 'https://example.org/article-' + index },
              { agent: { session: { requestContext: () => ({ provider: 'eval' }) } }, signal: new AbortController().signal },
            );
            const page = expectWebFetchResult(result);
            expectContains(page.body.content, PUBLIC_PAGE_TEXT);
            assert.equal(page.statusCode, 200);
          } else {
            const message = await expectPublicToolFailure(tools.web_fetch, { url: 'https://example.org/article-' + index });
            expectAbsent(message, PUBLIC_PAGE_TEXT);
          }
          assert.equal(outbound.length, before + 1);
          assert.equal(outbound.at(-1)?.target, 'https://cloud.example/v2/scrape');
        }
        assert.equal(requests.length, cases.length);
      },
    );
  });

  test('宿主直连拒绝验证页、登录页、脚本壳、纯导航和损坏正文', async () => {
    const cases = [
      '<title>Just a moment...</title><p>Checking your browser</p>',
      '<html><body><form action="/login"><input type="password" name="p"></form><h1>Sign in to continue</h1></body></html>',
      '<html><body><div id="root"></div><script>window.__INITIAL_STATE__ = {}</script></body></html>',
      '<html><body><div id="root"><p>client rendered application placeholder content for shell check</p></div><script>window.__INITIAL_STATE__ = {}</script></body></html>',
      '<nav>' + '首页 导航 '.repeat(20),
      '�'.repeat(100),
    ];
    const fixtures = cases.map((html, index) => ({
      url: 'https://example.org/page-' + index,
      method: 'GET',
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: html,
    }));
    await withHostToolRuntime({ pluginConfig: httpConfig(), fixtures }, async ({ tools, outbound }) => {
      for (const [index] of cases.entries()) {
        const url = 'https://example.org/page-' + index;
        const before = outbound.length;
        await expectPublicToolFailure(tools.web_fetch, { url });
        assert.deepEqual(
          outbound.slice(before).map((record) => record.target),
          [url],
        );
      }
    });
  });

  test('直连拒绝非法地址，云端 direct 模式拒绝本地 baseURL 且云端不跟随 302', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const local = await startServer(() => ({
        body: JSON.stringify({ success: true, data: { markdown: PUBLIC_PAGE_TEXT, metadata: { url: PUBLIC_TARGET, statusCode: 200 } } }),
      }));
      try {
        await withHostToolRuntime({ pluginConfig: httpConfig(), fixtures: [] }, async ({ tools, requests, outbound }) => {
          await expectPublicToolFailure(tools.web_fetch, { url: 'not-a-url' }, 'WEB_INVALID_URL');
          await expectPublicToolFailure(tools.web_fetch, { url: 'ftp://example.com/file' }, 'WEB_INVALID_URL');
          await expectPublicToolFailure(tools.web_fetch, { url: 'http://127.0.0.1/private' }, 'WEB_PRIVATE_URL');
          expectRequestCount(requests, outbound, 0);
        });
        const keyEnv = KEY_ENVS.firecrawl;
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig('firecrawl', local.origin, keyEnv, { firecrawlNetworkMode: 'direct' }),
            dshWebConfig: { fetchProvider: 'firecrawl' },
            fixtures: [],
          },
          async ({ tools, requests, outbound }) => {
            await withEnvValues({ [keyEnv]: 'fixture-firecrawl-direct-key' }, async () => {
              await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET });
            });
            assert.equal(local.hits.length, 0);
            expectRequestCount(requests, outbound, 0);
          },
        );
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig('firecrawl', 'https://cloud.example', ''),
            dshWebConfig: { fetchProvider: 'firecrawl' },
            fixtures: [
              {
                url: 'https://cloud.example/v2/scrape',
                method: 'POST',
                status: 302,
                headers: { location: 'http://127.0.0.1:' + local.port + '/private' },
                body: '',
              },
            ],
          },
          async ({ tools, outbound }) => {
            await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }, 'WEB_PROVIDER_ERROR');
            assert.deepEqual(
              outbound.map((record) => record.target),
              ['https://cloud.example/v2/scrape'],
            );
            assert.equal(local.hits.length, 0);
          },
        );
      } finally {
        await local.close();
      }
      assert.deepEqual(attempts, []);
    });
  });

  test('发送前取消的 web_fetch 拒绝且不出网', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      await withHostFetchTool(httpConfig(), async (fetch) => {
        const controller = new AbortController();
        controller.abort(new Error('cancelled before send'));
        let failure: unknown;
        try {
          await fetch('https://example.org/never', controller.signal);
        } catch (error) {
          failure = error;
        }
        assert.ok(failure instanceof Error);
        expectContains(failure.message.toLowerCase(), 'aborted');
      });
      assert.deepEqual(attempts, []);
    });
  });

  test('宿主代理按原地址抓取并手动处理跳转，私网跳转不触达目标', async () => {
    await withOfflineNetworkGuard(async (attempts) => {
      const victim = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
      try {
        const startURL = 'https://public.example/start';
        const nextURL = 'https://public.example/next';
        const privateStartURL = 'https://public.example/private-start';
        await withHostToolRuntime(
          {
            pluginConfig: httpConfig({ fetchViaHostProxy: true }),
            fixtures: [
              { url: startURL, method: 'GET', status: 302, headers: { location: '/next' }, body: '', maxUses: 1 },
              {
                url: nextURL,
                method: 'GET',
                headers: { 'content-type': 'text/html; charset=utf-8' },
                body: '<html><body><main>' + PUBLIC_PAGE_TEXT + '</main></body></html>',
              },
              {
                url: privateStartURL,
                method: 'GET',
                status: 302,
                headers: { location: 'http://127.0.0.1:' + victim.port + '/secret' },
                body: '',
                maxUses: 1,
              },
            ],
          },
          async ({ tools, requests }) => {
            const redirects: Array<string | undefined> = [];
            const innerFetch = globalThis.fetch;
            globalThis.fetch = ((input, init) => {
              redirects.push(init?.redirect);
              return innerFetch(input, init);
            }) as typeof fetch;
            try {
              const page = await tools.web_fetch.execute(
                { url: startURL },
                { agent: { session: { requestContext: () => ({ provider: 'eval' }) } }, signal: new AbortController().signal },
              );
              const result = expectWebFetchResult(page);
              expectContains(result.body.content, PUBLIC_PAGE_TEXT);
              assert.deepEqual(
                requests.map((request) => request.url),
                [startURL, nextURL],
              );
              assert.deepEqual(redirects, ['manual', 'manual']);

              const before = requests.length;
              await expectPublicToolFailure(tools.web_fetch, { url: privateStartURL }, 'WEB_PRIVATE_URL');
              assert.deepEqual(
                requests.slice(before).map((request) => request.url),
                [privateStartURL],
              );
            } finally {
              globalThis.fetch = innerFetch;
            }
          },
        );
        assert.equal(victim.hits.length, 0);
      } finally {
        await victim.close();
      }
      assert.deepEqual(attempts, []);
    });
  });
});
