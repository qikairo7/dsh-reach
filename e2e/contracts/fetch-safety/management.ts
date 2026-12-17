import assert from 'node:assert/strict';

import { AutoFetchProvider } from '../../../src/providers/router.ts';
import { webError } from '../../../src/errors.ts';
import { clearProviderUsage, nextUsageObservation, recordProviderUsage } from '../../../src/quotaStore.ts';
import { quotaIdentityFor } from '../../../src/quotaIdentity.ts';
import { caughtError, fakeProvider, managementRoutes, routerSettings, steppedClock, withManagementServer } from './harness.ts';
import { ProviderSkipError } from '../../../src/providerRunner.ts';

interface ProviderPayload {
  ok: boolean;
  code?: string;
  message?: string;
  remaining?: number;
  at?: number;
}

interface ManagementPayload {
  ok: boolean;
  code?: string;
  message?: string;
  providerId?: string;
  count?: number;
  providers: Record<string, ProviderPayload>;
}

const payloadOf = async (response: Response): Promise<ManagementPayload> => (await response.json()) as ManagementPayload;

export async function c344DirectFetchFallbackAndCancellation() {
  const calls: string[] = [];
  const httpTracker = fakeProvider('http', { calls, content: 'http body' });
  const plain = new AutoFetchProvider({
    settings: () =>
      routerSettings({ fetchOrder: ['http'], cleanExtractProviders: ['http'], cleanFetchOrder: ['http'], fetchMode: 'clean' }),
    providers: { http: httpTracker },
  });
  assert.equal(plain.available(), true, 'AutoFetch 的 available 是按默认顺序转发的');
  assert.equal(await plain.ready(), true, 'AutoFetch 的 ready 是按默认顺序转发的');
  assert.match(plain.description.zh, /直连/, 'fetch 描述要交代快速与质量两种模式');
  const brokenReady = fakeProvider('http', {
    readyState: async () => {
      throw new Error('readiness store exploded');
    },
  });
  const withBrokenReady = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http'] }),
    providers: { http: brokenReady },
  });
  assert.equal(await withBrokenReady.ready(), false, '就绪检查抛错时 AutoFetch.ready 必须落到 false');
  const skipping = new AutoFetchProvider({
    settings: () =>
      routerSettings({
        fetchOrder: ['anysearch', 'http'],
        cloudFetchEnabled: true,
        anysearch: { enabled: true },
      }),
    providers: {
      anysearch: fakeProvider('anysearch', { calls, failWith: new ProviderSkipError('anysearch: credential missing') }),
      http: fakeProvider('http', { calls, content: '' }),
    },
  });
  const banner = await skipping.fetch({ url: 'https://example.com/page' });
  assert.deepEqual(calls, ['http', 'anysearch'], '云后端跳过时直接 HTTP 必须先跑且只跑一次');
  assert.equal(banner.body.content, '', '云后端跳过没有返回直接 HTTP 的弱结果');

  const timingOut = new AutoFetchProvider({
    settings: () =>
      routerSettings({
        fetchOrder: ['anysearch', 'http'],
        cloudFetchEnabled: true,
        anysearch: { enabled: true },
        fallbackFailureClasses: ['transient'],
        requestTimeoutMs: 40,
      }),
    providers: {
      anysearch: fakeProvider('anysearch', { content: 'fallback after timeout' }),
      http: fakeProvider('http', {
        fetchImpl: async () => {
          calls.push('http-timeout');
          throw webError('direct fetch timed out', 'WEB_FETCH_TIMEOUT');
        },
      }),
    },
  });
  const afterTimeout = await timingOut.fetch({ url: 'https://example.com/page' });
  assert.equal(afterTimeout.body.content, 'fallback after timeout', '直接抓取超时必须继续云抓取');

  const callerController = new AbortController();
  const callerAbort = new AutoFetchProvider({
    settings: () =>
      routerSettings({
        fetchOrder: ['anysearch', 'http'],
        cloudFetchEnabled: true,
        anysearch: { enabled: true },
      }),
    providers: {
      http: fakeProvider('http', {
        fetchImpl: async () => {
          callerController.abort(new DOMException('caller gave up', 'AbortError'));
          throw webError('caller aborted', 'WEB_ABORTED');
        },
      }),
      anysearch: fakeProvider('anysearch'),
    },
  });
  await assert.rejects(
    () => callerAbort.fetch({ url: 'https://example.com/page' }, callerController.signal),
    (error) => caughtError(error).code === 'WEB_ABORTED',
    '调用方自己取消时必须原样上抛，不许吞掉',
  );
}

