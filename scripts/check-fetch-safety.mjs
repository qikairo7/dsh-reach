#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import http from 'node:http';
import https from 'node:https';
import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { Readable } from 'node:stream';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAX_RESPONSE_BODY_BYTES, ProviderRequestError, requestJSON, requestText } from '../src/http.ts';
import { assertPublicHttpUrl, assertPublicLiteralHost, isPrivateAddress, privateNetworkAllowed } from '../src/host.ts';
import { fetchPinned } from '../src/pinnedFetch.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { AutoFetchProvider } from '../src/providers/router.ts';
import { AnySearchProvider } from '../src/providers/anysearch.ts';
import { registerProviderManagementRoutes, registerSearchHealthRoute } from '../src/health.ts';
import { isRecoverable, webError } from '../src/errors.ts';
import { sandboxGlobalType, sandboxReadThrows, sandboxRequireThrows } from '../src/tools/xhs/vm.ts';
import { readSubtitleTracks } from '../src/tools/bili/subtitles.ts';

const STUBBED_FETCH = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};
const REAL_FETCH = globalThis.fetch;
globalThis.fetch = STUBBED_FETCH;

const loopbackFetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.hostname !== '127.0.0.1') throw new Error(`offline gate: only loopback exchanges are allowed, got ${url.hostname}`);
  return REAL_FETCH(input, init);
};

const PUBLIC_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];
const PUBLIC_SUBTITLE_URL = 'https://93.184.216.34/bfs/subtitle/x.json';

function httpSettings(overrides = {}) {
  return {
    requestTimeoutMs: 5_000,
    maxFetchChars: 10_000,
    minDirectHtmlChars: 2_048,
    http: { enabled: true },
    ...overrides,
  };
}

function providerWith(fetchImpl, lookup = PUBLIC_LOOKUP, overrides = {}) {
  return new HttpFetchProvider({ settings: () => httpSettings(overrides), lookup, fetch: fetchImpl });
}

function textResponse(body, status = 200, headers = { 'content-type': 'text/plain' }) {
  return new Response(body, { status, headers });
}

function htmlResponse(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function redirectResponse(location, counter, status = 302) {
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

function byteStream(total) {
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

async function startLoopback(handler) {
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

async function withEscapeHatch(fn) {
  const previous = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '1';
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previous;
  }
}

function incoming({ statusCode = 200, headers = {}, body = '' } = {}) {
  const message = Readable.from([Buffer.from(body)]);
  message.statusCode = statusCode;
  message.headers = headers;
  return message;
}

function fakeRequest(response = incoming()) {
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

function routerSettings(overrides = {}) {
  return {
    fetchOrder: ['http', 'tavily'],
    http: { enabled: true },
    tavily: { enabled: true },
    requestTimeoutMs: 5_000,
    ...overrides,
  };
}

function fakeFetchProvider(name, calls, { fail } = {}) {
  return {
    id: name,
    available: () => true,
    ready: async () => true,
    async fetch() {
      calls.push(name);
      if (fail !== undefined) throw fail;
      return { url: `https://${name}.example/`, statusCode: 200, body: { kind: 'text', content: name }, truncated: false };
    },
  };
}

function managementRoutes(options = {}) {
  const routes = [];
  const state = { decision: { peer: {} }, calls: 0 };
  const webContext = {
    webServer: {
      register(route) {
        routes.push(route);
        return () => {};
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
      callback(webContext);
    },
  };
  registerProviderManagementRoutes(ctx, {
    settings: () => ({
      requestTimeoutMs: 5_000,
      siliconflow: { enabled: true, apiKeyEnv: 'SILICONFLOW_API_KEY', baseURL: 'https://api.siliconflow.example/v1' },
      ...options.settings,
    }),
    resolveKey: async () => undefined,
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
  });
  assert.equal(routes.length, 3, '三条管理路由必须都注册');
  return { routes, state };
}

async function startManagementServer({ routes }) {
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

export async function a9HttpHelpersOwnTheWirePolicy() {
  const source = await readFile('src/http.ts', 'utf8');
  assert.match(source, /timeoutMs = 60_000/u, 'requestJSON 的默认超时必须是 60 s');
  assert.equal(MAX_RESPONSE_BODY_BYTES, 10_000_000, '适配器响应体上限必须是 10 MB');
  assert.equal(typeof requestText, 'function', 'requestText 必须与 requestJSON 共用同一策略');

  globalThis.fetch = loopbackFetch;
  const server = await startLoopback((request, response) => {
    if (request.url === '/slow') return;
    if (request.url === '/429') {
      response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '7' });
      response.end('"slow down"');
      return;
    }
    if (request.url === '/retry-date') {
      response.writeHead(429, { 'content-type': 'application/json', 'retry-after': new Date(Date.now() + 5_000).toUTCString() });
      response.end('{}');
      return;
    }
    if (request.url === '/503') {
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'boom' }));
      return;
    }
    if (request.url === '/bad-json') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html>not json</html>');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  try {
    const ok = await requestJSON(`${server.origin}/ok`);
    assert.deepEqual(ok.data, { ok: true });

    await assert.rejects(
      () => requestJSON(`${server.origin}/429`),
      (error) =>
        error instanceof ProviderRequestError &&
        error.code === 'WEB_RATE_LIMITED' &&
        error.status === 429 &&
        error.retryAfterMs === 7_000 &&
        /slow down/u.test(error.message),
    );

    const before = Date.now();
    await assert.rejects(
      () => requestJSON(`${server.origin}/retry-date`),
      (error) => {
        assert.equal(error instanceof ProviderRequestError, true);
        assert.equal(error.status, 429);
        assert.ok(Number.isFinite(error.retryAfterMs), 'HTTP-date 形式的 Retry-After 也要解析');
        assert.ok(error.retryAfterMs >= 0 && error.retryAfterMs <= 6_000, `retryAfterMs 越界：${error.retryAfterMs}`);
        assert.ok(Date.now() - before < 6_000);
        return true;
      },
    );

    await assert.rejects(
      () => requestJSON(`${server.origin}/503`),
      (error) =>
        error instanceof ProviderRequestError && error.code === 'WEB_PROVIDER_ERROR' && error.status === 503 && /boom/u.test(error.message),
    );

    await assert.rejects(
      () => requestJSON(`${server.origin}/bad-json`),
      (error) => error instanceof ProviderRequestError && error.status === 200 && /invalid JSON/u.test(error.message),
    );

    await assert.rejects(
      () => requestJSON(`${server.origin}/slow`, { timeoutMs: 40 }),
      (error) =>
        error instanceof ProviderRequestError && error.code === 'WEB_PROVIDER_ERROR' && /timed out after 40 ms/u.test(error.message),
    );

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(
      () => requestJSON(`${server.origin}/slow`, { signal: controller.signal, timeoutMs: 5_000 }),
      (error) => error instanceof ProviderRequestError && error.code === 'WEB_ABORTED',
    );

    await assert.rejects(
      () =>
        requestJSON(`${server.origin}/ok`, {
          signal: AbortSignal.abort(),
          timeoutMs: 5_000,
        }),
      (error) => error instanceof ProviderRequestError && error.code === 'WEB_ABORTED',
    );
  } finally {
    globalThis.fetch = STUBBED_FETCH;
    await server.close();
  }

  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(1)) }), {
      status: 200,
      headers: { 'content-type': 'text/plain', 'content-length': '10000001' },
    });
  try {
    await assert.rejects(
      () => requestText('https://capped.example/'),
      (error) => error instanceof ProviderRequestError && /exceeded 10000000 bytes/u.test(error.message),
    );
  } finally {
    globalThis.fetch = original;
  }
}

