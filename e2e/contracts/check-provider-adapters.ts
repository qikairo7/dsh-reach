#!/usr/bin/env node

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { AnySearchClient } from '../../src/providers/anysearchClient.ts';
import { readResponseText, requestJSON } from '../../src/http.ts';
import { resolveSettings } from '../../src/settings.ts';
import { TavilyProvider } from '../../src/providers/tavily.ts';
import { mapZhihuSearch, ZhihuProvider } from '../../src/providers/zhihu.ts';
import type { RouteRequest, RouteResponse } from '../../src/trust.ts';
import { equal, ok, same, withRecordingFetch, runChecks, OFFLINE_FETCH_STUB, createInvariantRegistry } from '../../scripts/gates-lib.ts';
import type { FetchResponder } from '../../scripts/gates-lib.ts';
import { loadClientDefinition } from '../../scripts/helpers/client-fixture.ts';
import { mountPlugin } from './helpers/apply-host.ts';
import { json } from './provider-contract/respond.ts';
import type { ProviderSettings } from './provider-contract/lib.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const { invariant, asEntries } = createInvariantRegistry();
const AS = 'https://api.anysearch.invalid';
const Z = 'https://www.zhihu.com/question/';

type Caught = Error & { code?: string; requestId?: string };
type RespondStep = Response | (() => Response);

const providerSettings = (patch: Record<string, unknown> = {}): ProviderSettings => resolveSettings(patch) as ProviderSettings;

const responderOf =
  (...steps: RespondStep[]): FetchResponder =>
  (_url, _init, index) => {
    const step = steps[index];
    if (step === undefined) throw new Error(`unexpected upstream call #${index + 1}`);
    return typeof step === 'function' ? step() : step;
  };

const caughtOf = async (fn: () => unknown): Promise<Caught | undefined> => {
  try {
    await fn();
  } catch (error) {
    return error as Caught;
  }
  return undefined;
};

const throwsCode = async (fn: () => unknown, code: string, label: string): Promise<Caught> => {
  const error = await caughtOf(fn);
  assert(error !== undefined, `${label}: nothing was thrown`);
  equal(error.code, code, label);
  return error;
};

const replay = <T>(fn: () => T | Promise<T>, ...steps: RespondStep[]) => withRecordingFetch(fn, { responder: responderOf(...steps) });
const failedRun = <T>(fn: () => T | Promise<T>, ...steps: RespondStep[]) =>
  withRecordingFetch(() => caughtOf(fn), { responder: responderOf(...steps) });
const failure = async <T>(fn: () => T | Promise<T>, ...steps: RespondStep[]) => (await failedRun(fn, ...steps)).value;
const messageHas = (error: Caught | undefined, pattern: RegExp, label: string) =>
  ok(pattern.test(String(error?.message)), `${label}: ${String(error?.message)}`);

const noKey = async (): Promise<string | undefined> => undefined;
const anysearch = (baseURL: string = AS, resolveApiKey: () => Promise<string | undefined> = noKey, apiKeyReference?: string) =>
  new AnySearchClient({ baseURL, resolveApiKey, ...(apiKeyReference === undefined ? {} : { apiKeyReference }), timeoutMs: 2_000 });
