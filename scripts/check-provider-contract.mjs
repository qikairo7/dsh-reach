#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PROVIDER_CATALOG, PROVIDER_IDS, providerEntry } from '../src/catalog.ts';
import { apply, createProviders, inject } from '../src/index.ts';
import { isHTTPURL } from '../src/http.ts';
import { isRecoverable } from '../src/errors.ts';
import { resolveSettings } from '../src/settings.ts';
import { ANYSEARCH_DSH_CLIENT_ID, ANYSEARCH_HTTP_TIMEOUT_MS } from '../src/providers/anysearchClient.ts';
import { AnySearchProvider } from '../src/providers/anysearch.ts';
import { AihotProvider } from '../src/providers/aihot.ts';
import { BingProvider, mapBingSearch, unwrapBingUrl } from '../src/providers/bing.ts';
import { ExaProvider } from '../src/providers/exa.ts';
import { FirecrawlProvider } from '../src/providers/firecrawl.ts';
import { crawl4aiProvider } from '../src/providers/crawl4ai.ts';
import { GithubProvider } from '../src/providers/github.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { KeenableProvider } from '../src/providers/keenable.ts';
import { providerOperation, USER_AGENT } from '../src/providers/shared.ts';
import { TavilyProvider } from '../src/providers/tavily.ts';
import { XProvider } from '../src/providers/x.ts';
import { BilibiliProvider } from '../src/providers/bilibili.ts';
import { XhsProvider } from '../src/providers/xhs.ts';
import { ZhihuProvider, ZhihuSiteProvider } from '../src/providers/zhihu.ts';
import { BROWSER as X_BROWSER, PROFILE } from '../src/tools/x/profile.ts';
import { setSenderForTests } from '../src/tools/x/http.ts';
import { setSenderForTests as setBiliSender } from '../src/tools/bili/http.ts';
import { BROWSER as BILI_BROWSER, PROFILE as BILI_PROFILE } from '../src/tools/bili/profile.ts';
import { readSubtitleTracks, renderSubtitles } from '../src/tools/bili/subtitles.ts';
import { searchNotes } from '../src/tools/xhs/api.ts';
import { createHttp, setSenderForTests as setXhsSender, XHS_BROWSER } from '../src/tools/xhs/http.ts';
import { XhsState, XHS_USER_AGENT } from '../src/tools/xhs/state.ts';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SEARCH_QUERY = 'deepseek harness';
const FETCH_URL = 'https://example.com/';
const GITHUB_ISSUE_URL = 'https://github.com/acme/widget/issues/12';
const FAKE_API_KEY = 'fake-test-credential';
const FAKE_COOKIE = 'auth_token=fake-test-token; ct0=fake-test-csrf';
const FAKE_BILI_COOKIE = 'SESSDATA=gate-bili-session; bili_jct=gate-bili-csrf';
const FAKE_XHS_A1 = ['gate', 'fake', 'a'.repeat(42)].join('-');
const FAKE_XHS_COOKIE = `${'a1'}=${FAKE_XHS_A1}; ${'web_session'}=${'gate-session'}-fake`;
const ANYSEARCH_CLIENT_ID = ANYSEARCH_DSH_CLIENT_ID;
const EXTRA_ENTRY_POINTS = ['searchAdvanced', 'extractMany', 'searchWithDomains'];

