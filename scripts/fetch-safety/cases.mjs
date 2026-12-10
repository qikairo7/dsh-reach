import assert from 'node:assert/strict';
import http from 'node:http';

import { joinURL, ProviderRequestError, readResponseText, requestJSON } from '../../src/http.ts';
import { assertPublicHttpUrl, githubFetchTarget, hostMatchesDomain, registrableDomain } from '../../src/host.ts';
import { fetchPinned } from '../../src/pinnedFetch.ts';
import { AutoFetchProvider } from '../../src/providers/router.ts';
import { AnySearchClient, AnySearchClientError } from '../../src/providers/anysearchClient.ts';
import { BilibiliProvider } from '../../src/providers/bilibili.ts';
import { ZhihuProvider } from '../../src/providers/zhihu.ts';
import { SiliconFlowEmbeddings } from '../../src/embeddings.ts';
import { realtimeSearch } from '../../src/realtime.ts';
import { createProbe } from '../../src/probe.ts';
import { trustCheck } from '../../src/trust.ts';
import { authorityBoost } from '../../src/authority.ts';
import { createWireSender, WIRE_CONFIGS } from '../../src/tools/wire.ts';
import {
  abortLike,
  erroringStream,
  fakeRequest,
  incoming,
  providerWith,
  PUBLIC_LOOKUP,
  routerSettings,
  textResponse,
  trackedStream,
  trustContextFor,
} from './harness.mjs';

export async function c280ManagementTrustsSameOrigin() {
  const request = (headers) => ({ headers });
  const open = trustCheck(trustContextFor(undefined));
  assert.equal(open(request({ host: 'dsh.example', origin: 'https://dsh.example' })), undefined, 'host 与 origin 一致时放行');
  assert.equal(
    open(request({ host: 'dsh.example', 'sec-fetch-site': 'same-origin' })),
    undefined,
    '没有 origin 时 sec-fetch-site=same-origin 放行',
  );
  assert.equal(open(request({ host: 'dsh.example', 'sec-fetch-site': 'none' })), undefined, '没有 origin 时 sec-fetch-site=none 放行');
  const refusals = [
    ['没有 host', { origin: 'https://dsh.example' }],
    ['host 是空串', { host: '', origin: 'https://dsh.example' }],
    ['origin 是别的站点', { host: 'dsh.example', origin: 'https://evil.example' }],
    ['origin 不是合法 URL', { host: 'dsh.example', origin: '::not a url::' }],
    ['既没有 origin 也没有 sec-fetch-site', { host: 'dsh.example' }],
    ['sec-fetch-site 是跨站', { host: 'dsh.example', 'sec-fetch-site': 'cross-site' }],
    ['sec-fetch-site 是 same-site', { host: 'dsh.example', 'sec-fetch-site': 'same-site' }],
  ];
  for (const [label, headers] of refusals) {
    const refusal = open(request(headers));
    assert.equal(refusal?.status, 403, `${label} 必须按 403 拒`);
    assert.equal(refusal?.code, 'forbidden', `${label} 必须报 forbidden`);
  }
}

