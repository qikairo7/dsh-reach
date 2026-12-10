import { ok, same, equal } from '../gates-lib.mjs';
import { researchDepth } from '../../src/intent.ts';
import { mapFirecrawlSearch } from '../../src/providers/firecrawl.ts';
import { AutoSearchProvider } from '../../src/providers/router.ts';
import { parseQuerySyntax, wantsBilibili, wantsX, wantsXhs } from '../../src/query.ts';
import { DEFAULT_SEARCH_ORDERS, SEARCH_ROLES } from '../../src/roles.ts';
import { DEFAULT_SETTINGS } from '../../src/settings.ts';
import { fakeSearch, recordingSink, sourceAt, routerSettings } from './lib.mjs';

export async function c47XStaysOutsideRouting() {
  for (const table of [SEARCH_ROLES.zh, SEARCH_ROLES.en]) {
    for (const row of Object.values(table)) {
      ok(!row.quality.includes('x'), 'X joined a quality role row');
      if (row.fast !== null) ok(!row.fast.includes('x'), 'X joined a fast role row');
    }
  }
  for (const [key, order] of Object.entries(DEFAULT_SEARCH_ORDERS)) ok(!order.includes('x'), `X joined ${key}`);
  equal(DEFAULT_SETTINGS.xTools.enabled, false, 'the X backend is no longer off by default');
  for (const query of ['site:x.com AI', 'site:X.COM AI', 'site:www.x.com AI', 'site:mobile.x.com AI']) {
    equal(wantsX(query), true, `${query} no longer routes to X`);
  }
  for (const query of [
    'AI',
    'site:x.com.evil.com AI',
    'site:notx.com AI',
    'site:twitter.com AI',
    'site:github.com AI',
    'site:x.com.cn AI',
  ]) {
    equal(wantsX(query), false, `${query} wrongly routes to X`);
  }
  equal(
    wantsX('site:twitter.com AI'),
    false,
    'site:twitter.com must not route to X: the X provider passes the query text to the web endpoint unchanged, nobody has measured that endpoint with the operator, and this layer does not strip operators',
  );
  equal(
    parseQuerySyntax('site:x.com.evil.com AI').site,
    'x.com.evil.com',
    'the site value of a lookalike host is no longer read as a host',
  );

  const makeRouter = (xEnabled, mode) => {
    const trails = recordingSink();
    return {
      trails,
      router: new AutoSearchProvider({
        settings: () =>
          routerSettings({
            searchMode: mode,
            intentRouting: true,
            defaultSearchOrder: ['keenable', 'anysearch'],
            chineseSearchOrder: ['keenable', 'anysearch'],
            keenable: { enabled: true },
            anysearch: { enabled: true },
            xTools: { enabled: xEnabled, cookieRef: 'GATE_FAKE_X_COOKIE' },
          }),
        providers: {
          keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, [], 'keenable'),
          anysearch: fakeSearch({ sources: [sourceAt('https://anysearch.example/')], truncated: false }, [], 'anysearch'),
          x: fakeSearch({ sources: [sourceAt('https://x.example/')], truncated: false }, [], 'x'),
        },
        debug: trails.debug,
      }),
    };
  };
  const tried = (sink) => sink.trails.find((trail) => trail.fields?.capability === 'search')?.fields.tried ?? [];
  {
    const { router, trails } = makeRouter(true, 'quality');
    await router.search({ query: 'site:x.com AI' });
    same(tried(trails), ['x', 'keenable', 'anysearch'], 'an enabled X backend did not lead the quality fan-out');
  }
  {
    const { router, trails } = makeRouter(false, 'quality');
    await router.search({ query: 'site:x.com AI' });
    equal(tried(trails).includes('x'), false, 'the default-off X backend joined the fan-out');
  }
  {
    const { router, trails } = makeRouter(true, 'quality');
    await router.search({ query: 'site:x.com.evil.com AI' });
    equal(tried(trails).includes('x'), false, 'a lookalike host routed to X');
  }
  {
    const { router, trails } = makeRouter(true, 'quality');
    await router.search({ query: 'AI' });
    equal(tried(trails).includes('x'), false, 'a query without the operator reached X');
  }
  {
    const { router, trails } = makeRouter(true, 'fast');
    await router.search({ query: 'site:x.com AI' });
    same(tried(trails), ['x'], 'fast mode did not put X at the head of a site:x.com query');
  }
  equal(DEFAULT_SETTINGS.bilibiliTools.enabled, false, 'the Bilibili backend is no longer off by default');
  for (const query of ['site:bilibili.com AI', 'site:BILIBILI.COM AI', 'site:www.bilibili.com AI', 'site:m.bilibili.com AI']) {
    equal(wantsBilibili(query), true, `${query} no longer routes to Bilibili`);
  }
  for (const query of ['AI', 'site:bilibili.com.evil.com AI', 'site:notbilibili.com AI', 'site:x.com AI', 'site:bilibili.com.cn AI']) {
    equal(wantsBilibili(query), false, `${query} wrongly routes to Bilibili`);
  }
  const makeBiliRouter = (biliEnabled) => {
    const trails = recordingSink();
    return {
      trails,
      router: new AutoSearchProvider({
        settings: () =>
          routerSettings({
            searchMode: 'fast',
            intentRouting: true,
            defaultSearchOrder: ['keenable'],
            chineseSearchOrder: ['keenable'],
            keenable: { enabled: true },
            bilibiliTools: { enabled: biliEnabled, cookieRef: 'GATE_FAKE_BILI_COOKIE' },
          }),
        providers: {
          keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, [], 'keenable'),
          bilibili: fakeSearch({ sources: [sourceAt('https://bilibili.example/')], truncated: false }, [], 'bilibili'),
        },
        debug: trails.debug,
      }),
    };
  };
  {
    const { router, trails } = makeBiliRouter(true);
    await router.search({ query: 'site:bilibili.com AI' });
    same(tried(trails), ['bilibili'], 'fast mode did not put Bilibili at the head of a site:bilibili.com query');
  }
  {
    const { router, trails } = makeBiliRouter(false);
    await router.search({ query: 'site:bilibili.com AI' });
    equal(tried(trails).includes('bilibili'), false, 'the default-off Bilibili backend joined the fan-out');
  }
  equal(DEFAULT_SETTINGS.xhsTools.enabled, false, 'the Xiaohongshu backend is no longer off by default');
  for (const query of ['site:xiaohongshu.com AI', 'site:XIAOHONGSHU.COM AI', 'site:www.xiaohongshu.com AI']) {
    equal(wantsXhs(query), true, `${query} no longer routes to Xiaohongshu`);
  }
  for (const query of ['AI', 'site:xiaohongshu.com.evil.com AI', 'site:notxiaohongshu.com AI', 'site:x.com AI']) {
    equal(wantsXhs(query), false, `${query} wrongly routes to Xiaohongshu`);
  }
  const makeXhsRouter = (xhsEnabled) => {
    const trails = recordingSink();
    return {
      trails,
      router: new AutoSearchProvider({
        settings: () =>
          routerSettings({
            searchMode: 'fast',
            intentRouting: true,
            defaultSearchOrder: ['keenable'],
            chineseSearchOrder: ['keenable'],
            keenable: { enabled: true },
            xhsTools: { enabled: xhsEnabled, cookieRef: 'GATE_FAKE_XHS_COOKIE' },
          }),
        providers: {
          keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, [], 'keenable'),
          xhs: fakeSearch({ sources: [sourceAt('https://xhs.example/')], truncated: false }, [], 'xhs'),
        },
        debug: trails.debug,
      }),
    };
  };
  {
    const { router, trails } = makeXhsRouter(true);
    await router.search({ query: 'site:xiaohongshu.com AI' });
    same(tried(trails), ['xhs'], 'fast mode did not put Xiaohongshu at the head of a site:xiaohongshu.com query');
  }
  {
    const { router, trails } = makeXhsRouter(false);
    await router.search({ query: 'site:xiaohongshu.com AI' });
    equal(tried(trails).includes('xhs'), false, 'the default-off Xiaohongshu backend joined the fan-out');
  }
}

