import assert from 'node:assert/strict';
import http from 'node:http';

import { joinURL, ProviderRequestError, readResponseText, requestJSON } from '../../../src/http.ts';
import { assertPublicHttpUrl, hostMatchesDomain, registrableDomain } from '../../../src/host.ts';
import { fetchPinned } from '../../../src/pinnedFetch.ts';
import { AutoFetchProvider } from '../../../src/providers/router.ts';
import { AnySearchClient, AnySearchClientError } from '../../../src/providers/anysearchClient.ts';
import { ZhihuProvider } from '../../../src/providers/zhihu.ts';
import { realtimeSearch } from '../../../src/realtime.ts';
import { createProbe } from '../../../src/probe.ts';
import { trustCheck } from '../../../src/trust.ts';
import type { RouteRequest } from '../../../src/trust.ts';
import { createWireSender } from '../../../src/tools/wire.ts';
import {
  abortLike,
  caughtError,
  erroringStream,
  fakeProvider,
  fakeRequest,
  incoming,
  providerWith,
  PUBLIC_LOOKUP,
  routerSettings,
  textResponse,
  trackedStream,
  trustContextFor,
  withFetch,
  type HttpFetchMock,
} from './harness.ts';

const routeRequest = (headers: RouteRequest['headers']): RouteRequest => ({ headers }) as RouteRequest;

export async function c280ManagementTrustsSameOrigin() {
  const open = trustCheck(trustContextFor(undefined));
  assert.equal(open(routeRequest({ host: 'dsh.example', origin: 'https://dsh.example' })), undefined, 'host 与 origin 一致时放行');
  assert.equal(
    open(routeRequest({ host: 'dsh.example', 'sec-fetch-site': 'same-origin' })),
    undefined,
    '没有 origin 时 sec-fetch-site=same-origin 放行',
  );
  assert.equal(open(routeRequest({ host: 'dsh.example', 'sec-fetch-site': 'none' })), undefined, '没有 origin 时 sec-fetch-site=none 放行');
  const refusals: Array<[string, RouteRequest['headers']]> = [
    ['没有 host', { origin: 'https://dsh.example' }],
    ['host 是空串', { host: '', origin: 'https://dsh.example' }],
    ['origin 是别的站点', { host: 'dsh.example', origin: 'https://evil.example' }],
    ['origin 不是合法 URL', { host: 'dsh.example', origin: '::not a url::' }],
    ['既没有 origin 也没有 sec-fetch-site', { host: 'dsh.example' }],
    ['sec-fetch-site 是跨站', { host: 'dsh.example', 'sec-fetch-site': 'cross-site' }],
    ['sec-fetch-site 是 same-site', { host: 'dsh.example', 'sec-fetch-site': 'same-site' }],
  ];
  for (const [label, headers] of refusals) {
    const refusal = open(routeRequest(headers));
    assert.equal(refusal?.status, 403, `${label} 必须按 403 拒`);
    assert.equal(refusal?.code, 'forbidden', `${label} 必须报 forbidden`);
  }
}

export async function c281TrustAdmitsAndResetsOnUnload() {
  const given: { decision: unknown } = { decision: { peer: {} } };
  const connection = { admit: () => given.decision };
  let dispose: (() => void) | undefined;
  const webContext: {
    get(name: string): unknown;
    plugin(spec: { apply(context: unknown): (() => void) | undefined }): unknown;
  } = {
    get(name: string) {
      return name === 'connection' ? connection : undefined;
    },
    plugin(spec) {
      dispose = spec.apply(webContext);
    },
  };
  const trust = trustCheck(webContext as unknown as Parameters<typeof trustCheck>[0]);
  assert.ok(typeof dispose === 'function', '认证插件必须交回卸载回调');
  const request = routeRequest({ host: 'dsh.example', origin: 'https://evil.example' });
  assert.equal(trust(request), undefined, '有认证插件时同源判定交给 admit，origin 不再参与');
  const decisionTable: Array<[unknown, number, string]> = [
    [{ rejection: 401 }, 401, 'unauthorized'],
    [{ rejection: 403 }, 403, 'forbidden'],
    [{ rejection: 503 }, 503, 'unavailable'],
    [{}, 503, 'unavailable'],
  ];
  for (const [decision, status, code] of decisionTable) {
    given.decision = decision;
    const refusal = trust(request);
    assert.equal(refusal?.status, status, JSON.stringify(decision));
    assert.equal(refusal?.code, code, JSON.stringify(decision));
  }
  given.decision = new Error('verification failed');
  assert.equal(trust(request)?.status, 503, 'admit 抛错按不可用拒，不许当成放行');
  given.decision = { peer: {} };
  dispose();
  const afterUnload = trust(routeRequest({ host: 'dsh.example', origin: 'https://dsh.example' }));
  assert.equal(afterUnload?.status, 503, '插件卸载后必须复位成 503，不许退回同源判定');
  assert.equal(afterUnload?.code, 'unavailable');
}