export async function c281TrustAdmitsAndResetsOnUnload() {
  const given = { decision: { peer: {} } };
  const connection = { admit: () => given.decision };
  let dispose;
  const webContext = {
    get(name) {
      return name === 'connection' ? connection : undefined;
    },
    plugin(spec) {
      dispose = spec.apply(webContext);
    },
  };
  const trust = trustCheck(webContext);
  assert.equal(typeof dispose, 'function', '认证插件必须交回卸载回调');
  const request = { headers: { host: 'dsh.example', origin: 'https://evil.example' } };
  assert.equal(trust(request), undefined, '有认证插件时同源判定交给 admit，origin 不再参与');
  const decisionTable = [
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
  const afterUnload = trust({ headers: { host: 'dsh.example', origin: 'https://dsh.example' } });
  assert.equal(afterUnload?.status, 503, '插件卸载后必须复位成 503，不许退回同源判定');
  assert.equal(afterUnload?.code, 'unavailable');
}

export async function c282LiteralPublicAddressPinsWithoutDns() {
  const lookups = [];
  const lookup = async (hostname) => {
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
    (error) => error.code === 'WEB_PRIVATE_URL',
    '字面私网 IPv6 仍要拦',
  );

  assert.equal(hostMatchesDomain('::not a url::', 'example.com'), false, '非法 URL 的域名比对必须回 false');
  assert.equal(registrableDomain('::not a url::'), undefined, '非法 URL 取不到可注册域');
  assert.equal(authorityBoost('::not a url::'), 0, '非法 URL 没有权威度加成');
  assert.deepEqual(
    githubFetchTarget('https://github.com/owner/repo/releases/tag/%E0%A4%A'),
    { kind: 'release-tag', owner: 'owner', repo: 'repo', tag: '%E0%A4%A' },
    '百分号编码解不开的 tag 要原样返回，不能整条丢成 undefined',
  );
  assert.equal(githubFetchTarget('https://github.com/owner/repo/releases/tag/%E4%B8%AD%E6%96%87').tag, '中文', '能解开的 tag 照常解码');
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
  const remove = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.removeEventListener = (...args) => {
    removed += 1;
    return remove(...args);
  };
  const failingRequest = () => {
    const handlers = {};
    return {
      on(event, handler) {
        handlers[event] = handler;
        return this;
      },
      destroy() {},
      end() {
        setImmediate(() => handlers.error?.(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })));
      },
    };
  };
  await assert.rejects(
    () =>
      fetchPinned('http://example.com/', {
        addresses: [{ address: '93.184.216.34', family: 4 }],
        signal: controller.signal,
        request: failingRequest,
      }),
    (error) => error.code === 'ECONNRESET',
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
  const provider = providerWith(async () => textResponse('never sent'));
  for (const url of ['/relative/path', 'example.com/page', '']) {
    await assert.rejects(
      () => provider.fetch({ url }),
      (error) => error.code === 'WEB_INVALID_URL' && /absolute HTTP\(S\) URL/u.test(error.message),
      `${JSON.stringify(url)} 必须报 WEB_INVALID_URL`,
    );
  }

  const binary = { cancelled: 0 };
  const binaryProvider = providerWith(
    async () => new Response(trackedStream(binary, new Uint8Array([1, 2, 3])), { status: 200, headers: { 'content-type': 'image/png' } }),
  );
  await assert.rejects(
    () => binaryProvider.fetch({ url: 'https://img.example/a.png' }),
    (error) => error.code === 'WEB_UNSUPPORTED_CONTENT_TYPE' && /image\/png/u.test(error.message),
  );
  assert.equal(binary.cancelled, 1, '不支持的内容类型必须先取消正文再抛');
}

