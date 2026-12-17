#!/usr/bin/env node

import assert from 'node:assert/strict';

import { AnySearchClient } from '../../src/providers/anysearchClient.ts';
import { readResponseText, requestJSON } from '../../src/http.ts';
import { resolveSettings } from '../../src/settings.ts';
import { TavilyProvider } from '../../src/providers/tavily.ts';
import { mapZhihuSearch, ZhihuProvider } from '../../src/providers/zhihu.ts';
import { equal, ok, same, withRecordingFetch, runChecks, OFFLINE_FETCH_STUB, createInvariantRegistry } from '../../scripts/gates-lib.ts';
import type { FetchResponder } from '../../scripts/gates-lib.ts';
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
    'API error 30001',
    'quota message',
  );
  equal(
    (await throwsCode(() => mapZhihuSearch({ Code: 30001, Message: '额度用尽' }), 'WEB_RATE_LIMITED', 'quota text')).message,
    '额度用尽',
    'quota text kept',
  );
  equal(
    (await throwsCode(() => mapZhihuSearch({ Code: 1001 }), 'WEB_PROVIDER_ERROR', 'other code')).message,
    'API error 1001',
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

await runChecks(asEntries(), { failure: 'full' });