export async function c345ManagementFailurePayloads() {
  const { routes } = managementRoutes({ now: steppedClock() });
  await withManagementServer(routes, async (server) => {
    const post = async (path: string, body: string): Promise<{ status: number; payload: ManagementPayload }> => {
      const response = await fetch(`${server.origin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: server.origin, 'sec-fetch-site': 'same-origin' },
        body,
      });
      return { status: response.status, payload: await payloadOf(response) };
    };
    const brokenJson = await post('/dsh-reach/quotas', '{not json');
    assert.equal(brokenJson.status, 200, 'readJSON 抛错被外层 catch 收口成 200 的 failure payload');
    assert.equal(brokenJson.payload.ok, false);
    assert.equal(brokenJson.payload.code, 'bad-request');
    assert.ok(typeof brokenJson.payload.message === 'string', 'failure payload 必须带 message');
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

    const quotaMixed = await post('/dsh-reach/quotas', JSON.stringify({ providerIds: [{ id: 'ghost' }, 42, 'ghost', null] }));
    assert.equal(quotaMixed.status, 200, '类型混淆的名单照常处理');
    assert.equal(quotaMixed.payload.ok, true, '非字符串元素被跳过，不炸整条响应');
    assert.deepEqual(Object.keys(quotaMixed.payload.providers), ['ghost'], '只有合法的那家进了结果');
    assert.equal(quotaMixed.payload.providers.ghost.ok, false);

    const noProviderId = await post('/dsh-reach/health', JSON.stringify({ capability: 'search' }));
    assert.equal(noProviderId.status, 400, '缺 providerId 的健康探测必须按 400 拒');
    assert.equal(noProviderId.payload.code, 'bad-request');
    assert.ok(typeof noProviderId.payload.message === 'string', '400 payload 必须带 message');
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
    assert.ok(typeof overHuge.payload.message === 'string', '超大请求体 payload 必须带 message');
    assert.match(overHuge.payload.message, /too large/u);
  });
}

export async function c510RouterTitleAndSiteFetchRethrowsPlainErrors() {
  const calls: string[] = [];
  const router = new AutoFetchProvider({
    settings: () =>
      routerSettings({
        fetchOrder: ['anysearch', 'http'],
        cloudFetchEnabled: true,
        anysearch: { enabled: true },
      }),
    providers: {
      http: {
        id: 'http',
        available: () => true,
        ready: async () => true,
        async fetch() {
          calls.push('http');
          throw new Error('direct backend exploded');
        },
      },
      anysearch: fakeProvider('anysearch'),
    },
  });
  assert.equal(router.title, '自动路由', 'AutoFetch 的 title 固定为「自动路由」');
  await assert.rejects(
    () => router.fetch({ url: 'https://example.com/page' }),
    (error) => {
      const failure = caughtError(error);
      return failure.code === undefined && /direct backend exploded/u.test(failure.message);
    },
    '不可回退的直接抓取错误必须原样上抛',
  );
  assert.deepEqual(calls, ['http'], '直接抓取错误上抛时云抓取不许再跑');
}

export async function c512ManagementRoutesDisposeThroughInject() {
  const { routes, injected, disposeCounts } = managementRoutes();
  assert.ok(routes.length > 0, '至少注册一条管理路由');
  assert.ok(injected.length > 0, '注入回调要把注销闭包交还给宿主');
  for (const [index, disposer] of injected.entries()) {
    assert.equal(typeof disposer, 'function', `第 ${index + 1} 个注入回调必须返回注销闭包`);
  }
  for (const disposer of injected) disposer();
  assert.equal(
    disposeCounts.reduce((sum, count) => sum + count, 0),
    routes.length,
    '注入回调返回的注销闭包要 dispose 它注册的每条路由',
  );
}

const QUOTAS_PATH = '/dsh-reach/quotas';
const HEALTH_PATH = '/dsh-reach/health';

export async function c544ManagementRoutesRateLimitPerRoute() {
  let now = 1_700_000_000_000;
  const { routes, state } = managementRoutes({ now: () => now });
  await withManagementServer(routes, async (server) => {
    const post = async (path: string, body: unknown): Promise<{ status: number; payload: ManagementPayload }> => {
      const response = await fetch(`${server.origin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: server.origin, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify(body),
      });
      return { status: response.status, payload: await payloadOf(response) };
    };
    const exhaust = async (path: string, body: unknown, label: string) => {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const allowed = await post(path, body);
        assert.equal(allowed.status, 200, `${label} 的第 ${attempt} 次落在 burst 里，必须放行`);
      }
      const limited = await post(path, body);
      assert.equal(limited.status, 429, `${label} 的第 4 次必须被限流`);
      assert.equal(limited.payload.ok, false, `${label} 被限流时 ok 必须是 false`);
      assert.equal(limited.payload.code, 'WEB_RATE_LIMITED', `${label} 被限流时错误码必须是 WEB_RATE_LIMITED`);
    };
    await exhaust(QUOTAS_PATH, { providerIds: [] }, 'quotas');
    const admitsBefore = state.calls;
    const throttled = await post(QUOTAS_PATH, { providerIds: [] });
    assert.equal(throttled.status, 429, 'burst 用完后 /quotas 继续打必须 429');
    assert.equal(state.calls, admitsBefore, '被限流的请求必须在 trustCheck 之前就被挡下');
    await exhaust(HEALTH_PATH, { providerId: 'keenable', capability: 'search' }, 'health');
    now += 1_000;
    const refilled = await post(QUOTAS_PATH, { providerIds: [] });
    assert.equal(refilled.status, 200, '走过一秒后 /quotas 必须补上一个令牌');
    const afterRefill = await post(QUOTAS_PATH, { providerIds: [] });
    assert.equal(afterRefill.status, 429, '一秒只补一个令牌，不许整桶回满');
  });
}

