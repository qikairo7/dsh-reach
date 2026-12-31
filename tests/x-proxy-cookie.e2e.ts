import assert from 'node:assert/strict';

import { test } from 'e2e';

import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const postUrl = 'https://x.com/jack/status/20';

const postBodyResult = {
  __typename: 'Tweet',
  rest_id: '20',
  core: { user_results: { result: { __typename: 'User', core: { name: 'jack', screen_name: 'jack' } } } },
  details: { created_at_ms: 1192988529000 },
  legacy: { full_text: 'just setting up my twttr from multi-packet stream' },
};

const multiPacketHtml =
  '<html><body><script type="application/json" data-graphql-request-stream>' +
  JSON.stringify([
    { kind: 0, requestId: 1, key: 'meta', result: { kind: 0, value: { data: { viewer: {} } } } },
    {
      kind: 0,
      requestId: 2,
      key: 'tweet',
      result: { kind: 0, value: { data: { tweet_result_by_rest_id: { rest_id: '20', result: postBodyResult } } } },
    },
  ]) +
  '</script></body></html>';

const streamedSearchHtml =
  '<html><body><script data-graphql-request-stream>' +
  JSON.stringify([
    {
      kind: 0,
      requestId: 3,
      result: {
        kind: 0,
        value: {
          data: {
            search_by_raw_query: {
              search_timeline: {
                timeline: {
                  instructions: [
                    {
                      type: 'TimelineAddEntries',
                      entries: [
                        {
                          content: {
                            __typename: 'TimelineTimelineItem',
                            itemContent: {
                              __typename: 'TimelineTweet',
                              tweet_results: {
                                rest_id: '2138651463387959776',
                                result: {
                                  __typename: 'Tweet',
                                  rest_id: '2138651463387959776',
                                  core: { user_results: { result: { core: { screen_name: 'nodejs' } } } },
                                  details: { created_at_ms: 1798730000000 },
                                  legacy: { full_text: 'Real streamed nodejs release body from X' },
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
        },
      },
    },
  ]) +
  '</script></body></html>';

test.describe('X Cookie 回退与代理隧道边界', { platforms: ['node'], tags: ['smoke', 'x-site'] }, () => {
  test('未设 DSH_REACH_X_COOKIE 时回退读取 X_COOKIE，并解析多 packet 流数据与无引号 stream 搜索数据', async () => {
    process.env.X_COOKIE = 'auth_token=fallback-auth; ct0=fallback-csrf';
    delete process.env.DSH_REACH_X_COOKIE;
    try {
      await withPublicToolRuntime(
        {
          pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: false, httpEnabled: false },
          fixtures: [
            { url: postUrl, body: multiPacketHtml },
            { urlPrefix: 'https://x.com/search?', body: streamedSearchHtml },
          ],
        },
        async ({ execute }) => {
          const post = await execute('web_fetch', { url: postUrl });
          assert.match(post, /just setting up my twttr from multi-packet stream/u, post);
          assert.doesNotMatch(post, /fallback-auth/u);

          const search = await execute('web_search', { queries: ['site:x.com nodejs release'] });
          assert.match(search, /Real streamed nodejs release body from X|x\.com\/nodejs\/status\/2138651463387959776/u, search);
        },
      );
    } finally {
      delete process.env.X_COOKIE;
    }
  });
});
