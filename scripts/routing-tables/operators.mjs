import { ok, same, equal, JSON_BODY, withRecordingFetch } from '../gates-lib.mjs';
import { PROVIDER_CATALOG } from '../../src/catalog.ts';
import { normalizeAihotQuery } from '../../src/providers/aihot.ts';
import { AnySearchProvider } from '../../src/providers/anysearch.ts';
import { ExaProvider } from '../../src/providers/exa.ts';
import { FirecrawlProvider } from '../../src/providers/firecrawl.ts';
import { GithubProvider } from '../../src/providers/github.ts';
import { KeenableProvider } from '../../src/providers/keenable.ts';
import { dateBoundary, operatorNote, queryWithoutOperators } from '../../src/providers/shared.ts';
import { TavilyProvider } from '../../src/providers/tavily.ts';
import { isZhihuHost, ZhihuProvider, ZhihuSiteProvider } from '../../src/providers/zhihu.ts';
import { wantsBilibili, wantsX, wantsXhs } from '../../src/query.ts';
import { resolveSettings } from '../../src/settings.ts';
import { fakeResolveKey, rawProvider, readSources, ZHIHU_SETTINGS } from './lib.mjs';

export async function c41AihotTailStrip() {
  const tail = [
    ['DeepSeek Harness 最新版本', 'DeepSeek Harness'],
    ['AI 发布了什么', 'AI'],
    ['模型更新了没', '模型'],
    ['deepseek 新版本', 'deepseek'],
    ['AI 新品上市', 'AI'],
  ];
  for (const [query, expected] of tail) equal(normalizeAihotQuery(query), expected, `the news tail of ${query} was not stripped`);
  const middle = ['版本控制工具', 'node 版本管理', 'Windows 更新 卡住', 'npm publish', '发布订阅'];
  for (const query of middle) equal(normalizeAihotQuery(query), query, `${query} lost a news word that carries its meaning`);
  equal(normalizeAihotQuery('2026年11月 AI 行业新闻'), 'AI', 'dates and generic news words survived normalization');
  equal(normalizeAihotQuery('AI industry news November 2026'), 'AI', 'English dates and news words survived normalization');
}

