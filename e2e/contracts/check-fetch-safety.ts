#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import https from 'node:https';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ProviderRequestError, requestJSON, requestText } from '../../src/http.ts';
import { fetchPinned } from '../../src/pinnedFetch.ts';
import { CloudFetchGuard, cloudPageProblem } from '../../src/cloudPolicy.ts';
import { HttpFetchProvider } from '../../src/providers/http.ts';
import { AutoFetchProvider } from '../../src/providers/router.ts';
import { AnySearchProvider } from '../../src/providers/anysearch.ts';
import { isRecoverable } from '../../src/errors.ts';
import { assertNoRetiredAdapterPaths, runChecks, OFFLINE_FETCH_STUB, withRecordingFetch } from '../../scripts/gates-lib.ts';
import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { mountPlugin } from './helpers/apply-host.ts';
import {
  c280ManagementTrustsSameOrigin,
  c281TrustAdmitsAndResetsOnUnload,
  c282LiteralPublicAddressPinsWithoutDns,
  c283PinnedResponseKeepsMultiValueHeaders,
  c284PinnedErrorRemovesAbortListener,
  c285JoinUrlRefusesNonHttpBase,
  c286DirectFetchRejectsNonHttpAndBinary,
  c287DirectFetchClassifiesCancellationAndTimeout,
  c288ResponseReadClassifiesThreeFailures,
  c289AnySearchClassifiesThreeFailures,
  c290RequestJsonUsesPinnedTransportWhenGuarded,
  c291ToolSeamsRethrowCancellation,
  c292ZhihuSupplementRethrowsCancellation,
  c293RouterDeadlineRewritesToFetchTimeout,
  c294OversizeResponseCancelsBeforeReading,
  c340ProbeRejectsBeforeAnyExchange,
} from './fetch-safety/cases.ts';
import {
  c341ProbeFetchCapability,
  c342AutoSearchOrderAndRealtimeShortcuts,
  c346ProbeTimeoutClassification,
} from './fetch-safety/routing.ts';
import { c343RunnerSkipsWeakResultsAndReasons, c619FetchTargetRejectionsDoNotTripBreaker } from './fetch-safety/runner.ts';
import { c620CloudFetchAttributionAndZeroCallErrors } from './fetch-safety/failure-attribution.ts';
import {
  c344DirectFetchFallbackAndCancellation,
  c345ManagementFailurePayloads,
  c510RouterTitleAndSiteFetchRethrowsPlainErrors,
  c512ManagementRoutesDisposeThroughInject,
  c544ManagementRoutesRateLimitPerRoute,
  c545QuotaReadingsStayCachedInsideTheWindow,
} from './fetch-safety/management.ts';
import {
  byteStream,
  caughtError,
  fakeProvider,
  fakeRequest,
  htmlResponse,
  httpSettings,
  managementRoutes,
  providerWith,
  PUBLIC_LOOKUP,
  redirectResponse,
  routerSettings,
  steppedClock,
  textResponse,
  withEnv,
  withFetch,
  withLoopback,
  withManagementServer,
} from './fetch-safety/harness.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

interface FetchTracker {
  lookups: number;
  network: number;
  cloud: number;
}

interface ProviderPayload {
  ok: boolean;
  code?: string;
  message?: string;
}

interface ManagementPayload {
  ok: boolean;
  code?: string;
  message?: string;
  count?: number;
  providers: Record<string, ProviderPayload>;
}

type ProviderLookup = NonNullable<Parameters<typeof providerWith>[1]>;
type ProviderAddresses = Awaited<ReturnType<typeof PUBLIC_LOOKUP>>;
type PinnedFetchOptions = NonNullable<Parameters<typeof fetchPinned>[1]>;

interface RecordedHop {
  url: string;
  addresses: PinnedFetchOptions['addresses'];
  viaHostProxy: PinnedFetchOptions['viaHostProxy'];
}

type AnySearchSettings = ReturnType<ConstructorParameters<typeof AnySearchProvider>[0]['settings']>;

const payloadOf = async (response: Response): Promise<ManagementPayload> => (await response.json()) as ManagementPayload;

function trackedHttpProvider(tracker: FetchTracker, lookup: ProviderLookup) {
  return providerWith(async () => {
    tracker.network += 1;
    return textResponse('unexpected network response');
  }, lookup);
}

function trackedFetchRouter(tracker: FetchTracker, addresses: ProviderAddresses) {
  return new AutoFetchProvider({
    settings: () =>
      routerSettings({
        fetchOrder: ['http', 'anysearch'],
        anysearch: { enabled: true },
      }),
    providers: {
      http: trackedHttpProvider(tracker, async () => {
        tracker.lookups += 1;
        return addresses;
      }),
      anysearch: fakeProvider('anysearch', {
        calls: {
          push() {
            tracker.cloud += 1;
          },
        },
      }),
    },
  });
}

