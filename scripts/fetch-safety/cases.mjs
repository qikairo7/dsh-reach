import assert from 'node:assert/strict';
import http from 'node:http';

import { joinURL, ProviderRequestError, requestJSON } from '../../src/http.ts';
import { assertPublicHttpUrl, githubFetchTarget, hostMatchesDomain, registrableDomain } from '../../src/host.ts';
import { fetchPinned } from '../../src/pinnedFetch.ts';
import { trustCheck } from '../../src/trust.ts';
import { authorityBoost } from '../../src/authority.ts';
import { fakeRequest, incoming, providerWith, textResponse, trackedStream, trustContextFor } from './harness.mjs';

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
    assert.equal(captured.options.hostname, 'pinned.example');
    assert.equal(captured.options.agent.keepAlive, false);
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