export async function c290RequestJsonUsesPinnedTransportWhenGuarded() {
  const lookups = [];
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
    assert.deepEqual(
      await new Promise((accept, reject) =>
        captured.options.lookup('pinned.example', { all: true }, (error, value) => (error ? reject(error) : accept(value))),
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
  const cancelling = providerWith(async () => {
    caller.abort(abortLike());
    throw new Error('socket closed');
  });
  await assert.rejects(
    () => cancelling.fetch({ url: 'https://slow.example/' }, caller.signal),
    (error) => error.code === 'WEB_ABORTED' && /HTTP fetch aborted/u.test(error.message),
    '调用方取消必须报 WEB_ABORTED，不许报成超时或上游错误',
  );

  const timingOut = providerWith(
    (_url, init) =>
      new Promise((_accept, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError')), { once: true });
      }),
    PUBLIC_LOOKUP,
    { requestTimeoutMs: 20 },
  );
  const keepAlive = setTimeout(() => {}, 5_000);
  try {
    await assert.rejects(
      () => timingOut.fetch({ url: 'https://slow.example/' }),
      (error) =>
        error.code === 'WEB_FETCH_TIMEOUT' && /HTTP fetch timed out after \d+ ms \(provider http, budget 20 ms\)/u.test(error.message),
      '预算到点必须报 WEB_FETCH_TIMEOUT 并写清预算',
    );
  } finally {
    clearTimeout(keepAlive);
  }

  const late = new AbortController();
  const lateCancel = providerWith(async () => {
    const body = new ReadableStream({
      start(controller) {
        late.abort(abortLike());
        controller.error(new Error('socket closed'));
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
  });
  await assert.rejects(
    () => lateCancel.fetch({ url: 'https://slow.example/' }, late.signal),
    (error) => error.code === 'WEB_ABORTED' && /HTTP fetch aborted/u.test(error.message),
    '读正文期间被取消也必须归到 WEB_ABORTED，不许降级成上游错误',
  );

  const broken = providerWith(async () => {
    throw new Error('socket hang up');
  });
  await assert.rejects(
    () => broken.fetch({ url: 'https://broken.example/' }),
    (error) => error.code === 'WEB_PROVIDER_ERROR' && /HTTP fetch failed: socket hang up/u.test(error.message),
    '既不是取消也不是超时的抓取失败必须带上真正原因',
  );

  const empty = providerWith(async () => undefined);
  await assert.rejects(
    () => empty.fetch({ url: 'https://empty.example/' }),
    (error) => error.code === 'WEB_PROVIDER_ERROR' && /HTTP fetch produced no response/u.test(error.message),
    '传输层回 undefined 时按缺响应收口，错误消息不再借 TypeError 原文',
  );
}

export async function c491DirectFetchNamesTheMissingResponse() {
  const empty = providerWith(async () => undefined);
  await assert.rejects(
    () => empty.fetch({ url: 'https://empty.example/' }),
    (error) => error.code === 'WEB_PROVIDER_ERROR' && /HTTP fetch produced no response/u.test(error.message),
    '传输层没有给出响应时要报人话，不能带 TypeError 原文',
  );
}

export async function c288ResponseReadClassifiesThreeFailures() {
  const cancelled = new AbortController();
  cancelled.abort(abortLike());
  await assert.rejects(
    () =>
      readResponseText(
        { headers: new Headers(), status: 200, body: erroringStream(new Error('socket closed')) },
        { provider: 'Probe', operation: 'read', signal: cancelled.signal },
      ),
    (error) => error instanceof ProviderRequestError && error.code === 'WEB_ABORTED' && /Probe read aborted/u.test(error.message),
    '调用方取消必须报 WEB_ABORTED',
  );

  const timedOut = new AbortController();
  timedOut.abort(new DOMException('timed out', 'TimeoutError'));
  await assert.rejects(
    () =>
      readResponseText(
        { headers: new Headers(), status: 200, body: erroringStream(new Error('socket closed')) },
        { provider: 'Probe', operation: 'read', timeoutSignal: timedOut.signal, timeoutMs: 40, timeoutCode: 'WEB_FETCH_TIMEOUT' },
      ),
    (error) =>
      error instanceof ProviderRequestError &&
      error.code === 'WEB_FETCH_TIMEOUT' &&
      /Probe read timed out after 40 ms/u.test(error.message),
    '内部超时必须在文案里带 after N ms',
  );

  await assert.rejects(
    () =>
      readResponseText(
        { headers: new Headers(), status: 200, body: erroringStream(new Error('boom')) },
        { provider: 'Probe', operation: 'read' },
      ),
    (error) =>
      error instanceof ProviderRequestError &&
      error.code === 'WEB_PROVIDER_ERROR' &&
      /Probe read response read failed: boom/u.test(error.message),
    '其他读失败必须带上真正原因',
  );
}

export async function c289AnySearchClassifiesThreeFailures() {
  const client = new AnySearchClient({ baseURL: 'https://anysearch.example', resolveApiKey: async () => undefined, timeoutMs: 50 });
  const restore = globalThis.fetch;
  try {
    const controller = new AbortController();
    globalThis.fetch = async () => {
      controller.abort(abortLike());
      throw new Error('socket closed');
    };
    await assert.rejects(
      () => client.search({ query: 'probe' }, controller.signal),
      (error) => error instanceof AnySearchClientError && error.kind === 'aborted' && /AnySearch search aborted/u.test(error.message),
      '调用方取消必须保持 aborted 分类',
    );

    globalThis.fetch = (_url, init = {}) =>
      new Promise((_accept, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      });
    await assert.rejects(
      () => client.search({ query: 'probe' }),
      (error) =>
        error instanceof AnySearchClientError && error.kind === 'timeout' && /AnySearch search timed out after 50 ms/u.test(error.message),
      '内部超时必须单独归类，不许混成上游错误',
    );

    globalThis.fetch = async () => {
      throw new TypeError('network down');
    };
    await assert.rejects(
      () => client.search({ query: 'probe' }),
      (error) => error instanceof AnySearchClientError && error.kind === 'provider' && /network down/u.test(error.message),
      '其他失败必须归到 provider',
    );
  } finally {
    globalThis.fetch = restore;
  }
}

export async function c291ToolSeamsRethrowCancellation() {
  const wireAbort = new AbortController();
  const wire = createWireSender(WIRE_CONFIGS.x, async () => {
    wireAbort.abort(abortLike());
    throw abortLike('socket closed');
  });
  await assert.rejects(
    () => wire.send({ url: 'https://x.com/i/api/graphql', headers: [] }, { signal: wireAbort.signal, os: 'windows' }),
    (error) => error.code === 'WEB_ABORTED' && /X 请求已取消/u.test(error.message),
    'X 通道的取消必须原样上抛成 WEB_ABORTED',
  );

  const pre = new AbortController();
  pre.abort(abortLike());
  await assert.rejects(
    () => realtimeSearch('上海天气', { requestTimeoutMs: 5_000 }, pre.signal),
    (error) => error.code === 'WEB_ABORTED' && /Web search aborted/u.test(error.message),
    '实时查询入口先看取消，不许先花上游请求',
  );

  const restore = globalThis.fetch;
  const during = new AbortController();
  globalThis.fetch = async () => {
    during.abort(abortLike());
    throw new Error('socket closed');
  };
  try {
    await assert.rejects(
      () => realtimeSearch('上海天气', { requestTimeoutMs: 5_000 }, during.signal),
      (error) => error.code === 'WEB_ABORTED',
      '上游请求中途被取消也要变成 WEB_ABORTED，不许吞成"没结果"',
    );
  } finally {
    globalThis.fetch = restore;
  }

  const bilibili = new BilibiliProvider({
    settings: () => ({
      bilibiliTools: { enabled: true, cookieRef: 'BILI_COOKIE' },
      requestTimeoutMs: 1_000,
      maxSnippetChars: 200,
      maxFetchChars: 2_000,
    }),
    resolveKey: async () => {
      throw abortLike('cancelled');
    },
  });
  await assert.rejects(
    () => bilibili.fetch({ url: 'https://www.bilibili.com/video/BV1xx411c7mD' }),
    (error) => error.code === 'WEB_ABORTED' && /B 站抓取已取消/u.test(error.message),
    'B 站抓取不许把取消包成上游失败',
  );

  const embeddings = new SiliconFlowEmbeddings({
    settings: () => ({
      siliconflow: { embeddingsEnabled: true, baseURL: 'https://api.siliconflow.example/v1', apiKeyEnv: 'SILICONFLOW_API_KEY' },
      requestTimeoutMs: 1_000,
    }),
    resolveKey: async () => 'probe-key',
  });
  const embeddingAbort = new AbortController();
  const restoreEmbeddings = globalThis.fetch;
  globalThis.fetch = async () => {
    embeddingAbort.abort(abortLike());
    throw abortLike('cancelled');
  };
  try {
    await assert.rejects(
      () => embeddings.embed(['a'], embeddingAbort.signal),
      (error) => error.code === 'WEB_ABORTED',
      '向量化失败时取消必须上抛，不能被当成"没向量"',
    );
    globalThis.fetch = async () => {
      throw Object.assign(new Error('bad request'), { status: 400 });
    };
    assert.equal(await embeddings.embed(['a']), undefined, '不是配额与鉴权的失败才允许退成 undefined');
  } finally {
    globalThis.fetch = restoreEmbeddings;
  }
}

export async function c292ZhihuSupplementRethrowsCancellation() {
  const controller = new AbortController();
  let calls = 0;
  const restore = globalThis.fetch;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(JSON.stringify({ Code: 0, Data: { Items: [{ Url: 'https://www.zhihu.com/question/1', Title: '问题一' }] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    controller.abort(abortLike());
    throw new Error('socket closed');
  };
  try {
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
      (error) => error.code === 'WEB_ABORTED',
      '站内补足的取消必须上抛，不许被吞成"补不到"',
    );
    assert.equal(calls, 2, '一次全网搜索加一次站内补足');
  } finally {
    globalThis.fetch = restore;
  }
}

export async function c293RouterDeadlineRewritesToFetchTimeout() {
  const calls = [];
  const slow = {
    id: 'http',
    available: () => true,
    ready: async () => true,
    fetch: (request, signal) => {
      calls.push(request.url);
      return new Promise((_accept, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError')), { once: true });
      });
    },
  };
  const router = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http'], requestTimeoutMs: 100 }),
    providers: { http: slow },
  });
  const startedAt = Date.now();
  await assert.rejects(
    () => router.fetch({ url: 'https://slow.example/' }),
    (error) => error.code === 'WEB_FETCH_TIMEOUT' && /internal deadline 300 ms/u.test(error.message),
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
  const settings = () => ({ requestTimeoutMs: 5_000 });
  const probe = createProbe({
    providers: {
      disabled: { available: () => false },
      sleeping: { available: () => true, ready: async () => false },
      notReady: {
        available: () => true,
        ready: async () => {
          throw new Error('credential store exploded');
        },
        search: async () => ({ sources: [] }),
      },
      noSearch: { available: () => true, ready: async () => true, fetch: async () => ({ statusCode: 200 }) },
      noFetch: { available: () => true, ready: async () => true, search: async () => ({ sources: [] }) },
    },
    settings,
  });
  await assert.rejects(
    () => probe('ghost', 'search'),
    (error) => error.code === 'WEB_PROVIDER_UNAVAILABLE',
    '未知 provider 必须拒',
  );
  await assert.rejects(
    () => probe('disabled', 'search'),
    (error) => error.code === 'WEB_PROVIDER_UNAVAILABLE',
    '禁用的 provider 必须拒',
  );
  await assert.rejects(
    () => probe('sleeping', 'search'),
    (error) => error.code === 'WEB_PROVIDER_UNAVAILABLE',
    '就绪检查不过的 provider 必须拒',
  );
  await assert.rejects(
    () => probe('notReady', 'search'),
    (error) => /credential store exploded/u.test(error.message),
    '就绪检查抛错要原样漏出去，不许吞成假成功',
  );
  await assert.rejects(
    () => probe('noSearch', 'search'),
    (error) => error.code === 'WEB_PROVIDER_UNAVAILABLE',
    '不支持 search 的 provider 必须拒',
  );
  await assert.rejects(
    () => probe('noFetch', 'fetch'),
    (error) => error.code === 'WEB_PROVIDER_UNAVAILABLE',
    '不支持 fetch 的 provider 必须拒',
  );
  await assert.rejects(
    () => probe('noFetch', 'upload'),
    (error) => error.code === 'bad-request',
    '未知能力必须按 bad-request 拒',
  );

  const noX = createProbe({ providers: {}, settings });
  await assert.rejects(
    () => noX('x', 'search'),
    (error) => error.code === 'WEB_PROVIDER_UNAVAILABLE',
    '没挂 X 校验时必须按不可用拒',
  );
  const withX = createProbe({ providers: {}, settings, verifyX: async () => ({ ok: true, handle: '@dsh' }) });
  assert.deepEqual(await withX('x', 'search'), { ok: true, handle: '@dsh' }, 'X 的探测走注册的校验入口');
}