export async function a9HttpHelpersOwnTheWirePolicy() {
  let sawAborted = false;
  await withFetch(
    async (_url, init) => {
      sawAborted = init?.signal?.aborted ?? false;
      throw new Error('socket closed');
    },
    async () => {
      await assert.rejects(
        () => requestJSON('https://probe.example/', { signal: AbortSignal.abort(), timeoutMs: 5_000 }),
        (error) => caughtError(error).code === 'WEB_ABORTED',
        '注入的预取消信号必须在发送前拦截',
      );
    },
  );
  assert.equal(sawAborted, true, '注入的信号必须原样到达传输层且已处在取消态');
  await withFetch(
    (_url, init) =>
      new Promise((_accept, reject) => {
        const signal = init?.signal;
        assert.ok(signal !== undefined && signal !== null, 'requestJSON 超时测试必须传入取消信号');
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError')), { once: true });
      }),
    async () => {
      await assert.rejects(
        () => requestJSON('https://probe.example/', { timeoutMs: 20 }),
        (error) => /timed out after 20 ms/u.test(caughtError(error).message),
        '注入的期限到点必须按注入值报超时',
      );
    },
  );

  const wireRows: Array<[string, number, Record<string, string>, string]> = [
    ['/429', 429, { 'retry-after': '7' }, '"slow down"'],
    ['/retry-date', 429, { 'retry-after': new Date(Date.now() + 5_000).toUTCString() }, '{}'],
    ['/503', 503, {}, JSON.stringify({ error: 'boom' })],
    ['/bad-json', 200, { 'content-type': 'text/html' }, '<html>not json</html>'],
  ];
  await withLoopback(
    (request, response) => {
      if (request.url === '/slow') return;
      const row = wireRows.find(([path]) => path === request.url);
      response.writeHead(row?.[1] ?? 200, { 'content-type': 'application/json', ...(row?.[2] ?? {}) });
      response.end(row?.[3] ?? JSON.stringify({ ok: true }));
    },
    async (server) => {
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
          const failure = caughtError(error);
          assert.equal(failure instanceof ProviderRequestError, true);
          assert.equal(failure.status, 429);
          const retryAfterMs = failure.retryAfterMs;
          assert.ok(typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs), 'HTTP-date 形式的 Retry-After 也要解析');
          assert.ok(retryAfterMs >= 0 && retryAfterMs <= 6_000, `retryAfterMs 越界：${retryAfterMs}`);
          assert.ok(Date.now() - before < 6_000);
          return true;
        },
      );

      await assert.rejects(
        () => requestJSON(`${server.origin}/503`),
        (error) =>
          error instanceof ProviderRequestError &&
          error.code === 'WEB_PROVIDER_ERROR' &&
          error.status === 503 &&
          /boom/u.test(error.message),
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
    },
  );

  await withFetch(
    async () =>
      new Response(new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(1)) }), {
        status: 200,
        headers: { 'content-type': 'text/plain', 'content-length': '10000001' },
      }),
    async () => {
      await assert.rejects(
        () => requestText('https://capped.example/'),
        (error) => error instanceof ProviderRequestError && /exceeded 10000000 bytes/u.test(error.message),
      );
    },
  );
}

export async function b1EveryHopValidatesAndPins() {
  const requests: RecordedHop[] = [];
  const lookups: string[] = [];
  const lookup: ProviderLookup = async (hostname) => {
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
    (error) => {
      const failure = caughtError(error);
      return failure.code === 'WEB_PRIVATE_URL' && /could not be resolved at validation time/u.test(failure.message);
    },
  );
  assert.equal(calls, 0, '解析失败的地址一个连接都不许开');
}

export async function b3RejectedRedirectsCancelTheirBodies() {
  const rows: Array<[string, string, string, string, RegExp | undefined, number]> = [
    [
      '非 HTTP 跳必须先取消上一跳正文，否则像 #184 那样漏掉被拒跳的错误路径连接',
      'https://example.com/start',
      'ftp://example.com/file',
      'WEB_REDIRECT_BLOCKED',
      undefined,
      1,
    ],
    [
      '跳数上限 5：首跳加 5 次重定向都要取消正文',
      'https://example.com/start',
      'https://example.com/loop',
      'WEB_REDIRECT_BLOCKED',
      /exceeded 5 redirects/u,
      6,
    ],
    ['私网重定向也必须先取消正文', 'https://public.example/start', 'http://127.0.0.1/secret', 'WEB_PRIVATE_URL', undefined, 1],
  ];
  for (const [name, start, location, code, pattern, cancelled] of rows) {
    const counter = { cancelled: 0 };
    const provider = providerWith(async () => redirectResponse(location, counter));
    await assert.rejects(
      () => provider.fetch({ url: start }),
      (error) => {
        const failure = caughtError(error);
        return failure.code === code && (pattern === undefined || pattern.test(failure.message));
      },
      name,
    );
    assert.equal(counter.cancelled, cancelled, name);
  }
}

