import assert from 'node:assert/strict';
import { test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

function page(...data: unknown[]) {
  const packets = data.map((item) => ({ result: { value: { data: item } } }));
  return (
    '<script type="application/json" data-graphql-request-stream>' +
    JSON.stringify(packets) +
    '</script><script src="https://untrusted.example.org/track.js"></script>'
  );
}

test('X 页面只读取目标正文，拒绝错误身份和未加载的长文', { platforms: ['web'], tags: ['smoke'] }, async () => {
  const url = 'https://x.com/sample/status/426';
  const direct = 'https://x.com/sample/article/426';
  const post = {
    rest_id: '426',
    core: { user_results: { result: { core: { screen_name: 'sample' } } } },
    details: { created_at_ms: 1777896900000, full_text: 'Post preview' },
  };
  const entry = { content: { itemContent: { tweet_results: { result: post } } } };
  const timeline = { search_by_raw_query: { search_timeline: { timeline: { instructions: [{ entries: [entry, entry] }] } } } };
  const article = (identity: unknown, body: string) => ({
    tweet_result_by_rest_id: {
      result: {
        ...post,
        rest_id: identity,
        id: Buffer.from('Tweet:426').toString('base64'),
        article: { article_results: { result: { title: 'Long form', plain_text: body } } },
      },
    },
  });
  const wrong = article('998', 'Other content');
  const preview = article('426', '');
  const full = article(undefined, 'Verified article body');
  process.env.DSH_REACH_X_COOKIE = 'auth_token=fixture';
  try {
    await withPublicToolRuntime(
      {
        pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: true, requestTimeoutMs: 20000 },
        fixtures: [
          { urlPrefix: 'https://x.com/search?', body: page(timeline) },
          { url, body: page(wrong, preview, full) },
          { url: direct, body: page(wrong, preview), maxUses: 1 },
          { url: direct, body: page(wrong, full) },
        ],
      },
      async ({ execute, runtime }) => {
        const search = await execute('web_search', { queries: ['site:x.com from:sample'] });
        assert.deepEqual(runtime.calls.at(-1)?.sourceUrls, [url], search);
        assert.match(search, /Post preview/u);
        const text = await execute('web_fetch', { url });
        assert.match(text, /Verified article body/u);
        assert.doesNotMatch(text, /Other content|Post preview/u);
        const mismatch = await execute('web_fetch', { url: direct });
        assert.match(mismatch, /No matching X article/u);
        assert.doesNotMatch(mismatch, /Other content|Post preview/u);
        assert.match(await execute('web_fetch', { url: direct }), /Verified article body/u);
        assert.deepEqual(
          runtime.outbound.map((r) => new URL(r.target).hostname),
          ['x.com', 'x.com', 'x.com', 'x.com'],
        );
      },
    );
  } finally {
    delete process.env.DSH_REACH_X_COOKIE;
  }
});
const url = 'https://x.com/example/status/123456';
const endpoint = 'https://api.fxtwitter.com/status/123456';
const publicConfig = { fxEmbedEnabled: true, httpEnabled: false };
const article = {
  code: 200,
  tweet: {
    id: '123456',
    text: 'https://t.co/short',
    author: { screen_name: 'example' },
    article: {
      title: 'A complete article',
      content: {
        blocks: [
          { type: 'unstyled', text: 'Opening evidence', entityRanges: [] },
          { type: 'atomic', text: ' ', entityRanges: [{ key: 0, offset: 0, length: 1 }] },
          { type: 'unstyled', text: 'Closing evidence', entityRanges: [] },
          { type: 'atomic', text: ' ', entityRanges: [{ key: 0, offset: 0, length: 1 }] },
        ],
        entityMap: [{ key: '0', value: { type: 'TWEET', data: { tweetId: '998877' } } }],
      },
    },
  },
};

test.describe('X 文章引用与搜索时间边界', { platforms: ['node'], tags: ['smoke', 'x-site'] }, () => {
  test('不同段落对同一条帖子的引用分别保留', async () => {
    await withPublicToolRuntime(
      { pluginConfig: publicConfig, fixtures: [{ url: endpoint, body: article }] },
      async ({ runtime, execute }) => {
        const text = await execute('web_fetch', { url });
        for (const part of [url, 'A complete article', 'Opening evidence', '998877', 'Closing evidence'])
          assert.ok(text.includes(part), text);
        assert.equal(text.match(/https:\/\/x\.com\/i\/status\/998877/gu)?.length, 2);
        assert.doesNotMatch(text, /https:\/\/t\.co\/short/u);
        assert.deepEqual(runtime.outbound, [{ target: endpoint, matched: true }]);
      },
    );
  });
  test('拒绝超出支持范围的 X 搜索日期上界且不外发请求', async () => {
    await withPublicToolRuntime(
      { pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: false, httpEnabled: false } },
      async ({ runtime, execute }) => {
        for (const query of ['site:x.com topic before:9999', 'site:x.com topic before:9999-12-31']) {
          const result = await execute('web_search', { queries: [query] });
          assert.match(result, /X search before date exceeds the supported range/u);
        }
        assert.deepEqual(runtime.outbound, []);
      },
    );
  });
});
