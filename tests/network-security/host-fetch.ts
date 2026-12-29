import assert from 'node:assert/strict';
import {
  startServer,
  withEnvValues,
  withHostFetchTool,
  withHostToolRuntime,
  withOfflineNetworkGuard,
} from '../support/network-security-runtime.ts';
import {
  KEY_ENVS,
  PUBLIC_PAGE_TEXT,
  PUBLIC_TARGET,
  cloudConfig,
  expectAbsent,
  expectContains,
  expectPublicToolFailure,
  expectRequestCount,
  expectWebFetchResult,
  httpConfig,
} from '../support/network-security-fixtures.ts';

export async function runLocalDirectFetch() {
  await withOfflineNetworkGuard(async (attempts) => {
    const server = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
    try {
      await withHostToolRuntime({ pluginConfig: httpConfig(), fixtures: [] }, async ({ tools }) => {
        await withEnvValues({ DSH_WEB_HTTP_ALLOW_PRIVATE: '1' }, async () => {
          const result = await tools.web_fetch.execute(
            { url: server.origin + '/local' },
            { agent: { session: { requestContext: () => ({ provider: 'eval' }) } }, signal: new AbortController().signal },
          );
          const page = expectWebFetchResult(result);
          assert.equal(page.statusCode, 200);
          expectContains(page.body.content, PUBLIC_PAGE_TEXT);
          assert.equal(server.hits.length, 1);
        });
      });
    } finally {
      await server.close();
    }
    assert.deepEqual(attempts, []);
  });
}

export async function runCloudFetchClassification() {
  const cases = [
    { status: 403, markdown: 'forbidden', ok: false },
    { status: 503, markdown: 'unavailable', ok: false },
    { status: 200, markdown: 'Checking your browser', ok: false },
    { status: 200, markdown: 'Sign in to continue', ok: false },
    { status: 200, markdown: '访问受限', ok: false },
    { status: 200, markdown: '   ', ok: false },
    { status: 200, markdown: 'too short', ok: false },
    { status: 200, markdown: 'Please enable JavaScript', ok: false },
    { status: 200, markdown: '�'.repeat(100), ok: false },
    { status: 200, markdown: PUBLIC_PAGE_TEXT, ok: true },
  ];
  const fixtures = cases.map((entry, index) => ({
    url: 'https://cloud.example/v2/scrape',
    method: 'POST',
    maxUses: 1,
    body: {
      success: true,
      data: {
        markdown: entry.markdown,
        metadata: { url: 'https://example.org/article-' + index, statusCode: entry.status },
      },
    },
  }));
  await withHostToolRuntime(
    {
      pluginConfig: cloudConfig('firecrawl', 'https://cloud.example', ''),
      dshWebConfig: { fetchProvider: 'firecrawl' },
      fixtures,
    },
    async ({ tools, outbound, requests }) => {
      for (const [index, entry] of cases.entries()) {
        const before = outbound.length;
        if (entry.ok) {
          const result = await tools.web_fetch.execute(
            { url: 'https://example.org/article-' + index },
            { agent: { session: { requestContext: () => ({ provider: 'eval' }) } }, signal: new AbortController().signal },
          );
          const page = expectWebFetchResult(result);
          expectContains(page.body.content, PUBLIC_PAGE_TEXT);
          assert.equal(page.statusCode, 200);
        } else {
          const message = await expectPublicToolFailure(tools.web_fetch, { url: 'https://example.org/article-' + index });
          expectAbsent(message, PUBLIC_PAGE_TEXT);
        }
        assert.equal(outbound.length, before + 1);
        assert.equal(outbound.at(-1)?.target, 'https://cloud.example/v2/scrape');
      }
      assert.equal(requests.length, cases.length);
    },
  );
}

export async function runDirectWeakContentRejection() {
  const cases = [
    '<title>Just a moment...</title><p>Checking your browser</p>',
    '<html><body><form action="/login"><input type="password" name="p"></form><h1>Sign in to continue</h1></body></html>',
    '<html><body><div id="root"></div><script>window.__INITIAL_STATE__ = {}</script></body></html>',
    '<html><body><div id="root"><p>client rendered application placeholder content for shell check</p></div><script>window.__INITIAL_STATE__ = {}</script></body></html>',
    '<nav>' + '首页 导航 '.repeat(20),
    '�'.repeat(100),
  ];
  const fixtures = cases.map((html, index) => ({
    url: 'https://example.org/page-' + index,
    method: 'GET',
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: html,
  }));
  await withHostToolRuntime({ pluginConfig: httpConfig(), fixtures }, async ({ tools, outbound }) => {
    for (const [index] of cases.entries()) {
      const url = 'https://example.org/page-' + index;
      const before = outbound.length;
      await expectPublicToolFailure(tools.web_fetch, { url });
      assert.deepEqual(
        outbound.slice(before).map((record) => record.target),
        [url],
      );
    }
  });
}