export async function b1EveryHopValidatesAndPins() {
  const requests = [];
  const lookups = [];
  const lookup = async (hostname) => {
    lookups.push(hostname);
    return [{ address: `93.184.216.${50 + lookups.length}`, family: 4 }];
  };
  let hop = 0;
  const provider = providerWith(async (url, init) => {
    requests.push({ url, addresses: init.addresses, viaHostProxy: init.viaHostProxy });
    hop += 1;
    if (hop <= 4) return redirectResponse(`https://hop${hop + 1}.example/`, { cancelled: 0 });
    return textResponse('done');
  }, lookup);
  const result = await provider.fetch({ url: 'https://hop1.example/' });
  assert.equal(result.statusCode, 200);
  assert.equal(requests.length, 5, '四跳重定向加终点请求共 5 次');
  assert.deepEqual(
    lookups,
    ['hop1.example', 'hop2.example', 'hop3.example', 'hop4.example', 'hop5.example'],
    '每一跳都要重新校验自己的主机名',
  );
  for (const [index, request] of requests.entries()) {
    assert.deepEqual(
      request.addresses,
      [{ address: `93.184.216.${51 + index}`, family: 4 }],
      `第 ${index + 1} 跳的钉地址必须来自这一跳的校验`,
    );
  }
  assert.equal(
    requests.some((request) => request.viaHostProxy === true),
    false,
    '未开代理开关时走钉住的连接',
  );
}

export async function b2ValidationDnsFailureIsRejected() {
  let calls = 0;
  const provider = providerWith(
    async () => {
      calls += 1;
      return textResponse('internal');
    },
    async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND probe.invalid'), { code: 'ENOTFOUND' });
    },
  );
  await assert.rejects(
    () => provider.fetch({ url: 'https://probe.invalid/' }),
    (error) => error.code === 'WEB_PRIVATE_URL' && /could not be resolved at validation time/u.test(error.message),
  );
  assert.equal(calls, 0, '解析失败的地址一个连接都不许开');
}

export async function b3RejectedRedirectsCancelTheirBodies() {
  const nonHttp = { cancelled: 0 };
  const nonHttpProvider = providerWith(async () => redirectResponse('ftp://example.com/file', nonHttp));
  await assert.rejects(
    () => nonHttpProvider.fetch({ url: 'https://example.com/start' }),
    (error) => error.code === 'WEB_REDIRECT_BLOCKED',
  );
  assert.equal(nonHttp.cancelled, 1, '非 HTTP 跳必须先取消上一跳正文，否则像 #184 那样漏掉被拒跳的错误路径连接');

  const exhausted = { cancelled: 0 };
  const exhaustedProvider = providerWith(async () => redirectResponse('https://example.com/loop', exhausted));
  await assert.rejects(
    () => exhaustedProvider.fetch({ url: 'https://example.com/start' }),
    (error) => error.code === 'WEB_REDIRECT_BLOCKED' && /exceeded 5 redirects/u.test(error.message),
  );
  assert.equal(exhausted.cancelled, 6, '跳数上限 5：首跳加 5 次重定向都要取消正文');

  const privateHop = { cancelled: 0 };
  const privateRedirect = providerWith(async () => redirectResponse('http://127.0.0.1/secret', privateHop));
  await assert.rejects(
    () => privateRedirect.fetch({ url: 'https://public.example/start' }),
    (error) => error.code === 'WEB_PRIVATE_URL',
  );
  assert.equal(privateHop.cancelled, 1, '私网重定向也必须先取消正文');
}

export async function b4PrivateBlockIsTerminal() {
  const blocked = webError('HTTP fetch blocked: host resolves to a private or reserved address (10.0.0.5)', 'WEB_PRIVATE_URL');
  assert.equal(isRecoverable(blocked), false, 'WEB_PRIVATE_URL 必须终止');
  const calls = [];
  const providers = {
    http: fakeFetchProvider('http', calls, { fail: blocked }),
    tavily: fakeFetchProvider('tavily', calls),
  };
  const router = new AutoFetchProvider({ settings: () => routerSettings(), providers });
  await assert.rejects(
    () => router.fetch({ url: 'http://internal.example/' }),
    (error) => error.code === 'WEB_PRIVATE_URL',
  );
  assert.deepEqual(calls, ['http'], '终止错误之后不许换下一家');
}