export async function c282LiteralPublicAddressPinsWithoutDns() {
  const lookups: string[] = [];
  const lookup = async (hostname: string) => {
    lookups.push(hostname);
    return [{ address: '10.0.0.9', family: 4 }];
  };
  assert.deepEqual(
    await assertPublicHttpUrl('https://93.184.216.34/page', { lookup, env: {} }),
    [{ address: '93.184.216.34', family: 4 }],
    '字面公网 IPv4 直接钉住',
  );
  assert.deepEqual(
    await assertPublicHttpUrl('https://[2606:4700::1111]/', { lookup, env: {} }),
    [{ address: '2606:4700::1111', family: 6 }],
    '字面公网 IPv6 直接钉住并带上 family',
  );
  assert.deepEqual(lookups, [], '字面地址一次 DNS 都不许查');
  await assert.rejects(
    () => assertPublicHttpUrl('https://[fc00::1]/', { lookup: async () => [], env: {} }),
    (error) => caughtError(error).code === 'WEB_PRIVATE_URL',
    '字面私网 IPv6 仍要拦',
  );

  assert.equal(hostMatchesDomain('::not a url::', 'example.com'), false, '非法 URL 的域名比对必须回 false');
  assert.equal(registrableDomain('::not a url::'), undefined, '非法 URL 取不到可注册域');
}

export async function c283PinnedResponseKeepsMultiValueHeaders() {
  const captured = fakeRequest(
    incoming({
      headers: { 'set-cookie': ['a=1', 'b=2'], 'x-single': 'one', 'x-skipped': undefined },
    }),
  );
  const response = await fetchPinned('http://example.com/', {
    addresses: [{ address: '93.184.216.34', family: 4 }],
    request: captured.request,
  });
  assert.deepEqual(response.headers.getSetCookie(), ['a=1', 'b=2'], 'set-cookie 这类多值头必须逐个 append，不能压成一个');
  assert.equal(response.headers.get('x-single'), 'one');
  assert.equal(response.headers.get('x-skipped'), null, 'undefined 的头直接跳过');
}

export async function c284PinnedErrorRemovesAbortListener() {
  const controller = new AbortController();
  let removed = 0;
  const remove: AbortSignal['removeEventListener'] = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.removeEventListener = (
    type: string,
    callback: EventListener | EventListenerObject,
    options?: EventListenerOptions | boolean,
  ) => {
    removed += 1;
    remove(type, callback, options);
  };
  const failingRequest: typeof http.request = (
    _options: http.RequestOptions | string | URL,
    _optionsOrCallback?: http.RequestOptions | ((response: http.IncomingMessage) => void),
    _callback?: (response: http.IncomingMessage) => void,
  ) => {
    const request = new http.ClientRequest({
      protocol: 'http:',
      hostname: 'example.com',
      path: '/',
      createConnection: () => null,
    });
    request.end = () => {
      setImmediate(() => request.emit('error', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })));
      return request;
    };
    return request;
  };
  await assert.rejects(
    () =>
      fetchPinned('http://example.com/', {
        addresses: [{ address: '93.184.216.34', family: 4 }],
        signal: controller.signal,
        request: failingRequest,
      }),
    (error) => caughtError(error).code === 'ECONNRESET',
  );
  assert.equal(removed, 1, '错误路径必须把 abort 监听摘掉，否则每个失败请求都留一个监听器');
  controller.abort();
  assert.equal(removed, 1, '摘掉之后再 abort 不许再摘一次');
}

