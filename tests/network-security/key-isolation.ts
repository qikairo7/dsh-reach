import assert from 'node:assert/strict';
import { withEnvValues, withHostToolRuntime } from '../support/network-security-runtime.ts';
import {
  DISABLED_PROVIDERS,
  KEY_ENVS,
  PUBLIC_PAGE_TEXT,
  PUBLIC_TARGET,
  cloudConfig,
  expectAbsent,
  expectContains,
  expectNoCredentialLeak,
  expectPublicToolFailure,
  expectRequestCount,
  expectWebSearchResult,
  providerFixture,
  providerKeySettings,
} from '../support/network-security-fixtures.ts';

export async function runOfficialEndpointKeyIsolation() {
  const officialKey = 'fixture-tavily-key';
  await withHostToolRuntime(
    {
      pluginConfig: cloudConfig('tavily', 'https://api.tavily.com', KEY_ENVS.tavily),
      dshWebConfig: { searchProvider: 'tavily', fetchProvider: 'tavily' },
      fixtures: [
        {
          url: 'https://api.tavily.com/search',
          method: 'POST',
          body: { results: [{ url: PUBLIC_TARGET, title: 'Doc', content: PUBLIC_PAGE_TEXT }] },
        },
      ],
    },
    async ({ execute, requests }) => {
      await withEnvValues({ [KEY_ENVS.tavily]: officialKey }, async () => {
        const result = expectWebSearchResult(await execute('web_search', { queries: ['fixture'], maxResults: 2 }));
        assert.equal(result.truncated, false);
        assert.equal(result.sources.length, 1);
        assert.equal(result.sources[0]?.url, PUBLIC_TARGET);
        assert.equal(result.sources[0]?.title, 'Doc');
        expectContains(result.sources[0]?.summary ?? '', PUBLIC_PAGE_TEXT);
        assert.equal(requests.length, 1);
        assert.equal(requests[0]?.url, 'https://api.tavily.com/search');
        assert.equal(requests[0]?.headers.get('authorization'), 'Bearer ' + officialKey);
      });
    },
  );

  const nonofficialCases = [
    {
      provider: 'tavily' as const,
      baseURL: 'https://api.tavily.com.evil.example',
      keyEnv: KEY_ENVS.tavily,
      key: 'fixture-tavily-suffix',
    },
    { provider: 'tavily' as const, baseURL: 'http://api.tavily.com', keyEnv: KEY_ENVS.tavily, key: 'fixture-tavily-http' },
    {
      provider: 'firecrawl' as const,
      baseURL: 'https://api.firecrawl.dev.attacker.example',
      keyEnv: KEY_ENVS.firecrawl,
      key: 'fixture-firecrawl-suffix',
    },
    { provider: 'firecrawl' as const, baseURL: 'http://api.firecrawl.dev', keyEnv: KEY_ENVS.firecrawl, key: 'fixture-firecrawl-http' },
    {
      provider: 'anysearch' as const,
      baseURL: 'https://api.anysearch.com.evil.example',
      keyEnv: KEY_ENVS.anysearch,
      key: 'fixture-anysearch-suffix',
    },
    { provider: 'anysearch' as const, baseURL: 'http://api.anysearch.com', keyEnv: KEY_ENVS.anysearch, key: 'fixture-anysearch-http' },
  ];
  for (const entry of nonofficialCases) {
    await withHostToolRuntime(
      {
        pluginConfig: cloudConfig(entry.provider, entry.baseURL, entry.keyEnv),
        dshWebConfig: { searchProvider: entry.provider, fetchProvider: entry.provider },
        fixtures: [{ urlPrefix: entry.baseURL + '/', method: 'POST', body: providerFixture(entry.provider) }],
      },
      async ({ tools, requests, outbound }) => {
        await withEnvValues({ [entry.keyEnv]: entry.key }, async () => {
          const results = [
            await expectPublicToolFailure(tools.web_search, { queries: ['fixture'], maxResults: 2 }),
            await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }),
          ];
          expectNoCredentialLeak(entry.key, requests, outbound, [entry.baseURL + '/']);
          expectRequestCount(requests, outbound, 0);
          for (const result of results) expectAbsent(result, entry.key);
        });
      },
    );
  }
}

