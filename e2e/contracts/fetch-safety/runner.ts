import assert from 'node:assert/strict';

import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

import { withRecordingFetch } from '../../../scripts/gates-lib.ts';
import { ProviderRunner } from '../../../src/providerRunner.ts';
import type { RunnerSettings } from '../../../src/providerRunner.ts';
import { webError } from '../../../src/errors.ts';
import { mountPlugin } from '../helpers/apply-host.ts';
import {
  caughtError,
  erroringStream,
  fakeProvider,
  htmlResponse,
  providerWith,
  textResponse,
  trackedStream,
  type FakeProviderOptions,
} from './harness.ts';

type SearchRunnerOptions = ConstructorParameters<typeof ProviderRunner<WebSearchRequest, WebSearchResult>>[0];
type SearchRunnerProvider = SearchRunnerOptions['providers'][string];
type FetchRunnerOptions = ConstructorParameters<typeof ProviderRunner<WebFetchRequest, WebFetchResult>>[0];
type FetchRunnerProvider = FetchRunnerOptions['providers'][string];
type SearchCapability = Parameters<ProviderRunner<WebSearchRequest, WebSearchResult>['recordTrail']>[0];

interface Trail {
  capability: SearchCapability;
  tried: string[];
  answered: Array<string | undefined>;
}

const runnerSettings = (overrides: Record<string, unknown> = {}): RunnerSettings & Record<string, unknown> =>
  ({
    fallbackFailureClasses: ['quota', 'auth', 'bot-wall', 'transient', 'invalid-response', 'unknown'],
    breakerCooldownMs: 60_000,
    breakerFailureThreshold: 3,
    ...overrides,
  }) as RunnerSettings & Record<string, unknown>;

const searchProvider = (name: string, options: FakeProviderOptions = {}): SearchRunnerProvider => {
  const provider = fakeProvider(name, options);
  return {
    available: () => provider.available(),
    ready: () => provider.ready(),
    search: (request, signal) => provider.search(request, signal),
  };
};
const fetchProvider = (name: string, options: FakeProviderOptions = {}): FetchRunnerProvider => {
  const provider = fakeProvider(name, options);
  return {
    available: () => provider.available(),
    ready: () => provider.ready(),
    fetch: (request, signal) => provider.fetch(request, signal),
  };
};
const searchRequest = (): WebSearchRequest => ({ query: 'probe' });
const fetchRequest = (): WebFetchRequest => ({ url: 'https://93.184.216.34/start' });

async function reasonOf(runner: ProviderRunner<WebSearchRequest, WebSearchResult>, name: string): Promise<string> {
  const inspection = await runner.inspect(name, 'search');
  assert.ok(inspection.reason !== undefined, `${name} 必须给出跳过原因`);
  return inspection.reason;
}