export async function b5AddressGuardTable() {
  const samples = [
    ['0.0.0.1', true],
    ['10.0.0.1', true],
    ['10.255.255.254', true],
    ['11.0.0.1', false],
    ['100.64.0.1', true],
    ['100.100.5.5', true],
    ['100.127.255.254', true],
    ['100.128.0.1', false],
    ['127.0.0.1', true],
    ['127.255.255.254', true],
    ['128.0.0.1', false],
    ['169.254.0.1', true],
    ['169.254.255.254', true],
    ['169.255.0.1', false],
    ['172.15.255.255', false],
    ['172.16.0.1', true],
    ['172.31.255.254', true],
    ['172.32.0.1', false],
    ['192.0.0.1', true],
    ['192.0.2.1', false],
    ['192.168.0.1', true],
    ['192.168.255.254', true],
    ['192.169.0.1', false],
    ['223.255.255.255', false],
    ['224.0.0.1', true],
    ['239.255.255.255', true],
    ['240.0.0.1', true],
    ['255.255.255.254', true],
    ['8.8.8.8', false],
    ['93.184.216.34', false],
    ['::', true],
    ['::1', true],
    ['fc00::1', true],
    ['fd12:3456::1', true],
    ['fe80::1', true],
    ['ff02::1', true],
    ['::ffff:127.0.0.1', true],
    ['::ffff:8.8.8.8', false],
    ['2606:4700::1111', false],
  ];
  for (const [address, blocked] of samples) {
    assert.equal(isPrivateAddress(address), blocked, `${address} 应${blocked ? '拦' : '放行'}`);
  }
  for (const [address, blocked] of samples) {
    if (!blocked) continue;
    await assert.rejects(
      () => assertPublicHttpUrl(`http://${address.includes(':') ? `[${address}]` : address}/`, { env: {} }),
      (error) => error.code === 'WEB_PRIVATE_URL',
      `${address} 必须被 assertPublicHttpUrl 拒`,
    );
  }
  await assert.rejects(
    () => assertPublicHttpUrl('https://rebind.example/', { lookup: async () => [{ address: '172.31.5.5', family: 4 }], env: {} }),
    (error) => error.code === 'WEB_PRIVATE_URL',
  );
  const pinned = await assertPublicHttpUrl('https://example.com/', { lookup: PUBLIC_LOOKUP, env: {} });
  assert.deepEqual(pinned, [{ address: '93.184.216.34', family: 4 }]);

  const truthy = { DSH_WEB_HTTP_ALLOW_PRIVATE: '1' };
  for (const value of ['1', 'true', 'yes', 'on', 'TRUE'])
    assert.equal(privateNetworkAllowed({ DSH_WEB_HTTP_ALLOW_PRIVATE: value }), true, value);
  for (const value of ['0', 'false', 'no', 'off', '', ' '])
    assert.equal(privateNetworkAllowed({ DSH_WEB_HTTP_ALLOW_PRIVATE: value }), false, JSON.stringify(value));
  assert.equal(privateNetworkAllowed({}), false);
  assert.equal(privateNetworkAllowed(truthy), true);

  const source = await readFile('src/host.ts', 'utf8');
  assert.match(source, /DSH_WEB_HTTP_ALLOW_PRIVATE/u);
  const { readdir } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const holders = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.ts') && (await readFile(full, 'utf8')).includes('DSH_WEB_HTTP_ALLOW_PRIVATE')) {
        holders.push(full.replaceAll('\\', '/'));
      }
    }
  };
  await walk('src');
  assert.deepEqual(holders, ['src/host.ts'], `逃生门只许在 src/host.ts 读：${holders.join(', ')}`);
}

export async function b6EscapeHatchReleasesTheGuard() {
  const seen = [];
  await withEscapeHatch(async () => {
    assert.equal(await assertPublicHttpUrl('http://127.0.0.1:1/', {}), undefined, '逃生门开着时没有可钉的地址');
    const provider = providerWith(async (url, init) => {
      seen.push({ url, init });
      return textResponse('local debug');
    });
    const result = await provider.fetch({ url: 'http://127.0.0.1:1324/' });
    assert.equal(result.body.content, 'local debug');
    assert.equal(seen[0].init.addresses, undefined, '逃生门开着时没有可钉的地址');
  });
  await assert.rejects(
    () => assertPublicHttpUrl('http://127.0.0.1:1/', { env: {} }),
    (error) => error.code === 'WEB_PRIVATE_URL',
    '关掉逃生门后回环地址重新被拦',
  );
}