export async function runDirectAndCloudAddressRejection() {
  await withOfflineNetworkGuard(async (attempts) => {
    const local = await startServer(() => ({
      body: JSON.stringify({ success: true, data: { markdown: PUBLIC_PAGE_TEXT, metadata: { url: PUBLIC_TARGET, statusCode: 200 } } }),
    }));
    try {
      await withHostToolRuntime({ pluginConfig: httpConfig(), fixtures: [] }, async ({ tools, requests, outbound }) => {
        await expectPublicToolFailure(tools.web_fetch, { url: 'not-a-url' }, 'WEB_INVALID_URL');
        await expectPublicToolFailure(tools.web_fetch, { url: 'ftp://example.com/file' }, 'WEB_INVALID_URL');
        await expectPublicToolFailure(tools.web_fetch, { url: 'http://127.0.0.1/private' }, 'WEB_PRIVATE_URL');
        expectRequestCount(requests, outbound, 0);
      });
      const keyEnv = KEY_ENVS.firecrawl;
      await withHostToolRuntime(
        {
          pluginConfig: cloudConfig('firecrawl', local.origin, keyEnv, { firecrawlNetworkMode: 'direct' }),
          dshWebConfig: { fetchProvider: 'firecrawl' },
          fixtures: [],
        },
        async ({ tools, requests, outbound }) => {
          await withEnvValues({ [keyEnv]: 'fixture-firecrawl-direct-key' }, async () => {
            await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET });
          });
          assert.equal(local.hits.length, 0);
          expectRequestCount(requests, outbound, 0);
        },
      );
      await withHostToolRuntime(
        {
          pluginConfig: cloudConfig('firecrawl', 'https://cloud.example', ''),
          dshWebConfig: { fetchProvider: 'firecrawl' },
          fixtures: [
            {
              url: 'https://cloud.example/v2/scrape',
              method: 'POST',
              status: 302,
              headers: { location: 'http://127.0.0.1:' + local.port + '/private' },
              body: '',
            },
          ],
        },
        async ({ tools, outbound }) => {
          await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }, 'WEB_PROVIDER_ERROR');
          assert.deepEqual(
            outbound.map((record) => record.target),
            ['https://cloud.example/v2/scrape'],
          );
          assert.equal(local.hits.length, 0);
        },
      );
    } finally {
      await local.close();
    }
    assert.deepEqual(attempts, []);
  });
}

export async function runPreSendCancellation() {
  await withOfflineNetworkGuard(async (attempts) => {
    await withHostFetchTool(httpConfig(), async (fetch) => {
      const controller = new AbortController();
      controller.abort(new Error('cancelled before send'));
      let failure: unknown;
      try {
        await fetch('https://example.org/never', controller.signal);
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof Error);
      expectContains(failure.message.toLowerCase(), 'aborted');
    });
    assert.deepEqual(attempts, []);
  });
}

export async function runHostProxyRedirectIsolation() {
  await withOfflineNetworkGuard(async (attempts) => {
    const victim = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
    try {
      const startURL = 'https://public.example/start';
      const nextURL = 'https://public.example/next';
      const privateStartURL = 'https://public.example/private-start';
      await withHostToolRuntime(
        {
          pluginConfig: httpConfig({ fetchViaHostProxy: true }),
          fixtures: [
            { url: startURL, method: 'GET', status: 302, headers: { location: '/next' }, body: '', maxUses: 1 },
            {
              url: nextURL,
              method: 'GET',
              headers: { 'content-type': 'text/html; charset=utf-8' },
              body: '<html><body><main>' + PUBLIC_PAGE_TEXT + '</main></body></html>',
            },
            {
              url: privateStartURL,
              method: 'GET',
              status: 302,
              headers: { location: 'http://127.0.0.1:' + victim.port + '/secret' },
              body: '',
              maxUses: 1,
            },
          ],
        },
        async ({ tools, requests }) => {
          const redirects: Array<string | undefined> = [];
          const innerFetch = globalThis.fetch;
          globalThis.fetch = ((input, init) => {
            redirects.push(init?.redirect);
            return innerFetch(input, init);
          }) as typeof fetch;
          try {
            const page = await tools.web_fetch.execute(
              { url: startURL },
              { agent: { session: { requestContext: () => ({ provider: 'eval' }) } }, signal: new AbortController().signal },
            );
            const result = expectWebFetchResult(page);
            expectContains(result.body.content, PUBLIC_PAGE_TEXT);
            assert.deepEqual(
              requests.map((request) => request.url),
              [startURL, nextURL],
            );
            assert.deepEqual(redirects, ['manual', 'manual']);

            const before = requests.length;
            await expectPublicToolFailure(tools.web_fetch, { url: privateStartURL }, 'WEB_PRIVATE_URL');
            assert.deepEqual(
              requests.slice(before).map((request) => request.url),
              [privateStartURL],
            );
          } finally {
            globalThis.fetch = innerFetch;
          }
        },
      );
      assert.equal(victim.hits.length, 0);
    } finally {
      await victim.close();
    }
    assert.deepEqual(attempts, []);
  });
}