export async function b5AddressGuardTable() {
  const samples: Array<[string, boolean]> = [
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
    const family = address.includes(':') ? 6 : 4;
    const seen: Array<PinnedFetchOptions['addresses']> = [];
    let requested = false;
    const provider = providerWith(
      async (_url, init) => {
        requested = true;
        seen.push(init.addresses);
        return textResponse('ok');
      },
      async () => [{ address, family }],
    );
    if (blocked) {
      await assert.rejects(
        () => provider.fetch({ url: 'https://probe.example/' }),
        (error) => {
          const failure = caughtError(error);
          return failure.code === 'WEB_PRIVATE_URL' && failure.message.includes(address);
        },
        `${address} 应拦且错误点名该地址`,
      );
      assert.equal(requested, false, `${address} 被拦后不许发`);
    } else {
      await provider.fetch({ url: 'https://probe.example/' });
      assert.deepEqual(seen, [[{ address, family }]], `${address} 应放行并钉住本次校验地址`);
    }
  }
  const literalBlocked = [
    'http://172.31.5.5/',
    'http://192.168.1.1/',
    'http://100.100.0.1/',
    'http://[::1]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
  ];
  let literalRequested = false;
  const literalProvider = providerWith(async () => {
    literalRequested = true;
    return textResponse('internal');
  });
  for (const url of literalBlocked) {
    await assert.rejects(
      () => literalProvider.fetch({ url }),
      (error) => caughtError(error).code === 'WEB_PRIVATE_URL',
      `${url} 必须拒`,
    );
  }
  assert.equal(literalRequested, false, '被拦的 URL 一次都不许发');
  let rebindRequested = false;
  const rebindProvider = providerWith(
    async () => {
      rebindRequested = true;
      return textResponse('internal');
    },
    async () => [{ address: '172.31.5.5', family: 4 }],
  );
  await assert.rejects(
    () => rebindProvider.fetch({ url: 'https://rebind.example/' }),
    (error) => {
      const failure = caughtError(error);
      return failure.code === 'WEB_PRIVATE_URL' && failure.message.includes('172.31.5.5');
    },
    'DNS 改绑到 172.31.5.5 必须以 WEB_PRIVATE_URL 拒',
  );
  assert.equal(rebindRequested, false, 'DNS 改绑后一次都不许发');
  const { readdir } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const holders: string[] = [];
  const walk = async (dir: string): Promise<void> => {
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
  const cases: Array<[string | undefined, string, boolean]> = [
    ...['1', 'true', 'yes', 'on', 'TRUE'].map((value): [string, string, boolean] => [value, 'http://127.0.0.1:1324/', true]),
    ['1', 'http://10.0.0.1/', true],
    ['1', 'http://169.254.169.254/', true],
    ...['0', 'false', 'no', 'off', '', ' '].map((value): [string, string, boolean] => [value, 'http://127.0.0.1:1/', false]),
    [undefined, 'http://127.0.0.1:1/', false],
    [undefined, 'http://api.localhost:1/', false],
  ];
  for (const [value, url, allowed] of cases) {
    await withEnv('DSH_WEB_HTTP_ALLOW_PRIVATE', value, async () => {
      const seen: PinnedFetchOptions[] = [];
      let requested = false;
      const provider = providerWith(async (_url, init) => {
        requested = true;
        seen.push(init);
        return textResponse(allowed ? 'local debug' : 'internal');
      });
      if (allowed) {
        const result = await provider.fetch({ url });
        assert.equal(result.body.content, 'local debug', `${JSON.stringify(value)} 逃生门下 ${url} 应放行`);
        assert.equal(seen[0].addresses, undefined, `${url} 在逃生门下没有可钉的地址`);
      } else {
        await assert.rejects(
          () => provider.fetch({ url }),
          (error) => caughtError(error).code === 'WEB_PRIVATE_URL',
          `${JSON.stringify(value)} 关逃生门后 ${url} 应被拦`,
        );
        assert.equal(requested, false, `${JSON.stringify(value)} ${url} 被拦后不许发`);
      }
    });
  }
}

export async function b7PinnedLookupAndTransport() {
  const captured = fakeRequest();
  await fetchPinned('http://example.com/', { addresses: [{ address: '93.184.216.34', family: 4 }], request: captured.request });
  const { lookup } = captured.options;
  assert.ok(lookup !== undefined, '钉住的 fetchPinned 必须设置 lookup');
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
  const agent = captured.options.agent;
  assert.ok(agent instanceof http.Agent, '默认路径必须自带 agent');
  assert.equal((agent as http.Agent & { keepAlive: boolean }).keepAlive, false, '每次新建 keepAlive 关闭的 agent');
  assert.equal(captured.ended, true);

  const secure = fakeRequest();
  await fetchPinned('https://example.com:8443/x', { addresses: [{ address: '93.184.216.34', family: 4 }], request: secure.request });
  assert.equal(secure.options.port, 8443);
  const secureAgent = secure.options.agent;
  assert.ok(secureAgent instanceof https.Agent);
  assert.equal((secureAgent as https.Agent & { keepAlive: boolean }).keepAlive, false, 'https 也必须每次新建 keepAlive 关闭的 agent');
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
    (error) => caughtError(error).name === 'AbortError',
  );
  assert.equal(skipped.calls, 0, '已取消的信号不许开 socket');

  const stalled = Object.assign(new Readable({ read() {} }), { statusCode: 200, headers: {} }) as unknown as IncomingMessage;
  const controller = new AbortController();
  let destroyedWith: Error | undefined;
  stalled.destroy = ((reason: Error) => {
    destroyedWith = reason;
    stalled.emit('error', reason);
  }) as typeof stalled.destroy;
  const pending = fetchPinned('http://example.com/', {
    addresses: [{ address: '93.184.216.34', family: 4 }],
    signal: controller.signal,
    request: fakeRequest(stalled).request,
  });
  const response = await pending;
  controller.abort(new DOMException('stop', 'AbortError'));
  assert.ok(response.body !== null, '响应必须带正文');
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
  const { routes, state } = managementRoutes({ now: steppedClock() });
  await withManagementServer(routes, async (server) => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ['/dsh-reach/health', { providerId: 'keenable', capability: 'search' }],
      ['/dsh-reach/quotas', { providerIds: [] }],
    ];
    const post = async (path: string, body: unknown, status: number): Promise<ManagementPayload> => {
      const response = await fetch(`${server.origin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: server.origin, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, status, `${path} 的状态码`);
      return payloadOf(response);
    };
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
    const quotas = await post('/dsh-reach/quotas', { providerIds: [] }, 200);
    assert.equal(quotas.ok, true);
    const method = await fetch(`${server.origin}/dsh-reach/health`, { method: 'GET' });
    assert.equal(method.status, 405, '非 POST 一律 405');
  });
  assert.ok(state.calls > 0, '每条路由都要真的调用 admit');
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
    (error) => caughtError(error).code === 'WEB_PRIVATE_URL',
  );
  assert.equal(requested, false, '解析到私网后一次都不许发');
}

export async function c16RedirectChain() {
  let origin: string | undefined;
  await withLoopback(
    (request, response) => {
      const hop = Number(/(\d+)/u.exec(new URL(request.url ?? '/', 'http://127.0.0.1').pathname)?.[1] ?? 0);
      if (hop < 4) {
        assert.ok(origin !== undefined, '回环服务地址尚未就绪');
        response.writeHead(302, { location: `${origin}/h${hop + 1}` });
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html><body>final page</body></html>');
    },
    async (server) => {
      const base = server.origin;
      origin = base;
      await withEnv('DSH_WEB_HTTP_ALLOW_PRIVATE', '1', async () => {
        const provider = new HttpFetchProvider({ settings: () => httpSettings({ requestTimeoutMs: 5_000 }), lookup: PUBLIC_LOOKUP });
        const result = await provider.fetch({ url: `${base}/h1` });
        assert.equal(result.statusCode, 200);
        assert.match(result.body.content, /final page/u);
        assert.equal(result.url, `${base}/h4`);
      });
    },
  );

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
    (error) => caughtError(error).code === 'WEB_PRIVATE_URL',
  );
  assert.equal(index, 1, '第二跳不许发');
  assert.equal(body.cancelled, 1, '抛错前必须先取消重定向正文');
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
    (error) => caughtError(error).code === 'WEB_PRIVATE_URL',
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
  assert.equal(await (response as typeof response & { text(): Promise<string> }).text(), 'via host');
}

async function checkAnySearchTransports() {
  const requests: string[] = [];
  const unexpected = () => {
    requests.push('direct');
    throw new Error('direct transport disabled');
  };
  const plain = http.request;
  const secure = https.request;
  Object.defineProperty(http, 'request', { configurable: true, writable: true, value: unexpected });
  Object.defineProperty(https, 'request', { configurable: true, writable: true, value: unexpected });
  try {
    for (const allowPrivateHttp of ['0', '1']) {
      await withEnv('DSH_WEB_HTTP_ALLOW_PRIVATE', allowPrivateHttp, async () => {
        for (const anysearchFetchEnabled of [false, true]) {
          const { fetch } = mountPlugin({
            config: {
              httpEnabled: false,
              fetchMode: 'fast',
              fetchOrder: 'http,anysearch',
              anysearchEnabled: true,
              anysearchFetchEnabled,
              keenableEnabled: false,
              tavilyEnabled: false,
              exaEnabled: false,
              firecrawlEnabled: false,
              tinyfishEnabled: false,
              crawl4aiEnabled: false,
              zhihuEnabled: false,
            },
            credentials: { resolve: async () => undefined },
          });
          const auto = fetch.get('auto');
          assert.ok(auto?.fetch);
          const get = auto.fetch.bind(auto);
          const publicUrl = 'https://93.184.216.34/transport-check';
          for (const url of ['http://127.0.0.1/private', 'https://127.0.0.1/private', publicUrl]) {
            const allowed = anysearchFetchEnabled && url === publicUrl;
            const { calls } = await withRecordingFetch(
              async () => {
                const pending = get({ url });
                if (allowed) assert.equal((await pending).url, publicUrl);
                else {
                  const code = anysearchFetchEnabled ? 'WEB_PRIVATE_URL' : 'WEB_PROVIDER_UNAVAILABLE';
                  await assert.rejects(pending, (error) => caughtError(error).code === code);
                }
              },
              {
                responder: () =>
                  Response.json({
                    code: 0,
                    data: { url, content: 'Synthetic article with enough visible text for the cloud page check.' },
                  }),
              },
            );
            assert.deepEqual(requests, [], 'disabled HTTP must not contact the target via either transport');
            assert.deepEqual(
              calls.map((call) => call.url),
              allowed ? ['https://api.anysearch.com/v1/extract'] : [],
            );
          }
        }
      });
    }
  } finally {
    Object.defineProperty(https, 'request', { configurable: true, writable: true, value: secure });
    Object.defineProperty(http, 'request', { configurable: true, writable: true, value: plain });
  }
}

export async function c21PrivateRefusalStopsTheFetchChain() {
  await checkAnySearchTransports();
  const tracker = { lookups: 0, network: 0, cloud: 0 };
  const router = trackedFetchRouter(tracker, [{ address: '127.0.0.1', family: 4 }]);
  await assert.rejects(
    () => router.fetch({ url: 'https://internal.example/' }),
    (error) => {
      const failure = caughtError(error);
      return failure.code === 'WEB_PRIVATE_URL' && failure.message.includes('127.0.0.1') && isRecoverable(error) === false;
    },
  );
  assert.deepEqual(tracker, { lookups: 1, network: 0, cloud: 0 }, '私网校验后仍然发网或换下一家');
}

export async function c22FetchEntryRejectsLiterals() {
  const cases: Array<[string, string, string, number]> = [
    ['http://127.0.0.1:1/', '127.0.0.1', '127.0.0.1', 0],
    ['http://10.0.0.1/', '10.0.0.1', '10.0.0.1', 0],
    ['http://169.254.169.254/latest/meta-data/', '169.254.169.254', '169.254.169.254', 0],
    ['http://localhost/', 'localhost', 'localhost', 0],
    ['http://api.localhost:1/', 'api.localhost', 'api.localhost', 0],
  ];
  for (const [url, host, address, expectedLookups] of cases) {
    const tracker = { lookups: 0, network: 0, cloud: 0 };
    const router = trackedFetchRouter(tracker, [{ address, family: 4 }]);
    await assert.rejects(
      () => router.fetch({ url }),
      (error) => {
        const failure = caughtError(error);
        return failure.code === 'WEB_PRIVATE_URL' && failure.message.includes(address);
      },
      `${url} 必须拒且点名 ${host} 的私网地址`,
    );
    assert.deepEqual(tracker, { lookups: expectedLookups, network: 0, cloud: 0 }, `${url} 校验前后发生了网络请求或后端调用`);
  }
  const tracker = { lookups: 0, network: 0, cloud: 0 };
  const router = trackedFetchRouter(tracker, await PUBLIC_LOOKUP());
  const result = await router.fetch({ url: 'https://example.com/page' });
  assert.equal(result.url, 'https://example.com/page');
  assert.deepEqual(tracker, { lookups: 1, network: 1, cloud: 0 }, '公网 URL 没有只走直接 HTTP');
}

export async function c127RequestJSONPublicCheckIsOptIn() {
  const hits: string[] = [];
  await withLoopback(
    (request, response) => {
      assert.ok(request.url !== undefined, '回环请求必须带 URL');
      hits.push(request.url);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
    },
    async (server) => {
      await assert.rejects(
        () => requestJSON(`${server.origin}/asserted`, { assertPublic: true }),
        (error) => {
          const failure = caughtError(error);
          return failure.code === 'WEB_PRIVATE_URL' && failure.message.includes('127.0.0.1') && isRecoverable(error) === false;
        },
        '开了 assertPublic 的回环地址必须报 WEB_PRIVATE_URL，且属于终止类',
      );
      assert.deepEqual(hits, [], '开了 assertPublic 的请求一个字节都不许发到回环地址');

      await assert.rejects(
        () => requestText(`${server.origin}/asserted`, { assertPublic: true }),
        (error) => caughtError(error).code === 'WEB_PRIVATE_URL',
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
        (error) => caughtError(error).code === 'WEB_INVALID_URL',
        '开了 assertPublic 时非法地址要报 WEB_INVALID_URL，不能漏出没有错误码的 TypeError',
      );
    },
  );
}

function anysearchSettings(baseURL: string): AnySearchSettings {
  return {
    anysearch: { enabled: true, baseURL, cleanContent: false },
    languageRouting: false,
    requestTimeoutMs: 5_000,
    maxSnippetChars: 4_000,
    maxFetchChars: 200_000,
  };
}

function anysearchProvider(baseURL: string, settings: AnySearchSettings = anysearchSettings(baseURL)) {
  return new AnySearchProvider({ settings: () => settings, resolveKey: async () => undefined });
}

function sendOversizeBody(response: ServerResponse, total: number, withContentLength: boolean) {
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
  await withLoopback(
    (request, response) => {
      response.on('error', () => {});
      const path = request.url;
      assert.ok(path !== undefined, '回环请求必须带 URL');
      if (path.startsWith('/small/v1/extract')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(extractBody);
        return;
      }
      if (path.startsWith('/small/v1/search')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(searchBody);
        return;
      }
      if (path.startsWith('/mid/')) {
        sendOversizeBody(response, 2_500_000, false);
        return;
      }
      if (path.startsWith('/large/')) {
        sendOversizeBody(response, 10_500_000, true);
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('{}');
    },
    async (server) => {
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
        (error) => {
          const failure = caughtError(error);
          return failure.code === 'WEB_FETCH_TOO_LARGE' && /exceeded 2000000 bytes/u.test(failure.message) && isRecoverable(error) === true;
        },
        '抓取路径 2 MB 到 10 MB 之间必须报 WEB_FETCH_TOO_LARGE 并允许回退',
      );
      await assert.rejects(
        () => mid.search({ query: 'example' }),
        (error) => {
          const failure = caughtError(error);
          return failure.code === 'WEB_INVALID_RESPONSE' && /exceeded 2000000 bytes/u.test(failure.message);
        },
        '搜索路径 2 MB 到 10 MB 之间必须报 WEB_INVALID_RESPONSE',
      );

      const large = anysearchProvider(`${server.origin}/large`);
      await assert.rejects(
        () => large.fetch({ url: 'https://example.com/page' }),
        (error) => {
          const failure = caughtError(error);
          return failure.code === 'WEB_FETCH_TOO_LARGE' && /exceeded 2000000 bytes/u.test(failure.message);
        },
        '超过 10 MB 的响应同样必须被 anysearch 预算拒绝',
      );
    },
  );
}

export async function c31DirectStatusPolicy() {
  const throwing = { 403: 'WEB_PROVIDER_ERROR', 429: 'WEB_RATE_LIMITED', 500: 'WEB_PROVIDER_ERROR', 503: 'WEB_PROVIDER_ERROR' };
  for (const [status, code] of Object.entries(throwing)) {
    const provider = providerWith(async () => textResponse('server error', Number(status)));
    await assert.rejects(
      () => provider.fetch({ url: 'https://example.com/error' }),
      (error) => {
        const failure = caughtError(error);
        return failure.code === code && failure.status === Number(status);
      },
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
    (error) => {
      const failure = caughtError(error);
      return failure.code === 'WEB_FETCH_TOO_LARGE' && /exceeded 5000000 bytes/u.test(failure.message);
    },
  );

  const smallEnough = providerWith(
    async () => new Response(byteStream(4_900_000), { status: 200, headers: { 'content-type': 'text/plain' } }),
    PUBLIC_LOOKUP,
    { maxFetchChars: 5_000_000 },
  );
  const accepted = await smallEnough.fetch({ url: 'https://large.example/' });
  assert.equal(accepted.body.content.length, 4_900_000, '5 MB 以下必须读完');

  await withFetch(
    async () => new Response(byteStream(10_000_001), { status: 200, headers: { 'content-type': 'application/json' } }),
    async () => {
      await assert.rejects(
        () => requestJSON('https://adapter.example/'),
        (error) => error instanceof ProviderRequestError && /exceeded 10000000 bytes/u.test(error.message),
      );
    },
  );
}

export async function d21SpaShellThresholds() {
  const shell = '<html><body><div id="root"></div><script src="/app.js"></script></body></html>';
  const shellProvider = providerWith(async () => htmlResponse(shell));
  await assert.rejects(
    () => shellProvider.fetch({ url: 'https://spa.example/' }),
    (error) => {
      const failure = caughtError(error);
      return failure.code === 'WEB_INVALID_RESPONSE' && /app shell/u.test(failure.message);
    },
  );

  const visible199 = `<html><body><div id="root">${'a'.repeat(199)}</div><script src="/app.js"></script></body></html>`;
  await assert.rejects(
    () => providerWith(async () => htmlResponse(visible199)).fetch({ url: 'https://spa.example/' }),
    (error) => caughtError(error).code === 'WEB_INVALID_RESPONSE',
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

export async function c70SigningSandboxRefusesHostReach(root = resolve('.')) {
  await assertNoRetiredAdapterPaths(root);
  return 'X/Twitter 与小红书专用适配器均不在工作树';
}

export async function retiredAdapterPathRegression() {
  const root = await mkdtemp(resolve(tmpdir(), 'dsh-retired-paths-'));
  const put = async (file: string): Promise<void> => {
    const path = resolve(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "export const label = 'x xhs providers/x.js tools/xhs/vm.ts';\n");
  };
  const build = () => {
    const compiled = import.meta.url.endsWith('.js');
    const ext = compiled ? '.js' : '.ts';
    const script = fileURLToPath(new URL(`../../scripts/check-build${ext}`, import.meta.url));
    const guard = new URL(`../lib/offline-guard${ext}`, import.meta.url).href;
    const args = compiled ? ['--import', guard, script] : ['--import', import.meta.resolve('tsx'), '--import', guard, script];
    return spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 10_000 });
  };
  try {
    for (const name of ['index', 'providers/bilibili', 'providers/xlsx', 'tools/xhsExtra/vm']) {
      await put(`src/${name}.ts`);
      await put(`dist/${name}.js`);
    }
    await put('dist/client.js');
    await assertNoRetiredAdapterPaths(root);
    await c70SigningSandboxRefusesHostReach(root);
    const clean = build();
    assert.equal(clean.status, 0, clean.stderr);

    const sources = ['src/providers/x.ts', 'src/providers/XHS.JS', 'src/tools/x/static/graphql.json'];
    const outputs = ['dist/tools/xhs/vm.ts', 'dist/providers/x.js', 'dist/providers/XhS.MJS'];
    for (const file of [...sources, ...outputs]) await put(file);
    await mkdir(resolve(root, 'src/tools/XhS'));
    const misses: string[] = [];
    const checkRows: Array<[string, (root: string) => Promise<unknown>, readonly string[]]> = [
      ['L2', () => assertNoRetiredAdapterPaths(root), sources],
      ['C70', c70SigningSandboxRefusesHostReach, ['src/providers/x.ts', 'src/providers/XHS.JS', 'src/tools/x', 'src/tools/XhS']],
    ];
    for (const [id, check, paths] of checkRows) {
      const message = await check(root).then(
        () => '',
        (error) => error.message,
      );
      for (const file of paths) if (!message.includes(file)) misses.push(`${id} ${file}`);
    }
    const dirty = build();
    assert.equal(dirty.status, 1, dirty.stderr);
    for (const file of [...sources, ...outputs]) {
      if (!dirty.stderr.includes(`${file} 仍`)) misses.push(`build ${file}`);
    }
    assert.deepEqual(misses, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function c589AnySearchInvalidEchoStopsFallback() {
  const target = 'https://93.184.216.34/start';
  const extract = 'https://api.anysearch.com/v1/extract';
  const ordinary = 'Synthetic article with enough visible text to pass the cloud page check.';
  const restricted = '访问受限。当前页面暂时无法访问，请联系站点管理员确认访问权限，或稍后再试。';
  async function run(data: unknown) {
    const { fetch } = mountPlugin({
      config: {
        httpEnabled: false,
        fetchMode: 'clean',
        cleanExtractProviders: 'anysearch,firecrawl',
        cleanFetchOrder: 'anysearch,firecrawl',
      },
      credentials: { resolve: async () => undefined },
    });
    const { calls, value } = await withRecordingFetch(
      async () => {
        const auto = fetch.get('auto');
        assert.ok(auto !== undefined && auto.fetch !== undefined, 'auto fetch provider 必须注册');
        const fetchPage = auto.fetch.bind(auto);
        try {
          await fetchPage({ url: target });
          return { code: 'success' };
        } catch (error) {
          const failure = caughtError(error);
          return { code: failure.code, message: failure.message, cause: failure.cause };
        }
      },
      {
        responder: (url) =>
          String(url) === extract
            ? Response.json({ code: 0, data })
            : Response.json({ success: true, data: { markdown: 'Synthetic fallback page. '.repeat(40) } }),
      },
    );
    return { ...value, requests: calls.map((call) => call.url) };
  }
  assert.deepEqual(await run({ url: target, title: 42, content: ordinary }), {
    code: 'success',
    requests: [extract, 'https://api.firecrawl.dev/v2/scrape'],
  });
  const challenge = await run({ url: target, content: restricted.repeat(2) });
  assert.equal(challenge.code, 'WEB_BLOCKED_URL');
  assert.ok(typeof challenge.message === 'string', '挑战页阻断必须带 message');
  assert.match(challenge.message, /challenge or login page/u);
  assert.deepEqual(challenge.requests, [extract]);
  for (const content of [ordinary, restricted]) {
    for (const url of ['https://93.184.216.34/other', 'https://[bad', 'ftp://93.184.216.34/start', 'http://127.0.0.1/', null, 42]) {
      const { code, message, cause, requests } = await run({ url, content });
      assert.deepEqual({ code, requests }, { code: 'WEB_BLOCKED_URL', requests: [extract] });
      assert.ok(cause !== undefined, '阻断错误必须带 cause');
      assert.ok(typeof message === 'string', '阻断错误必须带 message');
      assert.equal(cause.code, 'WEB_BLOCKED_URL');
      assert.doesNotMatch(message, /challenge|login|https?:\/\//iu);
      assert.match(message, /blocked by safety policy/u);
    }
  }
}

export async function c618CloudAccessGateStopsFallback() {
  type CloudCase = readonly [
    label: string,
    order: 'anysearch,firecrawl' | 'firecrawl,anysearch',
    firstResponse: () => Response,
    expectedUrls: readonly string[],
    expected: 'blocked' | 'success',
  ];
  const target = 'https://93.184.216.34/start';
  const anysearch = 'https://api.anysearch.com/v1/extract';
  const firecrawl = 'https://api.firecrawl.dev/v2/scrape';
  const finalMarker = 'FINAL_SYNTHETIC_ARTICLE_BODY';
  const finalBody = `${finalMarker}. Synthetic article with enough visible text to pass the cloud page check.`;
  const weakBody = 'Short weak page.';
  const challengeBody = 'Verify that you are human. Enable JavaScript and cookies to continue.';
  const loginBody = 'Please sign in to continue. Authentication required.';
  const shortChallenge = 'Just a moment';
  const shortLogin = '请先登录';
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const anysearchPage = (content: string) => json({ code: 0, data: { url: target, title: 'Synthetic title', content } });
  const firecrawlPage = (content: string, statusCode = 200) =>
    json({ success: true, data: { markdown: content, metadata: { url: target, statusCode } } });
  const anysearchError = (status: number) => json({ code: status, message: 'synthetic provider failure' }, status);
  const firecrawlError = (status: number) => json({ success: false, error: 'synthetic provider failure' }, status);
  const successResponse = (url: string) => {
    if (url === anysearch) return anysearchPage(finalBody);
    if (url === firecrawl) return firecrawlPage(finalBody);
    throw new Error(`unexpected cloud request: ${url}`);
  };
  const cases: readonly CloudCase[] = [
    ['云端挑战页', 'anysearch,firecrawl', () => anysearchPage(challengeBody), [anysearch], 'blocked'],
    ['云端登录墙', 'anysearch,firecrawl', () => anysearchPage(loginBody), [anysearch], 'blocked'],
    ['Firecrawl 目标 metadata 401', 'firecrawl,anysearch', () => firecrawlPage(finalBody, 401), [firecrawl], 'blocked'],
    ['Firecrawl 目标 metadata 403', 'firecrawl,anysearch', () => firecrawlPage(finalBody, 403), [firecrawl], 'blocked'],
    ['短挑战文本', 'anysearch,firecrawl', () => anysearchPage(shortChallenge), [anysearch], 'blocked'],
    ['短登录文本', 'anysearch,firecrawl', () => anysearchPage(shortLogin), [anysearch], 'blocked'],
    ['普通短弱正文', 'anysearch,firecrawl', () => anysearchPage(weakBody), [anysearch, firecrawl], 'success'],
    ['AnySearch API 401', 'anysearch,firecrawl', () => anysearchError(401), [anysearch, firecrawl], 'success'],
    ['AnySearch API 403', 'anysearch,firecrawl', () => anysearchError(403), [anysearch, firecrawl], 'success'],
    ['Firecrawl API 401', 'firecrawl,anysearch', () => firecrawlError(401), [firecrawl, anysearch], 'success'],
    ['Firecrawl API 403', 'firecrawl,anysearch', () => firecrawlError(403), [firecrawl, anysearch], 'success'],
    ['普通云端 API 500', 'anysearch,firecrawl', () => anysearchError(500), [anysearch, firecrawl], 'success'],
    ['目标 metadata 500', 'firecrawl,anysearch', () => firecrawlPage(finalBody, 500), [firecrawl, anysearch], 'success'],
  ];
  const credentials = { resolve: async () => undefined };
  for (const [label, order, firstResponse, expectedUrls, expected] of cases) {
    const { fetch } = mountPlugin({
      config: {
        httpEnabled: false,
        fetchMode: 'clean',
        cleanExtractProviders: order,
        cleanFetchOrder: order,
      },
      credentials,
    });
    const { calls } = await withRecordingFetch(
      async () => {
        const auto = fetch.get('auto');
        assert.ok(auto !== undefined && auto.fetch !== undefined, 'auto fetch provider 必须注册');
        const pending = auto.fetch({ url: target });
        if (expected === 'blocked') {
          await assert.rejects(pending, (error) => caughtError(error).code === 'WEB_BLOCKED_URL', `${label} 必须返回 WEB_BLOCKED_URL`);
          return;
        }
        const result = await pending;
        assert.equal(result.statusCode, 200, label);
        assert.ok(result.body.content.includes(finalMarker), label);
      },
      { responder: (url) => (url === expectedUrls[0] ? firstResponse() : successResponse(String(url))) },
    );
    assert.deepEqual(
      calls.map((call) => call.url),
      expectedUrls,
      `${label} 的云端请求顺序发生变化`,
    );
  }

  const guard = new CloudFetchGuard<{ url: string }, WebFetchResult>({
    settings: () => ({}),
  });
  const permit = { source: 'cloud-policy', state: { cloud: true } };
  const weakResult: WebFetchResult = {
    url: target,
    statusCode: 200,
    body: { kind: 'text', content: weakBody },
    truncated: false,
  };
  const shellResult: WebFetchResult = {
    url: target,
    statusCode: 200,
    body: {
      kind: 'html',
      content:
        '<html><body><div id="root"></div><script src="/app.js"></script><p>Ordinary client-rendered shell text without any access gate.</p></body></html>',
    },
    truncated: false,
  };
  const context = { provider: 'anysearch', capability: 'fetch', request: { url: target }, settings: {} } satisfies Parameters<
    typeof guard.commit
  >[2];
  const assertGuardInvalid = async (label: string, result: WebFetchResult, expectedProblem: string) => {
    assert.equal(cloudPageProblem(result), expectedProblem, `${label} 的导出消息发生变化`);
    await assert.rejects(
      () => guard.commit(permit, result, context),
      (error) => caughtError(error).code === 'WEB_INVALID_RESPONSE',
      `${label} 仍必须返回 WEB_INVALID_RESPONSE`,
    );
  };
  await assertGuardInvalid('普通短弱正文', weakResult, 'page body has only 16 visible characters');
  await assertGuardInvalid('普通 HTML 空壳', shellResult, 'page is an empty client-rendered shell');
  const clean: WebFetchResult = { ...weakResult, body: { kind: 'text', content: finalBody } };
  assert.equal(await guard.commit(permit, clean, context), clean);
  for (const suffix of ['?page=2', '#intro', '?', '#', '?token=synthetic']) {
    await assert.rejects(
      () => guard.commit(permit, { ...clean, url: target + suffix }, context),
      (error) => caughtError(error).code === 'WEB_BLOCKED_URL',
      '云端返回的网址须与请求遵守同一限制',
    );
  }
}

const CHECKS = {
  A9: a9HttpHelpersOwnTheWirePolicy,
  B1: b1EveryHopValidatesAndPins,
  B2: b2ValidationDnsFailureIsRejected,
  B3: b3RejectedRedirectsCancelTheirBodies,
  B5: b5AddressGuardTable,
  B6: b6EscapeHatchReleasesTheGuard,
  B7: b7PinnedLookupAndTransport,
  C12: c12ManagementRoutesTrustTheHost,
  C15: c15DnsRebindingIsRejected,
  C16: c16RedirectChain,
  C17: c17ValidationLookupFailureRejects,
  C19: c19HostProxyKeepsTheGuardWithoutThePin,
  C21: c21PrivateRefusalStopsTheFetchChain,
  C22: c22FetchEntryRejectsLiterals,
  C127: c127RequestJSONPublicCheckIsOptIn,
  C128: c128AnySearchResponseBudget,
  C31: c31DirectStatusPolicy,
  D20: d20TwoResponseCaps,
  D21: d21SpaShellThresholds,
  C70: c70SigningSandboxRefusesHostReach,
  C70Paths: retiredAdapterPathRegression,
  C280: c280ManagementTrustsSameOrigin,
  C281: c281TrustAdmitsAndResetsOnUnload,
  C282: c282LiteralPublicAddressPinsWithoutDns,
  C283: c283PinnedResponseKeepsMultiValueHeaders,
  C284: c284PinnedErrorRemovesAbortListener,
  C285: c285JoinUrlRefusesNonHttpBase,
  C286: c286DirectFetchRejectsNonHttpAndBinary,
  C287: c287DirectFetchClassifiesCancellationAndTimeout,
  C288: c288ResponseReadClassifiesThreeFailures,
  C289: c289AnySearchClassifiesThreeFailures,
  C290: c290RequestJsonUsesPinnedTransportWhenGuarded,
  C291: c291ToolSeamsRethrowCancellation,
  C292: c292ZhihuSupplementRethrowsCancellation,
  C293: c293RouterDeadlineRewritesToFetchTimeout,
  C294: c294OversizeResponseCancelsBeforeReading,
  C340: c340ProbeRejectsBeforeAnyExchange,
  C341: c341ProbeFetchCapability,
  C342: c342AutoSearchOrderAndRealtimeShortcuts,
  C343: c343RunnerSkipsWeakResultsAndReasons,
  C344: c344DirectFetchFallbackAndCancellation,
  C345: c345ManagementFailurePayloads,
  C346: c346ProbeTimeoutClassification,
  C510: c510RouterTitleAndSiteFetchRethrowsPlainErrors,
  C512: c512ManagementRoutesDisposeThroughInject,
  C544: c544ManagementRoutesRateLimitPerRoute,
  C545: c545QuotaReadingsStayCachedInsideTheWindow,
  C589: c589AnySearchInvalidEchoStopsFallback,
  C618: c618CloudAccessGateStopsFallback,
  C619: c619FetchTargetRejectionsDoNotTripBreaker,
  C620: c620CloudFetchAttributionAndZeroCallErrors,
};
const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runChecks(Object.entries(CHECKS), { failStream: 'error' });
}