const ANYSEARCH_SEARCH = {
  code: 0,
  data: { results: [{ url: 'https://a.example/one', title: 'A', snippet: 'alpha snippet', content: 'alpha content' }] },
};
const ANYSEARCH_FETCH = { code: 0, data: { url: FETCH_URL, title: 'Example', content: '# Example\n\nbody text' } };
const KEENABLE_SEARCH = { results: [{ url: 'https://k.example/one', title: 'K', snippet: 'k snippet' }] };
const KEENABLE_FETCH = { results: [{ url: FETCH_URL, title: 'Example', content: 'body text' }] };
const TAVILY_SEARCH = { results: [{ url: 'https://t.example/one', title: 'T', content: 't content' }] };
const TAVILY_FETCH = { results: [{ url: FETCH_URL, raw_content: 'body text' }] };
const FIRECRAWL_SEARCH = {
  success: true,
  data: { web: [{ url: 'https://f.example/one', title: 'F', description: 'f description' }] },
};
const FIRECRAWL_FETCH = { success: true, data: { markdown: 'body text', metadata: { url: FETCH_URL, statusCode: 200 } } };
const CRAWL4AI_FETCH = {
  tool: 'scrape',
  request_id: 'req_fixture',
  took_ms: 312,
  usage: { credits: 0.1 },
  data: { ok: true, markdown: '# Example Domain\n\nbody text', content_hash: 'fp_fixture' },
};
const CRAWL4AI_SEARCH = {
  tool: 'search',
  request_id: 'req_fixture',
  took_ms: 304,
  usage: { credits: 0.525 },
  data: {
    cached: true,
    ms: 0,
    n: 2,
    usage: { units: 1, remaining_before: { concurrent: 1, credits_month: 2498, requests: 5, search: 18 } },
  },
  rows: [
    { title: 'DeepSeek Harness guide', url: 'https://c.example/one', snippet: 'c snippet one', source: 'gg' },
    { title: 'DeepSeek Harness notes', url: 'https://c.example/two', snippet: 'c snippet two', source: 'gg' },
  ],
};
const ZHIHU_SEARCH = {
  Code: 0,
  Data: { Items: [{ Url: 'https://zhuanlan.zhihu.example/one', Title: 'Z', ContentText: 'zhihu body' }] },
};
const AIHOT_SEARCH = { items: [{ title: 'A', links: { original: 'https://aihot.example/one' }, summary: 'aihot summary' }] };
const EXA_SEARCH = { results: [{ url: 'https://e.example/one', title: 'E', text: 'exa text' }] };
const EXA_FETCH = { results: [{ url: FETCH_URL, text: 'body text from exa' }] };
const GITHUB_SEARCH = {
  items: [{ html_url: 'https://github.com/acme/widget', full_name: 'acme/widget', description: 'widget', stargazers_count: 1 }],
};
const GITHUB_FETCH = { title: 'issue title', state: 'open', user: { login: 'octocat' }, comments: 0, body: 'issue body' };
const GITHUB_COMMIT_SEARCH = {
  total_count: 1,
  incomplete_results: false,
  items: [
    {
      sha: 'bb4cc8d3b2e14b3af5df699876dd4ff3acd00b7f',
      html_url: 'https://github.com/acme/widget/commit/bb4cc8d3b2e14b3af5df699876dd4ff3acd00b7f',
      commit: {
        message: 'fix: guard empty query\n\nSkip the request when q is blank.',
        author: { date: '2026-11-30T10:00:00Z' },
      },
      repository: { full_name: 'acme/widget' },
    },
  ],
};
const GITHUB_USER_SEARCH = {
  total_count: 1,
  incomplete_results: false,
  items: [
    {
      login: 'octocat',
      html_url: 'https://github.com/octocat',
      avatar_url: 'https://avatars.githubusercontent.com/u/583231?v=4',
      type: 'User',
    },
  ],
};
const GITHUB_TOPIC_SEARCH = {
  total_count: 1,
  incomplete_results: false,
  items: [
    {
      name: 'rust',
      display_name: 'Rust',
      short_description: 'A language empowering everyone.',
      description: 'Rust is a systems programming language.',
      curated: true,
    },
  ],
};
const GITHUB_RELEASES = [
  { tag_name: 'v1.2.0', name: 'v1.2.0', body: 'Second release body', published_at: '2026-11-01T08:00:00Z' },
  { tag_name: 'v1.1.0', name: 'v1.1.0', body: 'First release body', published_at: '2026-10-01T08:00:00Z' },
];
const GITHUB_RELEASE_LATEST = {
  tag_name: 'v1.3.0',
  name: 'v1.3.0',
  body: 'Latest release body',
  published_at: '2026-11-20T08:00:00Z',
};
const GITHUB_RELEASE_TAGGED = {
  tag_name: 'v1.0.0',
  name: 'v1.0.0',
  body: 'Tagged release body',
  published_at: '2026-09-01T08:00:00Z',
};
const X_SEARCH = {
  data: {
    search_by_raw_query: {
      search_timeline: {
        timeline: {
          instructions: [
            {
              type: 'TimelineAddEntries',
              entries: [
                {
                  entryId: 'tweet-1',
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          __typename: 'Tweet',
                          rest_id: '1',
                          core: {
                            user_results: {
                              result: { rest_id: 'u1', core: { screen_name: 'someone', name: 'Someone' } },
                            },
                          },
                          legacy: { full_text: 'hello deepseek harness', created_at: 'Tue Dec 02 00:00:00 +0000 2025' },
                        },
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    },
  },
};
const BILIBILI_NAV = {
  code: 0,
  data: {
    wbi_img: {
      img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
      sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
    },
  },
};
const BILIBILI_SEARCH = {
  code: 0,
  data: {
    result: [
      {
        type: 'video',
        bvid: 'BV1xx411c7mD',
        title: 'DeepSeek <em class="keyword">harness</em> 实测',
        description: 'deepseek harness body',
        author: 'someone',
        mid: 1,
        upic: '//i0.hdslb.com/bfs/face/x.jpg',
        pubdate: 1700000000,
        pic: '//i0.hdslb.com/bfs/archive/x.jpg',
        duration: '03:12',
        play: 1000,
        like: 10,
        review: 2,
        favorites: 3,
      },
    ],
  },
};
const BILIBILI_VIDEO_URL = 'https://www.bilibili.com/video/BV1xx411c7mD';
const BILIBILI_VIEW = {
  code: 0,
  data: {
    aid: 170001,
    bvid: 'BV1xx411c7mD',
    cid: 123456,
    title: 'DeepSeek harness 实测',
    desc: 'deepseek harness body',
    pubdate: 1700000000,
    owner: { name: 'someone' },
    stat: { view: 1234 },
    pages: [
      { page: 1, part: '第一集', duration: 192, cid: 123456 },
      { page: 2, part: '第二集', duration: 300, cid: 123457 },
    ],
  },
};
const BILIBILI_PLAYER = {
  code: 0,
  data: {
    subtitle: {
      subtitles: [
        { lan: 'zh-CN', lan_doc: '中文（中国）', subtitle_url: 'https://i0.hdslb.com/bfs/subtitle/zh.json' },
        { lan: 'ai-zh', lan_doc: '中文（自动生成）', subtitle_url: 'https://i0.hdslb.com/bfs/subtitle/ai.json' },
      ],
    },
  },
};
const BILIBILI_SUBTITLE = {
  body: [
    { from: 1, to: 3, content: '第一句字幕' },
    { from: 3.5, to: 6, content: '第二句字幕' },
    { from: 6.5, to: 9, content: '第三句字幕' },
  ],
};
const BING_HTML =
  '<html><body><ol><li class="b_algo"><h2><a href="https://b.example/one">DeepSeek harness guide</a></h2>' +
  '<p>deepseek harness usage</p></li></ol></body></html>';
const HTTP_HTML = `<html><body><p>${'deepseek harness body '.repeat(80)}</p></body></html>`;
const XHS_SEARCH = {
  success: true,
  code: 0,
  data: {
    items: [
      {
        id: '65f0a1b2c3d4e5f60718293a',
        xsec_token: 'gate-vqsm-drtf-kwl',
        note_card: {
          display_title: 'DeepSeek harness 露营',
          desc: 'deepseek harness note body',
          type: 'normal',
          time: 1700000000000,
          user: { nickname: 'gate-author' },
        },
      },
      {
        id: '65f0a1b2c3d4e5f60718293b',
        xsec_token: 'gate-xwpe-nmzb-qhv',
        note_card: {
          display_title: '视频笔记',
          desc: 'video note',
          type: 'video',
          time: 1700000012345,
          user: { nickname: 'video author' },
        },
      },
      {
        id: '65f0a1b2c3d4e5f60718293c',
        note_card: { display_title: '没有 token 的笔记', desc: 'bare url card', type: 'normal', time: 1699999999000 },
      },
      { id: '65f0a1b2c3d4e5f60718293d', xsec_token: 'orphan-token', note_card: null },
    ],
  },
};

const CASES = {
  anysearch: { responds: { search: () => json(ANYSEARCH_SEARCH), fetch: () => json(ANYSEARCH_FETCH) } },
  keenable: { responds: { search: () => json(KEENABLE_SEARCH), fetch: () => json(KEENABLE_FETCH) } },
  tavily: { responds: { search: () => json(TAVILY_SEARCH), fetch: () => json(TAVILY_FETCH) } },
  firecrawl: { responds: { search: () => json(FIRECRAWL_SEARCH), fetch: () => json(FIRECRAWL_FETCH) } },
  crawl4ai: { responds: { search: () => json(CRAWL4AI_SEARCH), fetch: () => json(CRAWL4AI_FETCH) } },
  zhihu: { responds: { search: () => json(ZHIHU_SEARCH) } },
  'zhihu-site': { responds: { search: () => json(ZHIHU_SEARCH) } },
  aihot: { responds: { search: () => json(AIHOT_SEARCH) } },
  exa: { responds: { search: () => json(EXA_SEARCH), fetch: () => json(EXA_FETCH) } },
  bing: { responds: { search: () => html(BING_HTML) } },
  github: {
    responds: {
      search: (url) => {
        const target = String(url ?? '');
        if (target.includes('/search/commits')) return json(GITHUB_COMMIT_SEARCH);
        if (target.includes('/search/users')) return json(GITHUB_USER_SEARCH);
        if (target.includes('/search/topics')) return json(GITHUB_TOPIC_SEARCH);
        return json(GITHUB_SEARCH);
      },
      fetch: (url) => {
        const target = String(url ?? '');
        if (target.includes('/releases/latest')) return json(GITHUB_RELEASE_LATEST);
        if (target.includes('/releases/tags/')) return json(GITHUB_RELEASE_TAGGED);
        if (target.includes('/releases')) return json(GITHUB_RELEASES);
        return json(GITHUB_FETCH);
      },
    },
  },
  x: { responds: { search: () => json(X_SEARCH) } },
  bilibili: {
    responds: {
      search: (url) => (String(url).includes('/x/web-interface/nav') ? json(BILIBILI_NAV) : json(BILIBILI_SEARCH)),
      fetch: (url) => {
        const target = String(url);
        if (target.includes('/x/web-interface/nav')) return json(BILIBILI_NAV);
        if (target.includes('/x/player/wbi/v2')) return json(BILIBILI_PLAYER);
        if (target.includes('/x/web-interface/wbi/view')) return json(BILIBILI_VIEW);
        if (target.includes('/bfs/subtitle/')) return json(BILIBILI_SUBTITLE);
        return json({ code: -404 });
      },
    },
  },
  http: { responds: { fetch: () => html(HTTP_HTML) } },
  xhs: { responds: { search: () => json(XHS_SEARCH) } },
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function html(body, status = 200) {
  return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function abortReason(signal) {
  return signal.reason ?? Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
}

function headerBag(headers) {
  if (headers === undefined || headers === null) return {};
  if (Array.isArray(headers)) return Object.fromEntries(headers.map(([name, value]) => [String(name).toLowerCase(), String(value)]));
  if (typeof headers.entries === 'function') return Object.fromEntries(headers.entries());
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), String(value)]));
}

function createTransport(respond) {
  const calls = [];
  const impl = async (url, init = {}) => {
    if (init?.signal?.aborted === true) throw abortReason(init.signal);
    calls.push({
      url: String(url),
      method: String(init?.method ?? 'GET').toUpperCase(),
      headers: headerBag(init?.headers),
      body: init?.body,
    });
    return respond(String(url), init);
  };
  return { impl, respond, calls };
}

function senderFor(transport) {
  return async (prepared, options = {}) => {
    if (options.signal?.aborted === true) throw abortReason(options.signal);
    transport.calls.push({
      url: String(prepared?.url ?? ''),
      method: String(prepared?.method ?? 'POST').toUpperCase(),
      headers: headerBag(prepared?.headers),
      body: prepared?.body,
    });
    return transport.respond(String(prepared?.url ?? ''), { signal: options.signal });
  };
}

async function apiKeyResolver() {
  return FAKE_API_KEY;
}

async function cookieResolver() {
  return FAKE_COOKIE;
}

async function noKeyResolver() {
  return undefined;
}

function providerFor(id, settings, transport, resolveKey) {
  switch (id) {
    case 'anysearch':
      return new AnySearchProvider({ settings, resolveKey });
    case 'keenable':
      return new KeenableProvider({ settings, resolveKey, onUsage: () => {} });
    case 'tavily':
      return new TavilyProvider({ settings, resolveKey });
    case 'firecrawl':
      return new FirecrawlProvider({ settings, resolveKey });
    case 'crawl4ai':
      return new crawl4aiProvider({ settings, resolveKey });
    case 'zhihu':
      return new ZhihuProvider({ settings, resolveKey });
    case 'zhihu-site':
      return new ZhihuSiteProvider({ settings, resolveKey });
    case 'aihot':
      return new AihotProvider({ settings });
    case 'exa':
      return new ExaProvider({ settings, resolveKey });
    case 'bing':
      return new BingProvider({ settings });
    case 'github':
      return new GithubProvider({ settings, resolveKey });
    case 'x':
      return new XProvider({ settings, resolveKey });
    case 'bilibili':
      return new BilibiliProvider({ settings, resolveKey });
    case 'xhs':
      return new XhsProvider({ settings, resolveKey });
    case 'http':
      return new HttpFetchProvider({ settings, lookup: publicLookup, fetch: transport.impl });
    default:
      throw new Error(`no provider factory for catalog id ${id}`);
  }
}

function defaultResolverFor(id) {
  if (id === 'bilibili') return biliCookieResolver;
  if (id === 'xhs') return xhsCookieResolver;
  return id === 'x' ? cookieResolver : apiKeyResolver;
}

function biliCookieResolver() {
  return FAKE_BILI_COOKIE;
}

async function xhsCookieResolver() {
  return FAKE_XHS_COOKIE;
}

async function publicLookup() {
  return ['93.184.216.34'];
}

function requestFor(id, method) {
  if (method === 'fetch') {
    if (id === 'github') return { url: GITHUB_ISSUE_URL };
    if (id === 'bilibili') return { url: BILIBILI_VIDEO_URL };
    return { url: FETCH_URL };
  }
  return { query: SEARCH_QUERY, maxResults: 5 };
}

async function runCase(id, method, options = {}) {
  const entry = CASES[id];
  if (entry === undefined) throw new Error(`no fixture for catalog id ${id}`);
  const respond = options.respond ?? entry.responds[method];
  if (respond === undefined) throw new Error(`${id} has no ${method} fixture`);
  const transport = createTransport(respond);
  const restoreSender =
    id === 'x'
      ? setSenderForTests(senderFor(transport))
      : id === 'bilibili'
        ? setBiliSender(senderFor(transport))
        : id === 'xhs'
          ? setXhsSender(senderFor(transport))
          : undefined;
  const originalFetch = globalThis.fetch;
  if (id !== 'x' && id !== 'xhs') globalThis.fetch = transport.impl;
  const provider = providerFor(id, options.settings ?? defaultSettings(), transport, options.resolveKey ?? defaultResolverFor(id));
  try {
    const result = await provider[method](options.request ?? requestFor(id, method), options.signal);
    return { result, calls: transport.calls };
  } finally {
    if (restoreSender !== undefined) restoreSender();
    globalThis.fetch = originalFetch;
  }
}

async function rejected(run) {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to reject');
}

function clone(value) {
  return structuredClone(value);
}

function originOf(value) {
  try {
    return new URL(String(value)).origin;
  } catch {
    return '';
  }
}

function includeDomainsOf(body) {
  if (typeof body !== 'string') return [];
  try {
    const parsed = JSON.parse(body);
    return Array.isArray(parsed?.include_domains) ? parsed.include_domains.map(String) : [];
  } catch {
    return [];
  }
}

function applyPatch(target, patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && target[key] !== null && typeof target[key] === 'object') {
      applyPatch(target[key], value);
    } else {
      target[key] = value;
    }
  }
  return target;
}

function settingsHarness(patch = {}) {
  let current = applyPatch(clone(resolveSettings()), patch);
  return {
    source: () => current,
    patch(next) {
      current = applyPatch(clone(current), next);
      return current;
    },
  };
}

function defaultSettings() {
  return () =>
    applyPatch(clone(resolveSettings()), {
      xTools: { enabled: true },
      bilibiliTools: { enabled: true },
      xhsTools: { enabled: true },
    });
}

const SECTION_BY_ID = {
  anysearch: 'anysearch',
  keenable: 'keenable',
  tavily: 'tavily',
  firecrawl: 'firecrawl',
  crawl4ai: 'crawl4ai',
  zhihu: 'zhihu',
  'zhihu-site': 'zhihu',
  aihot: 'aihot',
  exa: 'exa',
  bing: 'bing',
  github: 'github',
  x: 'xTools',
  bilibili: 'bilibiliTools',
  xhs: 'xhsTools',
  http: 'http',
};

async function collectSources(dir) {
  const files = [];
  async function walk(current) {
    const entries = (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.name.endsWith('.ts')) {
        files.push({
          rel: relative(ROOT, full).replaceAll('\\', '/'),
          text: await readFile(full, 'utf8'),
        });
      }
    }
  }
  await walk(dir);
  return files;
}

