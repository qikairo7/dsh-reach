import { resolveSettings } from '../../src/settings.ts';
import { ProviderRequestError } from '../../src/http.ts';
import { mapBingSearch, unwrapBingUrl } from '../../src/providers/bing.ts';
import { mapXTweetSearch, XProvider } from '../../src/providers/x.ts';
import { XhsProvider } from '../../src/providers/xhs.ts';
import { readSubtitleTracks, renderSubtitles } from '../../src/tools/bili/subtitles.ts';
import { playerInfo, videoInfo } from '../../src/tools/bili/api.ts';
import { BiliSearchError, readJson as readBiliJson } from '../../src/tools/bili/errors.ts';
import { searchNotes, searchNotesBody } from '../../src/tools/xhs/api.ts';
import { createHttp, XHS_BROWSER } from '../../src/tools/xhs/http.ts';
import { XhsState, XHS_USER_AGENT } from '../../src/tools/xhs/state.ts';
import { XhsError, readJson as readXhsJson } from '../../src/tools/xhs/errors.ts';
import { searchNoteSources } from '../../src/tools/xhs/normalize.ts';
import { loadPlatformModule } from '../../src/tools/xhs/vm.ts';
import { XSearchError } from '../../src/tools/x/errors.ts';
import { XClient } from '../../src/tools/x/client.ts';
import { createWireSender, WIRE_CONFIGS } from '../../src/tools/wire.ts';
import { CookieJar, parseCookies } from '../../src/tools/x/http.ts';
import { fetchHeaders } from '../../src/tools/x/profile.ts';
import { json, html } from './respond.mjs';
import { BILIBILI_VIDEO_URL, FAKE_XHS_COOKIE, SEARCH_QUERY } from './fixtures.mjs';
import {
  createTransport,
  defaultResolverFor,
  noKeyResolver,
  providerFor,
  runCase,
  clone,
  applyPatch,
  defaultSettings,
  assertSearchShape,
  rejected,
  withEscapeHatch,
  wireWith,
} from './lib.mjs';

export async function e1WbiVectorsPinnedBeforeLive() {
  const { mixinKey, encWbi } = await import('../../src/tools/bili/wbi.ts');
  const img = 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png';
  const sub = 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png';
  const key = mixinKey(img, sub);
  if (key !== 'ea1db124af3c7062474693fa704f4ff8') {
    throw new Error(`WBI mixin key drifted: ${key}`);
  }
  const rid = (pairs) => pairs.find(([name]) => name === 'w_rid')?.[1];
  const video = rid(
    encWbi(
      [
        ['search_type', 'video'],
        ['keyword', '原神'],
        ['page', 1],
      ],
      key,
      1700000000,
    ),
  );
  if (video !== '82b5687d9f4236dc187242200519d347') throw new Error(`WBI video w_rid drifted: ${String(video)}`);
  const article = rid(
    encWbi(
      [
        ['search_type', 'article'],
        ['keyword', '原神 攻略'],
        ['page', 2],
      ],
      key,
      1700000000,
    ),
  );
  if (article !== '9c5daab4e815ed5714e7c47efcb0f703') throw new Error(`WBI article w_rid drifted: ${String(article)}`);
  return 'mixin key + 2 fixed signatures';
}

function catbusMulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export async function e2DmImgFixedVector() {
  const { dmImgParams } = await import('../../src/tools/bili/sign.ts');
  const { mixinKey, encWbi } = await import('../../src/tools/bili/wbi.ts');

  const DM_STR = 'V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ';
  const DM_COVER =
    'QU5HTEUgKE5WSURJQSwgTlZJRElBIEdlRm9yY2UgUlRYIDUwNjAgVGkgKDB4MDAwMDJEMDQpIERpcmVjdDNEMTEgdnNfNV8wIHBzXzVfMCwgRDNEMTEpR29vZ2xlIEluYy4gKE5WSURJQQ';
  const EMPTY_LIST = '[]';
  const TWO_LIST =
    '[{"x":2881,"y":-2732,"z":0,"timestamp":38830,"k":79,"type":0},{"x":3033,"y":-2527,"z":229,"timestamp":38950,"k":91,"type":1}]';
  const catbusSeedOneVectors = [
    [0, false, EMPTY_LIST, '{"ds":[],"wh":[7745,9144,51],"of":[99,198,99]}'],
    [
      0,
      true,
      EMPTY_LIST,
      '{"ds":[{"t":7,"c":"dnVpX2J1dHRvbiB2dWlfcGFnZW5hdGlvbi0tYnRuIHZ1aV9wYWdlbmF0aW9uLS1idG4tc2lkZQ","p":[7477,96,5200],"s":[327,721,974]}],"wh":[7745,9144,51],"of":[99,198,99]}',
    ],
    [2, false, TWO_LIST, '{"ds":[],"wh":[7696,9013,47],"of":[55,110,55]}'],
    [
      2,
      true,
      TWO_LIST,
      '{"ds":[{"t":7,"c":"dnVpX2J1dHRvbiB2dWlfcGFnZW5hdGlvbi0tYnRuIHZ1aV9wYWdlbmF0aW9uLS1idG4tc2lkZQ","p":[6452,64,3859],"s":[308,728,1077]}],"wh":[7696,9013,47],"of":[55,110,55]}',
    ],
  ];
  for (const [sampleCount, withDs, list, inter] of catbusSeedOneVectors) {
    const expected = [
      ['dm_img_list', list],
      ['dm_img_str', DM_STR],
      ['dm_cover_img_str', DM_COVER],
      ['dm_img_inter', inter],
    ];
    const actual = dmImgParams({ sampleCount, withDs, random: catbusMulberry32(1) });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(
        `dm_img 参数漂移 sampleCount=${sampleCount} withDs=${withDs}：${JSON.stringify(actual)}（catbus 向量，来源：catbus 的 dm_img 离线脚本）`,
      );
    }
  }
  const key = mixinKey(
    'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
    'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
  );
  const dm = dmImgParams({ random: catbusMulberry32(1) });
  const pairs = [['aid', 170001], ['cid', 123456], ['isGaiaAvoided', 'false'], ['web_location', '1315873'], ...dm];
  const rid = encWbi(pairs, key, 1700000000).find(([name]) => name === 'w_rid')?.[1];
  if (rid !== '3db82ebed38fa75d0d8eb02543295706') throw new Error(`dm_img 签名漂移：${String(rid)}`);
  return 'dm_img 4 fixed pairs + player signature';
}