export async function c343RunnerSkipsWeakResultsAndReasons() {
  const empty = new ProviderRunner({ settings: () => runnerSettings(), providers: {}, clock: Date.now });
  assert.deepEqual(empty.candidates('search'), [], '没有任何 provider 时候选为空');
  assert.equal(empty.available('search'), false, '候选为空时 available 必须是 false');
  assert.equal(await empty.ready('search'), false, '候选为空时 ready 必须是 false');

  const disabledProvider = searchProvider('disabled');
  const capabilityOff = searchProvider('capoff');
  const settings = () =>
    runnerSettings({
      disabled: { enabled: false },
      capoff: { searchEnabled: false },
    });
  const runner = new ProviderRunner({ settings, providers: { disabled: disabledProvider, capoff: capabilityOff }, clock: Date.now });
  assert.deepEqual(runner.candidates('search'), [], '被禁用与能力被关的都不进候选');
  assert.deepEqual(runner.candidates('search', ['ghost']), [], '候选名单里没有的 provider 不进候选');

  const noKey = searchProvider('nokey', { readyState: async () => false });
  const brokenReady = searchProvider('broken', {
    readyState: async () => {
      throw new Error('readiness exploded');
    },
  });
  const reasons = new ProviderRunner({
    settings: () => runnerSettings(),
    providers: { nokey: noKey, broken: brokenReady },
    clock: Date.now,
  });
  assert.match(await reasonOf(reasons, 'nokey'), /^nokey:.*credential/u);
  assert.match(await reasonOf(reasons, 'broken'), /^broken:.*readiness/u);
  assert.match(await reasonOf(reasons, 'ghost'), /^ghost:.*unavailable/u, '名单外的 provider 按不可用跳过');

  const capabilityRunner = new ProviderRunner({ settings, providers: { capoff: capabilityOff }, clock: Date.now });
  assert.match(await reasonOf(capabilityRunner, 'capoff'), /^capoff:.*capability/u);

  const brokenReady2 = searchProvider('broken2', {
    readyState: async () => {
      throw new Error('readiness exploded');
    },
  });
  const goodReady = searchProvider('good2');
  const readyRunner = new ProviderRunner({
    settings: () => runnerSettings(),
    providers: { broken2: brokenReady2, good2: goodReady },
    clock: Date.now,
  });
  assert.equal(await readyRunner.ready('search'), true, '就绪检查抛错要跳过该家继续试下一家');
  const allBroken = new ProviderRunner({ settings: () => runnerSettings(), providers: { broken2: brokenReady2 }, clock: Date.now });
  assert.equal(await allBroken.ready('search'), false, '全都就绪失败时 ready 必须是 false');

  const flaky = searchProvider('flaky', { failWith: webError('flaky down', 'WEB_PROVIDER_ERROR') });
  const cooldownRunner = new ProviderRunner({
    settings: () => runnerSettings({ breakerFailureThreshold: 2 }),
    providers: { flaky },
    clock: Date.now,
  });
  for (let round = 0; round < 2; round += 1) {
    await assert.rejects(
      () => cooldownRunner.attempt('flaky', 'search', searchRequest()),
      (error) => caughtError(error).code === 'WEB_PROVIDER_ERROR',
    );
  }
  assert.match(await reasonOf(cooldownRunner, 'flaky'), /^flaky:.*cooling/u, '连续失败到阈值后进入冷却');

  const weak = { isWeak: (result: WebSearchResult) => (result?.sources?.length ?? 0) === 0, maxFallbacks: 1 };
  const calls: string[] = [];

  const emptyProvider = searchProvider('empty', { calls, result: { sources: [], truncated: false } });
  const solid = searchProvider('solid', { calls, result: { sources: [{ url: 'https://solid.example/' }], truncated: false } });
  const backfill = new ProviderRunner({ settings: () => runnerSettings(), providers: { empty: emptyProvider, solid }, clock: Date.now });
  const result = await backfill.run({ capability: 'search', order: ['empty', 'solid'], request: searchRequest(), weak });
  assert.deepEqual(calls, ['empty', 'solid'], '弱结果必须继续追下一家');
  assert.equal(result.sources[0].url, 'https://solid.example/', '最终交给非弱结果');

  const trail: Trail[] = [];
  const weakOnly = searchProvider('weakonly', { result: { sources: [], truncated: false } });
  const trailRunner = new ProviderRunner({
    settings: () => runnerSettings(),
    providers: { weakonly: weakOnly },
    debug: (_message: string, details: Trail) => trail.push(details),
    clock: Date.now,
  });
  const weakResult = await trailRunner.run({ capability: 'search', order: ['weakonly'], request: searchRequest(), weak });
  assert.equal(weakResult.sources.length, 0, '全弱时把弱结果交回去，不报全网失败');
  assert.equal(trail.length, 1, '回填路径也要留一次 trail');
  assert.deepEqual(trail[0].answered, ['weakonly'], '弱结果回填的 trail 要记下给结果的 provider');

  const deadlineCalls: string[] = [];
  const slowWeak = searchProvider('slowweak', { calls: deadlineCalls, result: { sources: [], truncated: false } });
  const nextProvider = searchProvider('next', {
    calls: deadlineCalls,
    result: { sources: [{ url: 'https://next.example/' }], truncated: false },
    waitMs: 50,
  });
  const deadlineController = new AbortController();
  const deadlineRunner = new ProviderRunner({
    settings: () => runnerSettings(),
    providers: { slowweak: slowWeak, next: nextProvider },
    clock: Date.now,
  });
  const backfilled = await deadlineRunner.run({
    capability: 'search',
    order: ['slowweak', 'next'],
    request: searchRequest(),
    weak,
    deadlineSignal: deadlineController.signal,
  });
  deadlineController.abort();
  assert.deepEqual(deadlineCalls, ['slowweak', 'next'], '两家都要试过');
  assert.equal(backfilled.sources[0].url, 'https://next.example/', '弱结果之后追到非弱结果，最终交给非弱结果');

  const deadlineCalls2: string[] = [];
  const weakController = new AbortController();
  const trail2: Trail[] = [];
  const abortingSearch = searchProvider('weakfirst', {
    calls: deadlineCalls2,
    searchImpl: async () => {
      weakController.abort(new DOMException('deadline hit', 'TimeoutError'));
      return { sources: [], truncated: false };
    },
  });

  const failing = searchProvider('failing', { failWith: webError('failing down', 'WEB_PROVIDER_ERROR') });
  const weakRunner = new ProviderRunner({
    settings: () => runnerSettings(),
    providers: { weakfirst: abortingSearch, failing },
    debug: (_message: string, details: Trail) => trail2.push(details),
    clock: Date.now,
  });
  const rescued = await weakRunner.run({
    capability: 'search',
    order: ['weakfirst', 'failing'],
    request: searchRequest(),
    weak,
    deadlineSignal: weakController.signal,
  });
  assert.equal(rescued.sources.length, 0, '截止时间在第二次尝试期间到点时，手里的弱结果必须交回去');
  assert.deepEqual(
    trail2,
    [{ capability: 'search', tried: ['weakfirst', 'failing'], answered: ['weakfirst'] }],
    'trail 要走截止时间弱回填那一支',
  );
}

