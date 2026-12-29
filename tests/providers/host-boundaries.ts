import { expect } from 'e2e';
import { withPublicToolRuntime } from '../support/plugin-tool-runtime.ts';
import { disabledProviders, withKey, withoutKey } from '../support/providers-e2e.ts';

export async function runNonOfficialProviderBoundaries() {
  for (const provider of ['tinyfish', 'crawl4ai', 'zhihu'] as const) {
    const keyEnv = 'DSH_E2E_' + provider.toUpperCase() + '_KEY';
    await withKey(keyEnv, 'fixture-' + provider + '-key', async () => {
      await withPublicToolRuntime(
        {
          pluginConfig: {
            ...disabledProviders,
            [provider + 'Enabled']: true,
            [provider + 'ApiKeyEnv']: keyEnv,
            [provider + 'BaseURL']: 'http://127.0.0.1:9',
            [provider + 'NetworkMode']: 'host',
          },
        },
        async ({ execute, requests, runtime }) => {
          const search = await execute('web_search', { queries: ['test'] });
          const page = await execute('web_fetch', { url: 'https://example.com/a' });
          expect(search.startsWith('Error:')).toBe(true);
          expect(page.startsWith('Error:')).toBe(true);
          expect(requests).toHaveLength(0);
          expect(runtime.outbound).toHaveLength(0);
        },
      );
    });
  }
}

export async function runFirecrawlHostBoundary() {
  const keyEnv = 'DSH_E2E_FIRECRAWL_KEY';
  const key = 'fc-fake-secret-key-77889900';
  const baseURL = 'https://api.firecrawl.dev.evil.example';
  await withKey(keyEnv, key, async () => {
    await withPublicToolRuntime(
      {
        pluginConfig: {
          ...disabledProviders,
          firecrawlEnabled: true,
          firecrawlApiKeyEnv: keyEnv,
          firecrawlBaseURL: baseURL,
          firecrawlNetworkMode: 'host',
          fetchOrder: 'firecrawl',
          cleanFetchOrder: 'firecrawl',
        },
      },
      async ({ execute, requests, runtime }) => {
        const search = await execute('web_search', { queries: ['doc'], maxResults: 2 });
        const page = await execute('web_fetch', { url: 'https://example.com/doc' });
        expect(search.startsWith('Error:')).toBe(true);
        expect(search).toContain('official endpoint required');
        expect(page.startsWith('Error:')).toBe(true);
        expect(search.includes(key)).toBe(false);
        expect(page.includes(key)).toBe(false);
        expect(withoutKey(requests, key)).toBe(true);
        expect(requests).toHaveLength(0);
        expect(runtime.outbound).toHaveLength(0);
      },
    );
    await withPublicToolRuntime(
      {
        pluginConfig: {
          ...disabledProviders,
          firecrawlEnabled: true,
          firecrawlApiKeyEnv: keyEnv,
          firecrawlBaseURL: 'https://api.firecrawl.dev',
          firecrawlNetworkMode: 'host',
          fetchOrder: 'firecrawl',
          cleanFetchOrder: 'firecrawl',
        },
        fixtures: [
          {
            urlIncludes: '/v2/scrape',
            method: 'POST',
            body: { success: true, data: { markdown: '   ', metadata: { url: 'https://example.com/doc' } } },
          },
        ],
      },
      async ({ execute, requests, runtime }) => {
        const page = await execute('web_fetch', { url: 'https://example.com/doc' });
        expect(page.startsWith('Error:')).toBe(true);
        expect(page).toContain('firecrawl');
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toContain('/v2/scrape');
        expect(JSON.stringify(Array.from(requests[0]?.headers ?? []))).toContain(key);
        expect(requests[0]?.body.includes(key)).toBe(false);
        expect(runtime.outbound).toHaveLength(1);
        expect(runtime.outbound[0]?.target).toBe('https://api.firecrawl.dev/v2/scrape');
      },
    );
  });
}

export async function runAnySearchOriginBoundary() {
  const keyEnv = 'DSH_E2E_ANYSEARCH_KEY';
  const key = 'as_sk_fake_test_key_123456789';
  const envelope = {
    code: 0,
    data: { results: [{ url: 'https://example.com', title: 'Example', snippet: 'snippet text' }], metadata: { total_results: 1 } },
  };
  await withKey(keyEnv, key, async () => {
    await withPublicToolRuntime(
      {
        pluginConfig: {
          ...disabledProviders,
          anysearchEnabled: true,
          anysearchApiKeyEnv: keyEnv,
          anysearchBaseURL: 'https://api.anysearch.com.evil.example',
          anysearchNetworkMode: 'host',
        },
      },
      async ({ execute, requests, runtime }) => {
        const result = await execute('web_search', { queries: ['test'], maxResults: 2 });
        expect(result.startsWith('Error:')).toBe(true);
        expect(result).toContain('official endpoint required');
        expect(result.includes(key)).toBe(false);
        expect(withoutKey(requests, key)).toBe(true);
        expect(requests).toHaveLength(0);
        expect(runtime.outbound).toHaveLength(0);
      },
    );
    await withPublicToolRuntime(
      {
        pluginConfig: {
          ...disabledProviders,
          anysearchEnabled: true,
          anysearchApiKeyEnv: keyEnv,
          anysearchBaseURL: 'https://api.anysearch.com',
          anysearchNetworkMode: 'host',
        },
        fixtures: [{ urlPrefix: 'https://api.anysearch.com/', method: 'POST', body: envelope }],
      },
      async ({ execute, requests }) => {
        const result = await execute('web_search', { queries: ['test'], maxResults: 2 });
        expect(result).toContain('Example');
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toBe('https://api.anysearch.com/v1/search');
        expect(JSON.stringify(Array.from(requests[0]?.headers ?? []))).toContain(key);
        expect(requests[0]?.body.includes(key)).toBe(false);
      },
    );
  });
}
