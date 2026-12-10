#!/usr/bin/env node

import { AnySearchClient } from '../src/providers/anysearchClient.ts';
import {
  GithubProvider,
  mapGithubDiscussionSearch,
  mapGithubIssueSearch,
  mapGithubRepo,
  mapGithubRepoSearch,
} from '../src/providers/github.ts';
import { readResponseText, requestJSON } from '../src/http.ts';
import { resolveSettings } from '../src/settings.ts';
import { TavilyProvider } from '../src/providers/tavily.ts';
import { mapZhihuSearch, ZhihuProvider } from '../src/providers/zhihu.ts';
import { verifyXTool } from '../src/tools/x/verify.ts';
import { toolWires } from '../src/tools/wire.ts';
import { equal, ok, same, withRecordingFetch } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const CASES = [];
const invariant = (id, body) => CASES.push({ id, body });
const GH = 'https://github.com/acme/widgets';
const AS = 'https://api.anysearch.invalid';
const Z = 'https://www.zhihu.com/question/';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const page = (body) => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });

const responderOf =
  (...steps) =>
  (_url, _init, index) => {
    const step = steps[index];
    if (step === undefined) throw new Error(`unexpected upstream call #${index + 1}`);
    return typeof step === 'function' ? step() : step;
  };

const caughtOf = async (fn) => {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  return undefined;
};

const throwsCode = async (fn, code, label) => {
  const error = await caughtOf(fn);
  ok(error !== undefined, `${label}: nothing was thrown`);
  equal(error.code, code, label);
  return error;
};

const replay = (fn, ...steps) => withRecordingFetch(fn, { responder: responderOf(...steps) });
const failedRun = (fn, ...steps) => withRecordingFetch(() => caughtOf(fn), { responder: responderOf(...steps) });
const failure = async (fn, ...steps) => (await failedRun(fn, ...steps)).value;
const messageHas = (error, pattern, label) => ok(pattern.test(String(error?.message)), `${label}: ${String(error?.message)}`);

const noKey = async () => undefined;
const github = () => new GithubProvider({ settings: () => resolveSettings({ requestTimeoutMs: 5_000 }), resolveKey: noKey });
const anysearch = (baseURL = AS, resolveApiKey = noKey, apiKeyReference) =>
  new AnySearchClient({ baseURL, resolveApiKey, ...(apiKeyReference === undefined ? {} : { apiKeyReference }), timeoutMs: 2_000 });
const zhihuItem = (url) => ({ Url: url, Title: '标题', ContentText: '正文', AuthorName: '知乎用户' });
const repoJson = (slug, extra = {}) => ({
  html_url: `https://github.com/${slug}`,
  full_name: slug,
  description: 'Widgets for humans',
  stargazers_count: 42,
  pushed_at: '2026-12-09T08:00:00Z',
  ...extra,
});

invariant('C430', async () => {
  const D = (id, extra = {}) => ({ __typename: 'Discussion', url: `${GH}/discussions/${id}`, ...extra });
  const nodes = [
    { __typename: 'Repository' },
    D(1, { url: 'not a url' }),
    D(12, {
      title: '  How do streams flush?  ',
      comments: { totalCount: 7 },
      category: { name: 'Q&A' },
      isAnswered: true,
      updatedAt: '2026-12-09T10:00:00Z',
    }),
    D(13),
  ];
  const result = mapGithubDiscussionSearch({ data: { search: { nodes } } });
  await throwsCode(() => mapGithubDiscussionSearch({ data: { search: {} } }), 'WEB_INVALID_RESPONSE', 'nodes missing');
  same(
    result.sources.map((source) => source.url),
    [`${GH}/discussions/12`, `${GH}/discussions/13`],
    'urls',
  );
  equal(result.sources[0].snippet, '7 条评论 · Q&A · 已解决 · 最后活动 2026-12-09T10:00:00Z', 'summary');
  equal(result.sources[1].snippet, '0 条评论', 'bare summary');
  const miss = await failedRun(
    () => github().search({ query: 'site:github.com/acme/widgets/discussions streams' }),
    page('<html>no list</html>'),
  );
  equal(new URL(miss.calls[0].url).pathname, '/acme/widgets/discussions', 'page path');
  equal(miss.value?.code, 'WEB_INVALID_RESPONSE', 'page error');
});

