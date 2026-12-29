import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { applyWebSearchTool } from '@deepseek-ai/dsh-tool-web';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import { expect, test } from 'e2e';
import { apply, Config, inject, name } from '../src/index.ts';
import type { FixtureRule } from './agent-eval/types.ts';
import { startNetworkFixtureServer, type NetworkFixtureServer } from './agent-eval/network.ts';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

interface CapturedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: string;
}

interface HostToolResult {
  readonly isError?: boolean;
  readonly error?: {
    readonly message?: string;
    readonly info?: { readonly code?: string };
  };
}

interface StructuredSearchHost {
  readonly result: HostToolResult;
  readonly requests: CapturedCall[];
  readonly outbound: NetworkFixtureServer['records'];
}

const disabledProviders = {
  httpEnabled: false,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  searchMode: 'fast',
  fetchMode: 'fast',
  fastMaxFallbacks: 0,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
};

async function withKey<T>(name: string, value: string | undefined, run: () => Promise<T>): Promise<T> {
  const names = [name, ...Array.from({ length: 7 }, (_, index) => `${name}_${index + 2}`)];
  const previous = names.map((slotName) => process.env[slotName]);
  for (const [index, slotName] of names.entries()) {
    const key = index === 0 ? value : undefined;
    if (key === undefined) delete process.env[slotName];
    else process.env[slotName] = key;
  }
  try {
    return await run();
  } finally {
    for (const [index, slotName] of names.entries()) {
      const key = previous[index];
      if (key === undefined) delete process.env[slotName];
      else process.env[slotName] = key;
    }
  }
}

function withoutKey(calls: readonly CapturedCall[], key: string): boolean {
  return calls.every((call) => !JSON.stringify(Array.from(call.headers)).includes(key) && !call.body.includes(key));
}