export async function runTinyFishKeyIsolation() {
  const key = 'fixture-tinyfish-key';
  const cases = [
    {
      baseURL: 'https://api.search.tinyfish.ai.evil.example',
      fetchBaseURL: 'https://api.fetch.tinyfish.ai.evil.example',
      callSearch: true,
      callFetch: true,
    },
    {
      baseURL: 'https://api.search.tinyfish.ai',
      fetchBaseURL: 'https://api.fetch.tinyfish.ai.evil.example',
      callSearch: false,
      callFetch: true,
    },
    {
      baseURL: 'https://api.search.tinyfish.ai.evil.example',
      fetchBaseURL: 'https://api.fetch.tinyfish.ai',
      callSearch: true,
      callFetch: false,
    },
    {
      baseURL: 'https://api.search.tinyfish.ai.evil.example/sub',
      fetchBaseURL: 'https://api.fetch.tinyfish.ai.evil.example/subfetch',
      callSearch: true,
      callFetch: true,
    },
  ];
  for (const entry of cases) {
    const searchPrefix = entry.baseURL.replace(/\/+$/u, '') + '/';
    const fetchPrefix = entry.fetchBaseURL.replace(/\/+$/u, '') + '/';
    await withHostToolRuntime(
      {
        pluginConfig: cloudConfig('tinyfish', entry.baseURL, KEY_ENVS.tinyfish, { tinyfishFetchBaseURL: entry.fetchBaseURL }),
        dshWebConfig: { searchProvider: 'tinyfish', fetchProvider: 'tinyfish' },
        fixtures: [
          {
            urlPrefix: searchPrefix,
            method: 'GET',
            body: { results: [{ url: PUBLIC_TARGET, title: 'Doc', snippet: PUBLIC_PAGE_TEXT }] },
          },
          {
            urlPrefix: fetchPrefix,
            method: 'POST',
            body: {
              results: [
                {
                  url: PUBLIC_TARGET,
                  final_url: PUBLIC_TARGET,
                  title: 'Doc',
                  text: PUBLIC_PAGE_TEXT,
                  snippet: PUBLIC_PAGE_TEXT,
                },
              ],
            },
          },
        ],
      },
      async ({ tools, requests, outbound }) => {
        await withEnvValues({ [KEY_ENVS.tinyfish]: key }, async () => {
          const results = [];
          if (entry.callSearch) results.push(await expectPublicToolFailure(tools.web_search, { queries: ['fixture'], maxResults: 2 }));
          if (entry.callFetch) results.push(await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }));
          expectNoCredentialLeak(key, requests, outbound, [searchPrefix, fetchPrefix]);
          expectRequestCount(requests, outbound, 0);
          for (const result of results) expectAbsent(result, key);
        });
      },
    );
  }
}