export async function c42ZhihuHostRouting() {
  const zhihuHosts = ['zhihu.com', 'www.zhihu.com', 'zhihu.com/', 'zhihu.com/path', 'ZHIHU.COM', 'zhuanlan.zhihu.com'];
  for (const host of zhihuHosts) ok(isZhihuHost(host) === true, `${host} is no longer read as a Zhihu host`);
  for (const host of ['notzhihu.com', 'zhihu.com.evil.com', 'zhihu.co', 'example.com', '', undefined]) {
    ok(isZhihuHost(host) === false, `${host} is wrongly read as a Zhihu host`);
  }
  const siteQueries = ['www.zhihu.com', 'ZHIHU.COM', 'zhuanlan.zhihu.com', 'm.zhihu.com'];
  for (const host of siteQueries) {
    const settings = ZHIHU_SETTINGS();
    const before = JSON.stringify(settings.zhihu);
    const run = await withRecordingFetch(
      async (calls) => {
        const provider = new ZhihuProvider({ settings: () => settings, resolveKey: fakeResolveKey() });
        await provider.search({ query: `site:${host} 怎么评价 DeepSeek`, maxResults: 4 });
        return calls;
      },
      {
        responder: () =>
          new Response(JSON.stringify({ Code: 0, Message: 'success', Data: { Items: [] } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      },
    );
    const paths = run.calls.map((call) => new URL(call.url).pathname);
    same(paths, ['/api/v1/content/zhihu_search'], `site:${host} did not switch this request to Zhihu site search`);
    equal(new URL(run.calls[0].url).searchParams.get('Filter'), null, `site:${host} still sent a host filter to site search`);
    equal(new URL(run.calls[0].url).searchParams.get('Query'), '怎么评价 DeepSeek', `site:${host} left the operator in the query text`);
    equal(JSON.stringify(settings.zhihu), before, 'the search mutated the user settings instead of routing this request only');
  }
  for (const [host, expected] of [
    ['github.com', 'host=="github.com"'],
    ['zhihu.com.evil.com', 'host=="zhihu.com.evil.com"'],
    ['notzhihu.com', 'host=="notzhihu.com"'],
  ]) {
    const settings = ZHIHU_SETTINGS();
    const run = await withRecordingFetch(
      async (calls) => {
        const provider = new ZhihuProvider({ settings: () => settings, resolveKey: fakeResolveKey() });
        await provider.search({ query: `site:${host} node timeout`, maxResults: 4 });
        return calls;
      },
      {
        responder: () =>
          new Response(JSON.stringify({ Code: 0, Message: 'success', Data: { Items: [] } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      },
    );
    const global = run.calls.find((call) => new URL(call.url).pathname.endsWith('/global_search'));
    ok(global !== undefined, `site:${host} left global search, so the suffix match is too loose`);
    equal(new URL(global.url).searchParams.get('Filter'), expected, `site:${host} built the wrong host filter`);
    equal(new URL(global.url).searchParams.get('Query'), 'node timeout', `site:${host} left the operators in the query text`);
  }
  const dated = await withRecordingFetch(
    async (calls) => {
      const provider = new ZhihuProvider({ settings: ZHIHU_SETTINGS, resolveKey: fakeResolveKey() });
      const result = await provider.search({ query: 'site:zhihu.com after:2026-01-01 怎么评价 DeepSeek', maxResults: 4 });
      return { calls, result };
    },
    {
      responder: () =>
        new Response(JSON.stringify({ Code: 0, Message: 'success', Data: { Items: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    },
  );
  same(
    dated.value.calls.map((call) => new URL(call.url).pathname),
    ['/api/v1/content/zhihu_search'],
    'a dated Zhihu site query left site search',
  );
  equal(
    new URL(dated.value.calls[0].url).searchParams.get('Query'),
    '怎么评价 DeepSeek',
    'a dated Zhihu site query kept the operators in the text',
  );
  ok(
    /after:|before:.*not applied|date/iu.test(dated.value.result.content ?? ''),
    'the dropped date operator was not reported on the result',
  );
}

export async function c43KeenableExaOperators() {
  const keenableSettings = () => ({
    ...resolveSettings(),
    keenable: { ...resolveSettings().keenable, baseURL: 'https://keenable.gate.invalid' },
  });
  const exaSettings = () => ({ ...resolveSettings(), exa: { ...resolveSettings().exa, baseURL: 'https://exa.gate.invalid' } });
  const lookalike = JSON.stringify({
    results: [
      { title: 'root', url: 'https://github.com/a' },
      { title: 'io', url: 'https://github.io/a' },
      { title: 'lookalike', url: 'https://github.com.evil.example/a' },
      { title: 'prefix', url: 'https://mygithub.com/a' },
    ],
  });
  for (const [name, build] of [
    ['Keenable', (settings) => new KeenableProvider({ settings, resolveKey: fakeResolveKey() })],
    ['Exa', (settings) => new ExaProvider({ settings, resolveKey: fakeResolveKey() })],
  ]) {
    const settings = name === 'Keenable' ? keenableSettings : exaSettings;
    const run = await withRecordingFetch(
      async (calls) => {
        const provider = build(settings);
        const result = await provider.search({ query: 'site:github.com after:2026-01-01 before:2026 deepseek', maxResults: 3 });
        return { calls, result };
      },
      { responder: () => new Response(lookalike, { status: 200, headers: { 'content-type': 'application/json' } }) },
    );
    const body = run.value.calls[0].body;
    equal(body.query, 'deepseek', `${name} left an operator it translated in the query text`);
    same(
      run.value.result.sources.map((source) => source.url),
      ['https://github.com/a'],
      `${name} kept a lookalike host, so the site filter is not a domain-suffix match`,
    );
    ok(
      body.site === 'github.com' || JSON.stringify(body.includeDomains) === '["github.com"]',
      `${name} did not translate site: into a request parameter`,
    );
  }
}

export async function c44OperatorStrippingAtEveryConstructionPoint() {
  const settings = () => resolveSettings();
  const probe = 'deepseek site:example.com lang:zh after:2026-01-01 before:2026-06-30';
  const points = [
    {
      name: 'anysearch.search',
      run: () => new AnySearchProvider({ settings, resolveKey: fakeResolveKey() }).search({ query: probe, maxResults: 5 }),
      payload: (call) => call.body.query,
      translated: [],
    },
    {
      name: 'keenable.search',
      run: () => new KeenableProvider({ settings, resolveKey: fakeResolveKey() }).search({ query: probe, maxResults: 5 }),
      payload: (call) => call.body.query,
      translated: ['site', 'date'],
    },
    {
      name: 'tavily.search',
      run: () => new TavilyProvider({ settings, resolveKey: fakeResolveKey() }).search({ query: probe, maxResults: 5 }),
      payload: (call) => call.body.query,
      translated: ['site', 'lang', 'date'],
    },
    {
      name: 'tavily.searchWithDomains',
      run: () =>
        new TavilyProvider({ settings, resolveKey: fakeResolveKey() }).searchWithDomains(
          { query: 'deepseek site:github.com', maxResults: 3 },
          ['github.com'],
        ),
      payload: (call) => call.body.query,
      translated: ['site'],
    },
    {
      name: 'firecrawl.search',
      run: () => new FirecrawlProvider({ settings, resolveKey: fakeResolveKey() }).search({ query: probe, maxResults: 5 }),
      payload: (call) => call.body.query,
      translated: ['site', 'lang', 'date'],
    },
    {
      name: 'exa.search',
      run: () => new ExaProvider({ settings, resolveKey: fakeResolveKey() }).search({ query: probe, maxResults: 5 }),
      payload: (call) => call.body.query,
      translated: ['site', 'date'],
    },
    {
      name: 'zhihu.search(global)',
      run: () =>
        new ZhihuProvider({ settings: ZHIHU_SETTINGS, resolveKey: fakeResolveKey() }).search({
          query: 'site:github.com after:2026-01-01 node timeout',
          maxResults: 4,
        }),
      payload: (call) => new URL(call.url).searchParams.get('Query'),
      translated: ['site', 'date'],
    },
    {
      name: 'zhihu-site.search',
      run: () =>
        new ZhihuSiteProvider({ settings: ZHIHU_SETTINGS, resolveKey: fakeResolveKey() }).search({
          query: 'site:zhihu.com 怎么评价 DeepSeek',
          maxResults: 4,
        }),
      payload: (call) => new URL(call.url).searchParams.get('Query'),
      translated: ['site'],
    },
    {
      name: 'github.search',
      run: () =>
        new GithubProvider({ settings, resolveKey: fakeResolveKey() }).search({
          query: 'site:github.com/qikairo7/dsh-reach',
          maxResults: 5,
        }),
      payload: (call) => new URL(call.url).searchParams.get('q') ?? call.body?.variables?.q ?? '',
      translated: ['site'],
    },
  ];
  for (const point of points) {
    const run = await withRecordingFetch(
      async (calls) => {
        await point.run();
        return calls;
      },
      { responder: () => new Response(JSON_BODY, { status: 200, headers: { 'content-type': 'application/json' } }) },
    );
    ok(run.calls.length > 0, `${point.name} sent no request`);
    const reading = point.payload(run.calls[0]);
    ok(typeof reading === 'string', `${point.name} sent no query field this gate can read`);
    for (const operator of point.translated) {
      ok(!new RegExp(`(?:^|\\s)${operator}:`, 'u').test(reading), `${point.name} left ${operator}: in the query it sent`);
    }
  }
  same(
    queryWithoutOperators('deepseek harness', { site: undefined, after: undefined }),
    'deepseek harness',
    'a query can change without operators',
  );
  same(
    queryWithoutOperators('deepseek site:github.com harness', { site: 'github.com' }),
    'deepseek harness',
    'site: no longer leaves the query text',
  );
  same(
    queryWithoutOperators('deepseek site:github.com after:2026-01-01 before:2026-06-30', {
      site: 'github.com',
      after: '2026-01-01',
      before: '2026-06-30',
    }),
    'deepseek',
    'the date operators no longer leave the query text',
  );
  same(
    queryWithoutOperators('site:github.com', { site: 'github.com' }),
    'site:github.com',
    'a query that is only operators lost its fallback',
  );
  equal(
    operatorNote('AnySearch', { site: 'example.com' }, ['lang']),
    'Note: AnySearch search takes no site: filter, so site: was not applied to this request.',
    'the operator note no longer names the dropped operator',
  );
  equal(
    operatorNote('AnySearch', { site: 'example.com', after: '2026-01-01', before: '2026-06-30' }, ['lang']),
    'Note: AnySearch search takes no site:, after: and before: filter, so site:, after: and before: were not applied to this request.',
    'the operator note no longer lists every dropped operator',
  );
  equal(
    operatorNote('Tavily', { site: 'example.com', lang: 'zh', after: '2026-01-01' }, ['site', 'lang', 'date']),
    undefined,
    'a fully applied request still carries a note',
  );
}

const PROBES = {
  site: 'DeepSeek site:example.com',
  date: 'DeepSeek after:2026-01-01',
  lang: 'DeepSeek lang:ja',
  language: 'DeepSeek 搜索引擎',
  news: 'DeepSeek 最新 发布 新闻',
};

const OPERATOR_WIRE = {
  anysearch: { language: { probe: PROBES.language, field: 'language', value: 'zh' } },
  keenable: {
    site: { probe: PROBES.site, field: 'site', value: 'example.com' },
    date: { probe: PROBES.date, field: 'published_after', value: '2026-01-01' },
  },
  tavily: {
    site: { probe: PROBES.site, field: 'include_domains', value: 'example.com' },
    lang: { probe: PROBES.lang, field: 'language', value: 'ja' },
    date: { probe: PROBES.date, field: 'start_date', value: '2026-01-01' },
    language: { probe: PROBES.language, field: 'language', value: 'zh' },
    news: { probe: PROBES.news, field: 'topic', value: 'news' },
  },
  firecrawl: {
    site: { probe: PROBES.site, field: 'includeDomains', value: 'example.com' },
    date: { probe: PROBES.date, field: 'tbs', value: '01/01/2026' },
    news: { probe: PROBES.news, field: 'sources', value: 'news' },
  },
  exa: {
    site: { probe: PROBES.site, field: 'includeDomains', value: 'example.com' },
    date: { probe: PROBES.date, field: 'startPublishedDate', value: '2026-01-01T00:00:00.000Z' },
  },
  zhihu: {
    site: { probe: PROBES.site, field: 'Filter', value: 'host=="example.com"' },
    date: { probe: PROBES.date, field: 'Filter', value: 'publish_time>=1767225600' },
    news: { probe: PROBES.news, field: 'SearchDB', value: 'realtime' },
  },
  github: {
    site: { probe: 'DeepSeek site:github.com/qikairo7/dsh-reach', field: 'q', value: 'repo:qikairo7/dsh-reach' },
    date: { probe: PROBES.date, field: 'q', value: 'created:>=2026-01-01' },
  },
  x: { site: { probe: 'DeepSeek site:x.com', field: 'routing', value: 'site:x.com' } },
  bilibili: { site: { probe: 'DeepSeek site:bilibili.com', field: 'routing', value: 'site:bilibili.com' } },
  xhs: { site: { probe: 'DeepSeek site:xiaohongshu.com', field: 'routing', value: 'site:xiaohongshu.com' } },
};

export async function c46DeclaredOperatorReachesRequest() {
  for (const kind of ['site', 'date', 'lang', 'language', 'news']) {
    const declaring = PROVIDER_CATALOG.filter((entry) => entry.operators.includes(kind));
    ok(declaring.length > 0, `no provider declares the ${kind} operator, so the map is stale`);
    for (const entry of declaring) {
      const row = OPERATOR_WIRE[entry.id]?.[kind];
      ok(row !== undefined, `${entry.id} declares ${kind} but the wire map has no row for it`);
      if (row.field === 'routing') {
        const routes = entry.id === 'bilibili' ? wantsBilibili(row.probe) : entry.id === 'xhs' ? wantsXhs(row.probe) : wantsX(row.probe);
        equal(routes, true, `${entry.id} declares ${kind} and must act on ${row.probe}`);
        continue;
      }
      const run = await withRecordingFetch(
        async (calls) => {
          await rawProvider(entry.id).search({ query: row.probe, maxResults: 5 });
          return calls;
        },
        { responder: () => new Response(JSON_BODY, { status: 200, headers: { 'content-type': 'application/json' } }) },
      );
      ok(run.calls.length > 0, `${entry.id} sent no request for ${row.probe}`);
      const call = run.calls[0];
      const reading =
        call.body !== undefined && call.body[row.field] !== undefined
          ? JSON.stringify(call.body[row.field])
          : (new URL(call.url).searchParams.get(row.field) ?? '');
      ok(reading.includes(row.value), `${entry.id} does not send ${kind} as ${row.field}=${row.value} (read ${reading})`);
    }
  }
}

export async function c45SingleDateBoundaryImplementation() {
  const sources = await readSources();
  const dated = [...sources].filter(([, text]) => /\b12-31\b|\b01-01\b/u.test(text)).map(([name]) => name);
  same(dated, ['providers/shared.ts'], 'a second date-boundary implementation expanded a bare year somewhere else');
  const shared = sources.get('providers/shared.ts');
  ok(/export function dateBoundary\(/u.test(shared), 'the one dateBoundary implementation is gone');
  const formats = [...sources].filter(([, text]) => /dateBoundary\(/u.test(text)).map(([name]) => name);
  ok(formats.length > 1, 'no adapter formats a parsed boundary, so date operators never reach a request');
  for (const name of formats) {
    if (name === 'providers/shared.ts') continue;
    ok(!/function dateBoundary/u.test(sources.get(name)), `${name} declares a second dateBoundary`);
  }
  equal(dateBoundary('2026'), '2026-01-01', 'a bare year no longer bounds at its first day');
  equal(dateBoundary('2026', { endOfPeriod: true }), '2026-12-31', 'a bare year no longer bounds at its last day');
  equal(dateBoundary('2026-02-28'), '2026-02-28', 'a full date was rewritten');
  equal(dateBoundary(undefined), undefined, 'an absent value produced a boundary');
  equal(dateBoundary(20260101), undefined, 'a number produced a boundary');
}
