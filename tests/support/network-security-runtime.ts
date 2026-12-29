import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { applyWebFetchTool, applyWebSearchTool } from '@deepseek-ai/dsh-tool-web';
import { apply, Config, inject, name } from '../../src/index.ts';
import { startNetworkFixtureServer, type NetworkFixtureServer, type OutboundRecord } from '../agent-eval/network.ts';
import type { FixtureRule } from '../agent-eval/types.ts';

export interface CapturedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

export interface LocalServer {
  readonly origin: string;
  readonly port: number;
  readonly hits: CapturedRequest[];
  close(): Promise<void>;
}

export interface CapturedFetchRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
  readonly method: string;
}

export interface HostToolDefinition {
  readonly name: string;
  execute(input: Record<string, unknown>, context: { readonly agent: unknown; readonly signal: AbortSignal }): Promise<unknown>;
}

export interface WebSearchSourceResult {
  readonly url: string;
  readonly title?: string;
  readonly snippet?: string;
  readonly summary?: string;
  readonly publishedAt?: string;
}

export interface WebSearchToolResult {
  readonly content?: string;
  readonly sources: readonly WebSearchSourceResult[];
  readonly truncated: boolean;
}

export interface WebFetchToolResult {
  readonly url: string;
  readonly statusCode: number;
  readonly body: { readonly kind: 'html' | 'text'; readonly content: string };
  readonly truncated: boolean;
}

interface HostToolRegistry {
  getAll(): readonly HostToolDefinition[];
}

export interface PublicToolRuntime {
  readonly requests: CapturedFetchRequest[];
  readonly outbound: readonly OutboundRecord[];
  readonly tools: {
    readonly web_search: HostToolDefinition;
    readonly web_fetch: HostToolDefinition;
  };
  execute(name: 'web_search' | 'web_fetch', input: Record<string, unknown>): Promise<unknown>;
}

type Responder = (request: CapturedRequest, index: number) => { status?: number; headers?: Record<string, string>; body?: string };

export async function startServer(responder: Responder): Promise<LocalServer> {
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

export async function withOfflineNetworkGuard<T>(run: (nonLoopbackAttempts: string[]) => Promise<T>): Promise<T> {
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

export async function withEnvValues<T>(values: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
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

export async function withDnsPromisesLookup<T>(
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

export async function withHostFetchTool(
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

export async function withHostToolRuntime(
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
