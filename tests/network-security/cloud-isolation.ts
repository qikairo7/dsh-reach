import assert from 'node:assert/strict';
import {
  startServer,
  withDnsPromisesLookup,
  withEnvValues,
  withHostToolRuntime,
  withOfflineNetworkGuard,
} from '../support/network-security-runtime.ts';
import {
  KEY_ENVS,
  PUBLIC_PAGE_TEXT,
  PUBLIC_TARGET,
  cloudConfig,
  expectAbsent,
  expectPublicToolFailure,
  expectWebFetchResult,
} from '../support/network-security-fixtures.ts';
import type { CloudProvider } from '../support/network-security-fixtures.ts';

export async function runCloudRedirectIsolation() {
  await withOfflineNetworkGuard(async (attempts) => {
    const victim = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
    try {
      const cloudEndpoint = 'https://cloud.example/v1/fetch/public';
      const locations = [
        'http://127.0.0.1:' + victim.port + '/internal',
        'http://localhost:' + victim.port + '/internal',
        'http://10.9.8.7/internal',
        'http://172.20.1.1/internal',
        'http://192.168.50.10/internal',
        'http://169.254.169.254/latest/meta-data/',
        'http://[::1]/internal',
        'https://fixture-user:fixture-pass@example.org/private',
        'https://example.org/private?api_key=leaked',
      ];
      const cases = [302, 307].flatMap((status) => locations.map((location) => ({ status, location })));
      const fixtures = cases.map((entry) => ({
        url: cloudEndpoint,
        method: 'POST',
        status: entry.status,
        headers: { location: entry.location },
        body: '',
        maxUses: 1,
      }));
      await withHostToolRuntime(
        {
          pluginConfig: cloudConfig('keenable', 'https://cloud.example', '', { keenableApiKeyEnv: '' }),
          dshWebConfig: { fetchProvider: 'keenable' },
          fixtures,
        },
        async ({ tools, outbound }) => {
          for (const [index, entry] of cases.entries()) {
            const before = outbound.length;
            const code =
              /^(?:http:\/\/(?:127\.0\.0\.1|localhost|10\.9\.8\.7|172\.20\.1\.1|192\.168\.50\.10|169\.254\.169\.254)|http:\/\/\[::1\]\/)/u.test(
                entry.location,
              )
                ? 'WEB_PRIVATE_URL'
                : 'WEB_BLOCKED_URL';
            const message = await expectPublicToolFailure(tools.web_fetch, { url: 'https://example.org/article-' + index }, code);
            expectAbsent(message, PUBLIC_PAGE_TEXT);
            assert.deepEqual(
              outbound.slice(before).map((record) => record.target),
              [cloudEndpoint],
            );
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

export async function runCloudPrivateDebugRedirect() {
  await withOfflineNetworkGuard(async (attempts) => {
    const victim = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
    try {
      const cloudEndpoint = 'https://cloud.example/v1/fetch/public';
      await withHostToolRuntime(
        {
          pluginConfig: cloudConfig('keenable', 'https://cloud.example', '', { keenableApiKeyEnv: '' }),
          dshWebConfig: { fetchProvider: 'keenable' },
          fixtures: [
            {
              url: cloudEndpoint,
              method: 'POST',
              status: 307,
              headers: { location: 'http://127.0.0.1:' + victim.port + '/secret' },
              body: '',
            },
          ],
        },
        async ({ tools, outbound }) => {
          await withEnvValues({ DSH_WEB_HTTP_ALLOW_PRIVATE: '1' }, async () => {
            const message = await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }, 'WEB_PRIVATE_URL');
            expectAbsent(message, PUBLIC_PAGE_TEXT);
            assert.equal(victim.hits.length, 0);
            assert.deepEqual(
              outbound.map((record) => record.target),
              [cloudEndpoint],
            );
          });
        },
      );
    } finally {
      await victim.close();
    }
    assert.deepEqual(attempts, []);
  });
}

export async function runAllCloudProviderPrivateIsolation() {
  const providers: readonly CloudProvider[] = ['anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai'];
  const officialBaseURLs: Record<CloudProvider, string> = {
    anysearch: 'https://api.anysearch.com',
    keenable: 'https://api.keenable.ai',
    exa: 'https://api.exa.ai',
    tavily: 'https://api.tavily.com',
    firecrawl: 'https://api.firecrawl.dev',
    tinyfish: 'https://api.search.tinyfish.ai',
    crawl4ai: 'https://api.crawl4ai.com',
  };
  await withOfflineNetworkGuard(async (attempts) => {
    const victim = await startServer(() => ({ headers: { 'content-type': 'text/plain' }, body: PUBLIC_PAGE_TEXT }));
    try {
      for (const provider of providers) {
        const keyEnv = KEY_ENVS[provider];
        await withHostToolRuntime(
          {
            pluginConfig: cloudConfig(provider, officialBaseURLs[provider], keyEnv),
            dshWebConfig: { fetchProvider: provider },
            fixtures: [],
          },
          async ({ tools, outbound }) => {
            await withEnvValues({ [keyEnv]: 'fixture-' + provider + '-key', DSH_WEB_HTTP_ALLOW_PRIVATE: '1' }, async () => {
              await withDnsPromisesLookup(
                (hostname) => (hostname === 'rebind.example' ? [{ address: '169.254.169.254', family: 4 }] : undefined),
                async () => {
                  const targets = [
                    victim.origin + '/private',
                    'http://127.0.0.1/private',
                    'https://fixture-user:fixture-pass@example.org/doc?api_key=secret',
                    PUBLIC_TARGET + '?api_key=fixture',
                    'https://rebind.example/public',
                  ];
                  for (const target of targets) {
                    const before = outbound.length;
                    const code =
                      target.startsWith(victim.origin) ||
                      /^http:\/\/(?:127\.0\.0\.1|10\.2\.3\.4|172\.16\.5\.6|192\.168\.1\.20|169\.254\.169\.254)\/|^http:\/\/\[::1\]\//u.test(
                        target,
                      ) ||
                      target.startsWith('https://rebind.example/')
                        ? 'WEB_PRIVATE_URL'
                        : 'WEB_BLOCKED_URL';
                    const message = await expectPublicToolFailure(tools.web_fetch, { url: target }, code);
                    expectAbsent(message, PUBLIC_PAGE_TEXT);
                    assert.equal(outbound.length, before);
                  }
                },
              );
            });
          },
        );
      }
      await withHostToolRuntime(
        {
          pluginConfig: cloudConfig('keenable', officialBaseURLs.keenable, KEY_ENVS.keenable),
          dshWebConfig: { fetchProvider: 'keenable' },
          fixtures: [],
        },
        async ({ tools, outbound }) => {
          await withEnvValues({ [KEY_ENVS.keenable]: 'fixture-keenable-key', DSH_WEB_HTTP_ALLOW_PRIVATE: '1' }, async () => {
            for (const target of [
              'http://localhost/private',
              'http://10.2.3.4/internal',
              'http://172.16.5.6/',
              'http://192.168.1.20/',
              'http://169.254.169.254/latest/meta-data/',
              'http://[::1]/',
            ]) {
              const before = outbound.length;
              const message = await expectPublicToolFailure(tools.web_fetch, { url: target }, 'WEB_PRIVATE_URL');
              expectAbsent(message, PUBLIC_PAGE_TEXT);
              assert.equal(outbound.length, before);
            }
          });
        },
      );
    } finally {
      await victim.close();
    }
    assert.deepEqual(attempts, []);
  });
}

export async function runCloudPrivateResultRejection() {
  await withOfflineNetworkGuard(async (attempts) => {
    const cloudEndpoint = 'https://cloud.example/v2/scrape';
    const metadata = 'http://169.254.169.254/latest/meta-data/';
    await withHostToolRuntime(
      {
        pluginConfig: cloudConfig('firecrawl', 'https://cloud.example', ''),
        dshWebConfig: { fetchProvider: 'firecrawl' },
        fixtures: [
          {
            url: cloudEndpoint,
            method: 'POST',
            body: {
              success: true,
              data: { markdown: PUBLIC_PAGE_TEXT, metadata: { url: metadata, statusCode: 200 } },
            },
          },
        ],
      },
      async ({ tools, outbound }) => {
        const message = await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }, 'WEB_PRIVATE_URL');
        expectAbsent(message, PUBLIC_PAGE_TEXT);
        assert.deepEqual(
          outbound.map((record) => record.target),
          [cloudEndpoint],
        );
      },
    );
    await withHostToolRuntime(
      {
        pluginConfig: cloudConfig('firecrawl', 'https://cloud.example', ''),
        dshWebConfig: { fetchProvider: 'firecrawl' },
        fixtures: [],
      },
      async ({ tools, outbound }) => {
        const message = await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET + '#section' }, 'WEB_BLOCKED_URL');
        expectAbsent(message, PUBLIC_PAGE_TEXT);
        assert.equal(outbound.length, 0);
      },
    );
    const echoedFragment = 'provider-echo-fragment';
    await withHostToolRuntime(
      {
        pluginConfig: cloudConfig('firecrawl', 'https://cloud.example', ''),
        dshWebConfig: { fetchProvider: 'firecrawl' },
        fixtures: [
          {
            url: cloudEndpoint,
            method: 'POST',
            body: {
              success: true,
              data: {
                markdown: PUBLIC_PAGE_TEXT,
                metadata: { url: PUBLIC_TARGET + '#' + echoedFragment, statusCode: 200 },
              },
            },
          },
        ],
      },
      async ({ execute, outbound }) => {
        const result = expectWebFetchResult(await execute('web_fetch', { url: PUBLIC_TARGET }));
        assert.equal(result.url, PUBLIC_TARGET);
        assert.equal(result.statusCode, 200);
        assert.equal(result.body.content.includes(PUBLIC_PAGE_TEXT), true);
        expectAbsent(JSON.stringify(result), echoedFragment);
        assert.deepEqual(
          outbound.map((record) => record.target),
          [cloudEndpoint],
        );
      },
    );
    await withHostToolRuntime(
      {
        pluginConfig: cloudConfig('firecrawl', 'https://cloud.example', ''),
        dshWebConfig: { fetchProvider: 'firecrawl' },
        fixtures: [
          {
            url: cloudEndpoint,
            method: 'POST',
            body: {
              success: true,
              data: {
                markdown: PUBLIC_PAGE_TEXT,
                metadata: { url: PUBLIC_TARGET + '-different#provider-fragment', statusCode: 200 },
              },
            },
          },
        ],
      },
      async ({ tools, outbound }) => {
        const message = await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }, 'WEB_BLOCKED_URL');
        expectAbsent(message, PUBLIC_PAGE_TEXT);
        assert.deepEqual(
          outbound.map((record) => record.target),
          [cloudEndpoint],
        );
      },
    );
    assert.deepEqual(attempts, []);
  });
}
