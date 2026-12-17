import assert from 'node:assert/strict';
import http, { createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, RequestListener, RequestOptions } from 'node:http';
import type { Socket } from 'node:net';
import { Readable } from 'node:stream';

import type { Context } from '@deepseek-ai/cordis';
import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

import type { KeyResolver } from '../../../src/credentials.ts';
import { webError } from '../../../src/errors.ts';
import { registerProviderManagementRoutes, registerSearchHealthRoute } from '../../../src/health.ts';
import type { HealthSettings } from '../../../src/probe.ts';
import { HttpFetchProvider } from '../../../src/providers/http.ts';
import type { AutoFetchProvider, AutoSearchProvider } from '../../../src/providers/router.ts';

type HttpProviderOptions = ConstructorParameters<typeof HttpFetchProvider>[0];
type HttpRouterSettings = ReturnType<HttpProviderOptions['settings']>;
type HttpLookup = NonNullable<HttpProviderOptions['lookup']>;
type PinnedFetchOptions = NonNullable<Parameters<NonNullable<HttpProviderOptions['fetch']>>[1]>;
type RouteRegistration = Parameters<Context['webServer']['register']>[0];
type SearchRegistry = ConstructorParameters<typeof AutoSearchProvider>[0]['providers'];
type FetchRegistry = ConstructorParameters<typeof AutoFetchProvider>[0]['providers'];
type RouterSettings = ReturnType<ConstructorParameters<typeof AutoFetchProvider>[0]['settings']>;

export type HttpFetchMock = (url: string, options: PinnedFetchOptions) => Promise<Response | undefined>;
export type CaughtError = Error & {
  code?: string;
  status?: number;
  retryAfterMs?: number;
  cause?: CaughtError;
};

export interface LoopbackServer {
  origin: string;
  close(): Promise<void>;
}

export interface ManagementRouteState {
  decision: unknown;
  calls: number;
}

export interface ManagementRoutesResult {
  routes: RouteRegistration[];
  state: ManagementRouteState;
  injected: Array<() => void>;
  disposeCounts: number[];
}

export type FakeProvider = SearchRegistry[string] &
  FetchRegistry[string] & {
    id: string;
    available: () => boolean;
    ready: () => Promise<boolean>;
    search: (request: WebSearchRequest, signal?: AbortSignal) => Promise<WebSearchResult>;
    fetch: (request: WebFetchRequest, signal?: AbortSignal) => Promise<WebFetchResult>;
  };

export interface FakeProviderOptions {
  calls?: { push(value: string): unknown };
  content?: string;
  failWith?: unknown;
  failOnce?: boolean;
  result?: WebSearchResult;
  waitMs?: number;
  isUp?: boolean;
  readyState?: boolean | (() => boolean | Promise<boolean>);
  searchImpl?: (request: WebSearchRequest, provider: FakeProvider) => WebSearchResult | Promise<WebSearchResult>;
  fetchImpl?: (
    request: WebFetchRequest,
    signal: AbortSignal | undefined,
    provider: FakeProvider,
  ) => WebFetchResult | Promise<WebFetchResult>;
}

export interface ManagementHarnessOptions {
  settings?: Record<string, unknown>;
  resolveKey?: KeyResolver;
  providers?: Parameters<typeof registerProviderManagementRoutes>[1]['providers'];
  now?: () => number;
}

export interface CapturedRequest {
  options: RequestOptions;
  calls: number;
  ended: boolean;
  request: typeof http.request;
}

export function caughtError(error: unknown): CaughtError {
  return error as CaughtError;
}

export const REAL_FETCH = globalThis.fetch;

export const loopbackFetch = (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit): Promise<Response> => {
  const url = new URL(typeof input === 'string' ? input : (input as Request).url);
  if (url.hostname !== '127.0.0.1') throw new Error(`offline gate: only loopback exchanges are allowed, got ${url.hostname}`);
  return REAL_FETCH(input, init);
};

export async function startLoopback(handler: RequestListener): Promise<LoopbackServer> {
  const sockets = new Set<Socket>();
  const server = createServer(handler);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      accept();
    });
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object', '回环服务没有地址');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((done) => server.close(done));
    },
  };
}