invariant('C431', async () => {
  const direct = await replay(
    () => github().search({ query: 'acme/widgets', maxResults: 5 }),
    json(repoJson('acme/widgets', { language: 'TypeScript', topics: ['widgets', 'tools'] })),
  );
  equal(direct.calls[0].url, 'https://api.github.com/repos/acme/widgets', 'repo endpoint');
  equal(direct.value.sources[0].url, 'https://github.com/acme/widgets', 'repo url');
  equal(direct.value.sources[0].snippet, 'Widgets for humans\n★ 42 · TypeScript · widgets, tools', 'repo snippet');
  const missing = await replay(
    () => github().search({ query: 'acme/widgets', maxResults: 5 }),
    json({ message: 'Not Found' }, 404),
    json({ items: [repoJson('acme/widgets2', { description: 'Second chance', stargazers_count: 1 })] }),
  );
  equal(missing.calls.length, 2, 'search fallback');
  ok(missing.calls[1].url.startsWith('https://api.github.com/search/repositories?q=acme%2Fwidgets'), missing.calls[1].url);
  equal(missing.value.sources[0].url, 'https://github.com/acme/widgets2', 'fallback url');
});

invariant('C432', async () => {
  await throwsCode(() => mapGithubRepo({}), 'WEB_INVALID_RESPONSE', 'non-repository payload');
  await throwsCode(() => mapGithubRepoSearch({ items: 'nope' }), 'WEB_INVALID_RESPONSE', 'non-array items');
  const issue = Object.assign(
    { html_url: `${GH}/issues/1`, title: '  Crash on start ', body: 'Stack trace' },
    { state: 'open', comments: 3, created_at: '2026-12-01T00:00:00Z' },
  );
  const pull = { html_url: `${GH}/pull/2`, title: 'Faster widgets', pull_request: {}, state: 'open', comments: 0 };
  const issues = mapGithubIssueSearch({ items: [issue, pull, { html_url: 'not a url' }] });
  equal(issues.sources.length, 1, 'pull request dropped');
  equal(issues.sources[0].snippet, 'Stack trace\n\n[open · 3 条评论]', 'issue snippet');
  const withPulls = mapGithubIssueSearch({ items: [issue, pull] }, 4_000, true);
  equal(withPulls.sources.length, 2, 'pull request kept');
});

invariant('C433', async () => {
  equal(anysearch().available(), true, 'available');
  equal(anysearch('not a url').available(), false, 'unparsable base');
  equal((await caughtOf(() => anysearch('not a url').search({ query: 'gate' })))?.message, 'AnySearch base URL is invalid', 'invalid base');
  const reference = ['ANYSEARCH', 'API', 'KEY'].join('_');
  const byReference = await caughtOf(() => anysearch(AS, async () => reference, reference).search({ query: 'gate' }));
  messageHas(byReference, /credential is a placeholder/u, 'placeholder reference');
  const sample = await caughtOf(() => anysearch(AS, async () => ['as_sk', 'your', 'key'].join('_')).search({ query: 'gate' }));
  messageHas(sample, /credential is a placeholder/u, 'placeholder sample');
  const faults = [
    ['envelope', () => json({ code: 0 }), /returned an invalid response: data must be an object/u],
    ['upstream', () => json({ request_id: 'req-7', message: 'boom' }, 500), /HTTP 500, auth anonymous, request_id req-7/u],
    ['credential', () => json({ message: 'invalid api key' }, 401), /authentication rejected; upstream body withheld/u],
    [
      'unexpected',
      () => ({
        status: 200,
        headers: {
          get: () => {
            throw new TypeError('no header reader');
          },
        },
        body: null,
      }),
      /request failed: no header reader/u,
    ],
  ];
  const found = new Map();
  for (const [label, respond, pattern] of faults) {
    const error = await failure(() => anysearch().search({ query: 'gate' }), respond);
    found.set(label, error);
    messageHas(error, pattern, label);
  }
  equal(found.get('upstream').requestId, 'req-7', 'request id');
  ok(!String(found.get('credential')?.message).includes('invalid api key'), 'no upstream echo');
});