export async function b7PinnedLookupAndTransport() {
  const captured = fakeRequest();
  await fetchPinned('http://example.com/', { addresses: [{ address: '93.184.216.34', family: 4 }], request: captured.request });
  const { lookup } = captured.options;
  const many = await new Promise((accept, reject) =>
    lookup('example.com', { all: true }, (error, value) => (error ? reject(error) : accept(value))),
  );
  assert.deepEqual(many, [{ address: '93.184.216.34', family: 4 }], 'all: true 必须回整批已校验地址');
  const one = await new Promise((accept, reject) =>
    lookup('example.com', {}, (error, address, family) => (error ? reject(error) : accept({ address, family }))),
  );
  assert.deepEqual(one, { address: '93.184.216.34', family: 4 }, 'all: false 只回第一条');

  assert.equal(captured.options.hostname, 'example.com', '钉连接不能改 Host/SNI 用的主机名');
  assert.equal(captured.options.port, 80);
  assert.ok(captured.options.agent instanceof http.Agent, '默认路径必须自带 agent');
  assert.equal(captured.options.agent.keepAlive, false, '每次新建 keepAlive 关闭的 agent');
  assert.equal(captured.ended, true);

  const secure = fakeRequest();
  await fetchPinned('https://example.com:8443/x', { addresses: [{ address: '93.184.216.34', family: 4 }], request: secure.request });
  assert.equal(secure.options.port, 8443);
  assert.ok(secure.options.agent instanceof https.Agent);
  assert.equal(secure.options.agent.keepAlive, false, 'https 也必须每次新建 keepAlive 关闭的 agent');
  assert.equal('rejectUnauthorized' in secure.options, false, 'TLS 校验必须留在默认值');
  assert.equal('servername' in secure.options, false, 'SNI 由 Node 从 hostname 推出');

  const bypass = fakeRequest();
  await fetchPinned('http://example.com/', { addresses: undefined, request: bypass.request });
  assert.equal('lookup' in bypass.options, false, '没有可钉地址时退回默认解析');

  const before = new AbortController();
  before.abort(new DOMException('stop', 'AbortError'));
  const skipped = fakeRequest();
  await assert.rejects(
    () =>
      fetchPinned('http://example.com/', {
        addresses: [{ address: '93.184.216.34', family: 4 }],
        signal: before.signal,
        request: skipped.request,
      }),
    (error) => error.name === 'AbortError',
  );
  assert.equal(skipped.calls, 0, '已取消的信号不许开 socket');

  const stalled = new Readable({ read() {} });
  stalled.statusCode = 200;
  stalled.headers = {};
  const controller = new AbortController();
  let destroyedWith;
  stalled.destroy = (reason) => {
    destroyedWith = reason;
    stalled.emit('error', reason);
  };
  const pending = fetchPinned('http://example.com/', {
    addresses: [{ address: '93.184.216.34', family: 4 }],
    signal: controller.signal,
    request: fakeRequest(stalled).request,
  });
  const response = await pending;
  controller.abort(new DOMException('stop', 'AbortError'));
  const outcome = await response.body
    .getReader()
    .read()
    .then(
      () => 'resolved',
      (error) => `rejected:${error?.name ?? String(error)}`,
    );
  assert.equal(outcome, 'rejected:AbortError', '响应头之后的取消必须到达正文');
  assert.equal(destroyedWith?.name, 'AbortError');
}

export async function c12ManagementRoutesTrustTheHost() {
  const { routes, state } = managementRoutes();
  globalThis.fetch = loopbackFetch;
  const server = await startManagementServer({ routes });
  const calls = [
    ['/dsh-reach/health', { providerId: 'keenable', capability: 'search' }],
    ['/dsh-reach/models', { kind: 'embedding' }],
    ['/dsh-reach/quotas', { providerIds: [] }],
  ];
  const post = async (path, body, status) => {
    const response = await fetch(`${server.origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.origin, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status, `${path} 的状态码`);
    return response.json();
  };
  try {
    for (const [path, body] of calls) {
      state.decision = { rejection: 401 };
      assert.equal((await post(path, body, 401)).code, 'unauthorized');
      state.decision = { rejection: 403 };
      assert.equal((await post(path, body, 403)).code, 'forbidden');
      state.decision = { rejection: 503 };
      assert.equal((await post(path, body, 503)).code, 'unavailable');
      state.decision = new Error('verification failed');
      assert.equal((await post(path, body, 503)).code, 'unavailable');
      state.decision = {};
      assert.equal((await post(path, body, 503)).code, 'unavailable');
    }
    state.decision = { peer: {} };
    const health = await post('/dsh-reach/health', { providerId: 'keenable', capability: 'search' }, 200);
    assert.equal(health.ok, true, 'admit 给了 peer 之后 handler 必须跑到');
    assert.equal(health.count, 1);
    await post('/dsh-reach/models', { kind: 'embedding' }, 200);
    const quotas = await post('/dsh-reach/quotas', { providerIds: [] }, 200);
    assert.equal(quotas.ok, true);
    const method = await fetch(`${server.origin}/dsh-reach/health`, { method: 'GET' });
    assert.equal(method.status, 405, '非 POST 一律 405');
  } finally {
    globalThis.fetch = STUBBED_FETCH;
    await server.close();
  }
  assert.ok(state.calls > 0, '每条路由都要真的调用 admit');
}

export async function c14ReservedLiteralsBlockedBeforeSending() {
  const blocked = [
    'http://127.0.0.1/',
    'http://10.1.2.3/',
    'http://172.31.5.5/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.100.0.1/',
    'http://[::1]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
  ];
  let requested = false;
  const provider = providerWith(async () => {
    requested = true;
    return textResponse('internal');
  });
  for (const url of blocked) {
    await assert.rejects(
      () => provider.fetch({ url }),
      (error) => error.code === 'WEB_PRIVATE_URL',
      `${url} 必须拒`,
    );
  }
  assert.equal(requested, false, '被拦的 URL 一次都不许发');
}

export async function c15DnsRebindingIsRejected() {
  let requested = false;
  const provider = providerWith(
    async () => {
      requested = true;
      return textResponse('internal');
    },
    async () => [{ address: '10.0.0.9', family: 4 }],
  );
  await assert.rejects(
    () => provider.fetch({ url: 'https://rebind.example/' }),
    (error) => error.code === 'WEB_PRIVATE_URL',
  );
  assert.equal(requested, false, '解析到私网后一次都不许发');
}

export async function c16RedirectChain() {
  const { origin, close } = await startLoopback((request, response) => {
    const hop = Number(/(\d+)/u.exec(new URL(request.url ?? '/', 'http://127.0.0.1').pathname)?.[1] ?? 0);
    if (hop < 4) {
      response.writeHead(302, { location: `${origin}/h${hop + 1}` });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<html><body>final page</body></html>');
  });
  try {
    await withEscapeHatch(async () => {
      const provider = new HttpFetchProvider({ settings: () => httpSettings({ requestTimeoutMs: 5_000 }), lookup: PUBLIC_LOOKUP });
      const result = await provider.fetch({ url: `${origin}/h1` });
      assert.equal(result.statusCode, 200);
      assert.match(result.body.content, /final page/u);
      assert.equal(result.url, `${origin}/h4`);
    });
  } finally {
    await close();
  }

  const lookups = [];
  let hop = 0;
  const provider = providerWith(
    async () => {
      hop += 1;
      if (hop <= 4) return redirectResponse(`https://hop${hop + 1}.example/`, { cancelled: 0 });
      return textResponse('done');
    },
    async (hostname) => {
      lookups.push(hostname);
      return [{ address: '93.184.216.34', family: 4 }];
    },
  );
  await provider.fetch({ url: 'https://hop1.example/' });
  assert.equal(lookups.length, 5, '四跳重定向里每一跳都要重新校验');
}