export async function c51FirecrawlDateShapes() {
  const dropped = ['3 months ago', '2026-11-30junk', '2026-13-45', '', 'yesterday'];
  for (const date of dropped) {
    const result = mapFirecrawlSearch({ success: true, data: { news: [{ title: 'N', url: 'https://n.example/1', snippet: 's', date }] } });
    equal(result.sources[0].publishedAt, undefined, `the relative or malformed date ${JSON.stringify(date)} became publishedAt`);
  }
  for (const date of ['2026-11-30', '2026-11-30T08:00:00.000Z']) {
    const result = mapFirecrawlSearch({ success: true, data: { news: [{ title: 'N', url: 'https://n.example/2', snippet: 's', date }] } });
    equal(result.sources[0].publishedAt, date, `the complete ISO date ${date} was dropped`);
  }
  const mapped = mapFirecrawlSearch({
    success: true,
    data: { web: [{ title: 'F', url: 'https://f.example/', description: 'description' }] },
  });
  equal(mapped.sources[0].snippet, 'description', 'a web result lost its description');
  let threw;
  try {
    mapFirecrawlSearch({ success: false, error: 'bad request' });
  } catch (error) {
    threw = error;
  }
  ok(threw !== undefined && /bad request/u.test(threw.message), 'a failed Firecrawl envelope no longer throws its message');
}

export async function c52ResearchDepthDerivation() {
  const table = [
    ['2026年11月 AI 行业新闻', 5, 5],
    ['DeepSeek Harness 最新版本', 5, 5],
    ['BGE 向量模型怎么用', 5, 10],
    ['react useEffect 报错', 5, 10],
    ['how to configure nginx', 5, 10],
    ['quiet harbor', 5, 5],
    ['怎么做红烧肉', 5, 5],
    ['为什么天空是蓝色的', 5, 5],
    ['react 教程', 5, 10],
  ];
  for (const [query, base, expected] of table) equal(researchDepth(query, base, Date.now()), expected, `researchDepth(${query})`);
  equal(
    researchDepth('怎么做红烧肉', 5, Date.now()),
    5,
    'a life how-to a snippet already answers must keep the configured budget, not buy a doubled read',
  );
  equal(
    researchDepth('为什么天空是蓝色的', 5, Date.now()),
    5,
    'a life why-question a snippet already answers must keep the configured budget, not buy a doubled read',
  );
  equal(researchDepth('quiet harbor', 0, Date.now()), 0, 'a zero budget became a positive one');
  equal(researchDepth(undefined, 5, Date.now()), 5, 'a missing query changed the budget');
}
