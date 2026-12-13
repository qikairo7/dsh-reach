import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';

import { HttpFetchProvider } from '../../../src/providers/http.ts';
import { registerProviderManagementRoutes, registerSearchHealthRoute } from '../../../src/health.ts';
import { webError } from '../../../src/errors.ts';

export const STUBBED_FETCH = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

export const REAL_FETCH = globalThis.fetch;

export const loopbackFetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.hostname !== '127.0.0.1') throw new Error(`offline gate: only loopback exchanges are allowed, got ${url.hostname}`);
  return REAL_FETCH(input, init);
};

export async function startLoopback(handler) {
  const sockets = new Set();
  const server = createServer(handler);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((accept, reject) => {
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

export function managementRoutes(options = {}) {
  const routes = [];
  const disposeCounts = [];
  const injected = [];
  const state = { decision: { peer: {} }, calls: 0 };
  const webContext = {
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
        admit(_request) {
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
    inject(names, callback) {
      assert.deepEqual(names, ['webServer']);
      injected.push(callback(webContext));
    },
  };
  registerProviderManagementRoutes(ctx, {
    settings: () => ({
      requestTimeoutMs: 5_000,
      ...options.settings,
    }),
    resolveKey: options.resolveKey ?? (async () => undefined),
    providers: options.providers,
    now: options.now,
  });
  registerSearchHealthRoute(ctx, {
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

export async function startManagementServer({ routes }) {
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

export async function withFetch(fetchImpl, run) {
  const previous = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    return await run();
  } finally {
    globalThis.fetch = previous;
  }
}

export async function withLoopback(handler, run) {
  return withFetch(loopbackFetch, async () => {
    const server = await startLoopback(handler);
    try {
      return await run(server);
    } finally {
      await server.close();
    }
  });
}

export async function withManagementServer(routes, run) {
  return withFetch(loopbackFetch, async () => {
    const server = await startManagementServer({ routes });
    try {
      return await run(server);
    } finally {
      await server.close();
    }
  });
}

export async function withEnv(name, value, run) {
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
  name,
  { calls, content, failWith, failOnce = false, result, waitMs, isUp = true, readyState = true, searchImpl, fetchImpl } = {},
) {
  let failedOnce = false;
  const provider = {
    id: name,
    available: () => isUp,
    ready: async () => (typeof readyState === 'function' ? readyState() : readyState),
    async search(request) {
      calls?.push(name);
      if (searchImpl !== undefined) return searchImpl(request, provider);
      if (waitMs !== undefined) await new Promise((accept) => setTimeout(accept, waitMs));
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
      return { url: `https://${name}.example/`, statusCode: 200, body: { kind: 'text', content: content ?? name }, truncated: false };
    },
  };
  return provider;
}

export function htmlResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

export function redirectResponse(location, counter, status = 302) {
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

export function byteStream(total) {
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

export const PUBLIC_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];

export function httpSettings(overrides = {}) {
  return {
    requestTimeoutMs: 5_000,
    maxFetchChars: 10_000,
    minDirectHtmlChars: 2_048,
    http: { enabled: true },
    ...overrides,
  };
}

export function providerWith(fetchImpl, lookup = PUBLIC_LOOKUP, overrides = {}) {
  return new HttpFetchProvider({ settings: () => httpSettings(overrides), lookup, fetch: fetchImpl });
}

export function textResponse(body, status = 200, headers = { 'content-type': 'text/plain' }) {
  return new Response(body, { status, headers });
}

export function incoming({ statusCode = 200, headers = {}, body = '' } = {}) {
  const message = Readable.from([Buffer.from(body)]);
  message.statusCode = statusCode;
  message.headers = headers;
  return message;
}

export function fakeRequest(response = incoming()) {
  const captured = { options: undefined, calls: 0, ended: false };
  const request = (options, onResponse) => {
    captured.options = options;
    captured.calls += 1;
    const handlers = {};
    const handle = {
      on(event, handler) {
        handlers[event] = handler;
        return this;
      },
      destroy(reason) {
        handlers.error?.(reason);
      },
      end() {
        captured.ended = true;
      },
    };
    setImmediate(() => onResponse(response));
    return handle;
  };
  captured.request = request;
  return captured;
}

export function routerSettings(overrides = {}) {
  return {
    fetchOrder: ['http', 'tavily'],
    http: { enabled: true },
    tavily: { enabled: true },
    requestTimeoutMs: 5_000,
    ...overrides,
  };
}

export function trackedStream(counter, chunk) {
  return new ReadableStream({
    start(controller) {
      if (chunk !== undefined) controller.enqueue(chunk);
    },
    cancel() {
      counter.cancelled += 1;
    },
  });
}

export function erroringStream(error) {
  return new ReadableStream({
    start(controller) {
      controller.error(error);
    },
  });
}

export function abortLike(message = 'stop') {
  return Object.assign(new Error(message), { name: 'AbortError' });
}

export function trustContextFor(connection) {
  const webContext = {
    get(name) {
      return name === 'connection' ? connection : undefined;
    },
    plugin(spec) {
      return spec.apply(webContext);
    },
  };
  return webContext;
}