export async function c17ValidationLookupFailureRejects() {
  let calls = 0;
  const firstHop = providerWith(
    async () => {
      calls += 1;
      return textResponse('internal');
    },
    async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    },
  );
  await assert.rejects(
    () => firstHop.fetch({ url: 'https://probe.invalid/' }),
    (error) => error.code === 'WEB_PRIVATE_URL' && /could not be resolved at validation time/u.test(error.message),
  );
  assert.equal(calls, 0);

  const body = { cancelled: 0 };
  const responses = [redirectResponse('https://second.example/', body), textResponse('never')];
  let index = 0;
  const hopLookups = [
    async () => [{ address: '93.184.216.34', family: 4 }],
    async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND second.example'), { code: 'ENOTFOUND' });
    },
  ];
  let lookupIndex = 0;
  const redirectHop = providerWith(
    async () => {
      index += 1;
      return responses[Math.min(index - 1, responses.length - 1)];
    },
    () => hopLookups[Math.min(lookupIndex++, hopLookups.length - 1)](),
  );
  await assert.rejects(
    () => redirectHop.fetch({ url: 'https://first.example/' }),
    (error) => error.code === 'WEB_PRIVATE_URL',
  );
  assert.equal(index, 1, '第二跳不许发');
  assert.equal(body.cancelled, 1, '抛错前必须先取消重定向正文');
}

export async function c18ValidatedAddressesArePinned() {
  const seen = [];
  const provider = providerWith(async (url, init) => {
    seen.push({ url, addresses: init.addresses });
    return textResponse('ok');
  });
  await provider.fetch({ url: 'https://rebind.example/' });
  assert.deepEqual(
    seen,
    [{ url: 'https://rebind.example/', addresses: [{ address: '93.184.216.34', family: 4 }] }],
    '连接要拿到本次校验过的地址',
  );
  assert.equal(
    seen[0].addresses.some((entry) => entry.address === '127.0.0.1'),
    false,
    '连接不能自己再解析一次',
  );

  const captured = fakeRequest();
  await fetchPinned('https://pinned.example/', { addresses: [{ address: '93.184.216.34', family: 4 }], request: captured.request });
  const answer = await new Promise((accept, reject) =>
    captured.options.lookup('pinned.example', {}, (error, address, family) => (error ? reject(error) : accept({ address, family }))),
  );
  assert.deepEqual(answer, { address: '93.184.216.34', family: 4 });
}

export async function c19HostProxyKeepsTheGuardWithoutThePin() {
  let requested = false;
  const guarded = new HttpFetchProvider({
    settings: () => httpSettings({ fetchViaHostProxy: true }),
    lookup: async () => [{ address: '10.0.0.9', family: 4 }],
    fetch: async () => {
      requested = true;
      return textResponse('internal');
    },
  });
  await assert.rejects(
    () => guarded.fetch({ url: 'https://rebind.example/' }),
    (error) => error.code === 'WEB_PRIVATE_URL',
  );
  assert.equal(requested, false, '开关只换钉，不换守卫');

  const hostFetch = async () => textResponse('via host');
  const captured = fakeRequest();
  const response = await fetchPinned('https://example.com/page', {
    addresses: [{ address: '93.184.216.34', family: 4 }],
    viaHostProxy: true,
    redirect: 'manual',
    request: captured.request,
    fetch: hostFetch,
  });
  assert.equal(captured.calls, 0, '宿主代理路径不许建钉住的 socket');
  assert.equal(await response.text(), 'via host');
}

export async function c20EscapeHatchReleasesEverything() {
  await withEscapeHatch(async () => {
    for (const url of ['http://127.0.0.1:1/', 'http://10.0.0.1/', 'http://169.254.169.254/']) {
      assert.equal(await assertPublicHttpUrl(url, {}), undefined, `${url} 在逃生门下放行`);
    }
    assert.doesNotThrow(() => assertPublicLiteralHost('http://127.0.0.1:1/', {}));
    const seen = [];
    const provider = providerWith(async (url, init) => {
      seen.push(init);
      return textResponse('local debug');
    });
    const result = await provider.fetch({ url: 'http://127.0.0.1:1324/' });
    assert.equal(result.body.content, 'local debug');
    assert.equal(seen[0].addresses, undefined);
  });
  assert.throws(
    () => assertPublicLiteralHost('http://api.localhost:1/', { env: {} }),
    (error) => error.code === 'WEB_PRIVATE_URL',
  );
}

export async function c21PrivateRefusalStopsTheFetchChain() {
  const calls = [];
  const providers = {
    keenable: fakeFetchProvider('keenable', calls, {
      fail: webError('HTTP fetch blocked: host is a private or reserved address (127.0.0.1)', 'WEB_PRIVATE_URL'),
    }),
    http: fakeFetchProvider('http', calls),
  };
  const router = new AutoFetchProvider({ settings: () => routerSettings({ fetchOrder: ['keenable', 'http'] }), providers });
  await assert.rejects(
    () => router.fetch({ url: 'https://internal.example/' }),
    (error) => error.code === 'WEB_PRIVATE_URL',
  );
  assert.deepEqual(calls, ['keenable'], '私网拦截之后不许换下一家');
}