export async function c285JoinUrlRefusesNonHttpBase() {
  for (const baseURL of ['not-a-url', 'ftp://example.com/v1', '  ']) {
    assert.throws(
      () => joinURL(baseURL, '/v1/search'),
      (error) => error instanceof ProviderRequestError && /invalid base URL/u.test(error.message) && error.provider === 'web-search-router',
      `${JSON.stringify(baseURL)} 必须在拼 URL 前就拒`,
    );
  }
  assert.equal(joinURL('https://api.example.com/', 'v1/search'), 'https://api.example.com/v1/search', '结尾斜杠照旧合并');
  assert.equal(joinURL('  https://api.example.com///  ', '/v1/search'), 'https://api.example.com/v1/search');
}

export async function c286DirectFetchRejectsNonHttpAndBinary() {
  let during = 0;
  const provider = providerWith(async () => {
    during += 1;
    return textResponse('never sent');
  });
  for (const url of ['/relative/path', 'example.com/page', '']) {
    await assert.rejects(
      () => provider.fetch({ url }),
      (error) => {
        const failure = caughtError(error);
        return failure.code === 'WEB_INVALID_URL' && /absolute HTTP\(S\) URL/u.test(failure.message);
      },
      `${JSON.stringify(url)} 必须报 WEB_INVALID_URL`,
    );
  }
  assert.equal(during, 0, '非法 URL 必须在发送前拦截，零请求');

  const binary = { cancelled: 0 };
  const binaryProvider = providerWith(
    async () => new Response(trackedStream(binary, new Uint8Array([1, 2, 3])), { status: 200, headers: { 'content-type': 'image/png' } }),
  );
  await assert.rejects(
    () => binaryProvider.fetch({ url: 'https://img.example/a.png' }),
    (error) => {
      const failure = caughtError(error);
      return failure.code === 'WEB_UNSUPPORTED_CONTENT_TYPE' && /image\/png/u.test(failure.message);
    },
  );
  assert.equal(binary.cancelled, 1, '不支持的内容类型必须先取消正文再抛');
}