const zhihuItem = (url: string) => ({ Url: url, Title: '标题', ContentText: '正文', AuthorName: '知乎用户' });
invariant('C433', async () => {
  equal(anysearch().available(), true, 'available');
  equal(anysearch('not a url').available(), false, 'unparsable base');
  equal((await caughtOf(() => anysearch('not a url').search({ query: 'gate' })))?.message, 'AnySearch base URL is invalid', 'invalid base');
  const reference = ['ANYSEARCH', 'API', 'KEY'].join('_');
  const byReference = await caughtOf(() => anysearch(AS, async () => reference, reference).search({ query: 'gate' }));
  messageHas(byReference, /credential is a placeholder/u, 'placeholder reference');
  const sample = await caughtOf(() => anysearch(AS, async () => ['as_sk', 'your', 'key'].join('_')).search({ query: 'gate' }));
  messageHas(sample, /credential is a placeholder/u, 'placeholder sample');
  const faults: Array<[string, () => Response, RegExp]> = [
    ['envelope', () => json({ code: 0 }), /returned an invalid response: data must be an object/u],
    ['upstream', () => json({ request_id: 'req-7', message: 'boom' }, 500), /HTTP 500, auth anonymous, request_id req-7/u],
    ['credential', () => json({ message: 'invalid api key' }, 401), /authentication rejected; upstream body withheld/u],
    [
      'unexpected',
      () =>
        ({
          status: 200,
          headers: {
            get: () => {
              throw new TypeError('no header reader');
            },
          },
          body: null,
        }) as unknown as Response,
      /request failed: no header reader/u,
    ],
  ];
  const found = new Map<string, Caught | undefined>();
  for (const [label, respond, pattern] of faults) {
    const error = await failure(() => anysearch().search({ query: 'gate' }), respond);
    found.set(label, error);
    messageHas(error, pattern, label);
  }
  const upstream = found.get('upstream');
  assert(upstream !== undefined, 'upstream failure missing');
  equal(upstream.requestId, 'req-7', 'request id');
  ok(!String(found.get('credential')?.message).includes('invalid api key'), 'no upstream echo');
});

invariant('C434', async () => {
  const parsed = await replay(
    () => anysearch().search({ query: 'gate' }),
    json({ code: 0, data: { results: [{ url: 'http://[bad', title: 'dropped' }, { url: 42 }, null, { url: '', title: 'no url' }] } }),
  );
  same(parsed.value.results, [{ title: 'no url' }], 'url-less result');
  same(parsed.value.metadata, { totalResults: 0, searchTimeMs: 0, urlLessResults: 1, droppedInvalidUrlResults: 1 }, 'metadata counts');
  const faults: Array<[string, () => Promise<unknown>, () => Response, RegExp]> = [
    [
      'results path',
      () => anysearch().search({ query: 'gate' }),
      () => json({ code: 0, data: { results: 'nope' } }),
      /data\.results must be an array/u,
    ],
    [
      'content path',
      () => anysearch().extract({ url: 'https://example.com/' }),
      () => json({ code: 0, data: { title: 'x' } }),
      /data\.content must be a string/u,
    ],
    [
      'untrusted detail',
      () => anysearch().search({ query: 'gate' }),
      () => new Response('gateway down', { status: 502 }),
      /untrusted upstream error data.*"API error"/u,
    ],
  ];
  for (const [label, call, respond, pattern] of faults) messageHas(await failure(call, respond), pattern, label);
});

invariant('C435', async () => {
  const tavily = () =>
    new TavilyProvider({
      settings: () => providerSettings({ requestTimeoutMs: 5_000 }),
      resolveKey: async () => ['tvly', 'gate'].join('-'),
    });
  const advanced = await replay(
    () =>
      tavily().searchAdvanced({
        query: 'widgets',
        maxResults: 5,
        includeDomains: ['a.example', 'b.example'],
        excludeDomains: ['c.example'],
        filterByPublishedDate: true,
      }),
    json({ results: [] }),
  );
  const advancedCall = advanced.calls[0];
  assert(advancedCall?.body !== undefined, 'advanced call body missing');
  same(advancedCall.body.include_domains, ['a.example', 'b.example'], 'include domains');
  equal(advancedCall.body.filter_by_published_date, true, 'date filter');
  const extracted = await replay(
    () => tavily().extractMany(['https://a.example/page'], {}),
    json({ results: [], failed_results: [{ url: 'https://b.example/page' }, { error: 'site blocked the crawler' }] }),
  );
  same(
    extracted.value.failed,
    [
      { url: 'https://b.example/page', error: 'extract failed' },
      { url: '', error: 'site blocked the crawler' },
    ],
    'failed extracts',
  );
  const faults: Array<[string, () => Response, RegExp]> = [
    ['blocked extract', () => json({ results: [], failed_results: [{ error: 'blocked by robots' }] }), /blocked by robots/u],
    ['empty extract', () => json({ results: [] }), /extract response has no content/u],
  ];
  for (const [label, respond, pattern] of faults) {
    const error = await failure(() => tavily().fetch({ url: 'https://a.example/page' }), respond);
    equal(error?.code, 'WEB_INVALID_RESPONSE', label);
    messageHas(error, pattern, label);
  }
});