export async function c619FetchTargetRejectionsDoNotTripBreaker() {
  const target = 'https://93.184.216.34/start';
  const anysearch = 'https://api.anysearch.com/v1/extract';
  const firecrawl = 'https://api.firecrawl.dev/v2/scrape';
  const finalMarker = 'FINAL_SYNTHETIC_ARTICLE_BODY';
  const finalBody = `${finalMarker}. Synthetic article with enough visible text to pass the cloud page check.`;
  const challengeBody = 'Verify that you are human. Enable JavaScript and cookies to continue.';
  const loginBody = 'Please sign in to continue. Authentication required.';
  const spaShell = '<html><body><div id="root"></div><script src="/app.js"></script></body></html>';
  const jsonResponse = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const anysearchPage = (content: string) => jsonResponse({ code: 0, data: { url: target, title: 'Synthetic title', content } });
  const firecrawlPage = (content: string, statusCode = 200) =>
    jsonResponse({ success: true, data: { markdown: content, metadata: { url: target, statusCode } } });
  const successFor = (url: string) => {
    if (url === anysearch) return anysearchPage(finalBody);
    if (url === firecrawl) return firecrawlPage(finalBody);
    throw new Error(`unexpected cloud request: ${url}`);
  };
  const credentials = { resolve: async () => undefined };
  const mountFetch = (httpEnabled: boolean, order = 'anysearch,firecrawl', fetchMode = 'clean') =>
    mountPlugin({
      config: {
        httpEnabled,
        fetchViaHostProxy: true,
        fetchMode,
        fetchOrder: order,
        cleanExtractProviders: order,
        cleanFetchOrder: order,
        breakerFailureThreshold: 3,
        breakerCooldownMs: 300_000,
      },
      credentials,
    });
  const failures: string[] = [];
  const collect = async (label: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const cloudCases = [
    { label: '云端挑战页', order: 'anysearch,firecrawl', firstUrl: anysearch, firstResponse: () => anysearchPage(challengeBody) },
    { label: '云端登录墙', order: 'anysearch,firecrawl', firstUrl: anysearch, firstResponse: () => anysearchPage(loginBody) },
    {
      label: 'Firecrawl 目标 metadata 401',
      order: 'firecrawl,anysearch',
      firstUrl: firecrawl,
      firstResponse: () => firecrawlPage(finalBody, 401),
    },
    {
      label: 'Firecrawl 目标 metadata 403',
      order: 'firecrawl,anysearch',
      firstUrl: firecrawl,
      firstResponse: () => firecrawlPage(finalBody, 403),
    },
  ];
  for (const item of cloudCases) {
    await collect(`${item.label}连续 4 次`, async () => {
      const { fetch } = mountFetch(false, item.order);
      const { calls } = await withRecordingFetch(
        async () => {
          const auto = fetch.get('auto');
          assert.ok(auto !== undefined && auto.fetch !== undefined, 'auto fetch provider 必须注册');
          const fetchPage = auto.fetch.bind(auto);
          for (let round = 1; round <= 4; round += 1) {
            await assert.rejects(
              () => fetchPage({ url: target }),
              (error) => caughtError(error).code === 'WEB_BLOCKED_URL',
              `${item.label} 第 ${round} 次必须仍由首家返回 WEB_BLOCKED_URL`,
            );
          }
        },
        { responder: (url) => (String(url) === item.firstUrl ? item.firstResponse() : successFor(String(url))) },
      );
      assert.deepEqual(
        calls.map((call) => call.url),
        [item.firstUrl, item.firstUrl, item.firstUrl, item.firstUrl],
        `${item.label} 不得在第 4 次改发第二家`,
      );
    });
  }

  for (const mode of ['fast', 'clean']) {
    await collect(`直连位图不回退且不让直连进入冷却 ${mode}`, async () => {
      const auto = mountFetch(true, 'anysearch', mode).fetch.get('auto');
      assert.ok(auto?.fetch);
      const fetchPage = auto.fetch.bind(auto);
      const cancellation = { cancelled: 0 };
      const types = ['image/png', 'IMAGE/JPEG; name=preview', 'image/webp', 'image/gif'];
      const { calls } = await withRecordingFetch(
        async () => {
          for (const type of types) {
            await assert.rejects(
              () => fetchPage({ url: target }),
              (error) => caughtError(error).code === 'WEB_UNSUPPORTED_CONTENT_TYPE',
              type,
            );
          }
        },
        {
          responder: (url, _init, index) =>
            String(url) === target
              ? new Response(trackedStream(cancellation), { headers: { 'content-type': types[index] } })
              : successFor(String(url)),
        },
      );
      assert.deepEqual(
        calls.map((call) => call.url),
        types.map(() => target),
      );
      assert.equal(cancellation.cancelled, types.length);
    });
  }

  for (const item of [
    { label: 'PDF', response: () => new Response('%PDF-', { headers: { 'content-type': 'application/pdf' } }) },
    { label: '动态页面', response: () => htmlResponse(spaShell) },
    { label: '关闭直连', response: undefined },
  ]) {
    await collect(`${item.label} 仍可使用服务提取正文`, async () => {
      const direct = item.response !== undefined;
      const auto = mountFetch(direct, 'anysearch').fetch.get('auto');
      assert.ok(auto?.fetch);
      const fetchPage = auto.fetch.bind(auto);
      const { calls } = await withRecordingFetch(
        async () => {
          const result = await fetchPage({ url: target });
          assert.ok(result.body.content.includes(finalMarker));
        },
        { responder: (url) => (String(url) === target && item.response ? item.response() : successFor(String(url))) },
      );
      assert.deepEqual(
        calls.map((call) => call.url),
        direct ? [target, anysearch] : [anysearch],
      );
    });
  }

  const expectDirectBlocked = async (label: string, response: () => Response) => {
    await collect(`${label}连续 4 次`, async () => {
      const { fetch } = mountFetch(true);
      const { calls } = await withRecordingFetch(
        async () => {
          const auto = fetch.get('auto');
          assert.ok(auto !== undefined && auto.fetch !== undefined, 'auto fetch provider 必须注册');
          const fetchPage = auto.fetch.bind(auto);
          for (let round = 1; round <= 4; round += 1) {
            await assert.rejects(
              () => fetchPage({ url: target }),
              (error) => caughtError(error).code === 'WEB_BLOCKED_URL',
              `${label} 第 ${round} 次必须返回 WEB_BLOCKED_URL`,
            );
          }
        },
        { responder: (url) => (String(url) === target ? response() : successFor(String(url))) },
      );
      assert.deepEqual(
        calls.map((call) => call.url),
        [target, target, target, target],
        `${label} 不得回退云端或冷却后跳过直连`,
      );
    });
  };
  await expectDirectBlocked('直连 SVG 后显示登录提示', () => htmlResponse('<svg><p>Sign in to continue</p>'));
  await expectDirectBlocked('直连 SVG 登录文字', () => htmlResponse('<svg><text>Please sign in to continue</text></svg>'));
  await expectDirectBlocked('直连无脚本提示', () => htmlResponse('<noscript>Please sign in to continue</noscript>'));
  await collect('SVG 后的公开正文不回退云端', async () => {
    const auto = mountFetch(true).fetch.get('auto');
    assert.ok(auto?.fetch);
    const read = auto.fetch.bind(auto);
    const body = '<svg><text>icon</text><p>' + finalBody.repeat(50) + '</p>';
    const { calls, value } = await withRecordingFetch(() => read({ url: target }), {
      responder: (url) => (String(url) === target ? htmlResponse(body) : successFor(String(url))),
    });
    assert.deepEqual(
      calls.map((call) => call.url),
      [target],
    );
    assert.equal(value.body.content, body);
  });
  await expectDirectBlocked('直连重复 403', () => textResponse('forbidden', 403));
  await expectDirectBlocked('直连 401 可读 HTML', () => htmlResponse('<html><body>login required</body></html>', 401));
  await expectDirectBlocked('直连 401 SPA 空壳', () => htmlResponse(spaShell, 401));
  await expectDirectBlocked('直连 401 无 Content-Type', () => new Response('unauthorized body', { status: 401 }));
  await expectDirectBlocked(
    '直连 401 不支持的内容类型',
    () => new Response('unauthorized body', { status: 401, headers: { 'content-type': 'image/png' } }),
  );
  await expectDirectBlocked(
    '直连 401 读取超限',
    () =>
      new Response(trackedStream({ cancelled: 0 }), {
        status: 401,
        headers: { 'content-type': 'text/plain', 'content-length': '5000001' },
      }),
  );
  await expectDirectBlocked(
    '直连 401 读取失败',
    () => new Response(erroringStream(new Error('socket broke')), { status: 401, headers: { 'content-type': 'text/plain' } }),
  );

  await collect('直连 401 后读取 body 超时不得换云', async () => {
    const { fetch } = mountPlugin({
      config: {
        httpEnabled: true,
        fetchViaHostProxy: true,
        fetchMode: 'clean',
        cleanExtractProviders: 'anysearch,firecrawl',
        cleanFetchOrder: 'anysearch,firecrawl',
        requestTimeoutMs: 60,
        breakerFailureThreshold: 3,
        breakerCooldownMs: 300_000,
      },
      credentials,
    });
    const { calls } = await withRecordingFetch(
      async () => {
        const auto = fetch.get('auto');
        assert.ok(auto !== undefined && auto.fetch !== undefined, 'auto fetch provider 必须注册');
        const fetchPage = auto.fetch.bind(auto);
        await assert.rejects(
          () => fetchPage({ url: target }),
          (error) => caughtError(error).code === 'WEB_BLOCKED_URL',
          '直连 401 后读取 body 超时且总预算仍有余量时必须返回 WEB_BLOCKED_URL',
        );
      },
      {
        responder: (url, init) => {
          if (String(url) !== target) return successFor(String(url));
          const signal = init?.signal;
          return new Response(
            new ReadableStream({
              start(controller) {
                signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')), { once: true });
              },
            }),
            { status: 401, headers: { 'content-type': 'text/plain' } },
          );
        },
      },
    );
    assert.deepEqual(
      calls.map((call) => call.url),
      [target],
      '直连 401 后读取超时不得回退云端',
    );
  });

  for (const headers of [{}, { 'content-type': 'image/png' }]) {
    await collect(`直连 401 解析前拒绝 ${Object.keys(headers).length === 0 ? '缺失类型' : 'image/png'}`, async () => {
      const cancellation = { cancelled: 0 };
      const provider = providerWith(
        async () => new Response(trackedStream(cancellation, new TextEncoder().encode('unauthorized')), { status: 401, headers }),
      );
      await assert.rejects(
        () => provider.fetch({ url: target }),
        (error) => {
          const failure = caughtError(error);
          return failure.status === 401 && failure.code === 'WEB_PROVIDER_ERROR' && !/content type|response read/iu.test(failure.message);
        },
        '直连 401 无或不支持内容类型必须在解析前按 401 拒绝',
      );
      assert.equal(cancellation.cancelled, 1, '直连 401 拒绝前必须取消正文');
    });
  }

  await collect('直连 401 SPA 空壳保留状态结果', async () => {
    const result = await providerWith(async () => htmlResponse(spaShell, 401)).fetch({ url: target });
    assert.equal(result.statusCode, 401, '401 SPA 空壳必须保留原状态结果');
    assert.equal(result.body.content, spaShell, '401 SPA 空壳正文不得被内容检查改写');
  });

  await collect('直连 401 读取超限保留 401 状态', async () => {
    const cancellation = { cancelled: 0 };
    const provider = providerWith(
      async () =>
        new Response(trackedStream(cancellation), {
          status: 401,
          headers: { 'content-type': 'text/plain', 'content-length': '5000001' },
        }),
    );
    await assert.rejects(
      () => provider.fetch({ url: target }),
      (error) => {
        const failure = caughtError(error);
        return failure.status === 401 && failure.code === 'WEB_FETCH_TOO_LARGE';
      },
      '直连 401 读取超限必须保留 401 状态并禁止回退',
    );
    assert.equal(cancellation.cancelled, 1, '直连 401 读取超限必须先取消正文');
  });

  await collect('直连 401 读取失败保留 401 状态', async () => {
    const provider = providerWith(
      async () => new Response(erroringStream(new Error('socket broke')), { status: 401, headers: { 'content-type': 'text/plain' } }),
    );
    await assert.rejects(
      () => provider.fetch({ url: target }),
      (error) => {
        const failure = caughtError(error);
        return failure.status === 401 && failure.code === 'WEB_PROVIDER_ERROR';
      },
      '直连 401 读取失败必须保留 401 状态并禁止回退',
    );
  });

  await collect('直连 401 调用方取消保持 WEB_ABORTED', async () => {
    const caller = new AbortController();
    const provider = providerWith(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              caller.abort(new DOMException('caller gave up', 'AbortError'));
              controller.error(new Error('socket closed'));
            },
          }),
          { status: 401, headers: { 'content-type': 'text/plain' } },
        ),
    );
    await assert.rejects(
      () => provider.fetch({ url: target }, caller.signal),
      (error) => caughtError(error).code === 'WEB_ABORTED',
      '直连 401 读取时调用方取消必须保持 WEB_ABORTED',
    );
  });

  await collect('普通 200 内容检查保持不变', async () => {
    await assert.rejects(
      () => providerWith(async () => htmlResponse(spaShell)).fetch({ url: target }),
      (error) => caughtError(error).code === 'WEB_INVALID_RESPONSE',
      '普通 200 SPA 空壳仍按 WEB_INVALID_RESPONSE 处理',
    );
    const cancellation = { cancelled: 0 };
    await assert.rejects(
      () =>
        providerWith(
          async () =>
            new Response(trackedStream(cancellation), {
              status: 200,
              headers: { 'content-type': 'text/plain', 'content-length': '5000001' },
            }),
        ).fetch({ url: target }),
      (error) => caughtError(error).code === 'WEB_FETCH_TOO_LARGE',
      '普通 200 读取超限仍按 WEB_FETCH_TOO_LARGE 处理',
    );
    assert.equal(cancellation.cancelled, 1, '普通 200 读取超限仍取消正文');
    await assert.rejects(
      () =>
        providerWith(
          async () => new Response(erroringStream(new Error('socket broke')), { status: 200, headers: { 'content-type': 'text/plain' } }),
        ).fetch({ url: target }),
      (error) => caughtError(error).code === 'WEB_PROVIDER_ERROR',
      '普通 200 读取失败仍按 WEB_PROVIDER_ERROR 处理',
    );
  });

  const expectFetchBreaker = async (label: string, name: string, failure: unknown) => {
    await collect(label, async () => {
      const runner = new ProviderRunner({
        settings: () => runnerSettings(),
        providers: { [name]: fetchProvider(name, { failWith: failure }) },
        clock: Date.now,
      });
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await assert.rejects(
          () => runner.attempt(name, 'fetch', fetchRequest()),
          (error) => error === failure,
          `${label} 必须原样上抛`,
        );
      }
      const inspection = await runner.inspect(name, 'fetch');
      assert.match(inspection.reason ?? '', new RegExp(`^${name}:.*cooling`, 'u'), `${label} 必须进入冷却`);
    });
  };
  await expectFetchBreaker(
    '普通直连失败仍熔断',
    'http',
    Object.assign(new Error('HTTP fetch failed (HTTP 500)'), { code: 'WEB_PROVIDER_ERROR', status: 500 }),
  );
  await expectFetchBreaker(
    '云服务 API 401 仍熔断',
    'anysearch',
    Object.assign(new Error('AnySearch API unauthorized'), { code: 'WEB_PROVIDER_ERROR', status: 401 }),
  );
  await expectFetchBreaker(
    '云服务 API 429 仍熔断',
    'anysearch',
    Object.assign(new Error('AnySearch API rate limited'), { code: 'WEB_RATE_LIMITED', status: 429 }),
  );

  await collect('搜索 Web blocked 仍熔断', async () => {
    const failure = webError('search blocked', 'WEB_BLOCKED_URL');
    const runner = new ProviderRunner({
      settings: () => runnerSettings(),
      providers: { anysearch: searchProvider('anysearch', { failWith: failure }) },
      clock: Date.now,
    });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await assert.rejects(
        () => runner.attempt('anysearch', 'search', searchRequest()),
        (error) => error === failure,
        '搜索 WEB_BLOCKED_URL 必须保持原有错误',
      );
    }
    assert.match(await reasonOf(runner, 'anysearch'), /^anysearch:.*cooling/u, '搜索的 WEB_BLOCKED_URL 仍必须计入熔断');
  });

  assert.deepEqual(failures, [], `目标访问限制与熔断回归失败: ${failures.join(' | ')}`);
}