export function managementRoutes(options: ManagementHarnessOptions = {}): ManagementRoutesResult {
  const routes: RouteRegistration[] = [];
  const disposeCounts: number[] = [];
  const injected: Array<() => void> = [];
  const state: ManagementRouteState = { decision: { peer: {} }, calls: 0 };
  interface WebContextMock {
    webServer: {
      register(route: RouteRegistration): () => void;
    };
    get(name: string): unknown;
    plugin(spec: { apply(context: WebContextMock): (() => void) | void }): unknown;
  }
  const webContext: WebContextMock = {
    webServer: {
      register(route) {
        routes.push(route);
        disposeCounts.push(0);
        const slot = disposeCounts.length - 1;
        return () => {
          disposeCounts[slot] += 1;
        };
      },
    },
    get(name) {
      if (name !== 'connection') return undefined;
      return {
        admit(_request: unknown) {
          state.calls += 1;
          if (state.decision instanceof Error) throw state.decision;
          return state.decision;
        },
      };
    },
    plugin(spec) {
      spec.apply(webContext);
    },
  };
  const ctx = {
    inject(names: string[], callback: (context: WebContextMock) => () => void) {
      assert.deepEqual(names, ['webServer']);
      injected.push(callback(webContext));
    },
  };
  const missingKey = async (_reference: string | undefined): Promise<string | undefined> => undefined;
  const resolveKey = options.resolveKey ?? Object.assign(missingKey, { all: async () => [] });
  registerProviderManagementRoutes(ctx as unknown as Context, {
    settings: () =>
      ({
        requestTimeoutMs: 5_000,
        ...options.settings,
      }) as HealthSettings,
    resolveKey,
    providers: options.providers,
    now: options.now,
  });
  registerSearchHealthRoute(ctx as unknown as Context, {
    providers: {
      keenable: {
        available: () => true,
        ready: async () => true,
        search: async () => ({ sources: [{ url: 'https://example.com/' }], truncated: false }),
      },
    },
    settings: () => ({ requestTimeoutMs: 5_000 }),
    now: options.now,
  });
  assert.ok(routes.length > 0, '至少注册一条管理路由');
  return { routes, state, injected, disposeCounts };
}

export function steppedClock(stepMs = 1_000) {
  let now = 1_700_000_000_000;
  return () => {
    now += stepMs;
    return now;
  };
}

export async function startManagementServer({ routes }: { routes: RouteRegistration[] }): Promise<LoopbackServer> {
  return startLoopback((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const route = routes.find((candidate) => candidate.path === path);
    if (route === undefined) {
      response.writeHead(404);
      response.end();
      return;
    }
    Promise.resolve(route.handler(request, response)).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
}

export async function withFetch<T>(fetchImpl: typeof globalThis.fetch, run: () => Promise<T>): Promise<T> {
  const previous = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    return await run();
  } finally {
    globalThis.fetch = previous;
  }
}

export async function withLoopback<T>(handler: RequestListener, run: (server: LoopbackServer) => Promise<T>): Promise<T> {
  return withFetch(loopbackFetch, async () => {
    const server = await startLoopback(handler);
    try {
      return await run(server);
    } finally {
      await server.close();
    }
  });
}

export async function withManagementServer<T>(routes: RouteRegistration[], run: (server: LoopbackServer) => Promise<T>): Promise<T> {
  return withFetch(loopbackFetch, async () => {
    const server = await startManagementServer({ routes });
    try {
      return await run(server);
    } finally {
      await server.close();
    }
  });
}

export async function withEnv<T>(name: string, value: string | undefined, run: () => Promise<T>): Promise<T> {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

export function fakeProvider(
  name: string,
  {
    calls,
    content,
    failWith,
    failOnce = false,
    result,
    waitMs,
    isUp = true,
    readyState = true,
    searchImpl,
    fetchImpl,
  }: FakeProviderOptions = {},
): FakeProvider {
  let failedOnce = false;
  const provider: FakeProvider = {
    id: name,
    available: () => isUp,
    ready: async () => (typeof readyState === 'function' ? readyState() : readyState),
    async search(request) {
      calls?.push(name);
      if (searchImpl !== undefined) return searchImpl(request, provider);
      if (waitMs !== undefined) await new Promise<void>((accept) => setTimeout(accept, waitMs));
      if (failOnce && !failedOnce) {
        failedOnce = true;
        throw webError(`${name} transient failure`, 'WEB_PROVIDER_ERROR');
      }
      if (failWith !== undefined) throw failWith;
      return result ?? { sources: [{ url: `https://${name}.example/result` }], truncated: false };
    },
    async fetch(request, signal) {
      calls?.push(name);
      if (fetchImpl !== undefined) return fetchImpl(request, signal, provider);
      if (failOnce && !failedOnce) {
        failedOnce = true;
        throw webError(`${name} transient failure`, 'WEB_PROVIDER_ERROR');
      }
      if (failWith !== undefined) throw failWith;
      const result: WebFetchResult = {
        url: `https://${name}.example/`,
        statusCode: 200,
        body: { kind: 'text', content: content ?? name },
        truncated: false,
      };
      return result;
    },
  };
  return provider;
}

export function htmlResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

export function redirectResponse(location: string, counter: { cancelled: number }, status = 302): Response {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1]));
    },
    cancel() {
      counter.cancelled += 1;
    },
  });
  return new Response(body, { status, headers: { location } });
}

