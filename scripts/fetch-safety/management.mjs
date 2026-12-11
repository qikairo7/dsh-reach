import assert from 'node:assert/strict';

import { AutoFetchProvider } from '../../src/providers/router.ts';
import { GithubProvider } from '../../src/providers/github.ts';
import { webError } from '../../src/errors.ts';
import { clearProviderUsage, nextUsageObservation, recordProviderUsage } from '../../src/quotaStore.ts';
import { loopbackFetch, managementRoutes, routerSettings, startManagementServer, steppedClock, STUBBED_FETCH } from './harness.mjs';
import { ProviderSkipError } from '../../src/providerRunner.ts';
const fetchProvider = (name, { failWith, content } = {}) => ({
  id: name,
  available: () => true,
  ready: async () => true,
  async fetch() {
    if (failWith !== undefined) throw failWith;
    return { url: `https://${name}.example/page`, statusCode: 200, body: { kind: 'text', content: content ?? name }, truncated: false };
  },
});

export async function c344SiteFetchSkipAndTimeoutSwallowed() {
  const calls = [];
  const httpTracker = {
    id: 'http',
    available: () => true,
    ready: async () => true,
    async fetch() {
      calls.push('http');
      return { url: 'https://http.example/', statusCode: 200, body: { kind: 'text', content: 'http body' }, truncated: false };
    },
  };
  const plain = new AutoFetchProvider({
    settings: () =>
      routerSettings({ fetchOrder: ['http'], cleanExtractProviders: ['http'], cleanFetchOrder: ['http'], fetchMode: 'clean' }),
    providers: { http: httpTracker },
  });
  assert.equal(plain.available(), true, 'AutoFetch 的 available 是按默认顺序转发的');
  assert.equal(await plain.ready(), true, 'AutoFetch 的 ready 是按默认顺序转发的');
  assert.match(plain.description.zh, /直连/, 'fetch 描述要交代快速与质量两种模式');
  const brokenReady = {
    id: 'http',
    available: () => true,
    ready: async () => {
      throw new Error('readiness store exploded');
    },
    fetch: () => Promise.reject(new Error('unused')),
  };
  const withBrokenReady = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http'] }),
    providers: { http: brokenReady },
  });
  assert.equal(await withBrokenReady.ready(), false, '就绪检查抛错时 AutoFetch.ready 必须落到 false');
  const skipping = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http'] }),
    providers: {
      bilibili: {
        id: 'bilibili',
        available: () => true,
        ready: async () => true,
        get fetch() {
          calls.push('bilibili');
          return async () => {
            throw new ProviderSkipError('bilibili: credential missing');
          };
        },
      },
      http: httpTracker,
    },
  });
  const banner = await skipping.fetch({ url: 'https://bilibili.com/video/BV1AbCdeFgHi' });
  assert.deepEqual(
    calls.filter((name) => name === 'http'),
    ['http'],
    '站点后端跳过后直连兜底必须接着试',
  );
  assert.equal(calls.includes('bilibili'), true, 'B 站在候选里被真实尝试过，不是直接绕过');
  assert.equal(banner.body.content, 'http body', '站点跳过不吞掉整条抓取，交回兜底结果');

  const timingOut = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http'], requestTimeoutMs: 40 }),
    providers: {
      bilibili: {
        id: 'bilibili',
        available: () => true,
        ready: async () => true,
        get fetch() {
          calls.push('bilibili-timeout');
          return async () => {
            throw webError('site fetch timed out', 'WEB_FETCH_TIMEOUT');
          };
        },
      },
      http: fetchProvider('http', { content: 'fallback after timeout' }),
    },
  });
  const afterTimeout = await timingOut.fetch({ url: 'https://bilibili.com/video/BV1AbCdeFgHi' });
  assert.equal(afterTimeout.body.content, 'fallback after timeout', '站点抓取超时必须吞掉并继续兜底，不许把整条抓取判死');

  const callerController = new AbortController();
  const callerAbort = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http'] }),
    providers: {
      bilibili: {
        id: 'bilibili',
        available: () => true,
        ready: async () => true,
        get fetch() {
          return async () => {
            callerController.abort(new DOMException('caller gave up', 'AbortError'));
            throw webError('caller aborted', 'WEB_ABORTED');
          };
        },
      },
      http: fetchProvider('http'),
    },
  });
  await assert.rejects(
    () => callerAbort.fetch({ url: 'https://bilibili.com/video/BV1AbCdeFgHi' }, callerController.signal),
    (error) => error.code === 'WEB_ABORTED',
    '调用方自己取消时必须原样上抛，不许吞掉',
  );
}

