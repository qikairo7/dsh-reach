import assert from 'node:assert/strict';
import { test } from 'e2e';
import { withHostToolRuntime, withOfflineNetworkGuard } from './support/network-security-runtime.ts';
import {
  KEY_ENVS,
  PUBLIC_PAGE_TEXT,
  PUBLIC_TARGET,
  cloudConfig,
  expectAbsent,
  expectNoCredentialLeak,
  expectPublicToolFailure,
  expectRequestCount,
  expectWebFetchResult,
} from './support/network-security-fixtures.ts';
import { withKey } from './support/providers-e2e.ts';

const TINYFISH_SEARCH = 'https://api.search.tinyfish.ai';
const TINYFISH_FETCH = 'https://api.fetch.tinyfish.ai/';
const CRAWL4AI_BASE = 'https://api.crawl4ai.com';
const CRAWL4AI_FETCH = 'https://api.crawl4ai.com/tools/scrape';
const TINYFISH_SHORT = 'TinyFish integration body contains the public article marker and enough visible context for validation.';
const CRAWL4AI_SHORT = 'Crawl4AI integration body contains the public article marker and enough visible context for validation.';
const TINYFISH_LONG = `${TINYFISH_SHORT} ${TINYFISH_SHORT}`;
const CRAWL4AI_LONG = `${CRAWL4AI_SHORT} ${CRAWL4AI_SHORT}`;

