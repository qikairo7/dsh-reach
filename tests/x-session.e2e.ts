import assert from 'node:assert/strict';
import { test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const status = 'https://x.com/sample/status/426';
const html = [
  '<article data-testid="tweet"><a href="/other/status/99"><time></time></a><div data-testid="twitterArticleRichTextView">Other post</div></article>',
  '<article data-testid="tweet"><a href="/sample/status/426"><time datetime="2026-05-04T12:15:00Z">May 4</time></a><div data-testid="tweetText">Reliable post body.</div></article>',
  '<script src="https://untrusted.example.org/main.js"></script>',
  '<script>fetch("/i/api/account/settings").catch(()=>{});fetch("/i/api/graphql/123/UpdateProfile",{method:"POST"}).catch(()=>{})</script>',
].join('');

test('静态解析器只查询指定 X 资源并按帖子 ID 取正文', { platforms: ['web'], tags: ['smoke'] }, async () => {
  process.env.DSH_REACH_X_COOKIE = 'auth_token=fixture; ct0=fixture';
  try {
    await withPublicToolRuntime(
      {
        pluginConfig: { xSessionEnabled: true, fxEmbedEnabled: true, requestTimeoutMs: 20000 },
        fixtures: [
          { urlPrefix: 'https://x.com/search?', body: html },
          { url: status, body: html },
        ],
      },
      async ({ execute, runtime }) => {
        const search = await execute('web_search', { queries: ['site:x.com from:sample after:2026-05-01 before:2026-05-10'] });
        assert.deepEqual(runtime.calls.at(-1)?.sourceUrls, [status], search);
        const text = await execute('web_fetch', { url: status });
        assert.match(text, /Reliable post body/u);
        assert.doesNotMatch(text, /Other post|auth_token|ct0=/u);
        const urls = runtime.outbound.map((entry) => new URL(entry.target));
        assert.deepEqual(
          urls.map((url) => url.origin + url.pathname),
          ['https://x.com/search', status],
        );
        assert.equal(urls[0].searchParams.get('q'), 'from:sample since:2026-05-01 until:2026-05-11');
      },
    );
  } finally {
    delete process.env.DSH_REACH_X_COOKIE;
  }
});