export async function c345ManagementFailurePayloads() {
  const { routes } = managementRoutes({ now: steppedClock() });
  globalThis.fetch = loopbackFetch;
  const server = await startManagementServer({ routes });
  const post = async (path, body) => {
    const response = await fetch(`${server.origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.origin, 'sec-fetch-site': 'same-origin' },
      body,
    });
    return { status: response.status, payload: await response.json() };
  };
  try {
    const brokenJson = await post('/dsh-reach/quotas', '{not json');
    assert.equal(brokenJson.status, 200, 'readJSON 抛错被外层 catch 收口成 200 的 failure payload');
    assert.equal(brokenJson.payload.ok, false);
    assert.equal(brokenJson.payload.code, 'bad-request');
    assert.match(brokenJson.payload.message, /not valid JSON/u);

    const emptyBody = await post('/dsh-reach/quotas', '');
    assert.equal(emptyBody.status, 200, '空请求体同样走外层 catch');
    assert.equal(emptyBody.payload.ok, false);
    assert.equal(emptyBody.payload.code, 'bad-request');

    const quotaUnknown = await post('/dsh-reach/quotas', JSON.stringify({ providerIds: ['ghost'] }));
    assert.equal(quotaUnknown.status, 200, '单个 provider 查询失败不许拖垮整条响应');
    assert.equal(quotaUnknown.payload.ok, true);
    assert.equal(quotaUnknown.payload.providers.ghost.ok, false, '失败的那家必须带 failure payload');
    assert.equal(quotaUnknown.payload.providers.ghost.code, 'WEB_PROVIDER_UNAVAILABLE', '非配额 provider 按不可用报');

    const healthUnknown = await post('/dsh-reach/health', JSON.stringify({ providerId: 'ghost', capability: 'search' }));
    assert.equal(healthUnknown.status, 200, '探测失败也要 200 收口');
    assert.equal(healthUnknown.payload.ok, false);
    assert.equal(healthUnknown.payload.providerId, 'ghost', '失败 payload 必须带回 providerId');
    assert.equal(healthUnknown.payload.code, 'WEB_PROVIDER_UNAVAILABLE');

    const modelsBad = await post('/dsh-reach/models', JSON.stringify({ kind: 'completion' }));
    assert.equal(modelsBad.status, 200);
    assert.equal(modelsBad.payload.ok, false);
    assert.equal(modelsBad.payload.code, 'bad-request', 'models 路由的错误要带错误码');

    const quotaMixed = await post('/dsh-reach/quotas', JSON.stringify({ providerIds: [{ id: 'ghost' }, 42, 'ghost', null] }));
    assert.equal(quotaMixed.status, 200, '类型混淆的名单照常处理');
    assert.equal(quotaMixed.payload.ok, true, '非字符串元素被跳过，不炸整条响应');
    assert.deepEqual(Object.keys(quotaMixed.payload.providers), ['ghost'], '只有合法的那家进了结果');
    assert.equal(quotaMixed.payload.providers.ghost.ok, false);

    const noProviderId = await post('/dsh-reach/health', JSON.stringify({ capability: 'search' }));
    assert.equal(noProviderId.status, 400, '缺 providerId 的健康探测必须按 400 拒');
    assert.equal(noProviderId.payload.code, 'bad-request');
    assert.match(noProviderId.payload.message, /providerId is required/u);

    const healthBadJson = await post('/dsh-reach/health', '{broken');
    assert.equal(healthBadJson.status, 400, '健康路由的坏 JSON 走自己的 400 分支');
    assert.equal(healthBadJson.payload.code, 'bad-request');

    const quotaHuge = await post('/dsh-reach/quotas', JSON.stringify({ providerIds: ['provider-x', 'provider-y'] }));
    assert.equal(quotaHuge.status, 200, '多家名单照常处理');
    assert.equal(quotaHuge.payload.ok, true);
    assert.equal(quotaHuge.payload.providers['provider-x'].ok, false, '每一家都带自己的 failure payload');
    assert.equal(quotaHuge.payload.providers['provider-y'].ok, false);

    const overHuge = await post(
      '/dsh-reach/quotas',
      JSON.stringify({ providerIds: new Array(2_000).fill('provider-x-and-longer-name-here') }),
    );
    assert.equal(overHuge.status, 200, '超过 8 KB 的请求体按外层 catch 收口');
    assert.equal(overHuge.payload.ok, false, '超大请求体要报 failure payload');
    assert.equal(overHuge.payload.code, 'bad-request');
    assert.match(overHuge.payload.message, /too large/u);
  } finally {
    globalThis.fetch = STUBBED_FETCH;
    await server.close();
  }
}

export async function c346GithubRateLimitRewrite() {
  const settings = () => ({
    requestTimeoutMs: 5_000,
    maxSnippetChars: 4_000,
    breakerCooldownMs: 300_000,
    github: { enabled: true, baseURL: 'https://api.github.com' },
  });
  const provider = new GithubProvider({ settings, resolveKey: async () => undefined });

  const withRetry = Object.assign(new Error('secondary rate limit'), { status: 403, retryAfterMs: 60_000 });
  const rewritten = provider.rateLimitError(withRetry);
  assert.equal(rewritten.code, 'WEB_RATE_LIMITED', '限流错误必须改写成 WEB_RATE_LIMITED');
  assert.equal(provider.cooldownUntil > Date.now(), true, '带 retryAfterMs 时必须进入冷却');
  assert.ok(provider.cooldownUntil - Date.now() <= 300_000, '冷却上限不许超过 breakerCooldownMs');

  provider.cooldownUntil = 0;
  const withoutRetry = Object.assign(new Error('abuse detection'), { status: 403 });
  const rewritten2 = provider.rateLimitError(withoutRetry);
  assert.equal(rewritten2.code, 'WEB_RATE_LIMITED', '没有退避字段的 403 也要改写成限流错误');
  assert.equal(provider.cooldownUntil, 0, '没有 retryAfterMs 就不许进冷却');

  provider.cooldownUntil = 0;
  const passthrough = Object.assign(new Error('boom'), { status: 500 });
  assert.equal(provider.rateLimitError(passthrough), passthrough, '非限流错误必须原样返回');
  assert.equal(provider.cooldownUntil, 0);

  const status429 = Object.assign(new Error('too many requests'), { status: 429, retryAfterMs: 5_000 });
  provider.cooldownUntil = 0;
  assert.equal(provider.rateLimitError(status429).code, 'WEB_RATE_LIMITED', '429 也要改写');
  assert.equal(provider.cooldownUntil > Date.now(), true, '429 带 retryAfterMs 同样进冷却');

  globalThis.fetch = async () =>
    new Response('rate limited', { status: 429, headers: { 'retry-after': '3', 'content-type': 'text/plain' } });
  try {
    const pageProvider = new GithubProvider({ settings, resolveKey: async () => undefined });
    await assert.rejects(
      () => pageProvider.search({ query: 'site:github.com/vercel/next.js discussions perf' }),
      (error) => error.code === 'WEB_RATE_LIMITED' && /rate limited/u.test(error.message),
      'discussions 列表页撞上 429 必须以限流错误上抛',
    );
    assert.equal(pageProvider.available(), false, '冷却中的 GitHub 在 available 里要报 false');
  } finally {
    globalThis.fetch = STUBBED_FETCH;
  }
}

export async function c510RouterTitleAndSiteFetchRethrowsPlainErrors() {
  const calls = [];
  const httpTracker = {
    id: 'http',
    available: () => true,
    ready: async () => true,
    async fetch() {
      calls.push('http');
      return { url: 'https://http.example/', statusCode: 200, body: { kind: 'text', content: 'http body' }, truncated: false };
    },
  };
  const router = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http'] }),
    providers: {
      bilibili: {
        id: 'bilibili',
        available: () => true,
        ready: async () => true,
        get fetch() {
          calls.push('bilibili');
          return async () => {
            throw webError('site backend exploded', 'WEB_PROVIDER_ERROR');
          };
        },
      },
      http: httpTracker,
    },
  });
  assert.equal(router.title, '自动路由', 'AutoFetch 的 title 固定为「自动路由」');
  await assert.rejects(
    () => router.fetch({ url: 'https://bilibili.com/video/BV1AbCdeFgHi' }),
    (error) => error.code === 'WEB_PROVIDER_ERROR' && /site backend exploded/u.test(error.message),
    '非跳过、非超时、非取消的站点错误必须原样上抛',
  );
  assert.equal(calls.includes('http'), false, '站点错误上抛时直连兜底不许再跑');
}

export async function c511ManagementModelsSuccessPayload() {
  const { routes } = managementRoutes({ resolveKey: async () => 'gate-fake-siliconflow-key' });
  const server = await startManagementServer({ routes });
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), authorization: init?.headers?.authorization });
    return new Response(JSON.stringify({ data: [{ id: 'b' }, { id: 'a ' }, { id: 'a' }, { id: 7 }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const response = await loopbackFetch(`${server.origin}/dsh-reach/models`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.origin, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ kind: 'embedding' }),
    });
    const payload = await response.json();
    assert.equal(payload.ok, true, 'models 成功路径必须回 ok:true');
    assert.deepEqual(payload.models, ['a', 'b'], 'models 要去重排序，非字符串 id 丢弃');
    assert.match(seen[0].url, /\/models\?sub_type=embedding$/u, '上游请求要带 sub_type=embedding');
    assert.equal(seen[0].authorization, 'Bearer gate-fake-siliconflow-key', '凭据要带 Bearer 头');
  } finally {
    globalThis.fetch = STUBBED_FETCH;
    await server.close();
  }
}

export async function c512ManagementRoutesDisposeThroughInject() {
  const { routes, injected, disposeCounts } = managementRoutes();
  assert.equal(routes.length, 3, '三条管理路由');
  assert.equal(injected.length, 2, '两个注入回调都要把注销闭包交还给宿主');
  for (const [index, disposer] of injected.entries()) {
    assert.equal(typeof disposer, 'function', `第 ${index + 1} 个注入回调必须返回注销闭包`);
  }
  injected[0]();
  assert.deepEqual(disposeCounts, [1, 1, 0], '管理路由的注销闭包要逐个 dispose 它注册的两条路由');
  injected[1]();
  assert.deepEqual(disposeCounts, [1, 1, 1], '健康路由的注销闭包只 dispose 自己那一条');
}

const QUOTAS_PATH = '/dsh-reach/quotas';
const MODELS_PATH = '/dsh-reach/models';
const HEALTH_PATH = '/dsh-reach/health';

export async function c544ManagementRoutesRateLimitPerRoute() {
  let now = 1_700_000_000_000;
  const { routes, state } = managementRoutes({ now: () => now });
  globalThis.fetch = loopbackFetch;
  const server = await startManagementServer({ routes });
  const post = async (path, body) => {
    const response = await fetch(`${server.origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.origin, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify(body),
    });
    return { status: response.status, payload: await response.json() };
  };
  const exhaust = async (path, body, label) => {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const allowed = await post(path, body);
      assert.equal(allowed.status, 200, `${label} 的第 ${attempt} 次落在 burst 里，必须放行`);
    }
    const limited = await post(path, body);
    assert.equal(limited.status, 429, `${label} 的第 4 次必须被限流`);
    assert.equal(limited.payload.ok, false, `${label} 被限流时 ok 必须是 false`);
    assert.equal(limited.payload.code, 'WEB_RATE_LIMITED', `${label} 被限流时错误码必须是 WEB_RATE_LIMITED`);
  };
  try {
    await exhaust(QUOTAS_PATH, { providerIds: [] }, 'quotas');
    const admitsBefore = state.calls;
    const throttled = await post(QUOTAS_PATH, { providerIds: [] });
    assert.equal(throttled.status, 429, 'burst 用完后 /quotas 继续打必须 429');
    assert.equal(state.calls, admitsBefore, '被限流的请求必须在 trustCheck 之前就被挡下');
    await exhaust(MODELS_PATH, { kind: 'embedding' }, 'models');
    await exhaust(HEALTH_PATH, { providerId: 'keenable', capability: 'search' }, 'health');
    now += 1_000;
    const refilled = await post(QUOTAS_PATH, { providerIds: [] });
    assert.equal(refilled.status, 200, '走过一秒后 /quotas 必须补上一个令牌');
    const afterRefill = await post(QUOTAS_PATH, { providerIds: [] });
    assert.equal(afterRefill.status, 429, '一秒只补一个令牌，不许整桶回满');
  } finally {
    globalThis.fetch = STUBBED_FETCH;
    await server.close();
  }
}