async function withStructuredSearchHost(
  pluginConfig: Record<string, unknown>,
  fixtures: readonly FixtureRule[],
): Promise<StructuredSearchHost> {
  const originalFetch = globalThis.fetch;
  const root = new Context();
  let fixture: NetworkFixtureServer | undefined;
  let fixtureFetch = originalFetch;
  const requests: CapturedCall[] = [];
  try {
    fixture = await startNetworkFixtureServer(fixtures);
    fixtureFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: input instanceof Request ? input.url : String(input),
        method: init?.method ?? (input instanceof Request ? input.method : 'GET'),
        headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)),
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return fixtureFetch(input, init);
    }) as typeof fetch;
    const agent = {
      id: 'provider-error-agent',
      model: { current: () => ({ provider: 'e2e' }) },
      session: { requestContext: () => ({ provider: 'e2e' }) },
    };
    await root.plugin(
      {
        name: 'provider-error-host-fixture',
        apply(ctx: unknown) {
          const provide = (ctx as { provide(name: string, value: unknown): void }).provide.bind(ctx);
          provide('systemPrompt', {
            tools: () => undefined,
            section: () => () => undefined,
            getSectionOrder: () => 100,
          });
          provide('credentials', { resolve: async () => undefined });
          provide('agents', {
            list: () => [agent],
            get: (id: string) => (id === agent.id ? agent : undefined),
          });
        },
      } as never,
      {} as never,
    );
    await root.plugin(ToolsService);
    root.tools.setRoot(new NativeToolRegistry());
    await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
    await root.plugin({ name, Config, inject, apply } as never, pluginConfig as never);
    applyWebSearchTool(root, 10, 10, 4000, 30000, () => false);
    await root.serial('agent/created' as never, { agent } as never);
    const outcome = await root.tools.execute({
      calls: [
        {
          type: 'tool-call',
          id: 'provider-error-call' as never,
          name: 'web_search',
          arguments: JSON.stringify({ queries: ['test'] }),
        },
      ],
      signal: new AbortController().signal,
      agent: agent as never,
    });
    const [firstResult] = outcome.results;
    const result = firstResult?.result as HostToolResult | undefined;
    if (result === undefined) throw new Error('web_search did not return a host tool result');
    return { result, requests, outbound: fixture.records };
  } finally {
    try {
      await root.fiber.dispose();
    } finally {
      globalThis.fetch = fixtureFetch;
      try {
        await fixture?.close();
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  }
}

test.describe('Provider 公开接口与 Key 出网边界', { platforms: ['node'], tags: ['providers'] }, () => {
  test('Tavily 官方端点携带 Key 并映射结果，非官方 baseURL 不发送 Key', { tags: ['smoke'] }, async () => {
    const keyEnv = 'DSH_E2E_TAVILY_KEY';
    const fakeKey = 'tvly-fake-key-0123456789abcdef';
    const tavilyResponse = {
      answer: 'TypeScript 4.9 introduced satisfies',
      results: [
        {
          url: 'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html',
          title: 'TypeScript 4.9 Release Notes',
          content: 'TypeScript 4.9 introduces the satisfies operator for type checking expressions.',
        },
      ],
    };
    await withKey(keyEnv, fakeKey, async () => {
      await withPublicToolRuntime(
        {
          pluginConfig: {
            ...disabledProviders,
            tavilyEnabled: true,
            tavilyApiKeyEnv: keyEnv,
            tavilyBaseURL: 'https://api.tavily.com',
            tavilyNetworkMode: 'host',
            tavilyIncludeAnswer: false,
          },
          fixtures: [{ urlPrefix: 'https://api.tavily.com/', method: 'POST', body: tavilyResponse }],
        },
        async ({ execute, requests }) => {
          const result = await execute('web_search', { queries: ['typescript satisfies'], maxResults: 5 });
          expect(requests).toHaveLength(1);
          expect(requests[0]?.url).toContain('https://api.tavily.com/');
          expect(JSON.stringify(Array.from(requests[0]?.headers ?? []))).toContain(fakeKey);
          expect(requests[0]?.body.includes(fakeKey)).toBe(false);
          expect(result).toContain('TypeScript 4.9 Release Notes');
          expect(result).toContain('typescriptlang.org');
        },
      );
      await withPublicToolRuntime(
        {
          pluginConfig: {
            ...disabledProviders,
            tavilyEnabled: true,
            tavilyApiKeyEnv: keyEnv,
            tavilyBaseURL: 'https://api.tavily.com.evil.example',
            tavilyNetworkMode: 'host',
            tavilyIncludeAnswer: false,
          },
          fixtures: [{ urlPrefix: 'https://api.tavily.com.evil.example/', method: 'POST', body: tavilyResponse }],
        },
        async ({ execute, requests, runtime }) => {
          const result = await execute('web_search', { queries: ['typescript satisfies'], maxResults: 5 });
          expect(result.startsWith('Error:')).toBe(true);
          expect(result).toContain('official endpoint required');
          expect(result.includes(fakeKey)).toBe(false);
          expect(requests).toHaveLength(0);
          expect(runtime.outbound).toHaveLength(0);
        },
      );
    });
  });

  test('Tavily fetch returns extracted body and failed upstream requests do not echo credentials', async () => {
    const keyEnv = 'DSH_E2E_TAVILY_KEY';
    const secretKey = 'tvly-ULTRA-SECRET-KEY-99887766';
    await withKey(keyEnv, secretKey, async () => {
      await withPublicToolRuntime(
        {
          pluginConfig: {
            ...disabledProviders,
            tavilyEnabled: true,
            tavilyApiKeyEnv: keyEnv,
            tavilyBaseURL: 'https://api.tavily.com',
            tavilyNetworkMode: 'host',
            fetchOrder: 'tavily',
            cleanFetchOrder: 'tavily',
          },
          fixtures: [
            {
              urlIncludes: '/extract',
              method: 'POST',
              body: {
                results: [
                  {
                    url: 'https://example.com/a',
                    raw_content: 'Hello **world**\n\n body text content here with enough visible detail for the cloud fetch safety check',
                  },
                ],
                failed_results: [],
              },
            },
          ],
        },
        async ({ execute, requests }) => {
          const page = await execute('web_fetch', { url: 'https://example.com/a' });
          expect(requests).toHaveLength(1);
          expect(requests[0]?.url).toContain('/extract');
          expect(page).toContain('world');
          expect(page).toContain('body text content here');
        },
      );
      for (const status of [401, 402]) {
        const upstreamBody = `upstream-private-body-${status}`;
        const { result, requests, outbound } = await withStructuredSearchHost(
          {
            ...disabledProviders,
            tavilyEnabled: true,
            tavilyApiKeyEnv: keyEnv,
            tavilyBaseURL: 'https://api.tavily.com',
            tavilyNetworkMode: 'host',
          },
          [{ url: 'https://api.tavily.com/search', method: 'POST', status, body: { error: `${upstreamBody} ${secretKey}` } }],
        );
        const message = result.error?.message ?? '';
        assert.equal(result.isError, true);
        assert.equal(result.error?.info?.code, 'WEB_PROVIDER_ERROR');
        assert.equal(message.includes(`HTTP ${status}`), true);
        assert.equal(message.includes('Check the API key and permissions'), status === 401);
        assert.equal(message.includes('Check the account credits or quota'), status === 402);
        assert.equal(requests.length, 1);
        assert.equal(requests[0]?.url, 'https://api.tavily.com/search');
        assert.equal(requests[0]?.method, 'POST');
        assert.equal(requests[0]?.headers.get('authorization'), `Bearer ${secretKey}`);
        assert.equal(requests[0]?.body.includes(secretKey), false);
        assert.equal(outbound.length, 1);
        assert.equal(outbound[0]?.target, 'https://api.tavily.com/search');
        assert.equal(outbound[0]?.matched, true);
        const serializedResult = JSON.stringify(result);
        assert.equal(serializedResult.includes(secretKey), false);
        assert.equal(serializedResult.includes(upstreamBody), false);
      }
    });
  });

  test('Keenable public and authenticated search and fetch use their respective host routes', async () => {
    const keyEnv = 'DSH_E2E_KEENABLE_KEY';
    const pageURL = 'https://developer.mozilla.org/en-US/docs/Web/JavaScript';
    const response = { results: [{ url: pageURL, title: 'MDN JS', content: 'JavaScript reference documentation content' }] };
    for (const apiKey of [undefined, 'keenable-test-key']) {
      await withKey(keyEnv, apiKey, async () => {
        await withPublicToolRuntime(
          {
            pluginConfig: {
              ...disabledProviders,
              keenableEnabled: true,
              keenableApiKeyEnv: keyEnv,
              keenableBaseURL: 'https://api.keenable.ai',
              keenableNetworkMode: 'host',
              fetchOrder: 'keenable',
              cleanFetchOrder: 'keenable',
            },
            fixtures: [
              { urlIncludes: '/v1/search', method: 'POST', body: response },
              { urlIncludes: '/v1/fetch', method: 'POST', body: response },
            ],
          },
          async ({ execute, requests }) => {
            const search = await execute('web_search', { queries: ['javascript'], maxResults: 3 });
            const page = await execute('web_fetch', { url: pageURL });
            expect(search).toContain('MDN JS');
            expect(page).toContain('JavaScript reference');
            expect(requests).toHaveLength(2);
            const suffix = apiKey === undefined ? '/public' : '';
            expect(requests.map((call) => new URL(call.url).pathname)).toEqual([`/v1/search${suffix}`, `/v1/fetch${suffix}`]);
            for (const call of requests) {
              expect(call.headers.get('x-keenable-title')).toBe('dsh-reach');
              expect(call.headers.get('x-api-key')).toEqual(apiKey ?? null);
              expect(call.headers.get('authorization')).toEqual(null);
              expect(call.body.includes('keenable-test-key')).toBe(false);
            }
          },
        );
      });
    }
  });

  test('Exa sends a configured Key only to the official endpoint and refuses an unofficial host', async () => {
    const keyEnv = 'DSH_E2E_EXA_KEY';
    const fakeExa = 'exa-fake-key-abcdef123456';
    const articleURL = 'https://example.com/article';
    const restResponse = {
      results: [
        {
          url: articleURL,
          title: 'Example',
          text: 'Hello example content with enough visible text for the cloud fetch safety check',
          publishedDate: '2026-01-02',
        },
      ],
    };
    await withKey(keyEnv, fakeExa, async () => {
      await withPublicToolRuntime(
        {
          pluginConfig: {
            ...disabledProviders,
            exaEnabled: true,
            exaApiKeyEnv: keyEnv,
            exaBaseURL: 'https://api.exa.ai',
            exaNetworkMode: 'host',
          },
          fixtures: [{ urlPrefix: 'https://api.exa.ai/', method: 'POST', body: restResponse }],
        },
        async ({ execute, requests }) => {
          const result = await execute('web_search', { queries: ['example'], maxResults: 3 });
          const page = await execute('web_fetch', { url: articleURL });
          expect(result).toContain('Example');
          expect(page).toContain('Hello example content');
          expect(requests).toHaveLength(2);
          expect(requests.map((call) => new URL(call.url).pathname)).toEqual(['/search', '/contents']);
          for (const call of requests) {
            expect(call.url.startsWith('https://api.exa.ai/')).toBe(true);
            expect(JSON.stringify(Array.from(call.headers))).toContain(fakeExa);
            expect(call.body.includes(fakeExa)).toBe(false);
          }
        },
      );
      await withPublicToolRuntime(
        {
          pluginConfig: {
            ...disabledProviders,
            exaEnabled: true,
            exaApiKeyEnv: keyEnv,
            exaBaseURL: 'https://api.exa.ai.evil.example',
            exaNetworkMode: 'host',
          },
          fixtures: [{ urlPrefix: 'https://api.exa.ai.evil.example/', method: 'POST', body: restResponse }],
        },
        async ({ execute, requests, runtime }) => {
          const result = await execute('web_search', { queries: ['example'], maxResults: 3 });
          const page = await execute('web_fetch', { url: articleURL });
          expect(result.startsWith('Error:')).toBe(true);
          expect(page.startsWith('Error:')).toBe(true);
          expect(result.includes(fakeExa)).toBe(false);
          expect(page.includes(fakeExa)).toBe(false);
          expect(requests).toHaveLength(0);
          expect(runtime.outbound).toHaveLength(0);
        },
      );
    });
  });

  test('Exa HTTP 错误只产生一次用户请求，隐藏凭据并保留可见失败', async () => {
    const keyEnv = 'DSH_E2E_EXA_KEY';
    const secret = 'exa-rest-secret';
    await withKey(keyEnv, secret, async () => {
      for (const status of [401, 403, 429, 500]) {
        await withPublicToolRuntime(
          {
            pluginConfig: {
              ...disabledProviders,
              exaEnabled: true,
              exaApiKeyEnv: keyEnv,
              exaBaseURL: 'https://api.exa.ai',
              exaNetworkMode: 'host',
            },
            fixtures: [{ urlIncludes: '/search', method: 'POST', status, body: { error: 'failure ' + secret } }],
          },
          async ({ execute, requests }) => {
            const result = await execute('web_search', { queries: ['test'] });
            expect(requests).toHaveLength(1);
            expect(result.startsWith('Error:')).toBe(true);
            expect(result.includes(secret)).toBe(false);
          },
        );
      }
    });
  });

  test('Exa 无效 contents 响应只产生一次用户请求并返回读取失败', async () => {
    const keyEnv = 'DSH_E2E_EXA_KEY';
    await withKey(keyEnv, 'exa-content-key', async () => {
      for (const body of [{}, { results: 'invalid' }, { results: [] }]) {
        await withPublicToolRuntime(
          {
            pluginConfig: {
              ...disabledProviders,
              exaEnabled: true,
              exaApiKeyEnv: keyEnv,
              exaBaseURL: 'https://api.exa.ai',
              exaNetworkMode: 'host',
            },
            fixtures: [{ url: 'https://api.exa.ai/contents', method: 'POST', body }],
          },
          async ({ execute, requests }) => {
            const result = await execute('web_fetch', { url: 'https://example.com/article' });
            expect(result.startsWith('Error:')).toBe(true);
            expect(requests.map((call) => new URL(call.url).pathname)).toEqual(['/contents']);
          },
        );
      }
      await withPublicToolRuntime(
        {
          pluginConfig: {
            ...disabledProviders,
            exaEnabled: true,
            exaApiKeyEnv: keyEnv,
            exaBaseURL: 'https://api.exa.ai',
            exaNetworkMode: 'host',
          },
          fixtures: [
            {
              url: 'https://api.exa.ai/contents',
              method: 'POST',
              body: { results: [{ url: 'https://evil.example/article', text: 'untrusted' }] },
            },
          ],
        },
        async ({ execute, requests }) => {
          const result = await execute('web_fetch', { url: 'https://example.com/article' });
          expect(result.startsWith('Error:')).toBe(true);
          expect(requests).toHaveLength(1);
        },
      );
    });
  });

  test('并发 Exa 搜索和抓取通过同一公开工具注册独立请求且不建立伪会话', async () => {
    const keyEnv = 'DSH_E2E_EXA_KEY';
    await withKey(keyEnv, 'exa-concurrency-key', async () => {
      await withPublicToolRuntime(
        {
          pluginConfig: {
            ...disabledProviders,
            exaEnabled: true,
            exaApiKeyEnv: keyEnv,
            exaBaseURL: 'https://api.exa.ai',
            exaNetworkMode: 'host',
          },
          fixtures: [
            {
              urlIncludes: '/search',
              method: 'POST',
              body: {
                results: [
                  {
                    url: 'https://example.com/article',
                    title: 'Example',
                    text: 'Example search result with sufficient visible summary text.',
                  },
                ],
              },
            },
            {
              urlIncludes: '/contents',
              bodyIncludes: 'https://example.com/one',
              method: 'POST',
              body: {
                results: [
                  {
                    url: 'https://example.com/one',
                    title: 'Example',
                    text: 'Example fetched body from Exa with enough visible content for one.',
                  },
                ],
              },
            },
            {
              urlIncludes: '/contents',
              bodyIncludes: 'https://example.com/two',
              method: 'POST',
              body: {
                results: [
                  {
                    url: 'https://example.com/two',
                    title: 'Example',
                    text: 'Example fetched body from Exa with enough visible content for two.',
                  },
                ],
              },
            },
          ],
        },
        async ({ execute, requests }) => {
          const results = await Promise.all([
            execute('web_search', { queries: ['first-a'] }),
            execute('web_search', { queries: ['first-b'] }),
            execute('web_search', { queries: ['second-a'] }),
            execute('web_fetch', { url: 'https://example.com/one' }),
            execute('web_fetch', { url: 'https://example.com/two' }),
          ]);
          for (const result of results) expect(result).toContain('Example');
          expect(requests).toHaveLength(5);
          expect(requests.map((call) => new URL(call.url).pathname).sort()).toEqual([
            '/contents',
            '/contents',
            '/search',
            '/search',
            '/search',
          ]);
          for (const call of requests) expect(JSON.stringify(Array.from(call.headers))).toContain('exa-concurrency-key');
        },
      );
    });
  });

  test('TinyFish、Crawl4AI 和 Zhihu 的非官方 host 拒绝 web_search 与 web_fetch 且不出网', async () => {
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
  });

  test('Firecrawl 非官方 host 拒绝出网且不接收 API Key，空提取返回可见失败', async () => {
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
  });

  test('AnySearch sends a Bearer Key only to the official API origin', async () => {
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
  });
});
