import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANYSEARCH_DSH_CLIENT_ID } from '../../src/providers/anysearchClient.ts';
import { json, html } from './respond.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const SEARCH_QUERY = 'deepseek harness';

export const FETCH_URL = 'https://example.com/';

export const GITHUB_ISSUE_URL = 'https://github.com/acme/widget/issues/12';

export const FAKE_API_KEY = 'fake-test-credential';

export const FAKE_COOKIE = 'auth_token=fake-test-token; ct0=fake-test-csrf';

export const FAKE_BILI_COOKIE = 'SESSDATA=gate-bili-session; bili_jct=gate-bili-csrf';

const FAKE_XHS_A1 = ['gate', 'fake', 'a'.repeat(42)].join('-');

export const FAKE_XHS_COOKIE = `${'a1'}=${FAKE_XHS_A1}; ${'web_session'}=${'gate-session'}-fake`;

export const ANYSEARCH_CLIENT_ID = ANYSEARCH_DSH_CLIENT_ID;

export const EXTRA_ENTRY_POINTS = ['searchAdvanced', 'extractMany', 'searchWithDomains'];

const ANYSEARCH_SEARCH = {
  code: 0,
  data: { results: [{ url: 'https://a.example/one', title: 'A', snippet: 'alpha snippet', content: 'alpha content' }] },
};

const ANYSEARCH_FETCH = { code: 0, data: { url: FETCH_URL, title: 'Example', content: '# Example\n\nbody text' } };

const KEENABLE_SEARCH = { results: [{ url: 'https://k.example/one', title: 'K', snippet: 'k snippet' }] };

const KEENABLE_FETCH = { results: [{ url: FETCH_URL, title: 'Example', content: 'body text' }] };

export const TAVILY_SEARCH = { results: [{ url: 'https://t.example/one', title: 'T', content: 't content' }] };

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

export const BILIBILI_VIDEO_URL = 'https://www.bilibili.com/video/BV1xx411c7mD';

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

export const CASES = {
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