export async function c545QuotaReadingsStayCachedInsideTheWindow() {
  clearProviderUsage('keenable');
  recordProviderUsage('keenable', { credits_remaining: 9 }, nextUsageObservation(), 1_700_000_000_000, quotaIdentityFor('keenable', ''));
  let now = 1_700_000_000_000;
  let searches = 0;
  const providers = {
    keenable: {
      search: async () => {
        searches += 1;
        return { usage: { credits_remaining: 42 } };
      },
    },
  };
  const { routes } = managementRoutes({ now: () => now, providers });
  await withManagementServer(routes, async (server) => {
    const quota = async () => {
      const response = await fetch(`${server.origin}${QUOTAS_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: server.origin, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify({ providerIds: ['keenable'] }),
      });
      return (await payloadOf(response)).providers;
    };
    const first = await quota();
    assert.equal(searches, 0);
    assert.equal(first.keenable.remaining, 9);
    now += 2_999;
    recordProviderUsage('keenable', { credits_remaining: 0 }, nextUsageObservation(), now, quotaIdentityFor('keenable', ''));
    const second = await quota();
    assert.equal(second.keenable.remaining, 0);
    assert.equal(second.keenable.at, now);
    now += 1;
    assert.equal((await quota()).keenable.remaining, 0);
    assert.equal(searches, 0);
  });
}