test.describe('TinyFish 与 Crawl4AI 云端抓取', { platforms: ['node'], tags: ['providers', 'network-security'] }, () => {
  test('TinyFish web_fetch 使用官方端点并交付正文、最终地址与截断状态', async () => {
    const key = 'fixture-tinyfish-success-key';
    const shortTarget = 'https://example.org/tinyfish-short';
    const longTarget = 'https://example.org/tinyfish-long';
    const finalTarget = 'https://example.org/tinyfish-final';
    await withKey(KEY_ENVS.tinyfish, key, async () => {
      await withOfflineNetworkGuard(async (attempts) => {
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig('tinyfish', TINYFISH_SEARCH, KEY_ENVS.tinyfish, {
              tinyfishFetchBaseURL: 'https://api.fetch.tinyfish.ai',
              maxFetchChars: 160,
            }),
            dshWebConfig: { fetchProvider: 'tinyfish' },
            fixtures: [
              {
                url: TINYFISH_FETCH,
                method: 'POST',
                bodyIncludes: shortTarget,
                body: { results: [{ url: shortTarget, final_url: finalTarget, text: TINYFISH_SHORT }] },
              },
              {
                url: TINYFISH_FETCH,
                method: 'POST',
                bodyIncludes: longTarget,
                body: { results: [{ url: longTarget, text: TINYFISH_LONG }] },
              },
            ],
          },
          async ({ execute, requests, outbound }) => {
            const short = expectWebFetchResult(await execute('web_fetch', { url: shortTarget }));
            assert.equal(short.url, finalTarget);
            assert.equal(short.statusCode, 200);
            assert.equal(short.body.kind, 'text');
            assert.equal(short.truncated, false);
            assert.ok(short.body.content.includes('public article marker'));
            const long = expectWebFetchResult(await execute('web_fetch', { url: longTarget }));
            assert.equal(long.url, longTarget);
            assert.equal(long.statusCode, 200);
            assert.equal(long.body.kind, 'text');
            assert.equal(long.truncated, true);
            assert.equal(long.body.content.length, 160);
            assert.ok(long.body.content.startsWith('TinyFish integration body'));
            assert.equal(requests.length, 2);
            for (const [index, target] of [shortTarget, longTarget].entries()) {
              const call = requests[index];
              assert.ok(call);
              assert.equal(call.url, TINYFISH_FETCH);
              assert.equal(call.method, 'POST');
              assert.equal(call.headers.get('x-api-key'), key);
              assert.equal(call.headers.get('content-type'), 'application/json');
              assert.equal(call.headers.get('authorization'), null);
              assert.match(call.headers.get('user-agent') ?? '', /^dsh-reach\//u);
              assert.deepEqual(JSON.parse(call.body), { urls: [target], format: 'markdown' });
              expectAbsent(call.body, key);
            }
            assert.deepEqual(outbound, [
              { target: TINYFISH_FETCH, matched: true },
              { target: TINYFISH_FETCH, matched: true },
            ]);
            assert.deepEqual(attempts, []);
          },
        );
      });
    });
  });

  test('TinyFish web_fetch 对上游失败、拦截与损坏响应给出明确错误且不泄露内容或 Key', async () => {
    const key = 'fixture-tinyfish-failure-key';
    const marker = 'tinyfish-upstream-private-marker';
    const httpTarget = 'https://example.org/tinyfish-http-500';
    const blockedTarget = 'https://example.org/tinyfish-blocked';
    const missingResultsTarget = 'https://example.org/tinyfish-missing-results';
    const nullTarget = 'https://example.org/tinyfish-null';
    const badTextTarget = 'https://example.org/tinyfish-bad-text';
    const emptyTextTarget = 'https://example.org/tinyfish-empty-text';
    const noPageTarget = 'https://example.org/tinyfish-no-page';
    const cases = [
      {
        target: httpTarget,
        status: 500,
        body: { error: `${marker} ${key}` },
        code: 'WEB_PROVIDER_ERROR',
        pattern: /HTTP 500/u,
      },
      {
        target: blockedTarget,
        body: { results: [], errors: [{ url: blockedTarget, message: `Access denied ${marker}` }] },
        code: 'WEB_BLOCKED_URL',
        pattern: /blocked/iu,
      },
      { target: missingResultsTarget, body: {}, code: 'WEB_INVALID_RESPONSE', pattern: /response\.results is not an array/u },
      { target: nullTarget, body: 'null', code: 'WEB_INVALID_RESPONSE', pattern: /response is not an object/u },
      { target: badTextTarget, body: { results: [{}] }, code: 'WEB_INVALID_RESPONSE', pattern: /text is not a string/u },
      { target: emptyTextTarget, body: { results: [{ text: '   ' }] }, code: 'WEB_INVALID_RESPONSE', pattern: /has no content/u },
      { target: noPageTarget, body: { results: [], errors: [] }, code: 'WEB_INVALID_RESPONSE', pattern: /has no page/u },
    ];
    await withKey(KEY_ENVS.tinyfish, key, async () => {
      await withOfflineNetworkGuard(async (attempts) => {
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig('tinyfish', TINYFISH_SEARCH, KEY_ENVS.tinyfish, {
              tinyfishFetchBaseURL: 'https://api.fetch.tinyfish.ai',
            }),
            dshWebConfig: { fetchProvider: 'tinyfish' },
            fixtures: cases.map((entry) => ({
              url: TINYFISH_FETCH,
              method: 'POST',
              bodyIncludes: entry.target,
              ...(entry.status === undefined ? {} : { status: entry.status }),
              body: entry.body,
            })),
          },
          async ({ tools, requests, outbound }) => {
            for (const [index, entry] of cases.entries()) {
              const message = await expectPublicToolFailure(tools.web_fetch, { url: entry.target }, entry.code);
              assert.match(message, entry.pattern);
              expectAbsent(message, marker);
              expectAbsent(message, key);
              assert.equal(requests.length, index + 1);
              assert.equal(outbound.length, index + 1);
            }
            expectRequestCount(requests, outbound, cases.length);
            assert.ok(outbound.every((record) => record.target === TINYFISH_FETCH && record.matched));
            for (const [index, call] of requests.entries()) {
              const entry = cases[index];
              assert.ok(entry);
              assert.equal(call.url, TINYFISH_FETCH);
              assert.equal(call.method, 'POST');
              assert.equal(call.headers.get('x-api-key'), key);
              assert.deepEqual(JSON.parse(call.body), { urls: [entry.target], format: 'markdown' });
              expectAbsent(call.body, key);
            }
            assert.deepEqual(attempts, []);
          },
        );
      });
    });
  });

  test('Crawl4AI web_fetch 使用官方 scrape 端点并交付正文与截断状态', async () => {
    const key = 'fixture-crawl4ai-success-key';
    const shortTarget = 'https://example.org/crawl4ai-short';
    const longTarget = 'https://example.org/crawl4ai-long';
    await withKey(KEY_ENVS.crawl4ai, key, async () => {
      await withOfflineNetworkGuard(async (attempts) => {
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig('crawl4ai', CRAWL4AI_BASE, KEY_ENVS.crawl4ai, {
              maxFetchChars: 160,
              requestTimeoutMs: 30_000,
            }),
            dshWebConfig: { fetchProvider: 'crawl4ai' },
            fixtures: [
              {
                url: CRAWL4AI_FETCH,
                method: 'POST',
                headers: { 'x-c4-balance': '12.5' },
                bodyIncludes: shortTarget,
                body: { success: true, data: { markdown: CRAWL4AI_SHORT } },
              },
              {
                url: CRAWL4AI_FETCH,
                method: 'POST',
                headers: { 'x-c4-balance': '12.5' },
                bodyIncludes: longTarget,
                body: { success: true, data: { markdown: CRAWL4AI_LONG } },
              },
            ],
          },
          async ({ execute, requests, outbound }) => {
            const short = expectWebFetchResult(await execute('web_fetch', { url: shortTarget }));
            assert.equal(short.url, shortTarget);
            assert.equal(short.statusCode, 200);
            assert.equal(short.body.kind, 'text');
            assert.equal(short.truncated, false);
            assert.ok(short.body.content.includes('public article marker'));
            const long = expectWebFetchResult(await execute('web_fetch', { url: longTarget }));
            assert.equal(long.url, longTarget);
            assert.equal(long.statusCode, 200);
            assert.equal(long.body.kind, 'text');
            assert.equal(long.truncated, true);
            assert.equal(long.body.content.length, 160);
            assert.ok(long.body.content.startsWith('Crawl4AI integration body'));
            assert.equal(requests.length, 2);
            for (const [index, target] of [shortTarget, longTarget].entries()) {
              const call = requests[index];
              assert.ok(call);
              assert.equal(call.url, CRAWL4AI_FETCH);
              assert.equal(call.method, 'POST');
              assert.equal(call.headers.get('authorization'), `Bearer ${key}`);
              assert.equal(call.headers.get('content-type'), 'application/json');
              assert.equal(call.headers.get('x-api-key'), null);
              assert.match(call.headers.get('user-agent') ?? '', /^dsh-reach\//u);
              assert.deepEqual(JSON.parse(call.body), { url: target, format: 'md', timeout: 25 });
              expectAbsent(call.body, key);
            }
            assert.deepEqual(outbound, [
              { target: CRAWL4AI_FETCH, matched: true },
              { target: CRAWL4AI_FETCH, matched: true },
            ]);
            assert.deepEqual(attempts, []);
          },
        );
      });
    });
  });

  test('Crawl4AI web_fetch 对上游失败、损坏响应与登录墙给出明确错误且不泄露内容或 Key', async () => {
    const key = 'fixture-crawl4ai-failure-key';
    const marker = 'crawl4ai-upstream-private-marker';
    const httpTarget = 'https://example.org/crawl4ai-http-500';
    const nullTarget = 'https://example.org/crawl4ai-null';
    const missingTarget = 'https://example.org/crawl4ai-missing';
    const badMarkdownTarget = 'https://example.org/crawl4ai-bad-markdown';
    const blankTarget = 'https://example.org/crawl4ai-blank';
    const loginTarget = 'https://example.org/crawl4ai-login';
    const cases = [
      {
        target: httpTarget,
        status: 500,
        body: { error: `${marker} ${key}` },
        code: 'WEB_PROVIDER_ERROR',
        pattern: /HTTP 500/u,
      },
      { target: nullTarget, body: 'null', code: 'WEB_INVALID_RESPONSE', pattern: /response is not an object/u },
      { target: missingTarget, body: {}, code: 'WEB_INVALID_RESPONSE', pattern: /scrape response has no markdown/u },
      { target: badMarkdownTarget, body: { data: { markdown: 7 } }, code: 'WEB_INVALID_RESPONSE', pattern: /no markdown/u },
      { target: blankTarget, body: { data: { markdown: '   ' } }, code: 'WEB_INVALID_RESPONSE', pattern: /page body is empty/u },
      {
        target: loginTarget,
        body: { data: { markdown: 'Sign in to continue' } },
        code: 'WEB_BLOCKED_URL',
        pattern: /login wall/u,
      },
    ];
    await withKey(KEY_ENVS.crawl4ai, key, async () => {
      await withOfflineNetworkGuard(async (attempts) => {
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig('crawl4ai', CRAWL4AI_BASE, KEY_ENVS.crawl4ai, { requestTimeoutMs: 30_000 }),
            dshWebConfig: { fetchProvider: 'crawl4ai' },
            fixtures: cases.map((entry) => ({
              url: CRAWL4AI_FETCH,
              method: 'POST',
              bodyIncludes: entry.target,
              ...(entry.status === undefined ? {} : { status: entry.status }),
              body: entry.body,
            })),
          },
          async ({ tools, requests, outbound }) => {
            for (const [index, entry] of cases.entries()) {
              const message = await expectPublicToolFailure(tools.web_fetch, { url: entry.target }, entry.code);
              assert.match(message, entry.pattern);
              expectAbsent(message, marker);
              expectAbsent(message, key);
              assert.equal(requests.length, index + 1);
              assert.equal(outbound.length, index + 1);
            }
            expectRequestCount(requests, outbound, cases.length);
            assert.ok(outbound.every((record) => record.target === CRAWL4AI_FETCH && record.matched));
            for (const [index, call] of requests.entries()) {
              const entry = cases[index];
              assert.ok(entry);
              assert.equal(call.url, CRAWL4AI_FETCH);
              assert.equal(call.method, 'POST');
              assert.equal(call.headers.get('authorization'), `Bearer ${key}`);
              assert.deepEqual(JSON.parse(call.body), { url: entry.target, format: 'md', timeout: 25 });
              expectAbsent(call.body, key);
            }
            assert.deepEqual(attempts, []);
          },
        );
      });
    });
  });

  test('TinyFish 与 Crawl4AI 在官方端点下拒绝私网和敏感链接且不出网', async () => {
    const providers = [
      {
        id: 'tinyfish' as const,
        baseURL: TINYFISH_SEARCH,
        overrides: { tinyfishFetchBaseURL: 'https://api.fetch.tinyfish.ai' },
        endpoint: TINYFISH_FETCH,
        keyEnv: KEY_ENVS.tinyfish,
        key: 'fixture-tinyfish-isolation-key',
        body: { results: [{ url: PUBLIC_TARGET, final_url: PUBLIC_TARGET, text: PUBLIC_PAGE_TEXT }] },
      },
      {
        id: 'crawl4ai' as const,
        baseURL: CRAWL4AI_BASE,
        overrides: {},
        endpoint: CRAWL4AI_FETCH,
        keyEnv: KEY_ENVS.crawl4ai,
        key: 'fixture-crawl4ai-isolation-key',
        body: { data: { markdown: PUBLIC_PAGE_TEXT } },
      },
    ];
    await withOfflineNetworkGuard(async (attempts) => {
      for (const provider of providers) {
        await withKey(provider.keyEnv, provider.key, async () => {
          await withHostToolRuntime(
            {
              pluginConfig: cloudConfig(provider.id, provider.baseURL, provider.keyEnv, provider.overrides),
              dshWebConfig: { fetchProvider: provider.id },
              fixtures: [{ url: provider.endpoint, method: 'POST', body: provider.body }],
            },
            async ({ tools, requests, outbound }) => {
              const privateMessage = await expectPublicToolFailure(
                tools.web_fetch,
                { url: 'http://127.0.0.1:1/private' },
                'WEB_PRIVATE_URL',
              );
              const metadataMessage = await expectPublicToolFailure(
                tools.web_fetch,
                { url: 'http://169.254.169.254/latest/meta-data/' },
                'WEB_PRIVATE_URL',
              );
              const sensitiveMessage = await expectPublicToolFailure(
                tools.web_fetch,
                { url: 'https://example.org/article?signature=secret-marker' },
                'WEB_BLOCKED_URL',
              );
              assert.match(privateMessage, /private or reserved address/u);
              assert.match(metadataMessage, /private or reserved address/u);
              assert.match(sensitiveMessage, /Cloud fetch blocked: URL contains credentials or a signature/u);
              for (const message of [privateMessage, metadataMessage, sensitiveMessage]) {
                expectAbsent(message, provider.key);
              }
              expectAbsent(sensitiveMessage, 'signature=secret-marker');
              expectRequestCount(requests, outbound, 0);
            },
          );
        });
      }
      assert.deepEqual(attempts, []);
    });
  });

  test('TinyFish 非官方 fetchBaseURL 与 Crawl4AI 非官方 baseURL 不发送 Key 且不出网', async () => {
    const cases = [
      {
        provider: 'tinyfish' as const,
        baseURL: TINYFISH_SEARCH,
        overrides: { tinyfishFetchBaseURL: 'https://api.fetch.tinyfish.ai.evil.example' },
        endpoint: 'https://api.fetch.tinyfish.ai.evil.example/',
        keyEnv: KEY_ENVS.tinyfish,
        key: 'fixture-tinyfish-nonofficial-key',
        body: { results: [{ url: PUBLIC_TARGET, final_url: PUBLIC_TARGET, text: PUBLIC_PAGE_TEXT }] },
      },
      {
        provider: 'crawl4ai' as const,
        baseURL: 'https://api.crawl4ai.com.evil.example',
        overrides: {},
        endpoint: 'https://api.crawl4ai.com.evil.example/tools/scrape',
        keyEnv: KEY_ENVS.crawl4ai,
        key: 'fixture-crawl4ai-nonofficial-key',
        body: { data: { markdown: PUBLIC_PAGE_TEXT } },
      },
    ];
    await withOfflineNetworkGuard(async (attempts) => {
      for (const entry of cases) {
        await withKey(entry.keyEnv, entry.key, async () => {
          await withHostToolRuntime(
            {
              pluginConfig: cloudConfig(entry.provider, entry.baseURL, entry.keyEnv, entry.overrides),
              dshWebConfig: { fetchProvider: entry.provider },
              fixtures: [{ url: entry.endpoint, method: 'POST', body: entry.body }],
            },
            async ({ tools, requests, outbound }) => {
              const message = await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET });
              assert.match(message, /official endpoint required/u);
              expectAbsent(message, entry.key);
              expectNoCredentialLeak(entry.key, requests, outbound, [entry.endpoint]);
              expectRequestCount(requests, outbound, 0);
            },
          );
        });
      }
      assert.deepEqual(attempts, []);
    });
  });

  test('TinyFish 拒绝私网 final_url 且只访问官方抓取端点', async () => {
    const key = 'fixture-tinyfish-final-url-key';
    const target = 'https://example.org/tinyfish-final-url';
    await withKey(KEY_ENVS.tinyfish, key, async () => {
      await withOfflineNetworkGuard(async (attempts) => {
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig('tinyfish', TINYFISH_SEARCH, KEY_ENVS.tinyfish, {
              tinyfishFetchBaseURL: 'https://api.fetch.tinyfish.ai',
            }),
            dshWebConfig: { fetchProvider: 'tinyfish' },
            fixtures: [
              {
                url: TINYFISH_FETCH,
                method: 'POST',
                bodyIncludes: target,
                body: {
                  results: [
                    {
                      url: target,
                      final_url: 'http://169.254.169.254/latest/meta-data/',
                      text: PUBLIC_PAGE_TEXT,
                    },
                  ],
                },
              },
            ],
          },
          async ({ tools, requests, outbound }) => {
            const message = await expectPublicToolFailure(tools.web_fetch, { url: target }, 'WEB_PRIVATE_URL');
            assert.match(message, /private or reserved address/u);
            expectAbsent(message, PUBLIC_PAGE_TEXT);
            expectAbsent(message, key);
            assert.equal(requests.length, 1);
            assert.equal(requests[0]?.url, TINYFISH_FETCH);
            assert.equal(requests[0]?.headers.get('x-api-key'), key);
            assert.deepEqual(outbound, [{ target: TINYFISH_FETCH, matched: true }]);
            assert.deepEqual(attempts, []);
          },
        );
      });
    });
  });
});