export async function c22FetchEntryRejectsLiterals() {
  const cases = [
    ['http://127.0.0.1:1/', '127.0.0.1'],
    ['http://10.0.0.1/', '10.0.0.1'],
    ['http://169.254.169.254/latest/meta-data/', '169.254.169.254'],
    ['http://localhost/', 'localhost'],
    ['http://api.localhost:1/', 'api.localhost'],
  ];
  for (const [url, host] of cases) {
    const calls = [];
    const providers = { keenable: fakeFetchProvider('keenable', calls), http: fakeFetchProvider('http', calls) };
    const router = new AutoFetchProvider({ settings: () => routerSettings({ fetchOrder: ['keenable', 'http'] }), providers });
    await assert.rejects(
      () => router.fetch({ url }),
      (error) => error.code === 'WEB_PRIVATE_URL' && error.message.includes(host),
      `${url} 必须拒且点名 ${host}`,
    );
    assert.deepEqual(calls, [], `${url} 一个后端都不许进`);
  }
  const calls = [];
  const providers = { keenable: fakeFetchProvider('keenable', calls), http: fakeFetchProvider('http', calls) };
  const router = new AutoFetchProvider({ settings: () => routerSettings({ fetchOrder: ['keenable', 'http'] }), providers });
  const result = await router.fetch({ url: 'https://example.com/page' });
  assert.equal(result.url, 'https://keenable.example/');
  assert.deepEqual(calls, ['keenable'], '公网 URL 照常交给第一家');
}