invariant('C436', async () => {
  await throwsCode(() => mapZhihuSearch('nope'), 'WEB_INVALID_RESPONSE', 'non-object payload');
  equal(
    (await throwsCode(() => mapZhihuSearch({ Code: 30001 }), 'WEB_RATE_LIMITED', 'quota code')).message,
    'Zhihu search rate limit reached (business code 30001). Try again later.',
    'quota message',
  );
  equal(
    (await throwsCode(() => mapZhihuSearch({ Code: 30001, Message: '额度用尽' }), 'WEB_RATE_LIMITED', 'quota text')).message,
    'Zhihu search rate limit reached (business code 30001). Try again later.',
    'quota text withheld',
  );
  equal(
    (await throwsCode(() => mapZhihuSearch({ Code: 1001 }), 'WEB_PROVIDER_ERROR', 'other code')).message,
    'Zhihu search failed (business code 1001)',
    'other message',
  );
  const item = {
    Url: 'https://zhuanlan.zhihu.com/p/1',
    Title: '<div data-x="<span>">标题</div>',
    ContentText: '<p>正文</p>',
    AuthorName: '小明',
    VoteUpCount: 5,
    CommentCount: 2,
    EditTime: 1_800_000_000,
  };
  const mapped = mapZhihuSearch({ Code: 0, Data: { Items: [item] } });
  equal(mapped.sources[0].snippet, '[作者：小明；赞同 5；评论 2] 正文', 'metadata prefix');
  const zhihu = () =>
    new ZhihuProvider({
      settings: () => providerSettings({ requestTimeoutMs: 5_000 }),
      resolveKey: async () => ['zhihu', 'gate'].join('-'),
    });
  const before = await replay(() => zhihu().search({ query: '大模型 before:2026-01-02' }), json({ Code: 0, Data: { Items: [] } }));
  const beforeUrl = new URL(before.calls[0].url);
  ok(String(beforeUrl.searchParams.get('Filter')).includes('publish_time<=1767398399'), String(beforeUrl.searchParams.get('Filter')));
  const supplemented = await replay(
    () => zhihu().search({ query: '大模型 教程', maxResults: 3 }),
    json({ Code: 0, Data: { Items: [zhihuItem(`${Z}1`)] } }),
    json({ Code: 0, Data: { Items: [zhihuItem(`${Z}1`), zhihuItem(`${Z}2`), zhihuItem(`${Z}3`)] } }),
  );
  same(
    supplemented.value.sources.map((source) => source.url),
    [`${Z}1`, `${Z}2`, `${Z}3`],
    'site supplement',
  );
  equal(supplemented.calls.length, 2, 'one supplement');
});

invariant('C437', async () => {
  equal(
    await readResponseText(new Response(new TextEncoder().encode('中文正文'), { headers: { 'content-type': 'charset=x-unknown' } })),
    '中文正文',
    'charset',
  );
  equal(await readResponseText({ headers: new Headers(), status: 200, body: null, text: async () => 'body' }), 'body', 'text() fallback');
  const faults: Array<[string, unknown, string]> = [
    ['plain text', 'gate broke', 'gate broke'],
    ['error.message', { error: { message: 'message shape' } }, 'message shape'],
    ['error.error', { error: { error: 'nested error shape' } }, 'nested error shape'],
    ['detail.error', { detail: { error: 'detail error shape' } }, 'detail error shape'],
    ['detail[].msg', { detail: [{ msg: 'first' }, { other: 'ignored' }, { msg: 'second' }] }, 'first; second'],
  ];
  for (const [label, payload, expected] of faults) {
    const response: Response = typeof payload === 'string' ? new Response(payload, { status: 400 }) : json(payload, 400);
    const run = await failedRun(() => requestJSON('https://probe.example/page'), response);
    assert(run.value !== undefined, `${label}: nothing was thrown`);
    equal(run.value.code, 'WEB_PROVIDER_ERROR', `${label}: code`);
    messageHas(run.value, new RegExp(`: ${expected}$`, 'u'), `${label}: detail`);
  }
});