const IDENTITY_MEMBERS = ['id', 'title', 'description'];
const AVAILABILITY_MEMBERS = ['available', 'ready'];
const CAPABILITY_MEMBERS = ['search', 'fetch', 'searchAdvanced', 'extractMany', 'searchWithDomains'];

function exportedClasses(text) {
  const classes = [];
  for (const match of text.matchAll(/^export class (\w+)\s*\{$/gmu)) {
    const bodyStart = match.index + match[0].length;
    const close = text.indexOf('\n}', bodyStart);
    const body = text.slice(bodyStart, close < 0 ? text.length : close);
    const members = [];
    let offset = 0;
    for (const line of body.split('\n')) {
      const member = /^ {2}(?:async\s+)?(?:static\s+)?(?:get\s+)?([A-Za-z_$][\w$]*)\s*\(/u.exec(line);
      if (member !== null) members.push({ name: member[1], offset });
      offset += line.length + 1;
    }
    classes.push({ name: match[1], members });
  }
  return classes;
}

function memberOf(members, names) {
  return members.filter((member) => names.includes(member.name));
}

function assertSearchShape(result, label) {
  if (result === null || typeof result !== 'object') throw new Error(`${label} search must return an object`);
  if (!Array.isArray(result.sources)) throw new Error(`${label} search.sources must be an array`);
  if (typeof result.truncated !== 'boolean') throw new Error(`${label} search.truncated must be a boolean`);
  if ('content' in result && typeof result.content !== 'string') throw new Error(`${label} search.content must be a string`);
  if ('usage' in result && (result.usage === null || typeof result.usage !== 'object')) {
    throw new Error(`${label} search.usage must be an object`);
  }
  for (const [index, source] of result.sources.entries()) {
    if (!isHTTPURL(source?.url)) throw new Error(`${label} search.sources[${index}].url is not an absolute HTTP(S) URL`);
    for (const field of ['title', 'snippet', 'summary', 'publishedAt']) {
      if (field in source && typeof source[field] !== 'string') {
        throw new Error(`${label} search.sources[${index}].${field} must be a string`);
      }
    }
  }
}

function assertFetchShape(result, label) {
  if (result === null || typeof result !== 'object') throw new Error(`${label} fetch must return an object`);
  if (!isHTTPURL(result.url)) throw new Error(`${label} fetch.url is not an absolute HTTP(S) URL`);
  if (typeof result.statusCode !== 'number') throw new Error(`${label} fetch.statusCode must be a number`);
  if (result.body === null || typeof result.body !== 'object') throw new Error(`${label} fetch.body must be an object`);
  if (result.body.kind !== 'html' && result.body.kind !== 'text') {
    throw new Error(`${label} fetch.body.kind must be html or text, saw ${String(result.body.kind)}`);
  }
  if (typeof result.body.content !== 'string') throw new Error(`${label} fetch.body.content must be a string`);
  if (typeof result.truncated !== 'boolean') throw new Error(`${label} fetch.truncated must be a boolean`);
}

function assertCatalogFixtureCoverage() {
  if (PROVIDER_CATALOG.length === 0) throw new Error('catalog is empty: nothing to check');
  const missing = PROVIDER_IDS.filter((id) => CASES[id] === undefined);
  if (missing.length > 0) throw new Error(`catalog ids without a fixture: ${missing.join(', ')}`);
  const stale = Object.keys(CASES).filter((id) => !PROVIDER_IDS.includes(id));
  if (stale.length > 0) throw new Error(`fixtures for ids the catalog no longer declares: ${stale.join(', ')}`);
  for (const id of PROVIDER_IDS) {
    for (const method of ['search', 'fetch']) {
      if (CASES[id].responds[method] !== undefined && !providerEntry(id).capabilities.includes(method)) {
        throw new Error(`${id}: has a ${method} fixture but the catalog does not declare ${method}`);
      }
    }
  }
}

async function a1ClassSectionOrder() {
  const sources = await collectSources(resolve(ROOT, 'src/providers'));
  if (sources.length === 0) throw new Error('no provider source files found');
  let classes = 0;
  for (const source of sources) {
    for (const declared of exportedClasses(source.text)) {
      const identity = memberOf(declared.members, IDENTITY_MEMBERS);
      if (identity.length === 0) continue;
      classes += 1;
      const label = `${source.rel} ${declared.name}`;
      const identityNames = identity.map((member) => member.name);
      if (identityNames.join(',') !== IDENTITY_MEMBERS.join(',')) {
        throw new Error(
          `${label}: identity members must be get id(), get title(), get description() in that order, saw ${identityNames.join(',')}`,
        );
      }
      const availability = memberOf(declared.members, AVAILABILITY_MEMBERS).map((member) => member.name);
      if (availability.join(',') !== AVAILABILITY_MEMBERS.join(',')) {
        throw new Error(`${label}: availability members must be available() then ready(), saw ${availability.join(',') || '(none)'}`);
      }
      const capability = memberOf(declared.members, CAPABILITY_MEMBERS);
      if (capability.length === 0) throw new Error(`${label}: declares no capability method`);
      const lastIdentity = identity.at(-1).offset;
      const firstAvailability = declared.members.find((member) => member.name === 'available')?.offset;
      const firstCapability = capability[0].offset;
      if (!(lastIdentity < firstAvailability && firstAvailability < firstCapability)) {
        throw new Error(`${label}: sections must run identity -> availability -> capability`);
      }
    }
  }
  if (classes < PROVIDER_IDS.length) {
    throw new Error(`only ${classes} provider classes declare an identity section, catalog declares ${PROVIDER_IDS.length}`);
  }
  return `${classes} classes in ${sources.length} files`;
}

async function a2IdentityTriplet() {
  const providers = createProviders({ settings: defaultSettings(), resolveKey: noKeyResolver });
  for (const id of PROVIDER_IDS) {
    const entry = providerEntry(id);
    const provider = providers[id];
    if (provider === undefined) throw new Error(`${id}: catalog id has no provider`);
    if (provider.id !== entry.id) throw new Error(`${id}: get id() returned ${String(provider.id)}`);
    if (typeof provider.title !== 'string' || provider.title.trim().length === 0) throw new Error(`${id}: get title() is empty`);
    const description = provider.description;
    if (description === null || typeof description !== 'object') throw new Error(`${id}: get description() must return an object`);
    for (const language of ['en', 'zh']) {
      if (typeof description[language] !== 'string' || description[language].trim().length === 0) {
        throw new Error(`${id}: description.${language} must be a non-empty sentence`);
      }
    }
  }
  return `${PROVIDER_IDS.length} providers`;
}

async function a3AvailabilitySendsNoRequest() {
  const providers = createProviders({ settings: defaultSettings(), resolveKey: noKeyResolver });
  const transport = createTransport(() => json({}));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = transport.impl;
  try {
    for (const id of PROVIDER_IDS) {
      const available = providers[id].available();
      if (typeof available !== 'boolean') throw new Error(`${id}: available() must answer synchronously with a boolean`);
      if (transport.calls.length !== 0) throw new Error(`${id}: available() sent ${transport.calls.length} request(s)`);
      const readiness = providers[id].ready();
      if (typeof readiness?.then !== 'function') throw new Error(`${id}: ready() must return a promise`);
      await readiness;
      if (transport.calls.length !== 0) throw new Error(`${id}: ready() sent ${transport.calls.length} request(s)`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  return `${PROVIDER_IDS.length} providers, 0 requests`;
}

async function a4ReturnShapes() {
  assertCatalogFixtureCoverage();
  let searched = 0;
  let fetched = 0;
  for (const id of PROVIDER_IDS) {
    const responds = CASES[id].responds;
    if (responds.search !== undefined) {
      const { result } = await runCase(id, 'search');
      assertSearchShape(result, id);
      searched += 1;
    }
    if (responds.fetch !== undefined) {
      const { result } = await runCase(id, 'fetch');
      assertFetchShape(result, id);
      fetched += 1;
    }
  }
  return `${searched} search, ${fetched} fetch`;
}

async function a5SettingsReadLive() {
  const providers = createProviders({ settings: settingsHarness().source, resolveKey: noKeyResolver });
  for (const id of PROVIDER_IDS) {
    const harness = settingsHarness(id === 'zhihu-site' ? { zhihu: { searchMode: 'site' } } : { [SECTION_BY_ID[id]]: { enabled: true } });
    const provider = createProviders({ settings: harness.source, resolveKey: noKeyResolver })[id];
    if (provider.available() !== true) throw new Error(`${id}: available() is false with every switch on`);
    harness.patch({ [SECTION_BY_ID[id]]: { enabled: false } });
    if (provider.available() !== false) {
      throw new Error(`${id}: available() still true after the switch was turned off, so settings were cached at construction`);
    }
    if (providers[id].id !== provider.id) throw new Error(`${id}: provider id changed between constructions`);
  }
  const urlProviders = ['anysearch', 'keenable', 'tavily', 'firecrawl', 'exa', 'bing', 'github', 'zhihu', 'aihot'];
  for (const id of urlProviders) {
    const harness = settingsHarness({ [SECTION_BY_ID[id]]: { baseURL: 'https://first.example' } });
    const transport = createTransport(() => CASES[id].responds.search());
    const originalFetch = globalThis.fetch;
    globalThis.fetch = transport.impl;
    try {
      const provider = providerFor(id, harness.source, transport, apiKeyResolver);
      await provider.search(requestFor(id, 'search'), undefined);
      const first = transport.calls[0]?.url ?? '';
      if (originOf(first) !== 'https://first.example') throw new Error(`${id}: first search did not use the first baseURL (${first})`);
      harness.patch({ [SECTION_BY_ID[id]]: { baseURL: 'https://second.example' } });
      await provider.search(requestFor(id, 'search'), undefined);
      const second = transport.calls[1]?.url ?? '';
      if (originOf(second) !== 'https://second.example') {
        throw new Error(`${id}: second search reused the stale baseURL (${second}), so settings were cached`);
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
  return `${PROVIDER_IDS.length} availability reads, ${urlProviders.length} live baseURL reads`;
}

async function a6ExtraEntryPoints() {
  const direct = {};
  const implemented = new Set();
  for (const id of PROVIDER_IDS) {
    direct[id] = providerFor(
      id,
      defaultSettings(),
      createTransport(() => json({})),
      apiKeyResolver,
    );
    for (const name of EXTRA_ENTRY_POINTS) {
      if (typeof direct[id][name] === 'function') implemented.add(name);
    }
  }
  const domains = PROVIDER_IDS.filter((id) => providerEntry(id).capabilities.includes('domainSearch'));
  if (domains.length === 0) throw new Error('no catalog entry declares the domainSearch capability');
  for (const id of domains) {
    if (typeof direct[id].searchWithDomains !== 'function') {
      throw new Error(`${id}: catalog declares domainSearch but the provider has no searchWithDomains`);
    }
  }
  const defined = [...implemented].sort();
  if (defined.length === 0) throw new Error('no provider implements any additional entry point');
  const keyring = await readFile(resolve(ROOT, 'src/keyring.ts'), 'utf8');
  const declared = /const KEYED_METHODS = new Set\(\[([^\]]*)\]/u.exec(keyring)?.[1];
  if (declared === undefined) throw new Error('src/keyring.ts no longer declares KEYED_METHODS');
  const keyed = [...declared.matchAll(/'([^']+)'/gu)].map((match) => match[1]);
  for (const name of ['search', 'fetch', ...defined]) {
    if (!keyed.includes(name)) throw new Error(`${name} is a provider entry point but KEYED_METHODS does not wrap it for key rotation`);
  }
  const ghosts = keyed.filter((name) => !PROVIDER_IDS.some((id) => typeof direct[id][name] === 'function'));
  if (ghosts.length > 0) throw new Error(`KEYED_METHODS lists ${ghosts.join(', ')} but no provider implements it`);
  const raw = direct.tavily;
  if (typeof raw.searchAdvanced !== 'function' || typeof raw.searchWithDomains !== 'function' || typeof raw.extractMany !== 'function') {
    throw new Error('Tavily must implement searchAdvanced, searchWithDomains and extractMany');
  }
  const transport = createTransport(() => json(TAVILY_SEARCH));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = transport.impl;
  let advanced;
  let domainsResult;
  let extracted;
  try {
    advanced = await raw.searchAdvanced({ query: SEARCH_QUERY, maxResults: 5 }, undefined);
    domainsResult = await raw.searchWithDomains(requestFor('tavily', 'search'), ['nodejs.org'], undefined);
    extracted = await raw.extractMany([FETCH_URL], {}, undefined);
  } catch (error) {
    throw new Error(`Tavily additional entry point threw: ${oneLine(error?.message ?? error)}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assertSearchShape(advanced, 'tavily searchAdvanced');
  assertSearchShape(domainsResult, 'tavily searchWithDomains');
  if (!transport.calls.some((call) => includeDomainsOf(call.body).some((domain) => domain === 'nodejs.org'))) {
    throw new Error('Tavily searchWithDomains dropped the supplied domains');
  }
  if (!Array.isArray(extracted?.results) || !Array.isArray(extracted?.failed)) {
    throw new Error('Tavily extractMany must answer { results, failed }');
  }
  if (extracted.results.length === 0) throw new Error('Tavily extractMany mapped the batch response to zero results');
  const callers = await extraEntryCallers();
  return `${domains.join(', ')} implements ${defined.join(', ')}; keyed methods cover them; ${callers} caller probe(s) checked`;
}

async function extraEntryCallers() {
  const sources = await collectSources(resolve(ROOT, 'src'));
  let checked = 0;
  for (const source of sources) {
    for (const name of EXTRA_ENTRY_POINTS) {
      const callPattern = new RegExp(`\\.${name}\\s*\\(`, 'u');
      if (!callPattern.test(source.text)) continue;
      const probePattern = new RegExp(`typeof\\s+[\\w$]+(?:\\.[\\w$]+)*\\.${name}\\s*[!=]==`, 'u');
      if (!probePattern.test(source.text)) {
        throw new Error(`${source.rel} calls ${name}() without probing it exists first`);
      }
      checked += 1;
    }
  }
  return checked;
}

async function b8ToolRegistryAndCredentialLogs() {
  const registered = [];
  const search = [];
  const fetch = [];
  const ctx = {
    web: {
      registerSearchProvider(provider) {
        search.push(provider.id);
      },
      registerFetchProvider(provider) {
        fetch.push(provider.id);
      },
    },
    credentials: { resolve: async () => undefined },
    tools: {
      register(definition) {
        registered.push(definition?.name);
      },
    },
  };
  apply(ctx, {});
  if (registered.length !== 0) throw new Error(`apply() registered ${registered.length} model-facing tool(s): ${registered.join(', ')}`);
  if (inject.includes('tools')) throw new Error("the plugin still injects the host's tools service");
  if (search.length === 0 || fetch.length === 0) throw new Error('apply() registered no web provider, so the probe proved nothing');
  const sources = await collectSources(resolve(ROOT, 'src/tools'));
  if (sources.length === 0) throw new Error('no source files under src/tools');
  for (const source of sources) {
    if (/console\.[a-z]+\(/u.test(source.text)) throw new Error(`${source.rel} writes to the console, which can carry a cookie`);
    if (/process\.env/u.test(source.text)) throw new Error(`${source.rel} reads process.env instead of the credential store`);
    if (/apiKeyEnv/u.test(source.text))
      throw new Error(`${source.rel} resolves a credential reference itself instead of taking it from settings`);
    for (const line of source.text.split('\n')) {
      if (!/(?:Error\(|upstreamChanged\(|console\.)/u.test(line)) continue;
      if (/\$\{[^}]*\b(?:cookie|jar|token|authorization|authToken)\b[^}]*\}/iu.test(line)) {
        throw new Error(`${source.rel} interpolates a credential into an error or log line: ${line.trim()}`);
      }
    }
  }
  return `${search.length} search + ${fetch.length} fetch provider(s), 0 tools, ${sources.length} tool files`;
}

async function b9ProviderBoundaries() {
  const providers = await collectSources(resolve(ROOT, 'src/providers'));
  if (providers.length === 0) throw new Error('no provider source files found');
  for (const source of providers) {
    if (/process\.env/u.test(source.text)) throw new Error(`${source.rel} reads process.env; credentials must come from resolveKey`);
    if (/ctx\.config/u.test(source.text)) throw new Error(`${source.rel} touches ctx.config; settings must come from the thunk`);
    if (/this\.settings\s*=\s*[^;\n]*\(/u.test(source.text)) {
      throw new Error(`${source.rel} calls the settings thunk in the constructor and caches the result`);
    }
    if (/this\.settings\s*=\s*\{/u.test(source.text)) throw new Error(`${source.rel} caches a settings object instead of the thunk`);
    if (/from '\.\.\/index\.ts'/u.test(source.text)) throw new Error(`${source.rel} imports index.ts; the dependency direction breaks`);
    if (source.rel === 'src/providers/shared.ts') continue;
    const direct = source.rel !== 'src/providers/anysearchClient.ts';
    for (const line of source.text.split('\n')) {
      const callsFetch = /(?<![\w.])fetch\s*\(/u.test(line) && !/\basync fetch\s*\(/u.test(line);
      if (callsFetch && direct) throw new Error(`${source.rel} calls fetch( directly instead of src/http.ts or providerOperation`);
    }
  }
  const httpProvider = await readFile(resolve(ROOT, 'src/providers/http.ts'), 'utf8');
  if (!/from '\.\.\/pinnedFetch\.ts'/u.test(httpProvider))
    throw new Error('src/providers/http.ts must reach the network through pinnedFetch');
  const providersById = createProviders({ settings: defaultSettings(), resolveKey: noKeyResolver });
  for (const id of PROVIDER_IDS) {
    const entry = providerEntry(id);
    if (entry.capabilities.length === 0) throw new Error(`${id}: catalog entry declares no capability`);
    if (entry.settingsKey === undefined) throw new Error(`${id}: catalog entry declares no settingsKey`);
    if (!['free', 'keyless', 'paid'].includes(entry.tier)) throw new Error(`${id}: catalog entry declares tier ${String(entry.tier)}`);
    for (const capability of entry.capabilities) {
      const method = capability === 'search' || capability === 'fetch' ? capability : undefined;
      if (method === undefined) continue;
      if (typeof providersById[id]?.[method] !== 'function') {
        throw new Error(`${id}: catalog declares ${capability} but the provider has no ${method}() method`);
      }
    }
  }
  return `${providers.length} provider files, ${PROVIDER_IDS.length} catalog entries complete`;
}

async function c1KeylessHeaderTable() {
  const keylessTavily = await runCase('tavily', 'search', { resolveKey: noKeyResolver });
  const headers = keylessTavily.calls[0].headers;
  if (headers['x-tavily-access-mode'] !== 'keyless') throw new Error('Tavily keyless search must send x-tavily-access-mode: keyless');
  if ('authorization' in headers) throw new Error('Tavily keyless search must not send Authorization');
  const keyedTavily = await runCase('tavily', 'search');
  if (keyedTavily.calls[0].headers.authorization !== `Bearer ${FAKE_API_KEY}`) {
    throw new Error('Tavily keyed search must send a Bearer token');
  }
  if ('x-tavily-access-mode' in keyedTavily.calls[0].headers) throw new Error('Tavily keyed search must not send the keyless header');
  const keylessExtract = await runCase('tavily', 'fetch', { resolveKey: noKeyResolver });
  if (keylessExtract.calls[0].headers['x-tavily-access-mode'] !== 'keyless') {
    throw new Error('Tavily keyless extract must send x-tavily-access-mode: keyless');
  }
  if ('authorization' in keylessExtract.calls[0].headers) throw new Error('Tavily keyless extract must not send Authorization');
  const keyedExtract = await runCase('tavily', 'fetch');
  if (keyedExtract.calls[0].headers.authorization !== `Bearer ${FAKE_API_KEY}`) {
    throw new Error('Tavily keyed extract must send a Bearer token');
  }
  const keylessFirecrawl = await runCase('firecrawl', 'search', { resolveKey: noKeyResolver });
  if ('authorization' in keylessFirecrawl.calls[0].headers) throw new Error('Firecrawl keyless search must not send Authorization');
  const keylessScrape = await runCase('firecrawl', 'fetch', { resolveKey: noKeyResolver });
  if ('authorization' in keylessScrape.calls[0].headers) throw new Error('Firecrawl keyless scrape must not send Authorization');
  const keyedScrape = await runCase('firecrawl', 'fetch');
  if (keyedScrape.calls[0].headers.authorization !== `Bearer ${FAKE_API_KEY}`) {
    throw new Error('Firecrawl keyed scrape must send a Bearer token');
  }
  for (const id of ['tavily', 'firecrawl']) {
    const provider = providerFor(
      id,
      defaultSettings(),
      createTransport(() => json({})),
      noKeyResolver,
    );
    if (provider.available() !== true) throw new Error(`${id}: available() must stay true without a credential`);
    if ((await provider.ready()) !== true) throw new Error(`${id}: ready() must stay true without a credential (official keyless route)`);
  }
  return '6 header sets, 2 ready() answers';
}

async function c2KeenableFetchEnvelope() {
  const settings = defaultSettings();
  const { calls, result } = await runCase('keenable', 'fetch', { settings });
  const url = calls[0].url;
  if (!url.endsWith('/v1/fetch')) throw new Error(`Keenable fetch must POST /v1/fetch, saw ${url}`);
  if (calls[0].method !== 'POST') throw new Error(`Keenable fetch must POST, saw ${calls[0].method}`);
  const body = JSON.parse(String(calls[0].body));
  const expected = {
    urls: [FETCH_URL],
    content: { max_chars: Math.min(settings().maxFetchChars, 199_999) + 1 },
    retrieval: { max_age_hours: 0 },
  };
  if (JSON.stringify(body) !== JSON.stringify(expected)) {
    throw new Error(`Keenable fetch body drifted: ${JSON.stringify(body)}`);
  }
  assertFetchShape(result, 'keenable');
  const failure = await rejected(() =>
    runCase('keenable', 'fetch', {
      respond: () => json({ results: [{ url: FETCH_URL, error: { code: 'page_not_found', message: 'missing page' } }] }),
    }),
  );
  if (failure.code !== 'WEB_PROVIDER_ERROR') {
    throw new Error(`Keenable per-URL error must surface as WEB_PROVIDER_ERROR, saw ${String(failure.code)}`);
  }
  if (!failure.message.includes('missing page')) throw new Error('Keenable per-URL error message was dropped');
  return 'body snapshot + per-URL error';
}

async function c4ExaFetchContentType() {
  const settings = defaultSettings();
  const { calls, result } = await runCase('exa', 'fetch', {
    settings,
    respond: () => json({ results: [{ url: FETCH_URL, text: 'body text from exa', highlights: ['HIGHLIGHT-MARKER'] }] }),
  });
  if (!calls[0].url.endsWith('/contents')) throw new Error(`Exa fetch must POST /contents, saw ${calls[0].url}`);
  const body = JSON.parse(String(calls[0].body));
  const expected = {
    urls: [FETCH_URL],
    text: { maxCharacters: Math.min(settings().maxFetchChars, 199_999) + 1 },
    maxAgeHours: 0,
  };
  if (JSON.stringify(body) !== JSON.stringify(expected))
    throw new Error(`Exa fetch body must buy one content type only: ${JSON.stringify(body)}`);
  if (!result.body.content.includes('body text from exa')) throw new Error('Exa fetch must read results[0].text');
  if (result.body.content.includes('HIGHLIGHT-MARKER')) throw new Error('Exa fetch must not fall back to results[0].highlights');
  return 'text-only body, results[0].text';
}

async function c29AbortedSignalStaysOffTheWire() {
  let checked = 0;
  for (const id of PROVIDER_IDS) {
    for (const method of ['search', 'fetch']) {
      if (CASES[id].responds[method] === undefined) continue;
      const controller = new AbortController();
      controller.abort();
      const transport = createTransport(() => {
        throw new Error('transport must not be reached for an already-cancelled call');
      });
      const restoreSender =
        id === 'x'
          ? setSenderForTests(senderFor(transport))
          : id === 'bilibili'
            ? setBiliSender(senderFor(transport))
            : id === 'xhs'
              ? setXhsSender(senderFor(transport))
              : undefined;
      const originalFetch = globalThis.fetch;
      if (id !== 'x' && id !== 'bilibili' && id !== 'xhs') globalThis.fetch = transport.impl;
      let error;
      let completed = false;
      try {
        const provider = providerFor(id, defaultSettings(), transport, defaultResolverFor(id));
        try {
          await provider[method](requestFor(id, method), controller.signal);
          completed = true;
        } catch (caught) {
          error = caught;
        }
      } finally {
        if (restoreSender !== undefined) restoreSender();
        globalThis.fetch = originalFetch;
      }
      if (transport.calls.length !== 0) throw new Error(`${id} ${method}: an aborted call still sent a request`);
      if (completed) throw new Error(`${id} ${method}: an aborted call completed instead of ending as WEB_ABORTED`);
      if (error.code !== 'WEB_ABORTED')
        throw new Error(`${id} ${method}: cancelled call surfaced ${String(error.code)} instead of WEB_ABORTED`);
      if (isRecoverable(error) !== false) throw new Error(`${id} ${method}: WEB_ABORTED must stay a terminal error`);
      checked += 1;
    }
  }
  return `${checked} operations stay off the wire`;
}

async function c5ExaSearchHighlightsOnly() {
  const { calls } = await runCase('exa', 'search');
  const body = JSON.parse(String(calls[0].body));
  if (JSON.stringify(body.contents) !== JSON.stringify({ highlights: true })) {
    throw new Error(`Exa search must ask for one content view, saw ${JSON.stringify(body.contents)}`);
  }
  return 'contents.highlights only';
}

async function c38NoToolRegistration() {
  const tools = [];
  const ctx = {
    web: { registerSearchProvider() {}, registerFetchProvider() {} },
    credentials: { resolve: async () => undefined },
    tools: {
      register(definition) {
        tools.push(definition?.name);
      },
    },
  };
  apply(ctx, {});
  if (tools.length !== 0) throw new Error(`ctx.tools.register was called ${tools.length} time(s)`);
  if (inject.includes('tools')) throw new Error("'tools' is still declared in the plugin inject list");
  const sources = await collectSources(resolve(ROOT, 'src'));
  for (const source of sources) {
    if (/ctx\.tools/u.test(source.text)) throw new Error(`${source.rel} reaches for ctx.tools`);
  }
  return '0 register calls, no ctx.tools, no tools inject';
}

async function c39NoXSearchTool() {
  const entry = providerEntry('x');
  if (entry === undefined) throw new Error("catalog no longer declares the 'x' backend");
  if (entry.capabilities.join(',') !== 'search') throw new Error(`X must stay a search-only backend, saw ${entry.capabilities.join(',')}`);
  const sources = await collectSources(resolve(ROOT, 'src'));
  const offenders = sources.filter((source) => source.text.includes('x_search'));
  if (offenders.length > 0) throw new Error(`x_search appears in ${offenders.map((source) => source.rel).join(', ')}`);
  return 'x is a backend, no x_search tool name';
}

async function c40NoProviderToolNames() {
  const forbidden = ['aihot_latest', 'aihot_hot', 'anysearch_search', 'anysearch_batch_search', 'anysearch_capabilities'];
  const sources = await collectSources(resolve(ROOT, 'src'));
  for (const source of sources) {
    for (const name of forbidden) {
      if (source.text.includes(name)) throw new Error(`${source.rel} carries the provider-specific tool name ${name}`);
    }
  }
  return `${forbidden.length} names absent from ${sources.length} files`;
}

async function d22UserAgentSingleSource() {
  const pkg = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8'));
  const expected = `dsh-reach/${pkg.version}`;
  if (USER_AGENT !== expected) throw new Error(`USER_AGENT is ${USER_AGENT}, expected ${expected}`);
  const sources = await collectSources(resolve(ROOT, 'src'));
  for (const source of sources) {
    if (source.rel === 'src/providers/shared.ts') continue;
    if (/(?<!\/)dsh-reach\//u.test(source.text)) {
      throw new Error(`${source.rel} builds its own product user agent instead of importing USER_AGENT`);
    }
  }
  const allowed = new Set([USER_AGENT, ANYSEARCH_CLIENT_ID, PROFILE.ua, BILI_PROFILE.ua, XHS_USER_AGENT]);
  for (const id of PROVIDER_IDS) {
    const method = CASES[id].responds.search === undefined ? 'fetch' : 'search';
    const { calls } = await runCase(id, method);
    const agent = calls[0]?.headers?.['user-agent'];
    if (agent === undefined) continue;
    if (!allowed.has(agent)) throw new Error(`${id} sends its own user agent ${agent}, which no shared constant defines`);
  }
  if (ANYSEARCH_HTTP_TIMEOUT_MS !== 55_000) throw new Error('the AnySearch client deadline must stay at the official 55 s');
  if (!(ANYSEARCH_HTTP_TIMEOUT_MS < 60_000)) throw new Error('the AnySearch client deadline must stay below the 60 s tool budget');
  const major = (text) => Number(/(?:chrome_|Chrome\/)(\d+)/u.exec(text)?.[1] ?? 0);
  if (!(major(PROFILE.ua) > major(X_BROWSER))) throw new Error('X UA must stay above the wreq-js browser ceiling');
  if (major(BILI_PROFILE.ua) !== major(BILI_BROWSER)) throw new Error('Bilibili UA must match its transport browser');
  return `version ${pkg.version}, ${allowed.size} declared sources`;
}

async function d30ObserveBeforeMap() {
  const order = [];
  const transport = createTransport(() => json({ ok: true }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = transport.impl;
  try {
    const result = await providerOperation({
      settings: { requestTimeoutMs: 1_000 },
      provider: 'Probe',
      operation: 'probe',
      url: 'https://probe.example/',
      request: { method: 'GET' },
      observe: () => order.push('observe'),
      map: () => {
        order.push('map');
        return 'mapped';
      },
    });
    if (result !== 'mapped') throw new Error('providerOperation did not return the mapped value');
  } finally {
    globalThis.fetch = originalFetch;
  }
  if (order.join(',') !== 'observe,map')
    throw new Error(`providerOperation ran ${order.join(',') || '(nothing)'}; observe must run before map`);
  return 'observe then map';
}

async function d32GithubTypeOperatorsAndReleases() {
  const equal = (actual, expected, label) => {
    if (actual !== expected) throw new Error(`${label}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
  };
  const search = async (query, options = {}) => {
    const run = await runCase('github', 'search', { request: { query, maxResults: 5 }, ...options });
    return { call: run.calls[0], result: run.result };
  };
  const fetch = async (url) => {
    const run = await runCase('github', 'fetch', { request: { url } });
    return { call: run.calls[0], result: run.result };
  };

  const commits = await search('type:commits fix', { resolveKey: noKeyResolver });
  equal(new URL(commits.call.url).pathname, '/search/commits', 'type:commits endpoint');
  equal(new URL(commits.call.url).searchParams.get('q'), 'fix', 'type:commits stripped from q');
  const commit = commits.result.sources[0];
  equal(commit.url, 'https://github.com/acme/widget/commit/bb4cc8d3b2e14b3af5df699876dd4ff3acd00b7f', 'commit url');
  equal(commit.title, 'fix: guard empty query', 'commit title is the message head');
  if (!commit.snippet.startsWith('Skip the request when q is blank.')) {
    throw new Error(`commit snippet lost the message body: ${commit.snippet}`);
  }
  equal(commit.publishedAt, '2026-11-30T10:00:00Z', 'commit publishedAt is commit.author.date');

  const users = await search('type:users torvalds');
  equal(new URL(users.call.url).pathname, '/search/users', 'type:users endpoint');
  equal(new URL(users.call.url).searchParams.get('q'), 'torvalds', 'type:users stripped from q');
  equal('authorization' in users.call.headers, false, 'a token rode on /search/users');
  equal(users.result.sources[0].title, 'octocat', 'user title is login');
  equal(users.result.sources[0].snippet, '类型 User', 'user snippet names the account type');

  const topics = await search('type:topics rust');
  equal(new URL(topics.call.url).pathname, '/search/topics', 'type:topics endpoint');
  equal(new URL(topics.call.url).searchParams.get('q'), 'rust', 'type:topics stripped from q');
  equal(topics.result.sources[0].url, 'https://github.com/topics/rust', 'topic url is built from its name');
  equal(topics.result.sources[0].title, 'rust', 'topic title is the name');
  equal(topics.result.sources[0].snippet, '精选 · Rust is a systems programming language.', 'topic snippet is the description');

  const unknown = await search('fix type:unknown');
  equal(new URL(unknown.call.url).pathname, '/search/repositories', 'an unknown type: value keeps repository search');
  equal(new URL(unknown.call.url).searchParams.get('q'), 'fix type:unknown', 'an unknown type: value stays a query word');

  const mixed = await search('is:pr type:commits fix');
  equal(new URL(mixed.call.url).pathname, '/search/commits', 'the explicit type: operator wins over is:pr');
  equal(new URL(mixed.call.url).searchParams.get('q'), 'is:pr fix', 'the native is:pr qualifier stays in q');

  const releases = await fetch('https://github.com/acme/widget/releases');
  const releasesUrl = new URL(releases.call.url);
  equal(releasesUrl.pathname, '/repos/acme/widget/releases', 'release list endpoint');
  equal(releasesUrl.searchParams.get('per_page'), '10', 'release list asks for the first ten');
  const listContent = releases.result.body.content;
  for (const fragment of ['v1.2.0', '2026-11-01T08:00:00Z', 'Second release body', 'v1.1.0', 'First release body']) {
    if (!listContent.includes(fragment)) throw new Error(`release list content lost ${fragment}`);
  }
  if (listContent.includes('Latest release body')) throw new Error('release list content leaked the single-release fixture');

  const latest = await fetch('https://github.com/acme/widget/releases/latest');
  equal(new URL(latest.call.url).pathname, '/repos/acme/widget/releases/latest', 'latest release endpoint');
  if (!latest.result.body.content.includes('v1.3.0')) throw new Error('latest release content lost its tag');
  if (!latest.result.body.content.includes('Latest release body')) throw new Error('latest release content lost its body');

  const tagged = await fetch('https://github.com/acme/widget/releases/tag/v1.0.0');
  equal(new URL(tagged.call.url).pathname, '/repos/acme/widget/releases/tags/v1.0.0', 'tagged release endpoint');
  if (!tagged.result.body.content.includes('v1.0.0')) throw new Error('tagged release content lost its tag');
  if (!tagged.result.body.content.includes('Tagged release body')) throw new Error('tagged release content lost its body');

  const asset = await rejected(() => fetch('https://github.com/acme/widget/releases/download/v1.0.0/x.zip'));
  equal(asset?.code, 'WEB_INVALID_URL', 'a release asset URL stays off the releases API');

  const translated = await search('deepseek lang:zh site:github.com/acme/widget');
  equal(new URL(translated.call.url).pathname, '/search/repositories', 'the site: repository path did not stay on repository search');
  const translatedQuery = new URL(translated.call.url).searchParams.get('q');
  if (!translatedQuery.includes('repo:acme/widget'))
    throw new Error(`site:github.com/<owner>/<repo> did not become repo:: ${translatedQuery}`);
  if (translatedQuery.includes('lang:')) throw new Error(`lang: leaked into the GitHub query: ${translatedQuery}`);

  const empty = await rejected(() => search('lang:zh'));
  equal(empty?.code, 'WEB_PROVIDER_ERROR', 'an operator-only query did not fail instead of searching a literal');

  equal(
    new GithubProvider({ settings: () => resolveSettings(), resolveKey: noKeyResolver }).probeUrl,
    'https://github.com/octocat/Hello-World',
    'the fetch probe no longer hits a fetcheable GitHub page',
  );
  return '3 search operators, 1 unknown value, 1 mixed query, 3 release shapes, 1 asset URL';
}

async function e1WbiVectorsPinnedBeforeLive() {
  const { mixinKey, encWbi } = await import('../src/tools/bili/wbi.ts');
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

async function e2DmImgFixedVector() {
  const { dmImgParams } = await import('../src/tools/bili/sign.ts');
  const { mixinKey, encWbi } = await import('../src/tools/bili/wbi.ts');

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

async function e4CatbusXhsSignedSearchShape() {
  const a1 = ['gate', 'fake', 'a'.repeat(42)].join('-');
  const calls = [];
  const restore = setXhsSender(async (prepared) => {
    calls.push(prepared);
    return new Response(JSON.stringify({ success: true, code: 0, data: { items: [] } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  try {
    const state = new XhsState({ a1, web_session: 'gate-session-fake', gid: 'gate-gid', loadts: '1700000000000' });
    await searchNotes(createHttp(XHS_BROWSER, 10_000), state, '露营');
  } finally {
    restore();
  }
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

async function e3BiliSearchParameterTable() {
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

async function e5BiliSubtitleClock() {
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
    const tracks = await readSubtitleTracks([{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: 'https://i0.hdslb.com/bfs/subtitle/zh.json' }]);
    const rows = renderSubtitles(tracks).split('\n');
    const nan = rows.filter((row) => /NaN/u.test(row));
    if (nan.length > 0) throw new Error(`a subtitle line without from rendered as ${JSON.stringify(nan[0])}`);
    if (!rows.includes('[01:05] 正常行')) throw new Error(`the valid subtitle line rendered as ${JSON.stringify(rows.slice(1))}`);
    if (rows.length !== 2) throw new Error(`one invalid line produced ${rows.length - 1} subtitle rows instead of 1`);
    return 'missing from skipped, 01:05 kept';
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function c134BingSerpQuirks() {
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

async function c93KeenableSearchQuirks() {
  const { calls, result } = await runCase('keenable', 'search');
  if (JSON.parse(String(calls[0].body)).disable_cards !== true)
    throw new Error('Keenable search must disable_cards: a Keenable card URL lives one day, so citing it breaks the next morning');
  assertSearchShape(result, 'keenable');
  const keyless = await runCase('keenable', 'search', { resolveKey: noKeyResolver });
  if (!keyless.calls[0].url.endsWith('/v1/search/public'))
    throw new Error(`without an API key Keenable must use the /public endpoint variant, saw ${keyless.calls[0].url}`);
  return 'disable_cards, /public fallback';
}

async function f1TavilyDateBoundsAndZhihuSort() {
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

const CHECKS = [
  ['A1', a1ClassSectionOrder],
  ['A2', a2IdentityTriplet],
  ['A3', a3AvailabilitySendsNoRequest],
  ['A4', a4ReturnShapes],
  ['A5', a5SettingsReadLive],
  ['A6', a6ExtraEntryPoints],
  ['B8', b8ToolRegistryAndCredentialLogs],
  ['B9', b9ProviderBoundaries],
  ['C1', c1KeylessHeaderTable],
  ['C2', c2KeenableFetchEnvelope],
  ['C4', c4ExaFetchContentType],
  ['C5', c5ExaSearchHighlightsOnly],
  ['C29', c29AbortedSignalStaysOffTheWire],
  ['C38', c38NoToolRegistration],
  ['C39', c39NoXSearchTool],
  ['C40', c40NoProviderToolNames],
  ['D22', d22UserAgentSingleSource],
  ['D30', d30ObserveBeforeMap],
  ['D32', d32GithubTypeOperatorsAndReleases],
  ['E1', e1WbiVectorsPinnedBeforeLive],
  ['E2', e2DmImgFixedVector],
  ['E3', e3BiliSearchParameterTable],
  ['E4', e4CatbusXhsSignedSearchShape],
  ['E5', e5BiliSubtitleClock],
  ['C134', c134BingSerpQuirks],
  ['C93', c93KeenableSearchQuirks],
  ['F1', f1TavilyDateBoundsAndZhihuSort],
];

function oneLine(message) {
  return String(message).split('\n')[0];
}

let passed = 0;
let failed = 0;
const skipped = 0;
for (const [id, check] of CHECKS) {
  try {
    const note = await check();
    passed += 1;
    console.log(`${id} ok${note === undefined ? '' : ` (${note})`}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${oneLine(error?.message ?? error)}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