const CATBUS_XHS_BUSINESS_POST = [
  'referer',
  'x-xray-traceid',
  'x-t',
  'x-b3-traceid',
  'x-s-common',
  'user-agent',
  'accept',
  'content-type',
  'x-s',
  'accept-encoding',
  'accept-language',
  'cookie',
  'origin',
  'priority',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
];

export async function e4CatbusXhsSignedSearchShape() {
  const a1 = ['gate', 'fake', 'a'.repeat(42)].join('-');
  const calls = [];
  const wire = wireWith('xhs', async (prepared) => {
    calls.push(prepared);
    return new Response(JSON.stringify({ success: true, code: 0, data: { items: [] } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  const state = new XhsState({ a1, web_session: 'gate-session-fake', gid: 'gate-gid', loadts: '1700000000000' });
  await searchNotes(createHttp(XHS_BROWSER, 10_000, wire), state, '露营');
  if (calls.length !== 1) throw new Error(`searchNotes 发了 ${calls.length} 个请求，应为 1`);
  const call = calls[0];
  if (call.url !== 'https://so.xiaohongshu.com/api/sns/web/v2/search/notes') throw new Error(`搜索 URL 漂移：${call.url}`);
  if (call.method !== 'POST') throw new Error(`搜索方法漂移：${call.method}`);
  const names = call.headers.map(([name]) => name);
  if (names.join(',') !== CATBUS_XHS_BUSINESS_POST.join(',')) {
    throw new Error(`请求头序与 businessPost 裁剪形状（无 x-rap-param）不符：${names.join(',')}`);
  }
  const bag = Object.fromEntries(call.headers);
  const want = {
    referer: 'https://www.xiaohongshu.com/',
    origin: 'https://www.xiaohongshu.com',
    'user-agent': XHS_USER_AGENT,
    accept: 'application/json, text/plain, */*',
    'content-type': 'application/json;charset=UTF-8',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8,zh-TW;q=0.7,ja;q=0.6',
    'accept-encoding': 'gzip, deflate, br, zstd',
    priority: 'u=1, i',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-site',
  };
  for (const [name, value] of Object.entries(want)) {
    if (bag[name] !== value) throw new Error(`请求头 ${name} 漂移：${String(bag[name])}`);
  }
  if (!/^\d{13}$/u.test(String(bag['x-t']))) throw new Error(`x-t 不是 13 位毫秒时间戳：${String(bag['x-t'])}`);
  if (!/^[0-9a-f]{32}$/u.test(String(bag['x-xray-traceid']))) throw new Error('x-xray-traceid 不是 32 位 hex');
  if (!/^[0-9a-f]{16}$/u.test(String(bag['x-b3-traceid']))) throw new Error('x-b3-traceid 不是 16 位 hex');
  const xs = String(bag['x-s']);
  if (xs.length < 100 || xs.length > 1_000) throw new Error(`x-s 长度不在区间：${xs.length}`);
  const common = String(bag['x-s-common']);
  if (common.length < 1_000 || common.length > 5_000) throw new Error(`x-s-common 长度不在区间：${common.length}`);
  const a1InCookie = /(?:^|;\s*)a1=([^;]+)/u.exec(String(bag.cookie));
  if (a1InCookie === null || a1InCookie[1].length !== 52) {
    throw new Error(`cookie 里的 a1 不是 52 位：${a1InCookie === null ? 'missing' : a1InCookie[1].length}`);
  }
  if (!/(?:^|;\s*)web_session=/u.test(String(bag.cookie))) throw new Error('cookie 里缺 web_session');
  const body = JSON.parse(String(call.body));
  const shape = { keyword: body.keyword, page: body.page, page_size: body.page_size, sort: body.sort, note_type: body.note_type };
  if (JSON.stringify(shape) !== JSON.stringify({ keyword: '露营', page: 1, page_size: 20, sort: 'general', note_type: 0 })) {
    throw new Error(`请求体形状漂移：${JSON.stringify(shape)}`);
  }
  if (!Array.isArray(body.ext_flags) || body.ext_flags.length !== 0) throw new Error('ext_flags 应为空数组');
  if (body.geo !== '') throw new Error(`geo 应为空串：${String(body.geo)}`);
  if (JSON.stringify(body.image_formats) !== JSON.stringify(['jpg', 'webp', 'avif'])) throw new Error('image_formats 漂移');
  if (typeof body.search_id !== 'string' || body.search_id.length === 0) throw new Error('search_id 缺失');
  if (!/^[0-9a-f-]{36}$/u.test(String(body.session_id))) throw new Error('session_id 不是 uuid');
  if ('filters' in body) throw new Error('noteTime 为 0 时不该带 filters');
  return 'businessPost 裁剪形状（无 x-rap-param）：17 头 + 请求体';
}

export async function e3BiliSearchParameterTable() {
  const { calls } = await runCase('bilibili', 'search');
  const call = calls.find((entry) => String(entry.url).includes('/x/web-interface/wbi/search/type'));
  if (call === undefined) {
    throw new Error(`B 站搜索没有发出 search/type 请求，只发了 ${calls.map((entry) => new URL(entry.url).pathname).join('、')}`);
  }
  const url = new URL(call.url);
  if (url.pathname !== '/x/web-interface/wbi/search/type') throw new Error(`搜索端点变成了 ${url.pathname}`);

  const catbusBiliSearchTypeParams = [
    '__refresh__',
    '_extra',
    'ad_resource',
    'category_id',
    'context',
    'dynamic_offset',
    'from_source',
    'from_spmid',
    'gaia_vtoken',
    'highlight',
    'keyword',
    'order',
    'page',
    'page_size',
    'platform',
    'qv_id',
    'search_type',
    'single_column',
    'source_tag',
    'web_location',
  ];
  const names = [...url.searchParams.keys()];
  if (names.join(',') !== [...catbusBiliSearchTypeParams, 'w_rid', 'wts'].join(',')) {
    throw new Error(`搜索参数表与 catbus searchType() 不一致：${names.join(',')}`);
  }
  const fixed = {
    __refresh__: 'true',
    _extra: '',
    ad_resource: '5654',
    category_id: '',
    context: '',
    dynamic_offset: '0',
    from_source: '',
    from_spmid: '333.337',
    gaia_vtoken: '',
    highlight: '1',
    keyword: SEARCH_QUERY,
    order: 'totalrank',
    page: '1',
    page_size: '42',
    platform: 'pc',
    search_type: 'video',
    single_column: '0',
    source_tag: '3',
    web_location: '1430654',
  };
  for (const [name, value] of Object.entries(fixed)) {
    const actual = url.searchParams.get(name);
    if (actual !== value) throw new Error(`搜索参数 ${name} 应为 ${JSON.stringify(value)}，实得 ${JSON.stringify(actual)}`);
  }
  const qv = url.searchParams.get('qv_id') ?? '';
  if (!/^[0-9A-Za-z]{32}$/.test(qv)) throw new Error(`qv_id 形态不对：${JSON.stringify(qv)}`);
  const rid = url.searchParams.get('w_rid') ?? '';
  if (!/^[0-9a-f]{32}$/.test(rid)) throw new Error(`w_rid 形态不对：${JSON.stringify(rid)}`);
  const wts = url.searchParams.get('wts') ?? '';
  if (!/^[0-9]{10}$/.test(wts)) throw new Error(`wts 形态不对：${JSON.stringify(wts)}`);
  return '19 catbus parameters + web_location + signature';
}

export async function e5BiliSubtitleClock() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (!target.includes('/bfs/subtitle/zh.json')) return json({ code: -404 });
    return json({
      body: [
        { to: 2, content: '缺少 from 的行' },
        { from: 65, to: 70, content: '正常行' },
      ],
    });
  };
  try {
    await withEscapeHatch(async () => {
      const tracks = await readSubtitleTracks([{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: 'https://1.1.1.1/bfs/subtitle/zh.json' }]);
      const rows = renderSubtitles(tracks).split('\n');
      const nan = rows.filter((row) => /NaN/u.test(row));
      if (nan.length > 0) throw new Error(`a subtitle line without from rendered as ${JSON.stringify(nan[0])}`);
      if (!rows.includes('[01:05] 正常行')) throw new Error(`the valid subtitle line rendered as ${JSON.stringify(rows.slice(1))}`);
      if (rows.length !== 2) throw new Error(`one invalid line produced ${rows.length - 1} subtitle rows instead of 1`);
      return 'missing from skipped, 01:05 kept';
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
}

export async function e6SubtitleTracksFailLoudAndFetchInParallel() {
  const originalFetch = globalThis.fetch;
  const track = (url) => ({ lan: 'zh-CN', lan_doc: '中文', subtitle_url: url });
  try {
    let privateError;
    try {
      await readSubtitleTracks([track('http://127.0.0.1:9/sub.json')]);
    } catch (error) {
      privateError = error;
    }
    if (privateError?.code !== 'WEB_PRIVATE_URL') {
      throw new Error(`a private subtitle url was not rejected with WEB_PRIVATE_URL, saw ${String(privateError?.code)}`);
    }

    await withEscapeHatch(async () => {
      globalThis.fetch = async () => {
        throw new Error('gate network down');
      };
      let deadError;
      try {
        await readSubtitleTracks([track('https://1.1.1.1/bfs/subtitle/dead.json')]);
      } catch (error) {
        deadError = error;
      }
      if (deadError === undefined) throw new Error('a failed subtitle track was swallowed into an empty track');
      if (deadError.code !== 'WEB_PROVIDER_ERROR') {
        throw new Error(`a failed subtitle track surfaced as ${String(deadError.code)} instead of WEB_PROVIDER_ERROR`);
      }

      const aborted = new AbortController();
      aborted.abort(new DOMException('caller cancelled', 'AbortError'));
      let abortError;
      try {
        await readSubtitleTracks([track('https://1.1.1.1/bfs/subtitle/aborted.json')], aborted.signal);
      } catch (error) {
        abortError = error;
      }
      if (abortError?.code !== 'WEB_ABORTED') {
        throw new Error(`an aborted subtitle read surfaced as ${String(abortError?.code)} instead of WEB_ABORTED`);
      }

      const slow = [];
      globalThis.fetch = async (url) => {
        const target = String(url);
        slow.push(target);
        const id = ['one', 'two', 'three', 'four'].findIndex((name) => target.includes(`/${name}.json`)) + 1;
        await new Promise((resolve) => setTimeout(resolve, 120));
        return json({ body: [{ from: id, to: id + 1, content: `line-${id}` }] });
      };
      const started = Date.now();
      const tracks = await readSubtitleTracks([
        track('https://1.1.1.1/bfs/subtitle/one.json'),
        track('https://1.1.1.1/bfs/subtitle/two.json'),
        track('https://1.1.1.1/bfs/subtitle/three.json'),
        track('https://1.1.1.1/bfs/subtitle/four.json'),
      ]);
      const elapsed = Date.now() - started;
      if (tracks.length !== 4) throw new Error(`${tracks.length} subtitle tracks were returned for four urls`);
      const contents = tracks.map((entry) => entry.lines[0]?.content);
      if (contents.join(',') !== 'line-1,line-2,line-3,line-4') {
        throw new Error(`parallel subtitle reads lost their order: ${contents.join(',')}`);
      }
      if (elapsed > 300) throw new Error(`four 120 ms tracks took ${elapsed} ms, so they are still read serially`);

      let calls = 0;
      globalThis.fetch = async (url) => {
        calls += 1;
        if (String(url).includes('broken')) throw new Error('gate broken track');
        return json({ body: [{ from: 1, to: 2, content: 'kept' }] });
      };
      const partial = await readSubtitleTracks([
        track('https://1.1.1.1/bfs/subtitle/broken.json'),
        track('https://1.1.1.1/bfs/subtitle/ok.json'),
      ]);
      const failed = partial.filter((entry) => typeof entry.error === 'string' && entry.error.length > 0);
      if (calls !== 2 || failed.length !== 1)
        throw new Error(`a partial subtitle failure left ${failed.length} failed track(s) for ${calls} call(s)`);
      if (!renderSubtitles(partial).includes('字幕获取失败'))
        throw new Error('a partial subtitle failure left no trace in the rendered text');
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  return 'private/dead/aborted tracks throw; four reads run in parallel and keep order; a partial failure stays visible';
}

export async function e7ToolBodiesAreBoundedAndValidated() {
  const big = `{"pad":"${'a'.repeat(11_000_000)}"}`;
  const readers = [
    ['bili', readBiliJson, 'BILI_UPSTREAM_CHANGED'],
    ['xhs', readXhsJson, 'XHS_UPSTREAM_CHANGED'],
    ['x', (res) => new XClient({ cookie: 'auth_token=gate; ct0=gate' }).readJson(res), 'X_UPSTREAM_CHANGED'],
  ];
  for (const [name, read, expected] of readers) {
    let sizeError;
    try {
      await read(new Response(big, { headers: { 'content-type': 'application/json' } }));
    } catch (error) {
      sizeError = error;
    }
    if (sizeError === undefined) throw new Error(`${name} readJson accepted an 11 MB body`);
    if (sizeError.code !== expected) throw new Error(`${name} readJson rejected 11 MB as ${String(sizeError.code)} instead of ${expected}`);
  }
  for (const [name, read, expected] of readers) {
    let nullError;
    try {
      const value = await read(new Response('null', { headers: { 'content-type': 'application/json' } }));
      if (value !== null) throw new Error(`${name} readJson turned a null body into ${JSON.stringify(value)}`);
    } catch (error) {
      nullError = error;
    }
    if (nullError === undefined || nullError.code !== expected) {
      throw new Error(`${name} readJson accepted a null body as ${String(nullError?.code)}`);
    }
  }
  const fakeHttp = { request: async () => json({ code: 0 }) };
  for (const [name, call] of [
    ['videoInfo', () => videoInfo(fakeHttp, { imgKey: '', subKey: '' }, 'BV1xx411c7mD')],
    ['playerInfo', () => playerInfo(fakeHttp, { imgKey: '', subKey: '' }, 1, 2)],
  ]) {
    let missing;
    try {
      await call();
    } catch (error) {
      missing = error;
    }
    if (missing?.code !== 'BILI_UPSTREAM_CHANGED') {
      throw new Error(`${name} without data surfaced as ${String(missing?.code)} instead of BILI_UPSTREAM_CHANGED`);
    }
  }
  return 'three readJson bodies are capped and reject null; view/player without data are rejected';
}

export async function e8PlatformScriptFailuresAreNotCached() {
  const file = `gate-missing-${process.pid}.js`;
  const outcomes = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      loadPlatformModule(file);
      outcomes.push('returned');
    } catch (error) {
      outcomes.push(error.code ?? error.name);
    }
  }
  if (outcomes.join(',') !== 'WEB_INVALID_RESPONSE,WEB_INVALID_RESPONSE,WEB_INVALID_RESPONSE') {
    throw new Error(`a missing platform script answered ${outcomes.join(',')} across three loads`);
  }
  return 'a missing platform script keeps reporting WEB_INVALID_RESPONSE';
}

export async function e9BiliUnmappedStatusStaysUpstreamChanged() {
  const error = await rejected(() => readBiliJson(new Response('{}', { status: 500 })));
  if (!(error instanceof BiliSearchError) || error.code !== 'BILI_UPSTREAM_CHANGED' || !String(error.message).includes('500')) {
    throw new Error(`an HTTP 500 surfaced ${String(error?.code ?? error)} instead of BILI_UPSTREAM_CHANGED naming 500`);
  }
  return 'a status outside 412/429 is rejected as an upstream change that names it';
}

export async function e10BiliBodyReadFailureStaysRaw() {
  const broken = () =>
    new Response(
      new ReadableStream({
        start: (controller) => controller.enqueue(new TextEncoder().encode('{"code":')),
        pull: (controller) => controller.error(new Error('gate socket closed mid-body')),
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  const error = await rejected(() => readBiliJson(broken()));
  const message = String(error?.message ?? '');
  if (!(error instanceof ProviderRequestError) || error.code !== 'WEB_PROVIDER_ERROR') {
    throw new Error(`a body that broke mid-read surfaced ${String(error?.code)} instead of its own read failure`);
  }
  if (error instanceof BiliSearchError || !message.includes('response read failed') || !message.includes('gate socket closed mid-body')) {
    throw new Error(`a body that broke mid-read lost its own read failure: ${message}`);
  }
  return 'a body that breaks mid-read keeps its own read failure instead of becoming an upstream change';
}

export async function c134BingSerpQuirks() {
  const target = 'https://example.com/real?q=1';
  const encoded = Buffer.from(target, 'utf8').toString('base64url');
  if (unwrapBingUrl(`https://www.bing.com/ck/a?u=a1${encoded}`) !== target)
    throw new Error('bing.com/ck/a must unwrap the u parameter (base64url with an a1 prefix), not keep the redirect link');
  const broken = 'https://www.bing.com/ck/a?u=!!notbase64';
  if (unwrapBingUrl(broken) !== broken) throw new Error('an undecodable bing redirect must keep the redirect link');
  const nested =
    '<ol><li class="b_algo"><h2><a href="https://one.example/a">deepseek harness guide</a></h2><ul><li>sitelink</li></ul><p>deepseek harness snippet</p></li></ol>';
  const parsed = mapBingSearch(nested, 'deepseek harness');
  if (parsed.sources.length !== 1 || parsed.sources[0].snippet !== 'deepseek harness snippet')
    throw new Error('a nested sitelink li must not truncate its b_algo block before the snippet');
  const unrelated = mapBingSearch(
    '<ol><li class="b_algo"><h2><a href="https://cache.example/z">unrelated cache</a></h2><p>nothing</p></li></ol>',
    'deepseek harness',
  );
  if (unrelated.sources.length !== 0)
    throw new Error('Bing answers zero-result queries with unrelated cache pages; a batch sharing no vocabulary counts as zero results');
  const marketSettings = () => applyPatch(clone(resolveSettings()), { bing: { market: 'zh-CN' } });
  const withMarket = await runCase('bing', 'search', { settings: marketSettings, request: { query: 'deepseek harness' } });
  if (!withMarket.calls[0].url.includes('mkt=zh-CN'))
    throw new Error('an explicit market must be sent as mkt; overseas egress with mkt=zh-CN returns an empty SERP container');
  const withoutMarket = await runCase('bing', 'search', { request: { query: 'deepseek harness' } });
  if (withoutMarket.calls[0].url.includes('mkt=')) throw new Error('mkt must be sent only when explicitly configured');
  const emptyTransport = createTransport(() => html('<html><body>no results</body></html>'));
  const originalFetch = globalThis.fetch;
  let emptyError;
  globalThis.fetch = emptyTransport.impl;
  try {
    await providerFor('bing', defaultSettings(), emptyTransport, undefined).search({ query: 'deepseek harness', maxResults: 5 });
  } catch (error) {
    emptyError = error;
  } finally {
    globalThis.fetch = originalFetch;
  }
  if (emptyError?.code !== 'WEB_PROVIDER_ERROR')
    throw new Error(`an empty Bing SERP must throw a recoverable error, saw ${String(emptyError?.code)}`);
  if (emptyTransport.calls.length !== 1)
    throw new Error('Bing must send one request and never retry an empty SERP: a rate-shaped egress IP would see double requests');
  return 'unwrap, nested li, relevance gate, market, empty throw';
}

export function c500BingBadSchemeHref() {
  const bad = 'http\u017f://bing.com/ck/a?u=a1!!';
  if (unwrapBingUrl(bad) !== bad)
    throw new Error('a scheme the /iu prefix regex folds in but the URL parser rejects must come back untouched');
  const serp =
    '<ol><li class="b_algo"><h2><a href="https://example.com/good">good</a></h2><p>good snippet</p></li>' +
    `<li class="b_algo"><h2><a href="${bad}">bad</a></h2><p>bad snippet</p></li></ol>`;
  const parsed = mapBingSearch(serp, 'good');
  const urls = parsed.sources.map((source) => source.url);
  if (urls.join(',') !== 'https://example.com/good')
    throw new Error(`an href the URL parser rejects must be skipped, not crash the whole serp: ${urls.join(',')}`);
  return 'unparseable /iu-folded scheme comes back untouched and skips one link';
}

export async function c93KeenableSearchQuirks() {
  const { calls, result } = await runCase('keenable', 'search');
  if (JSON.parse(String(calls[0].body)).disable_cards !== true)
    throw new Error('Keenable search must disable_cards: a Keenable card URL lives one day, so citing it breaks the next morning');
  assertSearchShape(result, 'keenable');
  const keyless = await runCase('keenable', 'search', { resolveKey: noKeyResolver });
  if (!keyless.calls[0].url.endsWith('/v1/search/public'))
    throw new Error(`without an API key Keenable must use the /public endpoint variant, saw ${keyless.calls[0].url}`);
  return 'disable_cards, /public fallback';
}

export async function f1TavilyDateBoundsAndZhihuSort() {
  const bodyOf = async (query) => {
    const { calls } = await runCase('tavily', 'search', { request: { query, maxResults: 5 } });
    return JSON.parse(String(calls[0].body));
  };
  const plain = await bodyOf('quiet harbor');
  if ('filter_by_published_date' in plain) throw new Error('a plain Tavily search set the publish-date filter');
  if (plain.start_date !== undefined) throw new Error('a plain Tavily search sent a start_date');
  const bounded = await bodyOf('quiet harbor after:2026-01-01');
  if (bounded.filter_by_published_date !== true) {
    throw new Error('a Tavily date bound did not switch on filter_by_published_date, so undated results survive');
  }
  if (bounded.start_date !== '2026-01-01')
    throw new Error(`a Tavily after: bound did not reach start_date: ${JSON.stringify(bounded.start_date)}`);
  const news = await bodyOf('deepseek news update');
  if (news.topic !== 'news') throw new Error('a news query did not set topic=news');
  if (news.time_range !== 'week') {
    throw new Error(`a dateless news query did not set the weekly recency default: ${JSON.stringify(news.time_range)}`);
  }
  const newsBounded = await bodyOf('deepseek news update after:2026-01-01');
  if ('time_range' in newsBounded) throw new Error('a dated news query sent time_range next to start_date, which Tavily rejects with 400');
  if (newsBounded.start_date !== '2026-01-01') throw new Error('a dated news query lost its explicit start_date');

  const zhihuUrl = async (query) => {
    const { calls } = await runCase('zhihu', 'search', { request: { query, maxResults: 5 } });
    return new URL(calls[0].url);
  };
  const siteNews = await zhihuUrl('site:zhihu.com quiet after:2026-01-01');
  if (!siteNews.pathname.endsWith('/zhihu_search')) throw new Error('site:zhihu.com did not route to the site search endpoint');
  if (siteNews.searchParams.get('SortBy') !== 'EditTime:desc') {
    throw new Error('a site search with a date bound did not sort by newest edit');
  }
  const sitePlain = await zhihuUrl('site:zhihu.com quiet harbor');
  if (sitePlain.searchParams.get('SortBy') !== null) throw new Error('a plain site search sent a SortBy');
  const siteDatedGeneral = await zhihuUrl('site:zhihu.com quiet harbor after:2024-01-01');
  if (siteDatedGeneral.searchParams.get('SortBy') !== 'EditTime:desc') {
    throw new Error('a general-intent site search with a date bound stopped sorting by newest edit, so the condition collapsed to news');
  }
  const globalNews = await zhihuUrl('deepseek news update');
  if (!globalNews.pathname.endsWith('/global_search')) throw new Error('a plain query left the global Zhihu endpoint');
  if (globalNews.searchParams.get('SortBy') !== null) {
    throw new Error('the global Zhihu endpoint sent SortBy, which only the site endpoint accepts');
  }
  return '4 Tavily bodies, 4 Zhihu URLs';
}

function fakeWreqModule() {
  const transportCalls = [];
  const fetchCalls = [];
  const transport = { tag: 'fake-transport' };
  const module = {
    createTransport: async (options) => {
      transportCalls.push(options);
      return transport;
    },
    fetch: async (input, init) => {
      fetchCalls.push({ input, init });
      return new Response('ok', { status: 200 });
    },
  };
  return { module, transportCalls, fetchCalls, transport };
}

export async function c460WireTransportInjectionPositiveProbe() {
  const fake = fakeWreqModule();
  const wire = createWireSender(WIRE_CONFIGS.x, undefined, async () => fake.module);
  const controller = new AbortController();
  const headers = [['x-probe', '1']];
  const response = await wire.send(
    { url: 'https://example.com/a', headers },
    { browser: 'firefox', os: 'windows', timeoutMs: 5000, signal: controller.signal },
  );
  if (response.status !== 200) throw new Error(`the fake transport answer did not reach the sender: ${response.status}`);
  if (fake.fetchCalls.length !== 1) throw new Error(`expected exactly one fetch through the fake module, saw ${fake.fetchCalls.length}`);
  const { input, init } = fake.fetchCalls[0];
  if (input !== 'https://example.com/a') throw new Error(`the url did not reach wreq.fetch: ${String(input)}`);
  for (const banned of ['browser', 'os', 'proxy', 'insecure', 'resolve']) {
    if (Object.keys(init).includes(banned)) {
      throw new Error(
        `transport is set, so RequestInit must not also set ${banned} (wreq-js 3.3.0 fetch.mdx: When provided, you must not also set browser, os, proxy, insecure, or resolve), saw ${JSON.stringify(Object.keys(init))}`,
      );
    }
  }
  if (init.method !== 'GET') throw new Error(`a methodless request must default to GET, saw ${String(init.method)}`);
  if (init.headers !== headers) throw new Error('the header pairs must pass through by reference');
  if (init.body !== undefined) throw new Error(`a bodyless request must send undefined body, saw ${JSON.stringify(init.body)}`);
  if (init.transport !== fake.transport) throw new Error('the transport from the injected loader must be the one handed to wreq.fetch');
  if (init.timeout !== 5000) throw new Error(`timeoutMs must reach the fetch init timeout, saw ${String(init.timeout)}`);
  if (init.redirect !== 'manual')
    throw new Error(`wreq fetch must stay redirect:'manual' so each hop is vetted, saw ${String(init.redirect)}`);
  if (init.disableDefaultHeaders !== true)
    throw new Error('disableDefaultHeaders must stay on: the business headers are already the full set');
  if (init.signal !== controller.signal) throw new Error('the caller abort signal must pass through to wreq.fetch');
  if (fake.transportCalls.length !== 1) {
    throw new Error(`createTransport must run once per new slot, saw ${fake.transportCalls.length}`);
  }
  if (fake.transportCalls[0].browser !== 'firefox') {
    throw new Error(`createTransport must receive the browser verbatim, saw ${JSON.stringify(fake.transportCalls[0])}`);
  }
  if (fake.transportCalls[0].os !== 'windows') {
    throw new Error(`createTransport must receive the os verbatim, saw ${JSON.stringify(fake.transportCalls[0])}`);
  }
  await wire.send({ url: 'https://example.com/a', headers }, { browser: 'firefox', os: 'windows', timeoutMs: 5000 });
  if (fake.transportCalls.length !== 1) {
    throw new Error(`the same browser|os slot must reuse the cached transport, createTransport ran ${fake.transportCalls.length} times`);
  }
  if (fake.fetchCalls.length !== 2) throw new Error(`the second send must still reach fetch, saw ${fake.fetchCalls.length}`);
  return 'fake transport reached, transport-only init per wreq-js docs, slot cached once';
}

export async function c461WireTierSlotting() {
  const fake = fakeWreqModule();
  const wire = createWireSender(WIRE_CONFIGS.bilibili, undefined, async () => fake.module);
  await wire.send({ url: 'https://example.com/t', headers: [] }, { browser: 'chrome' });
  await wire.send({ url: 'https://example.com/t', headers: [] }, { browser: 'firefox', os: 'macos' });
  await wire.send({ url: 'https://example.com/t', headers: [] }, {});
  if (fake.transportCalls.length !== 3) throw new Error(`three tiers must build three transports, saw ${fake.transportCalls.length}`);
  const [chrome, firefox, fallback] = fake.transportCalls;
  if (chrome.browser !== 'chrome' || chrome.os !== 'windows')
    throw new Error(`the chrome tier lost the config os fallback: ${JSON.stringify(chrome)}`);
  if (firefox.browser !== 'firefox' || firefox.os !== 'macos')
    throw new Error(`an explicit tier must pass through verbatim: ${JSON.stringify(firefox)}`);
  if (fallback.browser !== undefined || fallback.os !== 'windows') {
    throw new Error(`a browserless request must keep its own slot with the config os: ${JSON.stringify(fallback)}`);
  }
  return 'three tiers build three transports; os falls back to the config value';
}

export async function c462WireRequestAssembly() {
  const fake = fakeWreqModule();
  const wire = createWireSender(WIRE_CONFIGS.xhs, undefined, async () => fake.module);
  const headers = [['content-type', 'application/json']];
  await wire.send({ url: 'https://example.com/p', method: 'POST', headers, body: '{"a":1}' }, { timeoutMs: 2500 });
  await wire.send({ url: 'https://example.com/p', method: 'POST', headers, body: null }, {});
  const [withBody, withoutBody] = fake.fetchCalls.map((call) => call.init);
  if (withBody.method !== 'POST' || withBody.body !== '{"a":1}' || withBody.timeout !== 2500) {
    throw new Error(`POST assembly drifted: ${JSON.stringify(withBody)}`);
  }
  if (withoutBody.body !== undefined || withoutBody.timeout !== undefined) {
    throw new Error(`a null body must send undefined and a missing timeoutMs must stay undefined: ${JSON.stringify(withoutBody)}`);
  }
  return 'POST body/headers/timeout assembled verbatim; null body collapses to undefined';
}

export async function c463WireLoaderFailureDegrades() {
  const boom = new Error('wreq module unavailable');
  const wire = createWireSender(WIRE_CONFIGS.x, undefined, async () => {
    throw boom;
  });
  const outcomes = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await wire.send({ url: 'https://example.com/x', headers: [] }, {});
      outcomes.push('resolved');
    } catch (error) {
      outcomes.push(`${error.name}:${error.code}`);
      if (error.cause !== boom) throw new Error(`the original load failure must stay on cause, saw ${String(error.cause)}`);
      if (!error.message.startsWith('X 网络错误：') || !error.message.includes('wreq module unavailable')) {
        throw new Error(`the degraded error lost the config prefix or the original message: ${error.message}`);
      }
    }
  }
  if (outcomes.join(',') !== 'XSearchError:X_NETWORK,XSearchError:X_NETWORK') {
    throw new Error(`a failed transport load must degrade to the config network error twice, saw ${outcomes.join(',')}`);
  }
  return 'loader rejection degrades to XSearchError X_NETWORK with cause kept, twice';
}

export async function c464WireInjectedSenderSkipsLoader() {
  let loaderCalled = false;
  const wire = createWireSender(
    WIRE_CONFIGS.x,
    async () => new Response('ok', { status: 201 }),
    async () => {
      loaderCalled = true;
      throw new Error('no module');
    },
  );
  const response = await wire.send({ url: 'https://example.com/y', headers: [] }, {});
  if (response.status !== 201) throw new Error(`the injected sender answer did not pass through: ${response.status}`);
  if (loaderCalled) throw new Error('an injected sender must not touch the transport loader');
  return 'injected sender keeps working without the loader';
}

export async function c539WireTransportFailureRetriesNextSend() {
  const transport = { tag: 'second-attempt-transport' };
  const attempts = [];
  const fetchCalls = [];
  const module = {
    createTransport: async (options) => {
      attempts.push(options);
      if (attempts.length === 1) throw new Error('transport refused');
      return transport;
    },
    fetch: async (input, init) => {
      fetchCalls.push({ input, init });
      return new Response('ok', { status: 200 });
    },
  };
  const wire = createWireSender(WIRE_CONFIGS.x, undefined, async () => module);
  const request = { url: 'https://example.com/retry', headers: [] };
  const options = { browser: 'firefox', os: 'windows' };
  let failure;
  try {
    await wire.send(request, options);
  } catch (error) {
    failure = error;
  }
  if (failure === undefined) throw new Error('a rejected createTransport must still fail the first caller');
  if (!(failure instanceof XSearchError) || failure.code !== 'X_NETWORK') {
    throw new Error(`the first failure must degrade to XSearchError X_NETWORK, saw ${String(failure)}`);
  }
  if (!failure.message.includes('transport refused')) {
    throw new Error(`the first failure must keep the createTransport reason, saw ${failure.message}`);
  }
  if (attempts.length !== 1) throw new Error(`the first send must build exactly one transport, saw ${attempts.length}`);
  if (fetchCalls.length !== 0) throw new Error(`no fetch may run after createTransport rejected, saw ${fetchCalls.length}`);
  const response = await wire.send(request, options);
  if (response.status !== 200) throw new Error(`the retried send must reach the fake module: ${response.status}`);
  if (attempts.length !== 2) {
    throw new Error(`the second send must build the transport again after a rejection, createTransport ran ${attempts.length} times`);
  }
  if (fetchCalls.length !== 1) throw new Error(`the retried send must fetch once, saw ${fetchCalls.length}`);
  if (fetchCalls[0].init.transport !== transport) throw new Error('the retried send must hand the second transport to wreq.fetch');
  return 'a rejected transport stays off the slot cache: first caller fails, second send rebuilds and fetches';
}

export async function c540WireTransportBuiltOncePerSlotOnSuccess() {
  const fake = fakeWreqModule();
  const wire = createWireSender(WIRE_CONFIGS.xhs, undefined, async () => fake.module);
  const request = { url: 'https://example.com/once', headers: [] };
  const options = { browser: 'chrome', os: 'windows' };
  for (let attempt = 0; attempt < 3; attempt += 1) await wire.send(request, options);
  if (fake.transportCalls.length !== 1) {
    throw new Error(`a settled slot must keep one transport across three sends, createTransport ran ${fake.transportCalls.length} times`);
  }
  if (fake.fetchCalls.length !== 3) throw new Error(`three sends must fetch three times, saw ${fake.fetchCalls.length}`);
  if (fake.fetchCalls.some(({ init }) => init.transport !== fake.transport)) {
    throw new Error('every send on a settled slot must reuse the same transport');
  }
  return 'three sends on one slot build one transport and reuse it';
}
export async function c515BiliFetchFailureCodes() {
  const codeOf = async (biliCode) => {
    const wire = wireWith('bilibili', async () => {
      throw new BiliSearchError(`gate ${biliCode}`, biliCode);
    });
    const provider = providerFor(
      'bilibili',
      defaultSettings(),
      createTransport(() => json({ code: -404 })),
      defaultResolverFor('bilibili'),
      wire,
    );
    const error = await rejected(() => provider.fetch({ url: BILIBILI_VIDEO_URL }));
    if (error?.code === undefined) throw new Error(`a ${biliCode} wire failure during fetch surfaced no web error`);
    return String(error.code);
  };
  const cookie = await codeOf('BILI_COOKIE_MISSING');
  if (cookie !== 'WEB_PROVIDER_CREDENTIAL_MISSING') throw new Error(`a missing SESSDATA during fetch mapped to ${cookie}`);
  const risk = await codeOf('BILI_RISK_CONTROL');
  if (risk !== 'WEB_RATE_LIMITED') throw new Error(`a risk-control failure during fetch mapped to ${risk}`);
  const rest = await codeOf('BILI_UPSTREAM_CHANGED');
  if (rest !== 'WEB_PROVIDER_ERROR') throw new Error(`an unmapped bilibili code during fetch mapped to ${rest}`);
  return 'cookie → credential missing, risk → rate limited, everything else → provider error';
}

export async function c516XSearchMapRejectsJunk() {
  for (const junk of [null, 42, 'nope']) {
    const error = await rejected(async () => mapXTweetSearch(junk));
    if (error?.code !== 'WEB_INVALID_RESPONSE') {
      throw new Error(`mapXTweetSearch(${String(junk)}) surfaced ${String(error?.code)} instead of WEB_INVALID_RESPONSE`);
    }
  }
  const empty = mapXTweetSearch({ data: {} });
  if (empty.sources.length !== 0 || empty.truncated !== false) {
    throw new Error(`a response without tweet entries became ${JSON.stringify(empty)}`);
  }
  return 'non-object responses throw WEB_INVALID_RESPONSE; entry-less objects stay an empty search';
}

export async function c517XProviderGuards() {
  const failing = new XProvider({
    settings: () => applyPatch(clone(resolveSettings()), { xTools: { enabled: true, cookieRef: 'gate-x-cookie' } }),
    resolveKey: async () => {
      throw new Error('vault down');
    },
  });
  if ((await failing.ready()) !== false) throw new Error('a throwing key resolver must report X as not ready');
  const disabled = new XProvider({
    settings: () => applyPatch(clone(resolveSettings()), { xTools: { enabled: false, cookieRef: 'gate-x-cookie' } }),
    resolveKey: noKeyResolver,
  });
  const off = await rejected(() => disabled.search({ query: 'deepseek harness' }));
  if (off?.code !== 'WEB_PROVIDER_UNAVAILABLE' || !String(off.message).includes('disabled')) {
    throw new Error(`a disabled X tool surfaced ${String(off?.code)} instead of WEB_PROVIDER_UNAVAILABLE`);
  }
  const unref = new XProvider({
    settings: () => applyPatch(clone(resolveSettings()), { xTools: { enabled: true, cookieRef: '  ' } }),
    resolveKey: noKeyResolver,
  });
  const missingRef = await rejected(() => unref.search({ query: 'deepseek harness' }));
  if (missingRef?.code !== 'WEB_PROVIDER_CREDENTIAL_MISSING') {
    throw new Error(`an empty cookie reference surfaced ${String(missingRef?.code)} instead of WEB_PROVIDER_CREDENTIAL_MISSING`);
  }
  return 'a throwing resolver stays not ready; disabled tools and empty references are refused before any request';
}

export async function c518XhsOpenClientNeedsSession() {
  const settings = () => ({ requestTimeoutMs: 1000, maxSnippetChars: 200, xhsTools: { enabled: true, cookieRef: 'gate-xhs-cookie' } });
  const provider = new XhsProvider({ settings, resolveKey: async () => 'guest=gate; other=gate2' });
  const error = await rejected(() => provider.openClient('gate-xhs-cookie'));
  if (!(error instanceof XhsError) || error.code !== 'XHS_COOKIE_MISSING') {
    throw new Error(`a cookie without a1/web_session surfaced ${String(error?.code)} instead of XHS_COOKIE_MISSING`);
  }
  const ok = new XhsProvider({ settings, resolveKey: async () => FAKE_XHS_COOKIE });
  const opened = await ok.openClient('gate-xhs-cookie');
  if (!(opened.state instanceof XhsState) || typeof opened.http.send !== 'function') {
    throw new Error('a session cookie must open into a state and an http sender');
  }
  return 'cookies without a1/web_session are refused; the gate fixture cookie opens into state + http';
}

export async function c519XClientViewPieces() {
  const client = new XClient({ cookie: 'auth_token=gate; ct0=gate; twid=u=gate-user"42"' });
  if (client.userId !== 'gate-user42') {
    throw new Error(`the twid cookie must yield the bare user id, saw ${String(client.userId)}`);
  }
  const jar = new CookieJar(parseCookies('ct0=gate'));
  if (jar.has('ct0') !== true || jar.has('auth_token') !== false) {
    throw new Error(
      `jar.has must answer true for a stored name and false for a missing one, saw ${String(jar.has('ct0'))}/${String(jar.has('auth_token'))}`,
    );
  }
  const site = fetchHeaders('https://example.com/a').find(([name]) => name === 'sec-fetch-site')?.[1];
  if (site !== 'cross-site') throw new Error(`an off-domain header url must be cross-site, saw ${String(site)}`);
  return 'twid yields the user id, jar.has answers both sides, off-domain headers are cross-site';
}

export async function c520XClientReadJsonSurfacesRealErrors() {
  const client = new XClient({ cookie: 'auth_token=gate; ct0=gate' });
  const broken = () =>
    new Response(new ReadableStream({ start: (controller) => controller.error(new Error('socket closed')) }), {
      headers: { 'content-type': 'application/json' },
    });
  const readError = await rejected(() => client.readJson(broken()));
  if (!(readError instanceof ProviderRequestError) || readError.code !== 'WEB_PROVIDER_ERROR') {
    throw new Error(`a broken body surfaced ${String(readError?.code)} instead of its own read failure`);
  }
  const forbidden = await rejected(() => client.readJson(new Response('forbidden page', { status: 403 })));
  if (!(forbidden instanceof XSearchError) || forbidden.code !== 'X_COOKIE_INVALID' || !forbidden.message.includes('403')) {
    throw new Error(`an HTTP 403 with a non-json body surfaced ${String(forbidden?.code)} instead of X_COOKIE_INVALID`);
  }
  const upstream = client.mapErrors([{ code: 999999, message: 'weird' }]);
  if (!(upstream instanceof XSearchError) || upstream.code !== 'X_UPSTREAM_CHANGED' || !upstream.message.includes('weird')) {
    throw new Error(`an unknown graphql error code surfaced ${String(upstream?.code)} instead of X_UPSTREAM_CHANGED`);
  }
  return 'broken bodies keep their read failure, 403 maps to the cookie error, unknown graphql codes stay upstream-changed';
}

export async function c521XCookieJsonArrayForm() {
  const pairs = parseCookies('[{"name":"ct0","value":"v"},{"name":"auth_token","value":"t"}]');
  if (
    JSON.stringify(pairs) !==
    JSON.stringify([
      { name: 'ct0', value: 'v' },
      { name: 'auth_token', value: 't' },
    ])
  ) {
    throw new Error(`a json array cookie must parse into its pairs, saw ${JSON.stringify(pairs)}`);
  }
  const bad = await rejected(async () => parseCookies('[bad'));
  if (!(bad instanceof XSearchError) || bad.code !== 'X_COOKIE_INVALID') {
    throw new Error(`a broken json array cookie surfaced ${String(bad?.code)} instead of X_COOKIE_INVALID`);
  }
  return 'json array cookies parse into pairs and broken ones throw X_COOKIE_INVALID';
}

export async function c522XhsSearchFiltersBody() {
  const body = searchNotesBody('露营', { sort: 'time', noteType: 2, noteTime: 1 });
  const want = [
    { tags: ['time'], type: 'sort_type' },
    { tags: ['普通笔记'], type: 'filter_note_type' },
    { tags: ['一天内'], type: 'filter_note_time' },
    { tags: ['不限'], type: 'filter_note_range' },
    { tags: ['不限'], type: 'filter_pos_distance' },
  ];
  if (JSON.stringify(body.filters) !== JSON.stringify(want)) {
    throw new Error(`a timed search must carry the five filter slots, saw ${JSON.stringify(body.filters)}`);
  }
  if (body.keyword !== '露营' || body.note_type !== 2 || body.sort !== 'time') {
    throw new Error(
      `the base fields drifted beside the filters: ${JSON.stringify({ keyword: body.keyword, note_type: body.note_type, sort: body.sort })}`,
    );
  }
  return 'noteTime≠0 attaches the five search filters with the note-type and time tags';
}

export async function c523XhsReadJsonStatusAndReadErrors() {
  const limited = await rejected(() => readXhsJson(new Response('too many', { status: 429 })));
  if (!(limited instanceof XhsError) || limited.code !== 'XHS_RATE_LIMITED' || !limited.message.includes('429')) {
    throw new Error(`an HTTP 429 surfaced ${String(limited?.code)} instead of XHS_RATE_LIMITED`);
  }
  const broken = () =>
    new Response(new ReadableStream({ start: (controller) => controller.error(new Error('socket closed')) }), {
      headers: { 'content-type': 'application/json' },
    });
  const readError = await rejected(() => readXhsJson(broken()));
  if (!(readError instanceof ProviderRequestError) || readError.code !== 'WEB_PROVIDER_ERROR') {
    throw new Error(`a broken body surfaced ${String(readError?.code)} instead of its own read failure`);
  }
  return '429 maps to rate limited and a broken body keeps its own read failure';
}

export async function c524XhsTitleStripsMarkup() {
  const sources = searchNoteSources([
    {
      id: '65f0a1b2c3d4e5f60718293a',
      xsec_token: 'gate-token',
      note_card: { display_title: '<b><i>露营</i></b>笔记', desc: 'deepseek harness note body' },
    },
  ]);
  if (sources.length !== 1) throw new Error(`a tagged card vanished: ${sources.length} source(s)`);
  if (sources[0].title !== '露营笔记') throw new Error(`markup stayed in the title: ${String(sources[0].title)}`);
  if (!String(sources[0].url).includes('xsec_token=gate-token')) {
    throw new Error(`the card token was dropped from the note url: ${String(sources[0].url)}`);
  }
  return 'markup in display_title is stripped down to the plain text';
}