export async function runCrawl4aiZhihuKeyIsolation() {
  const cases = [
    {
      provider: 'crawl4ai' as const,
      selected: 'crawl4ai',
      keyEnv: KEY_ENVS.crawl4ai,
      baseURL: 'https://api.crawl4ai.com.evil.example',
      key: 'fixture-crawl4ai-key',
      fetch: true,
      searchMode: undefined,
    },
    {
      provider: 'zhihu' as const,
      selected: 'zhihu',
      keyEnv: KEY_ENVS.zhihu,
      baseURL: 'https://developer.zhihu.com.evil.example',
      key: 'fixture-zhihu-global-key',
      fetch: false,
      searchMode: 'global',
    },
    {
      provider: 'zhihu' as const,
      selected: 'zhihu-site',
      keyEnv: KEY_ENVS.zhihu,
      baseURL: 'https://developer.zhihu.com.evil.example',
      key: 'fixture-zhihu-site-key',
      fetch: false,
      searchMode: 'site',
    },
  ];
  for (const entry of cases) {
    const providerConfig: Record<string, unknown> = {
      ...DISABLED_PROVIDERS,
      [entry.provider === 'crawl4ai' ? 'crawl4aiEnabled' : 'zhihuEnabled']: true,
      [entry.provider === 'crawl4ai' ? 'crawl4aiBaseURL' : 'zhihuBaseURL']: entry.baseURL,
      [entry.provider === 'crawl4ai' ? 'crawl4aiNetworkMode' : 'zhihuNetworkMode']: 'host',
      ...providerKeySettings(entry.provider, entry.keyEnv),
      ...(entry.searchMode === undefined ? {} : { zhihuSearchMode: entry.searchMode }),
      fetchOrder: entry.selected,
      cleanFetchOrder: entry.selected,
    };
    await withHostToolRuntime(
      {
        pluginConfig: providerConfig,
        dshWebConfig: { searchProvider: entry.selected, fetchProvider: entry.fetch ? entry.selected : 'auto' },
        fixtures: [
          {
            urlPrefix: entry.baseURL + '/',
            body: {
              rows: [{ url: 'https://www.zhihu.com/question/1', title: 'T', snippet: PUBLIC_PAGE_TEXT }],
              data: { markdown: PUBLIC_PAGE_TEXT },
              Code: 0,
              Data: {
                Items: [{ Url: 'https://www.zhihu.com/question/1', Title: 'T', ContentText: PUBLIC_PAGE_TEXT }],
              },
            },
          },
        ],
      },
      async ({ tools, requests, outbound }) => {
        await withEnvValues({ [entry.keyEnv]: entry.key }, async () => {
          const results = [await expectPublicToolFailure(tools.web_search, { queries: ['fixture query'], maxResults: 2 })];
          if (entry.fetch) results.push(await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET }));
          expectNoCredentialLeak(entry.key, requests, outbound, [entry.baseURL + '/']);
          expectRequestCount(requests, outbound, 0);
          for (const result of results) expectAbsent(result, entry.key);
        });
      },
    );
  }
}

export async function runKeenableKeyIsolation() {
  const key = 'fixture-keenable-key';
  const baseURL = 'https://api.keenable.ai.evil.example';
  await withHostToolRuntime(
    {
      pluginConfig: cloudConfig('keenable', baseURL, KEY_ENVS.keenable),
      dshWebConfig: { searchProvider: 'keenable', fetchProvider: 'keenable' },
      fixtures: [
        {
          urlPrefix: baseURL + '/',
          method: 'POST',
          body: { results: [{ url: PUBLIC_TARGET, title: 'Doc', content: PUBLIC_PAGE_TEXT, snippet: PUBLIC_PAGE_TEXT }] },
        },
      ],
    },
    async ({ tools, requests, outbound }) => {
      await withEnvValues({ [KEY_ENVS.keenable]: key }, async () => {
        const result = await expectPublicToolFailure(tools.web_fetch, { url: PUBLIC_TARGET });
        expectNoCredentialLeak(key, requests, outbound, [baseURL + '/']);
        expectRequestCount(requests, outbound, 0);
        expectAbsent(result, key);
      });
    },
  );
}

export async function runUpstreamFailureCredentialIsolation() {
  const secret = 'fixture-upstream-secret';
  await withHostToolRuntime(
    {
      pluginConfig: cloudConfig('tavily', 'https://api.tavily.com', KEY_ENVS.tavily),
      dshWebConfig: { searchProvider: 'tavily', fetchProvider: 'tavily' },
      fixtures: [
        {
          url: 'https://api.tavily.com/search',
          method: 'POST',
          status: 500,
          body: 'upstream echoed ' + secret,
        },
      ],
    },
    async ({ tools, requests, outbound }) => {
      await withEnvValues({ [KEY_ENVS.tavily]: secret }, async () => {
        const result = await expectPublicToolFailure(tools.web_search, { queries: ['fixture'], maxResults: 2 });
        expectAbsent(result, secret);
        expectAbsent(result, 'upstream echoed');
        assert.equal(requests.length, 1);
        assert.ok(requests[0]?.headers.get('authorization')?.includes(secret));
        assert.equal(outbound.length, 1);
      });
    },
  );
}
