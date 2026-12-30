import assert from 'node:assert/strict';
import { test } from 'e2e';
import type { FixtureRule } from './agent-eval/types.ts';
import { withPublicToolRuntime, type CapturedFetchRequest, type PublicToolRuntime } from './support/plugin-tool-runtime.ts';
import { disabledProviders, withKey } from './support/providers-e2e.ts';

const keyEnv = 'DSH_E2E_ZHIHU_BEHAVIOR_KEY';
const secret = 'zhihu-behavior-fixture-key';
const globalEndpoint = 'https://developer.zhihu.com/api/v1/content/global_search';
const siteEndpoint = 'https://developer.zhihu.com/api/v1/content/zhihu_search';
const baseConfig = {
  ...disabledProviders,
  zhihuEnabled: true,
  zhihuApiKeyEnv: keyEnv,
  zhihuBaseURL: 'https://developer.zhihu.com',
  zhihuNetworkMode: 'host',
};

function searchResponse(items: unknown[]) {
  return { Code: 0, Data: { Items: items } };
}

function makeItems(count: number, prefix: string, baseUrl = 'https://example.com') {
  return Array.from({ length: count }, (_, index) => ({
    Url: `${baseUrl}/item/${index + 1}`,
    Title: `${prefix} ${index + 1}`,
    ContentText: `${prefix} summary ${index + 1}`,
  }));
}

function assertRequest(request: CapturedFetchRequest, endpoint: string) {
  const url = new URL(request.url);
  assert.equal(url.origin + url.pathname, endpoint);
  assert.equal(request.method, 'GET');
  assert.equal(request.headers.get('authorization'), `Bearer ${secret}`);
  assert.match(request.headers.get('x-request-timestamp') ?? '', /^\d{10}$/u);
  assert.equal(request.url.includes(secret), false);
  assert.equal(request.body.includes(secret), false);
  return url;
}

async function withZhihu(
  options: {
    readonly fixtures: readonly FixtureRule[];
    readonly config?: Record<string, unknown>;
    readonly key?: string | undefined;
    readonly direct?: boolean;
  },
  run: (runtime: PublicToolRuntime) => Promise<void>,
) {
  await withKey(keyEnv, 'key' in options ? options.key : secret, () =>
    withPublicToolRuntime(
      {
        pluginConfig: { ...baseConfig, ...(options.config ?? {}) },
        fixtures: options.fixtures,
        ...(options.direct ? { dshWebConfig: { searchProvider: 'zhihu' } } : {}),
      },
      run,
    ),
  );
}