export async function c127RequestJSONPublicCheckIsOptIn() {
  globalThis.fetch = loopbackFetch;
  const hits = [];
  const server = await startLoopback((request, response) => {
    hits.push(request.url);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  try {
    await assert.rejects(
      () => requestJSON(`${server.origin}/asserted`, { assertPublic: true }),
      (error) => error.code === 'WEB_PRIVATE_URL' && error.message.includes('127.0.0.1') && isRecoverable(error) === false,
      '开了 assertPublic 的回环地址必须报 WEB_PRIVATE_URL，且属于终止类',
    );
    assert.deepEqual(hits, [], '开了 assertPublic 的请求一个字节都不许发到回环地址');

    await assert.rejects(
      () => requestText(`${server.origin}/asserted`, { assertPublic: true }),
      (error) => error.code === 'WEB_PRIVATE_URL',
      'requestText 与 requestJSON 共用同一个开关',
    );
    assert.deepEqual(hits, []);

    const allowed = await requestJSON(`${server.origin}/default`);
    assert.deepEqual(allowed.data, { ok: true });
    assert.deepEqual(hits, ['/default'], '不传 assertPublic 时行为不变，请求照常发出');

    const fetched = await requestJSON(`${server.origin}/explicit-off`, { assertPublic: false });
    assert.deepEqual(fetched.data, { ok: true });
    assert.deepEqual(hits, ['/default', '/explicit-off'], '显式传 false 与默认一致');

    await assert.rejects(
      () => requestJSON('not-a-valid-url', { assertPublic: true }),
      (error) => error.code === 'WEB_INVALID_URL',
      '开了 assertPublic 时非法地址要报 WEB_INVALID_URL，不能漏出没有错误码的 TypeError',
    );
  } finally {
    globalThis.fetch = STUBBED_FETCH;
    await server.close();
  }
}

function anysearchSettings(baseURL) {
  return {
    anysearch: { enabled: true, baseURL, cleanContent: false },
    languageRouting: false,
    requestTimeoutMs: 5_000,
    maxSnippetChars: 4_000,
    maxFetchChars: 200_000,
  };
}

function anysearchProvider(baseURL, settings = anysearchSettings(baseURL)) {
  return new AnySearchProvider({ settings: () => settings, resolveKey: async () => undefined });
}

function sendOversizeBody(response, total, withContentLength) {
  if (withContentLength) response.writeHead(200, { 'content-type': 'application/json', 'content-length': String(total) });
  else response.writeHead(200, { 'content-type': 'application/json' });
  const chunk = Buffer.alloc(1_000_000, 0x20);
  let sent = 0;
  while (sent < total) {
    const size = Math.min(chunk.length, total - sent);
    response.write(size === chunk.length ? chunk : chunk.subarray(0, size));
    sent += size;
  }
  response.end();
}

export async function c128AnySearchResponseBudget() {
  const extractBody = JSON.stringify({
    code: 0,
    request_id: 'req-small',
    data: { url: 'https://example.com/page', title: 'Example', content: 'x'.repeat(1_000) },
  });
  const searchBody = JSON.stringify({
    code: 0,
    request_id: 'req-small',
    data: { results: [], metadata: { total_results: 0, search_time_ms: 1 } },
  });
  globalThis.fetch = loopbackFetch;
  const server = await startLoopback((request, response) => {
    response.on('error', () => {});
    if (request.url.startsWith('/small/v1/extract')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(extractBody);
      return;
    }
    if (request.url.startsWith('/small/v1/search')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(searchBody);
      return;
    }
    if (request.url.startsWith('/mid/')) {
      sendOversizeBody(response, 2_500_000, false);
      return;
    }
    if (request.url.startsWith('/large/')) {
      sendOversizeBody(response, 10_500_000, true);
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end('{}');
  });
  try {
    const small = anysearchProvider(`${server.origin}/small`);
    const fetched = await small.fetch({ url: 'https://example.com/page' });
    assert.equal(fetched.url, 'https://example.com/page');
    assert.equal(fetched.body.content, 'x'.repeat(1_000), '低于 2 MB 的响应照常解析');
    assert.equal(fetched.truncated, false);
    const searched = await small.search({ query: 'example' });
    assert.deepEqual(searched.sources, []);

    const mid = anysearchProvider(`${server.origin}/mid`);
    await assert.rejects(
      () => mid.fetch({ url: 'https://example.com/page' }),
      (error) => error.code === 'WEB_FETCH_TOO_LARGE' && /exceeded 2000000 bytes/u.test(error.message) && isRecoverable(error) === true,
      '抓取路径 2 MB 到 10 MB 之间必须报 WEB_FETCH_TOO_LARGE 并允许回退',
    );
    await assert.rejects(
      () => mid.search({ query: 'example' }),
      (error) => error.code === 'WEB_INVALID_RESPONSE' && /exceeded 2000000 bytes/u.test(error.message),
      '搜索路径 2 MB 到 10 MB 之间必须报 WEB_INVALID_RESPONSE',
    );

    const large = anysearchProvider(`${server.origin}/large`);
    await assert.rejects(
      () => large.fetch({ url: 'https://example.com/page' }),
      (error) => error.code === 'WEB_FETCH_TOO_LARGE' && /exceeded 2000000 bytes/u.test(error.message),
      '超过 10 MB 的响应同样必须被 anysearch 预算拒绝',
    );
  } finally {
    globalThis.fetch = STUBBED_FETCH;
    await server.close();
  }
}

export async function c31DirectStatusPolicy() {
  const throwing = { 403: 'WEB_PROVIDER_ERROR', 429: 'WEB_RATE_LIMITED', 500: 'WEB_PROVIDER_ERROR', 503: 'WEB_PROVIDER_ERROR' };
  for (const [status, code] of Object.entries(throwing)) {
    const provider = providerWith(async () => textResponse('server error', Number(status)));
    await assert.rejects(
      () => provider.fetch({ url: 'https://example.com/error' }),
      (error) => error.code === code && error.status === Number(status),
      `HTTP ${status} 必须抛 ${code}`,
    );
  }
  for (const status of [400, 401, 404, 410, 418]) {
    const provider = providerWith(async () => htmlResponse(`<html><body>status ${status}</body></html>`, status));
    const result = await provider.fetch({ url: 'https://example.com/plain' });
    assert.equal(result.statusCode, status, `HTTP ${status} 必须当结果返回`);
  }
}

export async function d20TwoResponseCaps() {
  const direct = providerWith(async () => new Response(byteStream(5_000_001), { status: 200, headers: { 'content-type': 'text/plain' } }));
  await assert.rejects(
    () => direct.fetch({ url: 'https://large.example/' }),
    (error) => error.code === 'WEB_FETCH_TOO_LARGE' && /exceeded 5000000 bytes/u.test(error.message),
  );

  const smallEnough = providerWith(
    async () => new Response(byteStream(4_900_000), { status: 200, headers: { 'content-type': 'text/plain' } }),
    PUBLIC_LOOKUP,
    { maxFetchChars: 5_000_000 },
  );
  const accepted = await smallEnough.fetch({ url: 'https://large.example/' });
  assert.equal(accepted.body.content.length, 4_900_000, '5 MB 以下必须读完');

  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(byteStream(10_000_001), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    await assert.rejects(
      () => requestJSON('https://adapter.example/'),
      (error) => error instanceof ProviderRequestError && /exceeded 10000000 bytes/u.test(error.message),
    );
  } finally {
    globalThis.fetch = original;
  }
}

export async function d21SpaShellThresholds() {
  const shell = '<html><body><div id="root"></div><script src="/app.js"></script></body></html>';
  const shellProvider = providerWith(async () => htmlResponse(shell));
  await assert.rejects(
    () => shellProvider.fetch({ url: 'https://spa.example/' }),
    (error) => error.code === 'WEB_INVALID_RESPONSE' && /app shell/u.test(error.message),
  );

  const visible199 = `<html><body><div id="root">${'a'.repeat(199)}</div><script src="/app.js"></script></body></html>`;
  await assert.rejects(
    () => providerWith(async () => htmlResponse(visible199)).fetch({ url: 'https://spa.example/' }),
    (error) => error.code === 'WEB_INVALID_RESPONSE',
    '199 个可见字符仍算空壳',
  );
  const visible200 = `<html><body><div id="root">${'a'.repeat(200)}</div><script src="/app.js"></script></body></html>`;
  const kept = await providerWith(async () => htmlResponse(visible200)).fetch({ url: 'https://static.example/' });
  assert.match(kept.body.content, /a{200}/u, '200 个可见字符就是有内容');

  const large = `<html><body><div id="root" data-pad="${'x'.repeat(2_100)}"></div><script src="/app.js"></script></body></html>`;
  assert.ok(large.length >= 2_048);
  const largeResult = await providerWith(async () => htmlResponse(large)).fetch({ url: 'https://large.example/' });
  assert.equal(largeResult.statusCode, 200, '超过 minDirectHtmlChars 的页面不按空壳判');

  const custom = await providerWith(async () => htmlResponse(visible200), PUBLIC_LOOKUP, { minDirectHtmlChars: 4_000 });
  assert.equal((await custom.fetch({ url: 'https://static.example/' })).statusCode, 200, '尺寸门槛取自设置');
}

export async function d27GithubHtmlConversion() {
  const html = [
    '<!doctype html><html><body>',
    '<h1>octocat/Hello-World</h1>',
    '<h2>Releases</h2>',
    '<p>Latest release notes.</p>',
    '<ul><li><a href="/login">Login</a></li><li><a href="/features/discussions">Discussions</a></li></ul>',
    '<h2>About</h2>',
    '<p>Free-tier-first providers.</p>',
    '<script>window.__DATA__ = 1;</script>',
    '</body></html>',
  ].join('');
  const github = await providerWith(async () => htmlResponse(html)).fetch({ url: 'https://github.com/octocat/Hello-World' });
  assert.equal(github.body.kind, 'text', 'GitHub HTML 必须在 provider 内转文本');
  assert.doesNotMatch(github.body.content, /<html|<body|<h[1-6]/iu);
  assert.match(github.body.content, /Free-tier-first providers\./u);
  assert.doesNotMatch(github.body.content, /^Releases$/mu);

  const other = await providerWith(async () => htmlResponse(html)).fetch({ url: 'https://example.com/page' });
  assert.equal(other.body.kind, 'html', '其它站点的 HTML 原样交给工具层');
  assert.equal(other.body.content, html);
}

export async function c70SigningSandboxRefusesHostReach() {
  const problems = [];
  if (sandboxGlobalType('process') !== 'undefined') problems.push('沙箱里 typeof process 不是 undefined');
  if (!sandboxRequireThrows('node:fs')) problems.push("require('node:fs') 没有抛");
  if (!sandboxRequireThrows('child_process')) problems.push("require('child_process') 没有抛");
  if (!sandboxRequireThrows('../../../etc/passwd')) problems.push('require 路径穿越没有抛');
  for (const file of outsideFiles()) {
    if (!sandboxReadThrows(file)) problems.push(`fs 读取沙箱外真实文件没有抛：${file}`);
  }
  if (outsideFiles().length < 2) problems.push('本机可用来判别的沙箱外文件不足两个，规则可能失效');
  if (problems.length > 0) throw new Error(problems.join('；'));
  return '沙箱无 process，node:fs / child_process / 路径穿越都抛，沙箱外真实文件也读不到';
}

function outsideFiles() {
  const files = [process.execPath, 'C:/Windows/win.ini'];
  try {
    const entry = readdirSync(homedir(), { withFileTypes: true }).find((item) => item.isFile());
    if (entry !== undefined) files.push(join(homedir(), entry.name));
  } catch {}
  return files;
}

export async function c129SubtitleFetchAssertsPublicAddress() {
  const source = await readFile('src/tools/bili/subtitles.ts', 'utf8');
  assert.match(source, /assertPublic:\s*true/u, '字幕请求必须在 requestJSON 上带 assertPublic: true');
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} });
    return new Response(JSON.stringify({ body: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  let error;
  try {
    await readSubtitleTracks([{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: 'http://127.0.0.1:9/private.json' }]);
  } catch (caught) {
    error = caught;
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(calls.length, 0, '私网字幕地址必须在发出请求前被拒，一个字节都不许发');
  assert.equal(error?.code, 'WEB_PRIVATE_URL', '私网字幕地址必须以 WEB_PRIVATE_URL 整体失败，不能吞成空轨');
}

export async function d31BilibiliSubtitleTransport() {
  const source = await readFile('src/tools/bili/subtitles.ts', 'utf8');
  assert.match(source, /request(?:JSON|Text)/u, '字幕 GET 必须走 src/http.ts 的 requestJSON/requestText');
  assert.doesNotMatch(source, /(?<![\w.])fetch\s*\(/u, '字幕 GET 不许直接 fetch(');
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), headers: init?.headers ?? {} });
    return new Response(JSON.stringify({ body: [{ from: 1, to: 2, content: '一句话' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    await withEscapeHatch(async () => {
      await readSubtitleTracks([{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: PUBLIC_SUBTITLE_URL }]);
    });
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(seen.length, 1, '字幕只用一次 GET 取回一个语言');
  assert.equal(seen[0].url, PUBLIC_SUBTITLE_URL);
  const names = Object.keys(seen[0].headers).map((name) => name.toLowerCase());
  assert.equal(names.includes('cookie'), false, '字幕 GET 不许带 cookie 头');
  assert.ok(names.includes('user-agent') && names.includes('referer'), '字幕 GET 要带 UA 与 referer');
}

const CHECKS = {
  A9: a9HttpHelpersOwnTheWirePolicy,
  B1: b1EveryHopValidatesAndPins,
  B2: b2ValidationDnsFailureIsRejected,
  B3: b3RejectedRedirectsCancelTheirBodies,
  B4: b4PrivateBlockIsTerminal,
  B5: b5AddressGuardTable,
  B6: b6EscapeHatchReleasesTheGuard,
  B7: b7PinnedLookupAndTransport,
  C12: c12ManagementRoutesTrustTheHost,
  C14: c14ReservedLiteralsBlockedBeforeSending,
  C15: c15DnsRebindingIsRejected,
  C16: c16RedirectChain,
  C17: c17ValidationLookupFailureRejects,
  C18: c18ValidatedAddressesArePinned,
  C19: c19HostProxyKeepsTheGuardWithoutThePin,
  C20: c20EscapeHatchReleasesEverything,
  C21: c21PrivateRefusalStopsTheFetchChain,
  C22: c22FetchEntryRejectsLiterals,
  C127: c127RequestJSONPublicCheckIsOptIn,
  C128: c128AnySearchResponseBudget,
  C129: c129SubtitleFetchAssertsPublicAddress,
  C31: c31DirectStatusPolicy,
  D20: d20TwoResponseCaps,
  D21: d21SpaShellThresholds,
  D27: d27GithubHtmlConversion,
  C70: c70SigningSandboxRefusesHostReach,
  D31: d31BilibiliSubtitleTransport,
};

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let passed = 0;
  let failed = 0;
  for (const [id, check] of Object.entries(CHECKS)) {
    try {
      await check();
      passed += 1;
      console.log(`${id} ok`);
    } catch (error) {
      failed += 1;
      const message = String(error?.message ?? error).split('\n')[0];
      console.error(`${id} FAIL: ${message}`);
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped 0`);
  if (failed > 0) process.exitCode = 1;
}