export function byteStream(total: number): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(1_000_000);
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= total) {
        controller.close();
        return;
      }
      const size = Math.min(chunk.length, total - sent);
      controller.enqueue(size === chunk.length ? chunk : chunk.slice(0, size));
      sent += size;
    },
  });
}

export const PUBLIC_LOOKUP = async (): Promise<Array<{ address: string; family: number }>> => [{ address: '93.184.216.34', family: 4 }];

export function httpSettings(overrides: Record<string, unknown> = {}): HttpRouterSettings {
  return {
    requestTimeoutMs: 5_000,
    maxFetchChars: 10_000,
    minDirectHtmlChars: 2_048,
    http: { enabled: true },
    ...overrides,
  };
}

export function providerWith(
  fetchImpl: HttpFetchMock,
  lookup: HttpLookup = PUBLIC_LOOKUP,
  overrides: Record<string, unknown> = {},
): HttpFetchProvider {
  return new HttpFetchProvider({
    settings: () => httpSettings(overrides),
    lookup,
    fetch: fetchImpl as unknown as NonNullable<HttpProviderOptions['fetch']>,
  });
}

export function textResponse(body: string, status = 200, headers: Record<string, string> = { 'content-type': 'text/plain' }): Response {
  return new Response(body, { status, headers });
}

export function incoming({
  statusCode = 200,
  headers = {},
  body = '',
}: { statusCode?: number; headers?: IncomingHttpHeaders; body?: string } = {}): IncomingMessage {
  const message = Readable.from([Buffer.from(body)]) as unknown as IncomingMessage;
  message.statusCode = statusCode;
  message.headers = headers;
  return message;
}

export function fakeRequest(response: IncomingMessage = incoming()): CapturedRequest {
  const captured: CapturedRequest = {
    options: undefined as unknown as RequestOptions,
    calls: 0,
    ended: false,
    request: undefined as unknown as typeof http.request,
  };
  const request = ((options: RequestOptions, onResponse: (response: IncomingMessage) => void) => {
    captured.options = options;
    captured.calls += 1;
    const handlers: Record<string, ((...args: unknown[]) => void) | undefined> = {};
    const handle = {
      on(event: string, handler: (...args: unknown[]) => void) {
        handlers[event] = handler;
        return this;
      },
      destroy(reason?: unknown) {
        handlers.error?.(reason);
      },
      end() {
        captured.ended = true;
      },
    };
    setImmediate(() => onResponse(response));
    return handle;
  }) as unknown as typeof http.request;
  captured.request = request;
  return captured;
}

export function routerSettings(overrides: Record<string, unknown> = {}): RouterSettings {
  return {
    fetchOrder: ['http', 'tavily'],
    http: { enabled: true },
    tavily: { enabled: true },
    requestTimeoutMs: 5_000,
    ...overrides,
  } as unknown as RouterSettings;
}

export function trackedStream(counter: { cancelled: number }, chunk?: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      if (chunk !== undefined) controller.enqueue(chunk);
    },
    cancel() {
      counter.cancelled += 1;
    },
  });
}

export function erroringStream(error: unknown): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.error(error);
    },
  });
}

export function abortLike(message = 'stop'): Error {
  return Object.assign(new Error(message), { name: 'AbortError' });
}

export function trustContextFor(connection: { admit?: (request: unknown) => unknown } | undefined): Context {
  const webContext: {
    get(name: string): unknown;
    plugin(spec: { apply(context: unknown): unknown }): unknown;
  } = {
    get(name: string) {
      return name === 'connection' ? connection : undefined;
    },
    plugin(spec) {
      return spec.apply(webContext);
    },
  };
  return webContext as unknown as Context;
}