test.describe('知乎搜索公开行为', { platforms: ['node'], tags: ['providers'] }, () => {
  test('全网检索清洗正文并映射作者、互动、时间和摘要', async () => {
    const body = searchResponse([
      {
        Url: '  https://www.zhihu.com/question/101/answer/201  ',
        Title: ' <b>TypeScript</b> &amp; 泛型  入门 ',
        ContentText: '<p>第一段 &lt;script&gt; 内容</p><div>第二层</div>',
        AuthorName: ' 张三 ',
        VoteUpCount: 42,
        CommentCount: 7,
        EditTime: 1735689600,
        CreateTime: 1704067200,
      },
      {
        Url: 'https://www.zhihu.com/question/102',
        Title: '',
        ContentText: '   <i></i> ',
        AuthorName: '知乎用户',
        CommentCount: 0,
        CreateTime: 1704067200,
      },
      {
        Url: 'https://zhuanlan.zhihu.com/p/103',
        Title: '<b><i>Nested</i></b>',
        ContentText: '  clean   text  ',
        AuthorName: '李四',
        VoteUpCount: 0,
      },
      null,
      { Url: 'javascript:alert(1)', Title: 'Invalid' },
    ]);
    await withZhihu(
      { fixtures: [{ urlPrefix: globalEndpoint, method: 'GET', body }] },
      async ({ execute, requests, runtime: { outbound } }) => {
        const result = await execute('web_search', { queries: ['typescript generics'] });
        assert.ok(
          result.includes(
            '- [TypeScript & 泛型 入门](https://www.zhihu.com/question/101/answer/201) — [作者：张三；赞同 42；评论 7] 第一段 <script> 内容第二层 (2025-01-01T00:00:00.000Z)',
          ),
        );
        assert.ok(result.includes('- [www.zhihu.com](https://www.zhihu.com/question/102) — [评论 0] (2024-01-01T00:00:00.000Z)'));
        assert.ok(result.includes('- [Nested](https://zhuanlan.zhihu.com/p/103) — [作者：李四；赞同 0] clean text'));
        assert.equal(result.includes('Invalid'), false);
        assert.equal(result.includes('javascript:'), false);
        assert.equal(result.includes('&amp;'), false);
        assert.equal(result.includes('<b>'), false);
        assert.equal(result.includes('知乎用户'), false);
        assert.equal(requests.length, 1);
        const url = assertRequest(requests[0], globalEndpoint);
        assert.match(requests[0].headers.get('user-agent') ?? '', /^dsh-reach\//u);
        assert.equal(url.searchParams.get('Query'), 'typescript generics');
        assert.equal(url.searchParams.get('Count'), '10');
        assert.equal(url.searchParams.get('SearchDB'), 'all');
        assert.equal(url.searchParams.has('Filter'), false);
        assert.equal(url.searchParams.has('SortBy'), false);
        assert.equal(outbound.length, 1);
        assert.equal(outbound[0]?.matched, true);
      },
    );
  });

  test('关闭元数据并按配置截断摘要', async () => {
    const body = searchResponse([
      {
        Url: 'https://www.zhihu.com/question/300',
        Title: 'Metadata',
        ContentText: 'abcdefghijklmnopqrstuvwxyz',
        AuthorName: '王五',
        VoteUpCount: 5,
        CommentCount: 2,
      },
    ]);
    await withZhihu(
      {
        config: { zhihuIncludeMetadata: false, maxSnippetChars: 12 },
        fixtures: [{ urlPrefix: globalEndpoint, method: 'GET', body }],
      },
      async ({ execute, requests, runtime: { outbound } }) => {
        const result = await execute('web_search', { queries: ['metadata disabled'] });
        assert.ok(result.includes('- [Metadata](https://www.zhihu.com/question/300) — abcdefghijkl'));
        assert.equal(result.includes('mnopqrstuvwxyz'), false);
        assert.equal(result.includes('王五'), false);
        assert.equal(result.includes('赞同'), false);
        assert.equal(result.includes('评论'), false);
        assert.equal(requests.length, 1);
        assertRequest(requests[0], globalEndpoint);
        assert.equal(outbound.length, 1);
        assert.equal(outbound[0]?.matched, true);
      },
    );
  });

  test('全网查询转换站点日期过滤并区分实时与全量检索', async () => {
    const body = searchResponse(makeItems(10, '主结果').map((item) => ({ ...item, EditTime: 1720000000 })));
    const lower = Math.floor(Date.UTC(2024, 0, 1) / 1000);
    const upper = Math.floor(Date.UTC(2024, 11, 31, 23, 59, 59) / 1000);
    await withZhihu(
      { fixtures: [{ urlPrefix: globalEndpoint, method: 'GET', body }] },
      async ({ execute, requests, runtime: { outbound } }) => {
        const filtered = await execute('web_search', {
          queries: ['泛型 教程 site:example.com after:2024 before:2024-12-31 lang:en alpha'],
        });
        assert.ok(filtered.includes('Note: Zhihu search takes no lang: filter, so lang: was not applied to this request.'));
        assert.equal(filtered.match(/^- \[主结果 1\]\(([^)]+)\)/mu)?.[1], 'https://example.com/item/1');
        assert.equal(filtered.includes('site:example.com'), false);
        const news = await execute('web_search', { queries: ['知乎 最新 泛型 beta'] });
        assert.equal(news.match(/^- \[主结果 10\]\(([^)]+)\)/mu)?.[1], 'https://example.com/item/10');
        assert.equal(requests.length, 2);
        const first = assertRequest(requests[0], globalEndpoint);
        assert.equal(first.searchParams.get('Query'), '泛型 教程 alpha');
        assert.equal(first.searchParams.get('Count'), '10');
        assert.equal(first.searchParams.get('SearchDB'), 'all');
        assert.equal(first.searchParams.get('Filter'), `host=="example.com" AND publish_time>=${lower} AND publish_time<=${upper}`);
        assert.equal(first.searchParams.has('SortBy'), false);
        const second = assertRequest(requests[1], globalEndpoint);
        assert.equal(second.searchParams.get('Query'), '知乎 最新 泛型 beta');
        assert.equal(second.searchParams.get('Count'), '10');
        assert.equal(second.searchParams.get('SearchDB'), 'realtime');
        assert.equal(second.searchParams.has('Filter'), false);
        assert.equal(second.searchParams.has('SortBy'), false);
        assert.equal(outbound.length, 2);
        assert.ok(outbound.every((record) => record.matched));
      },
    );
  });

  test('中文全网结果不足时补搜站内、去重并保留首轮说明', async () => {
    const primary = makeItems(8, '主结果', 'https://example.com/primary');
    const supplement = [
      { Url: 'https://example.com/primary/item/1', Title: '重复结果', ContentText: 'duplicate' },
      { Url: 'https://www.zhihu.com/question/901', Title: '站内补充 1', ContentText: 'supplement one' },
      { Url: 'https://www.zhihu.com/question/902', Title: '站内补充 2', ContentText: 'supplement two' },
      { Url: 'https://www.zhihu.com/question/903', Title: '站内补充 3', ContentText: 'supplement three' },
    ];
    await withZhihu(
      {
        fixtures: [
          { urlPrefix: globalEndpoint, method: 'GET', body: searchResponse(primary) },
          { urlPrefix: siteEndpoint, method: 'GET', body: searchResponse(supplement) },
        ],
      },
      async ({ execute, requests, runtime: { outbound } }) => {
        const result = await execute('web_search', { queries: ['泛型 教程 lang:fr'] });
        assert.ok(result.includes('Note: Zhihu search takes no lang: filter, so lang: was not applied to this request.'));
        assert.equal(result.includes('Zhihu site search takes no'), false);
        const urls = [...result.matchAll(/\]\((https:\/\/[^)]+)\)/gu)].map((match) => match[1]);
        assert.deepEqual(urls, [
          ...Array.from({ length: 8 }, (_, index) => `https://example.com/primary/item/${index + 1}`),
          'https://www.zhihu.com/question/901',
          'https://www.zhihu.com/question/902',
        ]);
        assert.equal(requests.length, 2);
        const first = assertRequest(requests[0], globalEndpoint);
        assert.equal(first.searchParams.get('Query'), '泛型 教程');
        assert.equal(first.searchParams.get('Count'), '10');
        assert.equal(first.searchParams.get('SearchDB'), 'all');
        const second = assertRequest(requests[1], siteEndpoint);
        assert.equal(second.searchParams.get('Query'), '泛型 教程');
        assert.equal(second.searchParams.get('Count'), '2');
        assert.equal(second.searchParams.has('SearchDB'), false);
        assert.equal(second.searchParams.has('SortBy'), false);
        assert.equal(outbound.length, 2);
        assert.ok(outbound.every((record) => record.matched));
      },
    );
  });

  test('中文补搜失败时保留首轮可用结果', async () => {
    const primary = [{ Url: 'https://example.com/primary/only', Title: '主结果保留', ContentText: '仍可用' }];
    await withZhihu(
      {
        fixtures: [
          { urlPrefix: globalEndpoint, method: 'GET', body: searchResponse(primary) },
          { urlPrefix: siteEndpoint, method: 'GET', status: 500, body: { error: 'site failure' } },
        ],
      },
      async ({ execute, requests, runtime: { outbound } }) => {
        const result = await execute('web_search', { queries: ['泛型 教程'] });
        assert.equal(result.startsWith('Error:'), false);
        assert.ok(result.includes('主结果保留'));
        assert.equal(result.match(/^- \[主结果保留\]\(([^)]+)\)/mu)?.[1], 'https://example.com/primary/only');
        assert.equal(requests.length, 2);
        assertRequest(requests[0], globalEndpoint);
        const second = assertRequest(requests[1], siteEndpoint);
        assert.equal(second.searchParams.get('Count'), '9');
        assert.equal(outbound.length, 2);
        assert.ok(outbound.every((record) => record.matched));
      },
    );
  });

  test('站内查询与站内模式按新闻或日期请求排序', async () => {
    const siteBody = searchResponse([
      {
        Url: 'https://www.zhihu.com/question/777',
        Title: '站内结果',
        ContentText: '站内摘要',
        EditTime: 1735689600,
      },
    ]);
    await withZhihu(
      { fixtures: [{ urlPrefix: siteEndpoint, method: 'GET', body: siteBody }] },
      async ({ execute, requests, runtime: { outbound } }) => {
        const result = await execute('web_search', { queries: ['site:zhihu.com 泛型 最新'] });
        assert.ok(result.includes('站内结果'));
        assert.equal(requests.length, 1);
        const url = assertRequest(requests[0], siteEndpoint);
        assert.equal(url.searchParams.get('Query'), '泛型 最新');
        assert.equal(url.searchParams.get('Count'), '10');
        assert.equal(url.searchParams.get('SortBy'), 'EditTime:desc');
        assert.equal(url.searchParams.has('SearchDB'), false);
        assert.equal(outbound.length, 1);
        assert.equal(outbound[0]?.matched, true);
      },
    );
    await withZhihu(
      {
        config: { zhihuSearchMode: 'site' },
        fixtures: [{ urlPrefix: siteEndpoint, method: 'GET', body: siteBody }],
      },
      async ({ execute, requests, runtime: { outbound } }) => {
        const result = await execute('web_search', { queries: ['泛型 教程 after:2024-02-01 lang:en'] });
        assert.ok(result.includes('站内结果'));
        assert.ok(result.includes('Note: Zhihu site search takes no lang: and after: filter'));
        assert.equal(requests.length, 1);
        const url = assertRequest(requests[0], siteEndpoint);
        assert.equal(url.searchParams.get('Query'), '泛型 教程');
        assert.equal(url.searchParams.get('Count'), '10');
        assert.equal(url.searchParams.get('SortBy'), 'EditTime:desc');
        assert.equal(url.searchParams.has('SearchDB'), false);
        assert.equal(outbound.length, 1);
        assert.equal(outbound[0]?.matched, true);
      },
    );
  });

  test('业务码、无效响应与空结果映射为用户可见结果', async () => {
    const cases = [
      {
        body: { Code: 30001, Data: {} },
        expected: 'Zhihu search rate limit reached (business code 30001). Try again later.',
        error: true,
        excluded: '',
      },
      {
        body: { Code: ' 30002 ', Data: {} },
        expected: 'Zhihu search failed (business code 30002)',
        error: true,
        excluded: '',
      },
      {
        body: { Code: 'invalid-code', Data: {} },
        expected: 'Zhihu search failed',
        error: true,
        excluded: 'business code',
      },
      {
        body: 'null',
        expected: 'response is not an object',
        error: true,
        excluded: '',
      },
      {
        body: { Code: 0, Data: { Items: 'invalid' } },
        expected: 'No results found.',
        error: false,
        excluded: '',
      },
    ] as const;
    for (const entry of cases) {
      await withZhihu(
        {
          fixtures: [
            {
              urlPrefix: globalEndpoint,
              method: 'GET',
              headers: { 'content-type': 'application/json' },
              body: entry.body,
            },
          ],
        },
        async ({ execute, requests, runtime: { outbound } }) => {
          const result = await execute('web_search', { queries: ['business case'] });
          assert.equal(result.startsWith('Error:'), entry.error);
          assert.ok(result.includes(entry.expected));
          if (entry.excluded.length > 0) assert.equal(result.includes(entry.excluded), false);
          assert.equal(result.includes(secret), false);
          assert.equal(requests.length, 1);
          assertRequest(requests[0], globalEndpoint);
          assert.equal(outbound.length, 1);
          assert.equal(outbound[0]?.matched, true);
        },
      );
    }
  });

  test('HTTP、网络与超时异常返回脱敏后的可见错误', async () => {
    const cases = [
      [401, 'Zhihu search failed (HTTP 401). Check the API key and permissions.'],
      [403, 'Zhihu search failed (HTTP 403). Check the API key and permissions.'],
      [429, 'Zhihu search rate limited (HTTP 429). Try again later.'],
      [500, 'Zhihu search failed (HTTP 500). Provider temporarily unavailable. Try again later.'],
      [400, 'Zhihu search failed (HTTP 400)'],
    ] as const;
    for (const [status, expected] of cases) {
      await withZhihu(
        {
          fixtures: [
            {
              urlPrefix: globalEndpoint,
              method: 'GET',
              status,
              headers: status === 429 ? { 'retry-after': '2' } : {},
              body: { error: `private ${secret}` },
            },
          ],
        },
        async ({ execute, requests, runtime: { outbound } }) => {
          const result = await execute('web_search', { queries: ['http error'] });
          assert.equal(result.startsWith('Error:'), true);
          assert.ok(result.includes(expected));
          assert.equal(result.includes(secret), false);
          assert.equal(result.includes('private'), false);
          assert.equal(requests.length, 1);
          assertRequest(requests[0], globalEndpoint);
          assert.equal(outbound.length, 1);
          assert.equal(outbound[0]?.matched, true);
        },
      );
    }
    await withZhihu(
      { fixtures: [{ urlPrefix: globalEndpoint, method: 'GET', failWith: 'socket hang up' }] },
      async ({ execute, requests, runtime: { outbound } }) => {
        const result = await execute('web_search', { queries: ['network error'] });
        assert.ok(result.includes('Zhihu search failed. Check the network and try again.'));
        assert.equal(result.includes(secret), false);
        assert.equal(requests.length, 1);
        assertRequest(requests[0], globalEndpoint);
        assert.equal(outbound.length, 1);
        assert.equal(outbound[0]?.matched, true);
      },
    );
    await withZhihu(
      {
        direct: true,
        config: { requestTimeoutMs: 250 },
        fixtures: [
          {
            urlPrefix: globalEndpoint,
            method: 'GET',
            beforeResponse: async (signal) => {
              assert.ok(signal);
              signal.throwIfAborted();
              await new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
            },
            body: searchResponse(makeItems(1, '慢结果')),
          },
        ],
      },
      async ({ execute, requests, runtime: { outbound } }) => {
        const result = await execute('web_search', { queries: ['timeout error'] });
        assert.ok(result.includes('Zhihu search timed out after 250 ms'), result);
        assert.equal(result.includes(secret), false);
        assert.equal(requests.length, 1);
        assertRequest(requests[0], globalEndpoint);
        assert.equal(outbound.length, 1);
        assert.equal(outbound[0]?.matched, true);
      },
    );
  });

  test('缺少凭据或非官方端点时不发出请求和密钥', async () => {
    const body = searchResponse(makeItems(1, '不应出现'));
    await withZhihu(
      {
        key: undefined,
        fixtures: [{ urlPrefix: globalEndpoint, method: 'GET', body }],
      },
      async ({ execute, requests, runtime: { outbound } }) => {
        const result = await execute('web_search', { queries: ['missing credential'] });
        assert.equal(result.startsWith('Error:'), true);
        assert.ok(result.includes('credential missing'));
        assert.equal(requests.length, 0);
        assert.equal(outbound.length, 0);
      },
    );
    const unofficialEndpoint = 'https://developer.zhihu.com.evil.example/api/v1/content/global_search';
    await withZhihu(
      {
        config: { zhihuBaseURL: 'https://developer.zhihu.com.evil.example' },
        fixtures: [{ urlPrefix: unofficialEndpoint, method: 'GET', body }],
      },
      async ({ execute, requests, runtime: { outbound } }) => {
        const result = await execute('web_search', { queries: ['unofficial endpoint'] });
        assert.equal(result.startsWith('Error:'), true);
        assert.ok(result.includes('unavailable'));
        assert.equal(result.includes(secret), false);
        assert.equal(requests.length, 0);
        assert.equal(outbound.length, 0);
      },
    );
  });
});