invariant('C434', async () => {
  const parsed = await replay(
    () => anysearch().search({ query: 'gate' }),
    json({ code: 0, data: { results: [{ url: 'http://[bad', title: 'dropped' }, { url: 42 }, null, { url: '', title: 'no url' }] } }),
  );
  same(parsed.value.results, [{ title: 'no url' }], 'url-less result');
  same(parsed.value.metadata, { totalResults: 0, searchTimeMs: 0, urlLessResults: 1, droppedInvalidUrlResults: 1 }, 'metadata counts');
  const faults = [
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
      settings: () => resolveSettings({ requestTimeoutMs: 5_000 }),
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
  same(advanced.calls[0].body.include_domains, ['a.example', 'b.example'], 'include domains');
  equal(advanced.calls[0].body.filter_by_published_date, true, 'date filter');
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
  const faults = [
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
      settings: () => resolveSettings({ requestTimeoutMs: 5_000 }),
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
  const faults = [
    ['plain text', 'gate broke', 'gate broke'],
    ['error.message', { error: { message: 'message shape' } }, 'message shape'],
    ['error.error', { error: { error: 'nested error shape' } }, 'nested error shape'],
    ['detail.error', { detail: { error: 'detail error shape' } }, 'detail error shape'],
    ['detail[].msg', { detail: [{ msg: 'first' }, { other: 'ignored' }, { msg: 'second' }] }, 'first; second'],
  ];
  for (const [label, payload, expected] of faults) {
    const response = typeof payload === 'string' ? new Response(payload, { status: 400 }) : json(payload, 400);
    const run = await failedRun(() => requestJSON('https://probe.example/page'), response);
    equal(run.value.code, 'WEB_PROVIDER_ERROR', `${label}: code`);
    messageHas(run.value, new RegExp(`: ${expected}$`, 'u'), `${label}: detail`);
  }
});

const AUTH_COOKIE_NAME = ['auth', 'token'].join('_');
const FAKE_X_COOKIE = [`${AUTH_COOKIE_NAME}=${['gate', 'fake'].join('-')}`, `ct0=${['gate', 'csrf'].join('-')}`].join('; ');
const X_ON = { xTools: { enabled: true, cookieRef: 'X_COOKIE' } };

invariant('C438', async () => {
  const verify = (settings, resolve) => caughtOf(() => verifyXTool(() => settings, resolve));
  const denials = [
    [{ xTools: { enabled: false } }, async () => FAKE_X_COOKIE, 'switched off'],
    [X_ON, undefined, 'no resolver'],
    [X_ON, noKey, 'empty store'],
    [{ xTools: { enabled: true, cookieRef: '   ' } }, async () => FAKE_X_COOKIE, 'blank ref'],
  ];
  for (const [settings, resolve, label] of denials) equal((await verify(settings, resolve))?.code, 'WEB_PROVIDER_UNAVAILABLE', label);
  equal((await verify(X_ON, async () => `ct0=${['gate', 'csrf'].join('-')}`))?.code, 'X_COOKIE_MISSING', 'no auth token');
  equal((await verify(X_ON, async () => `${AUTH_COOKIE_NAME}=${['gate', 'fake'].join('-')}`))?.code, 'X_COOKIE_INVALID', 'no ct0');
  const wire = toolWires.x;
  const original = wire.send;
  const sent = [];
  wire.send = async (prepared) => {
    sent.push(prepared);
    return json({ data: { search_by_raw_query: { search_timeline: { timeline: { instructions: [] } } } } });
  };
  try {
    const result = await verifyXTool(
      () => ({ ...X_ON, requestTimeoutMs: 5_000 }),
      async () => FAKE_X_COOKIE,
    );
    equal(result.ok, true, 'ok');
    equal(result.count, 0, 'count');
    ok(Number.isFinite(result.latencyMs), 'latency');
    equal(sent.length, 1, 'one request');
    ok(String(sent[0].url).includes('/SearchTimeline'), String(sent[0].url));
    ok(
      sent[0].headers.some(([name]) => name.toLowerCase() === 'cookie'),
      'cookie header',
    );
  } finally {
    wire.send = original;
  }
});

let passed = 0;
let failed = 0;
for (const { id, body } of CASES) {
  try {
    await body();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error?.message ?? error)}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