export async function c290RequestJsonUsesPinnedTransportWhenGuarded() {
  const lookups: string[] = [];
  const captured = fakeRequest(incoming({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"pinned":true}' }));
  const originalRequest = http.request;
  http.request = captured.request;
  try {
    const { data, response } = await requestJSON('http://pinned.example/page', {
      assertPublic: true,
      lookup: async (hostname) => {
        lookups.push(hostname);
        return [{ address: '93.184.216.34', family: 4 }];
      },
      timeoutMs: 5_000,
    });
    assert.deepEqual(data, { pinned: true });
    assert.equal(response.status, 200);
    assert.deepEqual(lookups, ['pinned.example']);
    assert.equal(captured.calls, 1, '校验过地址之后必须改走 fetchPinned，不再交给宿主 fetch');
    assert.equal(captured.ended, true);
    const { lookup } = captured.options;
    assert.ok(lookup !== undefined, '校验过地址之后必须设置钉住的 lookup');
    assert.deepEqual(
      await new Promise((accept, reject) =>
        lookup('pinned.example', { all: true }, (error, value) => (error ? reject(error) : accept(value))),
      ),
      [{ address: '93.184.216.34', family: 4 }],
      '连接必须用这一轮校验过的地址',
    );
  } finally {
    http.request = originalRequest;
  }
}

export async function c287DirectFetchClassifiesCancellationAndTimeout() {
  const caller = new AbortController();
  const late = new AbortController();
  const rows: Array<{
    name: string;
    url: string;
    signal?: AbortSignal;
    fetchImpl: HttpFetchMock;
    overrides?: Record<string, unknown>;
    hang?: boolean;
    code: string;
    pattern: RegExp;
  }> = [
    {
      name: '调用方取消必须报 WEB_ABORTED，不许报成超时或上游错误',
      url: 'https://slow.example/',
      signal: caller.signal,
      fetchImpl: async () => {
        caller.abort(abortLike());
        throw new Error('socket closed');
      },
      code: 'WEB_ABORTED',
      pattern: /HTTP fetch aborted/u,
    },
    {
      name: '预算到点必须报 WEB_FETCH_TIMEOUT 并写清预算',
      url: 'https://slow.example/',
      fetchImpl: (_url, init) =>
        new Promise<Response>((_accept, reject) => {
          const signal = init.signal;
          assert.ok(signal !== undefined, '直接抓取超时测试必须传入取消信号');
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError')), { once: true });
        }),
      overrides: { requestTimeoutMs: 20 },
      hang: true,
      code: 'WEB_FETCH_TIMEOUT',
      pattern: /HTTP fetch timed out after \d+ ms \(provider http, budget 20 ms\)/u,
    },
    {
      name: '读正文期间被取消也必须归到 WEB_ABORTED，不许降级成上游错误',
      url: 'https://slow.example/',
      signal: late.signal,
      fetchImpl: async () => {
        const body = new ReadableStream({
          start(controller) {
            late.abort(abortLike());
            controller.error(new Error('socket closed'));
          },
        });
        return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
      },
      code: 'WEB_ABORTED',
      pattern: /HTTP fetch aborted/u,
    },
    {
      name: '既不是取消也不是超时的抓取失败必须带上真正原因',
      url: 'https://broken.example/',
      fetchImpl: async () => {
        throw new Error('socket hang up');
      },
      code: 'WEB_PROVIDER_ERROR',
      pattern: /HTTP fetch failed: socket hang up/u,
    },
    {
      name: '传输层回 undefined 时按缺响应收口，错误消息不再借 TypeError 原文',
      url: 'https://empty.example/',
      fetchImpl: async () => undefined,
      code: 'WEB_PROVIDER_ERROR',
      pattern: /HTTP fetch produced no response/u,
    },
  ];
  for (const row of rows) {
    const provider = providerWith(row.fetchImpl, PUBLIC_LOOKUP, row.overrides ?? {});
    const keepAlive = row.hang ? setTimeout(() => {}, 5_000) : undefined;
    try {
      await assert.rejects(
        () => provider.fetch({ url: row.url }, row.signal),
        (error) => {
          const failure = caughtError(error);
          return failure.code === row.code && row.pattern.test(failure.message);
        },
        row.name,
      );
    } finally {
      if (keepAlive !== undefined) clearTimeout(keepAlive);
    }
  }
}

export async function c288ResponseReadClassifiesThreeFailures() {
  const cancelled = new AbortController();
  cancelled.abort(abortLike());
  const timedOut = new AbortController();
  timedOut.abort(new DOMException('timed out', 'TimeoutError'));
  type ReadFailureOptions = NonNullable<Parameters<typeof readResponseText>[1]>;
  const rows: Array<[string, string, ReadFailureOptions, string, RegExp]> = [
    ['调用方取消必须报 WEB_ABORTED', 'socket closed', { signal: cancelled.signal }, 'WEB_ABORTED', /Probe read aborted/u],
    [
      '内部超时必须在文案里带 after N ms',
      'socket closed',
      { timeoutSignal: timedOut.signal, timeoutMs: 40, timeoutCode: 'WEB_FETCH_TIMEOUT' },
      'WEB_FETCH_TIMEOUT',
      /Probe read timed out after 40 ms/u,
    ],
    ['其他读失败必须带上真正原因', 'boom', {}, 'WEB_PROVIDER_ERROR', /Probe read response read failed: boom/u],
  ];
  for (const [name, failure, options, code, pattern] of rows) {
    await assert.rejects(
      () =>
        readResponseText(
          { headers: new Headers(), status: 200, body: erroringStream(new Error(failure)) },
          { provider: 'Probe', operation: 'read', ...options },
        ),
      (error) => {
        const failure = caughtError(error);
        return failure instanceof ProviderRequestError && failure.code === code && pattern.test(failure.message);
      },
      name,
    );
  }
}

export async function c289AnySearchClassifiesThreeFailures() {
  const client = new AnySearchClient({ baseURL: 'https://anysearch.example', resolveApiKey: async () => undefined, timeoutMs: 50 });
  type AnySearchFailureRow = [
    string,
    boolean,
    (controller: AbortController | undefined) => typeof globalThis.fetch,
    AnySearchClientError['kind'],
    RegExp,
  ];
  const rows: AnySearchFailureRow[] = [
    [
      '调用方取消必须保持 aborted 分类',
      true,
      (controller) => async () => {
        assert.ok(controller !== undefined, '取消场景必须创建 AbortController');
        controller.abort(abortLike());
        throw new Error('socket closed');
      },
      'aborted',
      /AnySearch search aborted/u,
    ],
    [
      '内部超时必须单独归类，不许混成上游错误',
      false,
      () =>
        (_url: Parameters<typeof globalThis.fetch>[0], init: RequestInit = {}) =>
          new Promise<Response>((_accept, reject) => {
            const signal = init.signal;
            assert.ok(signal !== undefined && signal !== null, 'AnySearch 超时测试必须传入取消信号');
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      'timeout',
      /AnySearch search timed out after 50 ms/u,
    ],
    [
      '其他失败必须归到 provider',
      false,
      () => async () => {
        throw new TypeError('network down');
      },
      'provider',
      /network down/u,
    ],
  ];
  for (const [name, useController, makeFetch, kind, pattern] of rows) {
    const controller = useController ? new AbortController() : undefined;
    await withFetch(makeFetch(controller), async () => {
      await assert.rejects(
        () => client.search({ query: 'probe' }, controller?.signal),
        (error) => error instanceof AnySearchClientError && error.kind === kind && pattern.test(error.message),
        name,
      );
    });
  }
}

export async function c291ToolSeamsRethrowCancellation() {
  const wireAbort = new AbortController();
  const wire = createWireSender(
    {
      abortMessage: 'Wire request cancelled',
      errorPrefix: 'wire: ',
      networkCode: 'WIRE_NETWORK',
      errorClass: Error as unknown as Parameters<typeof createWireSender>[0]['errorClass'],
      os: 'windows',
    },
    async () => {
      wireAbort.abort(abortLike());
      throw abortLike('socket closed');
    },
  );
  await assert.rejects(
    () => wire.send({ url: 'https://wire.example/api', headers: [] }, { signal: wireAbort.signal, os: 'windows' }),
    (error) => {
      const failure = caughtError(error);
      return failure.code === 'WEB_ABORTED' && /Wire request cancelled/u.test(failure.message);
    },
    'wire 通道的取消必须原样上抛成 WEB_ABORTED',
  );

  const pre = new AbortController();
  pre.abort(abortLike());
  let sent = 0;
  await withFetch(
    async () => {
      sent += 1;
      throw new Error('must not send');
    },
    async () => {
      await assert.rejects(
        () => realtimeSearch('上海天气', { requestTimeoutMs: 5_000 }, pre.signal),
        (error) => {
          const failure = caughtError(error);
          return failure.code === 'WEB_ABORTED' && /Web search aborted/u.test(failure.message);
        },
        '实时查询入口先看取消，不许先花上游请求',
      );
    },
  );
  assert.equal(sent, 0, '预取消必须在发送前拦截，零请求');

  const during = new AbortController();
  await withFetch(
    async () => {
      during.abort(abortLike());
      throw new Error('socket closed');
    },
    async () => {
      await assert.rejects(
        () => realtimeSearch('上海天气', { requestTimeoutMs: 5_000 }, during.signal),
        (error) => caughtError(error).code === 'WEB_ABORTED',
        '上游请求中途被取消也要变成 WEB_ABORTED，不许吞成"没结果"',
      );
    },
  );
}

export async function c292ZhihuSupplementRethrowsCancellation() {
  const controller = new AbortController();
  let calls = 0;
  await withFetch(
    async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ Code: 0, Data: { Items: [{ Url: 'https://www.zhihu.com/question/1', Title: '问题一' }] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      controller.abort(abortLike());
      throw new Error('socket closed');
    },
    async () => {
      const provider = new ZhihuProvider({
        settings: () => ({
          zhihu: { enabled: true, baseURL: 'https://developer.zhihu.example', apiKeyEnv: 'ZHIHU_KEY', includeMetadata: false },
          languageRouting: false,
          requestTimeoutMs: 5_000,
          maxSnippetChars: 400,
        }),
        resolveKey: async () => 'probe-key',
      });
      await assert.rejects(
        () => provider.search({ query: '如何评价知乎的搜索补足', maxResults: 3 }, controller.signal),
        (error) => caughtError(error).code === 'WEB_ABORTED',
        '站内补足的取消必须上抛，不许被吞成"补不到"',
      );
      assert.equal(calls, 2, '一次全网搜索加一次站内补足');
    },
  );
}

export async function c293RouterDeadlineRewritesToFetchTimeout() {
  const calls: string[] = [];
  const slow = fakeProvider('http', {
    fetchImpl: (request, signal) => {
      calls.push(request.url);
      return new Promise<never>((_accept, reject) => {
        assert.ok(signal !== undefined, 'AutoFetch 截止时间测试必须传入取消信号');
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError')), { once: true });
      });
    },
  });
  const router = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http'], requestTimeoutMs: 100 }),
    providers: { http: slow },
  });
  const startedAt = Date.now();
  await assert.rejects(
    () => router.fetch({ url: 'https://slow.example/' }),
    (error) => {
      const failure = caughtError(error);
      return failure.code === 'WEB_FETCH_TIMEOUT' && /internal deadline 300 ms/u.test(failure.message);
    },
    '内部截止时间到点必须改写成 WEB_FETCH_TIMEOUT 并点明是内部预算',
  );
  assert.deepEqual(calls, ['https://slow.example/'], '只试一次就该到点');
  assert.ok(Date.now() - startedAt < 10_000, '预算必须真的兜住时间');
}

export async function c294OversizeResponseCancelsBeforeReading() {
  const prechecked = { cancelled: 0 };
  await assert.rejects(
    () =>
      readResponseText({
        headers: new Headers({ 'content-length': '10000001' }),
        status: 200,
        body: trackedStream(prechecked, new Uint8Array([1])),
      }),
    (error) => error instanceof ProviderRequestError && /exceeded 10000000 bytes/u.test(error.message),
    'content-length 就说超了，必须先取消正文',
  );
  assert.equal(prechecked.cancelled, 1);

  const streamed = { cancelled: 0 };
  await assert.rejects(
    () => readResponseText({ headers: new Headers(), status: 200, body: trackedStream(streamed, new Uint8Array(64)) }, { maxBytes: 8 }),
    (error) => error instanceof ProviderRequestError && /exceeded 8 bytes/u.test(error.message),
    '读到超限也要先取消再抛',
  );
  assert.equal(streamed.cancelled, 1);
}

export async function c340ProbeRejectsBeforeAnyExchange() {
  const exchanged: string[] = [];
  const exchange = (label: string) => async () => {
    exchanged.push(label);
    return { sources: [] };
  };
  const probe = createProbe({
    providers: {
      disabled: { available: () => false },
      sleeping: { available: () => true, ready: async () => false },
      notReady: {
        available: () => true,
        ready: async () => {
          throw new Error('credential store exploded');
        },
        search: exchange('notReady'),
      },
      noSearch: { available: () => true, ready: async () => true, fetch: async () => ({ statusCode: 200 }) },
      noFetch: { available: () => true, ready: async () => true, search: exchange('noFetch') },
    },
    settings: () => ({ requestTimeoutMs: 5_000 }),
  });
  const rows: Array<[string, string, unknown, string | undefined, RegExp?]> = [
    ['未知 provider 必须拒', 'ghost', 'search', 'WEB_PROVIDER_UNAVAILABLE'],
    ['禁用的 provider 必须拒', 'disabled', 'search', 'WEB_PROVIDER_UNAVAILABLE'],
    ['就绪检查不过的 provider 必须拒', 'sleeping', 'search', 'WEB_PROVIDER_UNAVAILABLE'],
    ['就绪检查抛错要原样漏出去，不许吞成假成功', 'notReady', 'search', undefined, /credential store exploded/u],
    ['不支持 search 的 provider 必须拒', 'noSearch', 'search', 'WEB_PROVIDER_UNAVAILABLE'],
    ['不支持 fetch 的 provider 必须拒', 'noFetch', 'fetch', 'WEB_PROVIDER_UNAVAILABLE'],
    ['未知能力必须按 bad-request 拒', 'noFetch', 'upload', 'bad-request'],
  ];
  for (const [name, id, capability, code, pattern] of rows) {
    await assert.rejects(
      () => probe(id, capability),
      (error) => {
        const failure = caughtError(error);
        return pattern ? pattern.test(failure.message) : failure.code === code;
      },
      name,
    );
  }
  assert.deepEqual(exchanged, [], '全部拦截必须发生在真实交换之前，零发送');
}