export async function c545QuotaReadingsStayCachedInsideTheWindow() {
  clearProviderUsage('keenable');
  recordProviderUsage('keenable', { credits_remaining: 9 }, nextUsageObservation(), 1_700_000_000_000);
  let now = 1_700_000_000_000;
  let probes = 0;
  let failing = false;
  const providers = {
    keenable: {
      available: () => true,
      ready: async () => true,
      search: async () => {
        probes += 1;
        if (failing) throw Object.assign(new Error('upstream answered 503'), { code: 'WEB_PROVIDER_ERROR' });
        return { usage: { credits_remaining: 42 } };
      },
    },
  };
  const { routes } = managementRoutes({ now: () => now, providers });
  globalThis.fetch = loopbackFetch;
  const server = await startManagementServer({ routes });
  const quota = async () => {
    const response = await fetch(`${server.origin}${QUOTAS_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.origin, 'sec-fetch-site': 'same-origin' },
      body: JSON.stringify({ providerIds: ['keenable'] }),
    });
    return (await response.json()).providers.keenable;
  };
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    assert.equal((await quota()).remaining, 42, '第一次查额度必须打一次上游拿到读数');
    assert.equal(probes, 1, '第一次查额度必须探测一次');
    const second = await quota();
    assert.equal(probes, 1, '窗口内的第二次查额度不许再打上游');
    assert.equal(second.remaining, 42, '短线缓存要把实时读数原样交回');
    assert.equal('cached' in second, false, '短线缓存命中不是缓存兜底，不带 cached:true');
    now += 2_999;
    await quota();
    assert.equal(probes, 1, '窗口还差一毫秒没走满时仍然不打上游');
    now += 1;
    failing = true;
    assert.equal((await quota()).cached, true, '探测失败时回落到已记录的读数');
    assert.equal(probes, 2, '走满窗口必须重新探测');
    now += 2_999;
    failing = false;
    assert.equal((await quota()).remaining, 42, '上游恢复后要重新探测出实时读数');
    assert.equal(probes, 3, 'cached:true 的兜底读数不许进短线缓存，恢复后必须重新探测');
  } finally {
    console.warn = originalWarn;
    globalThis.fetch = STUBBED_FETCH;
    await server.close();
  }
}
