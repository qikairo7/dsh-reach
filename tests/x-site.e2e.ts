import assert from 'node:assert/strict';
import { test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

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
        ],
        entityMap: [{ key: '0', value: { type: 'TWEET', data: { tweetId: '998877' } } }],
      },
    },
  },
};

test.describe('原生工具读取 X', { platforms: ['node'], tags: ['smoke', 'x-site'] }, () => {
  test('公开长文保留原始链接、正文和嵌入引用，获取仅发送帖子 ID', async () => {
    await withPublicToolRuntime(
      { pluginConfig: publicConfig, fixtures: [{ url: endpoint, body: article }] },
      async ({ runtime, execute }) => {
        const text = await execute('web_fetch', { url });
        for (const part of [url, 'A complete article', 'Opening evidence', '998877', 'Closing evidence'])
          assert.ok(text.includes(part), text);
        assert.doesNotMatch(text, /https:\/\/t\.co\/short/u);
        assert.deepEqual(runtime.outbound, [{ target: endpoint, matched: true }]);
      },
    );
  });
  test('普通帖保留媒体与引用，空长文和只有短链的文章地址不能冒充已读正文', async () => {
    const tweet = {
      id: '123456',
      text: 'Post body',
      media: {
        all: [
          { url: 'https://pbs.twimg.com/photo.jpg' },
          { variants: [{ content_type: 'video/mp4', url: 'https://video.twimg.com/movie.mp4' }] },
        ],
      },
      quote: { id: '5566' },
    };
    await withPublicToolRuntime(
      {
        pluginConfig: publicConfig,
        fixtures: [
          { url: endpoint, body: { tweet }, maxUses: 1 },
          { url: endpoint, body: { tweet: { ...tweet, article: { title: 'Only a title' } } }, maxUses: 1 },
          { url: endpoint, body: { tweet: { id: tweet.id, text: 'https://t.co/short' } } },
        ],
      },
      async ({ execute, runtime }) => {
        const post = await execute('web_fetch', { url });
        for (const part of ['Post body', 'photo.jpg', 'movie.mp4', '/status/5566']) assert.ok(post.includes(part), post);
        for (const target of ['https://x.com/example/article/123456', 'https://x.com/i/article/123456']) {
          const failed = await execute('web_fetch', { url: target });
          assert.doesNotMatch(failed, /Post body|Only a title|t\.co\/short|Fetched https/u);
        }
        assert.equal(runtime.outbound.length, 3);
      },
    );
  });
  test('拒绝不匹配的帖子、受限网址和跳转，错误正文不进入回答', async () => {
    await withPublicToolRuntime(
      {
        pluginConfig: publicConfig,
        fixtures: [
          { url: endpoint, body: { code: 200, tweet: { id: '765432', text: 'unrelated post' } }, maxUses: 1 },
          { url: endpoint, status: 302, headers: { location: 'https://example.com/other' }, body: 'sensitive upstream' },
        ],
      },
      async ({ runtime, execute }) => {
        for (const link of [url + '?token=secret', url + '#private', url, url]) {
          const text = await execute('web_fetch', { url: link });
          assert.doesNotMatch(text, /unrelated post|sensitive upstream|Fetched https/iu);
        }
        assert.deepEqual(
          runtime.outbound.map((row) => row.target),
          [endpoint, endpoint],
        );
      },
    );
  });
  test('未启用专用来源时仍走本机直连，仿冒域名不触发 FxEmbed', async () => {
    for (const [link, enabled] of [
      [url, false],
      ['https://x.com.example.org/test/status/123456', true],
    ] as const) {
      await withPublicToolRuntime(
        {
          pluginConfig: { fxEmbedEnabled: enabled, fetchViaHostProxy: true },
          fixtures: [{ url: link, headers: { 'content-type': 'text/plain' }, body: 'ordinary text from the requested host' }],
        },
        async ({ runtime, execute }) => {
          assert.match(await execute('web_fetch', { url: link }), /ordinary text/u);
          assert.deepEqual(
            runtime.outbound.map((row) => row.target),
            [link],
          );
        },
      );
    }
  });
  test('无有效登录态时不向其他来源发送搜索词或链接', async () => {
    process.env.DSH_REACH_X_COOKIE = 'ct0=invalid';
    try {
      await withPublicToolRuntime(
        { pluginConfig: { fxEmbedEnabled: true, xSessionEnabled: true, anysearchEnabled: true } },
        async ({ runtime, execute }) => {
          const search = await execute('web_search', { queries: ['site:x.com from:example topic'] });
          const fetch = await execute('web_fetch', { url });
          assert.match(search, /DSH_REACH_X_COOKIE/u);
          assert.match(fetch, /DSH_REACH_X_COOKIE/u);
          assert.doesNotMatch(search + fetch, /ct0=invalid/u);
          for (const query of [
            'site:example.org topic site:x.com',
            'site:x.com/example sensitive',
            'site:twitter.com site:github.com topic',
          ]) {
            const blocked = await execute('web_search', { queries: [query] });
            assert.match(blocked, /one public site query/u);
          }
          assert.deepEqual(runtime.outbound, []);
        },
      );
    } finally {
      delete process.env.DSH_REACH_X_COOKIE;
    }
  });
});