invariant('C622', async () => {
  const client = loadClientDefinition();
  assert.ok(client, 'built client definition must be available');
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const containsText = (value: unknown, needle: string): boolean =>
    (typeof value === 'string' ? value : (JSON.stringify(value) ?? '')).includes(needle);
  const containsDeep = (value: unknown, needle: string, seen = new Set<object>()): boolean => {
    if (typeof value === 'string') return value.includes(needle);
    if (value === null || typeof value !== 'object' || seen.has(value)) return false;
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor !== undefined && 'value' in descriptor && containsDeep(descriptor.value, needle, seen)) return true;
    }
    return false;
  };
  const caseReference = (label: string) =>
    `DSH_REACH_35_${label.replace(/[^A-Za-z0-9]+/gu, '_')}_${randomUUID().replaceAll('-', '')}`.toUpperCase();
  const caseMarker = (label: string) => `SYNTHETIC_MARKER_${label}_${randomUUID()}`;
  const withSyntheticKeys = async <T>(
    pairs: ReadonlyArray<{ readonly reference: string; readonly value: string }>,
    run: () => Promise<T>,
  ): Promise<T> => {
    const previous = pairs.map((pair) => ({ reference: pair.reference, value: process.env[pair.reference] }));
    for (const pair of pairs) process.env[pair.reference] = pair.value;
    try {
      return await run();
    } finally {
      for (const prior of previous) {
        if (prior.value === undefined) delete process.env[prior.reference];
        else process.env[prior.reference] = prior.value;
      }
    }
  };
  const configFor = (id: string, reference: string, baseURL: string) => ({
    zhihuEnabled: true,
    zhihuApiKeyEnv: reference,
    zhihuBaseURL: baseURL,
    zhihuSearchEnabled: true,
    zhihuSearchMode: id === 'zhihu-site' ? 'site' : 'global',
    requestTimeoutMs: 2_000,
  });
  const autoConfigFor = (id: string, reference: string, baseURL: string) => ({
    ...configFor(id, reference, baseURL),
    searchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    fastPrimaryProvider: id,
    fastMaxFallbacks: 0,
    chineseSearchOrder: [id],
    defaultSearchOrder: [id],
    anysearchEnabled: false,
    keenableEnabled: false,
    exaEnabled: false,
    tavilyEnabled: false,
    firecrawlEnabled: false,
    tinyfishEnabled: false,
    crawl4aiEnabled: false,
    httpEnabled: false,
  });
  const baseURLFor = () => `https://zhihu-${randomUUID().replaceAll('-', '').slice(0, 16)}.invalid`;
  const quotaReply = () =>
    json({
      Code: 0,
      Data: [
        { APIID: 'global_search', RemainingQuota: 10, TotalQuota: 100, TotalUsed: 90 },
        { APIID: 'zhihu_search', RemainingQuota: 10, TotalQuota: 100, TotalUsed: 90 },
      ],
    });
  const failureResponder =
    (status: number, marker: string, business = false): FetchResponder =>
    (url) => {
      const path = new URL(url).pathname;
      if (path === '/api/v1/quota') return quotaReply();
      if (path.endsWith('/global_search') || path.endsWith('/zhihu_search')) {
        if (business) return json({ Code: 30001, Message: marker });
        return new Response(JSON.stringify({ error: `SYNTHETIC_MARKER upstream detail ${marker}`, Message: marker }), {
          status,
          headers: {
            'content-type': 'application/json',
            ...(status === 429 ? { 'retry-after': '1' } : {}),
          },
        });
      }
      throw new Error('unexpected synthesized request');
    };
  const readHumanizedKey = (payload: Record<string, unknown>): string | undefined => {
    const humanized: unknown = client.humanizeVerifyError({
      providerId: typeof payload.providerId === 'string' ? payload.providerId : '',
      code: typeof payload.code === 'string' ? payload.code : '',
      message: typeof payload.message === 'string' ? payload.message : '',
    });
    return isRecord(humanized) && typeof humanized.key === 'string' ? humanized.key : undefined;
  };
  const errorFacts = (error: unknown, marker: string) => {
    assert.ok(error instanceof Error, 'Zhihu search must throw an Error');
    const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
    const cause = 'cause' in error && isRecord(error.cause) ? error.cause : undefined;
    const outerStatus = 'status' in error && typeof error.status === 'number' ? error.status : undefined;
    const causeStatus = cause !== undefined && typeof cause.status === 'number' ? cause.status : undefined;
    const outerRetry = 'retryAfterMs' in error && typeof error.retryAfterMs === 'number' ? error.retryAfterMs : undefined;
    const causeRetry = cause !== undefined && typeof cause.retryAfterMs === 'number' ? cause.retryAfterMs : undefined;
    return {
      code,
      message: error.message,
      status: outerStatus ?? causeStatus,
      retryAfterMs: outerRetry ?? causeRetry,
      leak: containsDeep(error, marker),
    };
  };
  const runHealth = async (id: string, marker: string, status: number, business = false) => {
    const reference = caseReference(`HEALTH_${id}`);
    const baseURL = baseURLFor();
    return withSyntheticKeys([{ reference, value: marker }], async () => {
      const host = mountPlugin({ config: configFor(id, reference, baseURL), credentials: { resolve: async () => undefined } });
      const route = host.routes.get('/dsh-reach/health');
      assert.ok(route, 'mounted health route missing');
      const run = await withRecordingFetch(
        async () => {
          const request: RouteRequest = Object.assign(
            Readable.from([Buffer.from(JSON.stringify({ providerId: id, capability: 'search' }), 'utf8')]),
            { method: 'POST', headers: {} },
          );
          let responseStatus = 0;
          let raw = '';
          const response: RouteResponse = {
            writeHead(code) {
              responseStatus = code;
            },
            end(payload) {
              raw = String(payload ?? '');
            },
          };
          await route.handler(request, response);
          const parsed: unknown = JSON.parse(raw);
          assert.ok(isRecord(parsed), 'health response must be a JSON object');
          return { httpStatus: responseStatus, raw, payload: parsed };
        },
        { responder: failureResponder(status, marker, business) },
      );
      return run.value;
    });
  };
  const runBusiness = async (id: string, marker: string, status: number, business = false) => {
    const reference = caseReference(`BUSINESS_${id}`);
    const baseURL = baseURLFor();
    return withSyntheticKeys([{ reference, value: marker }], async () => {
      const host = mountPlugin({ config: configFor(id, reference, baseURL), credentials: { resolve: async () => undefined } });
      const provider = host.search.get(id);
      const search = provider?.search;
      assert.ok(typeof search === 'function', 'mounted Zhihu search entry missing');
      const run = await withRecordingFetch(
        async () => {
          try {
            await search({ query: 'SYNTHETIC_MARKER query', maxResults: 1 });
          } catch (error) {
            return errorFacts(error, marker);
          }
          assert.fail('Zhihu search must fail for this SYNTHETIC_MARKER upstream response');
        },
        { responder: failureResponder(status, marker, business) },
      );
      return { ...run.value, calls: run.calls.length };
    });
  };
  const runAutoBusiness = async (id: string, marker: string, status: number, business = false) => {
    const reference = caseReference(`AUTO_${id}`);
    const baseURL = baseURLFor();
    return withSyntheticKeys([{ reference, value: marker }], async () => {
      const host = mountPlugin({
        config: autoConfigFor(id, reference, baseURL),
        credentials: { resolve: async () => undefined },
      });
      const provider = host.search.get('auto');
      const search = provider?.search;
      assert.ok(typeof search === 'function', 'mounted auto search entry missing');
      const run = await withRecordingFetch(
        async () => {
          try {
            await search({ query: 'sample query', maxResults: 1 });
          } catch (error) {
            return errorFacts(error, marker);
          }
          assert.fail('auto search must fail for this synthesized upstream response');
        },
        { responder: failureResponder(status, marker, business) },
      );
      return { ...run.value, calls: run.calls.length };
    });
  };
  const runRotation = async (id: string) => {
    const reference = caseReference(`ROTATE_${id}`);
    const backupReference = `${reference}_2`;
    const baseURL = baseURLFor();
    const primary = caseMarker('PRIMARY');
    const backup = caseMarker('BACKUP');
    return withSyntheticKeys(
      [
        { reference, value: primary },
        { reference: backupReference, value: backup },
      ],
      async () => {
        const responder: FetchResponder = (url, init) => {
          const path = new URL(url).pathname;
          if (path === '/api/v1/quota') return quotaReply();
          if (path.endsWith('/global_search') || path.endsWith('/zhihu_search')) {
            const authorization = new Headers(init?.headers).get('authorization');
            if (authorization === `Bearer ${primary}`) {
              const status = id === 'zhihu' ? 401 : 429;
              return new Response(JSON.stringify({ error: `SYNTHETIC_MARKER rejected ${primary}` }), {
                status,
                headers: {
                  'content-type': 'application/json',
                  ...(status === 429 ? { 'retry-after': '1' } : {}),
                },
              });
            }
            if (authorization === `Bearer ${backup}`) {
              return json({
                Code: 0,
                Data: {
                  Items: [
                    {
                      Url: 'https://www.zhihu.com/question/1',
                      Title: 'SYNTHETIC_MARKER result',
                      ContentText: 'SYNTHETIC_MARKER body',
                    },
                  ],
                },
              });
            }
          }
          throw new Error('unexpected synthesized rotation request');
        };
        const host = mountPlugin({
          config: configFor(id, reference, baseURL),
          credentials: { resolve: async () => undefined },
        });
        const provider = host.search.get(id);
        const search = provider?.search;
        assert.ok(typeof search === 'function', 'mounted Zhihu rotation entry missing');
        const run = await withRecordingFetch(() => search({ query: 'SYNTHETIC_MARKER query', maxResults: 1 }), {
          responder,
        });
        assert.equal(run.value.sources.length, 1, 'the backup credential must answer search');
        assert.equal(containsText(run.value, primary), false, 'successful rotation must not echo the rejected credential');
        const searchCalls = run.calls.filter((call) => {
          const path = new URL(call.url).pathname;
          return path.endsWith('/global_search') || path.endsWith('/zhihu_search');
        });
        assert.equal(searchCalls.length, 2, 'primary failure must rotate to the backup credential');
        assert.equal(
          new Headers(searchCalls[0]?.headers).get('authorization') === `Bearer ${primary}`,
          true,
          'primary credential must be attempted first',
        );
        assert.equal(
          new Headers(searchCalls[1]?.headers).get('authorization') === `Bearer ${backup}`,
          true,
          'backup credential must be attempted second',
        );
      },
    );
  };

  const modes = ['zhihu', 'zhihu-site'];
  const httpCases: ReadonlyArray<readonly [number, string, string]> = [
    [401, 'WEB_PROVIDER_ERROR', 'verifyReasonAuth'],
    [403, 'WEB_PROVIDER_ERROR', 'verifyReasonAuth'],
    [429, 'WEB_RATE_LIMITED', 'verifyReasonRateLimited'],
    [503, 'WEB_PROVIDER_ERROR', 'verifyReasonServer'],
  ];
  for (const id of modes) {
    for (const [status, expectedCode, expectedHumanKey] of httpCases) {
      const healthMarker = caseMarker('HEALTH');
      const health = await runHealth(id, healthMarker, status);
      assert.equal(health.httpStatus, 200, `${id} ${status}: health endpoint must return its own JSON status`);
      assert.equal(health.payload.ok, false, `${id} ${status}: failed probe must be marked not ok`);
      assert.equal(health.payload.code, expectedCode, `${id} ${status}: HTTP failure must keep the expected error class`);
      const message = typeof health.payload.message === 'string' ? health.payload.message : '';
      assert.equal(containsText(health.raw, healthMarker), false, `${id} ${status}: health payload must not echo upstream detail`);
      assert.equal(containsText(message, `(HTTP ${status})`), true, `${id} ${status}: health error must keep the exact HTTP status`);
      assert.equal(readHumanizedKey(health.payload), expectedHumanKey, `${id} ${status}: health feedback must keep the localized reason`);

      const businessMarker = caseMarker('BUSINESS');
      const business = await runBusiness(id, businessMarker, status);
      assert.equal(business.calls > 0, true, `${id} ${status}: business search must reach the synthesized upstream`);
      assert.equal(business.code, expectedCode, `${id} ${status}: business search must keep the expected error class`);
      assert.equal(business.leak, false, `${id} ${status}: public search error including cause must not echo upstream detail`);
      assert.equal(business.status, status, `${id} ${status}: public search error must retain the numeric HTTP status`);
      if (status === 429) {
        assert.equal(business.retryAfterMs, 1000, `${id} ${status}: public search error must retain retryAfterMs for rotation`);
      }
      if (status === 401 || status === 403) {
        assert.equal(
          business.message.includes('Check the API key and permissions'),
          true,
          `${id} ${status}: auth failure must advise checking the key and permissions`,
        );
      }
      assert.equal(containsText(business.message, `(HTTP ${status})`), true, `${id} ${status}: business search must keep the HTTP status`);

      const autoMarker = caseMarker('AUTO');
      const auto = await runAutoBusiness(id, autoMarker, status);
      assert.equal(auto.calls > 0, true, `${id} ${status}: auto search must reach the synthesized upstream`);
      assert.equal(auto.leak, false, `${id} ${status}: auto search error including cause must not echo upstream detail`);
      assert.equal(containsText(auto.message, `(HTTP ${status})`), true, `${id} ${status}: auto search must keep the HTTP status`);
      if (status === 401 || status === 403) {
        assert.equal(
          auto.message.includes('Check the API key and permissions'),
          true,
          `${id} ${status}: auto auth failure must keep the key and permissions advice`,
        );
      }
    }

    const rateMarker = caseMarker('BUSINESS_RATE');
    const rateHealth = await runHealth(id, rateMarker, 200, true);
    assert.equal(rateHealth.payload.code, 'WEB_RATE_LIMITED', 'business code 30001 must remain rate limited');
    const rateMessage = typeof rateHealth.payload.message === 'string' ? rateHealth.payload.message : '';
    assert.equal(containsText(rateHealth.raw, rateMarker), false, 'business health error must not echo Message');
    assert.equal(containsText(rateMessage, '30001'), true, 'safe business code must be retained');
    assert.equal(rateMessage.toLowerCase().includes('try again later'), true, 'rate limit must include actionable guidance');

    const rateBusinessMarker = caseMarker('BUSINESS_RATE_SEARCH');
    const rateBusiness = await runBusiness(id, rateBusinessMarker, 200, true);
    assert.equal(rateBusiness.code, 'WEB_RATE_LIMITED', 'business search code 30001 must remain rate limited');
    assert.equal(rateBusiness.leak, false, 'public business error including cause must not echo the upstream Message');
    const rateAutoMarker = caseMarker('AUTO_RATE');
    const rateAuto = await runAutoBusiness(id, rateAutoMarker, 200, true);
    assert.equal(rateAuto.calls > 0, true, 'auto search must reach the synthesized upstream');
    assert.equal(rateAuto.leak, false, 'auto search error including cause must not echo the upstream Message');
    assert.equal(rateAuto.message.toLowerCase().includes('try again later'), true, 'auto rate limit must keep actionable guidance');
    await runRotation(id);
  }
});

await runChecks(asEntries(), { failure: 'full' });
