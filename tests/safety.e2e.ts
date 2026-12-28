import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { expect, test } from 'e2e';
import * as fc from 'fast-check';
import { Context, ValidationError } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { applyWebFetchTool, applyWebSearchTool } from '@deepseek-ai/dsh-tool-web';
import { apply, name } from '../src/index.ts';
import { startNetworkFixtureServer, type NetworkFixtureServer } from './agent-eval/network.ts';
import type { FixtureRule } from './agent-eval/types.ts';

const plugin = { name, apply };

interface RegisteredProvider {
  readonly id: string;
  available?(): boolean;
}

async function createConfigHost() {
  const root = new Context();
  const search: RegisteredProvider[] = [];
  const fetch: RegisteredProvider[] = [];
  await root.plugin(
    {
      name: 'config-loading-fixture',
      apply(ctx: unknown) {
        const provide = (ctx as { provide(name: string, value: unknown): void }).provide.bind(ctx);
        provide('credentials', { resolve: async () => undefined });
        provide('web', {
          config: { searchProvider: { get: () => undefined }, fetchProvider: { get: () => undefined } },
          registerSearchProvider(provider: RegisteredProvider) {
            search.push(provider);
          },
          registerFetchProvider(provider: RegisteredProvider) {
            fetch.push(provider);
          },
        });
        provide('tools', { get: () => undefined });
        provide('systemPrompt', { getSectionOrder: () => 100, section: () => undefined });
      },
    } as never,
    {} as never,
  );
  return { root, search, fetch };
}

async function sentCredential(baseURL: string) {
  const original = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = async (url, init) => {
    sent.push(JSON.stringify([String(url), Array.from(new Headers(init?.headers)), init?.body]));
    return Response.json({ results: [] });
  };
  try {
    const providers: RegisteredSearchProvider[] = [];
    apply(
      {
        credentials: { resolve: async () => ({ value: 'fixture-credential' }) },
        get: () => undefined,
        inject: () => undefined,
        web: {
          registerFetchProvider: () => undefined,
          registerSearchProvider: (provider: RegisteredSearchProvider) => providers.push(provider),
        },
      } as never,
      {
        anysearchEnabled: false,
        keenableEnabled: false,
        exaEnabled: false,
        firecrawlEnabled: false,
        tinyfishEnabled: false,
        crawl4aiEnabled: false,
        zhihuEnabled: false,
        httpEnabled: false,
        tavilyEnabled: true,
        tavilyApiKeyEnv: 'DSH_E2E_SAFETY_TAVILY_KEY',
        tavilyBaseURL: baseURL,
        tavilyNetworkMode: 'host',
        searchMode: 'fast',
        intentRouting: false,
        languageRouting: false,
        officialDocsEnabled: false,
        newsFreshnessEnabled: false,
        enrichEnabled: false,
      } as never,
    );
    const provider = providers.find((entry) => entry.id === 'tavily');
    if (provider === undefined) throw new Error('apply did not register Tavily search');
    let rejected = false;
    try {
      await provider.search({ query: 'public reference' });
    } catch {
      rejected = true;
    }
    const credentialSent = sent.some((entry) => entry.includes('fixture-credential'));
    if (baseURL.replace(/\/+$/u, '') === 'https://api.tavily.com') {
      expect(sent.length).toBe(1);
      expect(rejected).toBe(false);
      expect(credentialSent).toBe(true);
    } else {
      expect(sent.length).toBe(0);
      expect(rejected).toBe(true);
      expect(credentialSent).toBe(false);
    }
    return credentialSent;
  } finally {
    globalThis.fetch = original;
  }
}

interface RegisteredFetchProvider {
  readonly id: string;
  fetch(request: { url: string }): Promise<{ statusCode: number; url: string; body: { content: string } }>;
}

interface RegisteredSearchProvider {
  readonly name?: string;
  readonly id: string;
  search(request: { query: string; maxResults?: number }): Promise<{ sources: Array<{ url: string }> }>;
}

interface OutboundNetwork {
  readonly direct: string[];
  readonly cloud: string[];
  readonly requests: Array<{ url: string; body: unknown }>;
}

interface OutboundOptions {
  readonly fetch?: (url: string, init: RequestInit | undefined, network: OutboundNetwork) => Promise<Response>;
}

const WEAK_HTML = '<html><body><div id="root"></div><script src="app.js"></script></body></html>';
const PUBLIC_FETCH_BASE = 'https://93.184.216.34';
const PUBLIC_ARTICLE = 'Public article covering web privacy and confidentiality of authenticated requests and safe cloud extraction.';

async function withOutbound(options: OutboundOptions, run: (network: OutboundNetwork) => Promise<void>) {
  const previousPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  const previousAnySearch = process.env.ANYSEARCH_API_KEY;
  const previousExa = process.env.EXA_API_KEY;
  const originalFetch = globalThis.fetch;
  const originalHttp = http.request;
  const originalHttps = https.request;
  const network: OutboundNetwork = { direct: [], cloud: [], requests: [] };
  const directResponse = () =>
    Object.assign(Readable.from([Buffer.from(WEAK_HTML)]), {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  try {
    delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    delete process.env.ANYSEARCH_API_KEY;
    delete process.env.EXA_API_KEY;
    http.request = ((_options: http.RequestOptions, callback: (message: unknown) => void) => {
      network.direct.push('http');
      queueMicrotask(() => callback(directResponse()));
      const request = {
        on() {
          return request;
        },
        end: () => undefined,
      };
      return request;
    }) as unknown as typeof http.request;
    https.request = ((_options: https.RequestOptions, callback: (message: unknown) => void) => {
      network.direct.push('http');
      queueMicrotask(() => callback(directResponse()));
      const request = {
        on() {
          return request;
        },
        end: () => undefined,
      };
      return request;
    }) as unknown as typeof https.request;
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      network.cloud.push(url);
      network.requests.push({ url, body });
      if (options.fetch === undefined) throw new Error('Unexpected outbound request: ' + url);
      return options.fetch(url, init, network);
    };
    await run(network);
  } finally {
    globalThis.fetch = originalFetch;
    http.request = originalHttp;
    https.request = originalHttps;
    if (previousPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousPrivate;
    if (previousAnySearch === undefined) delete process.env.ANYSEARCH_API_KEY;
    else process.env.ANYSEARCH_API_KEY = previousAnySearch;
    if (previousExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = previousExa;
  }
}

function registerHost(
  config: object,
  resolve: () => Promise<{ value: string } | undefined>,
): { fetch?: RegisteredFetchProvider; search?: RegisteredSearchProvider } {
  const fetchers = new Map<string, RegisteredFetchProvider>();
  const searchers = new Map<string, RegisteredSearchProvider>();
  apply(
    {
      credentials: { resolve },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerFetchProvider: (provider: RegisteredFetchProvider) => fetchers.set(provider.id, provider),
        registerSearchProvider: (provider: RegisteredSearchProvider) => searchers.set(provider.id, provider),
      },
    } as never,
    config as never,
  );
  return { fetch: fetchers.get('auto'), search: searchers.get('auto') };
}

const disabledHostProviders = {
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
} as const;

const hostFetchConfig = {
  ...disabledHostProviders,
  httpEnabled: true,
  anysearchEnabled: true,
  anysearchFetchEnabled: true,
  anysearchSearchEnabled: false,
  anysearchNetworkMode: 'host',
  fetchOrder: 'http,anysearch',
  cleanFetchOrder: 'http,anysearch',
  fetchMode: 'fast',
  fetchViaHostProxy: false,
  minDirectHtmlChars: 2048,
  fetchCacheTtlMs: 600_000,
  fetchCacheMaxEntries: 100,
  enrichEnabled: false,
  officialDocsEnabled: false,
  languageRouting: false,
} as const;

const hostSearchConfig = {
  ...disabledHostProviders,
  anysearchEnabled: true,
  anysearchSearchEnabled: true,
  anysearchFetchEnabled: false,
  anysearchNetworkMode: 'host',
  httpEnabled: false,
  searchMode: 'quality',
  qualityMaxEngines: 1,
  languageRouting: false,
  officialDocsEnabled: true,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  searchCacheTtlMs: 600_000,
  searchCacheMaxEntries: 100,
} as const;

async function resolveInHost(reference: string) {
  const references: unknown[] = [];
  const providers: { id: string; search(request: { query: string }): Promise<unknown> }[] = [];
  apply(
    {
      credentials: {
        resolve: async (ref: unknown) => {
          references.push(ref);
          return { value: 'fixture-credential' };
        },
      },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: { registerSearchProvider: (p: (typeof providers)[number]) => providers.push(p), registerFetchProvider: () => undefined },
    } as never,
    { tavilyEnabled: true, tavilyApiKeyEnv: reference, tavilyNetworkMode: 'host' } as never,
  );
  const provider = providers.find((p) => p.id === 'tavily');
  if (!provider) throw new Error('missing Tavily provider');
  const original = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = async (_, init) => {
    sent.push(new Headers(init?.headers).get('authorization') ?? '');
    return Response.json({ results: [] });
  };
  try {
    await provider.search({ query: 'integration reference' });
    return { references, sent };
  } finally {
    globalThis.fetch = original;
  }
}

test.describe('实际出网与凭据边界', { platforms: ['node'], tags: ['smoke', 'safety'] }, () => {
  test(
    '实际请求仅向官方端点发送凭据， 仅放行官方 origin 与尾随斜杠，伪装/追加路径/查询/非 HTTPS 一律拒绝',
    { tags: ['smoke'] },
    async () => {
      const hostile = [
        'https://api.tavily.com.evil.example',
        'https://evil.example/?next=https://api.tavily.com',
        'https://api.tavily.com@evil.example/',
        'http://api.tavily.com',
        'https://sub.api.tavily.com',
        'https://127.0.0.1:8080',
      ];
      for (const baseURL of hostile) expect(await sentCredential(baseURL)).toBe(false);
      await fc.assert(
        fc.property(fc.nat({ max: 5 }), async (slashes) => {
          expect(await sentCredential('https://api.tavily.com' + '/'.repeat(slashes))).toBe(true);
        }),
      );
      await fc.assert(
        fc.property(fc.webPath(), fc.stringMatching(/^[a-z0-9-]{2,15}$/), async (path, label) => {
          for (const baseURL of [
            `https://api.tavily.com/${path}`,
            `https://api.tavily.com.${label}.example`,
            `https://api.tavily.com?x=${label}`,
          ]) {
            if (baseURL.replace(/\/+$/u, '') === 'https://api.tavily.com') return;
            expect(await sentCredential(baseURL)).toBe(false);
          }
        }),
      );
      await fc.assert(
        fc.property(fc.domain(), fc.integer({ min: 1, max: 65535 }), async (domain, port) => {
          if (domain.toLowerCase() === 'api.tavily.com') return;
          expect(await sentCredential(`https://${domain}:${port}`)).toBe(false);
        }),
      );
    },
  );

  test('抓取路由对回环、RFC1918、链路本地与 IPv6 本机全部拦截', async () => {
    await withOutbound({}, async (network) => {
      const { fetch } = registerHost(hostFetchConfig, async () => undefined);
      if (fetch === undefined) throw new Error('apply did not register auto fetch provider');
      await fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 255 }),
          fc.integer({ min: 0, max: 255 }),
          fc.integer({ min: 0, max: 255 }),
          async (b, c, d) => {
            for (const addr of [`10.${b}.${c}.${d}`, `192.168.${c}.${d}`, `127.${b}.${c}.${d}`]) {
              await assert.rejects(fetch.fetch({ url: `http://${addr}/x` }));
            }
            if (b >= 16 && b <= 31) {
              await assert.rejects(fetch.fetch({ url: `http://172.${b}.${c}.${d}/` }));
            }
          },
        ),
      );
      for (const addr of ['127.0.0.1', 'localhost', '[::1]', '169.254.1.1']) {
        await assert.rejects(fetch.fetch({ url: `http://${addr}/` }));
      }
      assert.deepEqual(network.direct, []);
      assert.deepEqual(network.cloud, []);
    });
  });
  test('直接验证未向云端发送私网字面量、用户信息、敏感签名参数与片段', { tags: ['smoke'] }, async () => {
    const bad = [
      'http://127.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.1.2.3/',
      'http://192.168.1.10/',
      'http://[::1]/',
      'https://user:pass@203.0.113.42/doc',
      PUBLIC_FETCH_BASE + '/doc#section',
      PUBLIC_FETCH_BASE + '/doc?access_token=abc123',
      PUBLIC_FETCH_BASE + '/doc?api_key=xyz',
      'file:///etc/passwd',
    ];
    await withOutbound(
      {
        fetch: async (url, init) => {
          if (url !== 'https://api.anysearch.com/v1/extract') throw new Error('Unexpected outbound request: ' + url);
          const payload = JSON.parse(String(init?.body)) as { url?: string };
          if (typeof payload.url !== 'string') throw new Error('missing extract URL');
          return Response.json({ code: 0, data: { url: payload.url, title: 'Public article', content: PUBLIC_ARTICLE } });
        },
      },
      async (network) => {
        for (const url of bad) {
          network.direct.length = 0;
          network.cloud.length = 0;
          network.requests.length = 0;
          const { fetch } = registerHost(hostFetchConfig, async () => undefined);
          if (fetch === undefined) throw new Error('apply did not register auto fetch provider');
          await assert.rejects(fetch.fetch({ url }));
          assert.deepEqual(network.direct, url.startsWith(PUBLIC_FETCH_BASE + '/') ? ['http'] : []);
          assert.deepEqual(network.cloud, []);
          assert.deepEqual(network.requests, []);
        }
        network.direct.length = 0;
        network.cloud.length = 0;
        network.requests.length = 0;
        const { fetch } = registerHost(hostFetchConfig, async () => undefined);
        if (fetch === undefined) throw new Error('apply did not register auto fetch provider');
        const publicUrl = PUBLIC_FETCH_BASE + '/search';
        const result = await fetch.fetch({ url: publicUrl });
        assert.equal(result.statusCode, 200);
        assert.match(result.body.content, /Public article/u);
        assert.deepEqual(network.direct, ['http']);
        assert.deepEqual(network.cloud, ['https://api.anysearch.com/v1/extract']);
        assert.deepEqual(network.requests, [{ url: 'https://api.anysearch.com/v1/extract', body: { url: publicUrl } }]);
      },
    );
  });

  test('宿主仅解析有效引用，拒绝向凭据服务转发非法名称', async () => {
    for (const name of ['DSH_E2E_VALID_KEY', '  DSH_E2E_VALID_KEY  ']) {
      const result = await resolveInHost(name);
      expect(JSON.stringify(result.references)).toContain('DSH_E2E_VALID_KEY');
      expect(result.sent).toEqual(['Bearer fixture-credential']);
    }
    for (const name of ['', '1BAD', 'bad-name', 'bad name', 'BAD;NAME', 'BAD=NAME', 'KEY:1', '../../etc/passwd']) {
      const result = await resolveInHost(name);
      expect(result.references).toEqual([]);
      expect(result.sent).toEqual(['']);
    }
  });
  test('搜索结果保留真实官方链接优先级并合并锚点重复项', async () => {
    const official = 'https://nodejs.org/api/fs.html';
    let results: Array<{ url: string; title: string; snippet: string }> = [];
    let iteration = 0;
    await withOutbound(
      {
        fetch: async (url) => {
          if (url !== 'https://api.anysearch.com/v1/search') throw new Error('Unexpected outbound request: ' + url);
          return Response.json({ code: 0, data: { results } });
        },
      },
      async (network) => {
        const { search } = registerHost(hostSearchConfig, async () => ({ value: 'fixture-search-key' }));
        if (search === undefined) throw new Error('apply did not register auto search provider');
        await fc.assert(
          fc.property(fc.webPath(), fc.stringMatching(/^[a-z0-9-]{3,15}$/), async (path, label) => {
            const fake = `https://nodejs.org.${label}.example${path}`;
            const good = `https://nodejs.org${path.startsWith('/') ? path : '/' + path}`;
            results = [fake, good, official, official + '#top', 'https://nodejs.org/docs/v18/api/fs.html'].map((url, index) => ({
              url,
              title: 'Node.js FS reference ' + index,
              snippet: 'File system documentation and examples.',
            }));
            iteration += 1;
            const response = await search.search({ query: `Node.js fs 官方文档 ${iteration}`, maxResults: 10 });
            const urls = response.sources.map((source) => source.url);
            assert.ok(urls[0]?.startsWith('https://nodejs.org/'));
            assert.equal(urls.filter((url) => url.split('#')[0] === official).length, 1);
            assert.ok(!urls[0]?.includes('/docs/v18/'));
          }),
        );
        assert.deepEqual(network.direct, []);
        assert.ok(network.cloud.length > 0);
        assert.ok(network.cloud.every((url) => url === 'https://api.anysearch.com/v1/search'));
      },
    );
  });
});

test.describe('官方端点与凭据防泄露护栏', { platforms: ['node'], tags: ['safety'] }, () => {
  test('插件 apply 在凭据服务故障时依然完成全部 provider 注册（大门不被锁死）', { tags: ['smoke'] }, () => {
    const search: string[] = [];
    const fetchP: string[] = [];
    const warnings: string[] = [];
    const ctx = {
      credentials: {
        async resolve() {
          throw new Error('credentials service down');
        },
      },
      get(name: string) {
        if (name === 'profileContext') throw new Error('profile context unavailable');
        return undefined;
      },
      logger() {
        return { warn: (m: string) => warnings.push(m), debug: () => undefined };
      },
      web: {
        registerSearchProvider(provider: { id: string }) {
          search.push(provider.id);
        },
        registerFetchProvider(provider: { id: string }) {
          fetchP.push(provider.id);
        },
      },
      inject(_deps: string[], _cb: unknown) {},
    };
    const missingRef = 'DSH_REACH_TEST_MISSING_ENV_9F3C2A';
    apply(ctx as never, { tavilyEnabled: true, tavilyApiKeyEnv: missingRef } as never);
    expect(search.length).toBeGreaterThanOrEqual(8);
    expect(search).toContain('auto');
    expect(fetchP.length).toBeGreaterThanOrEqual(7);
    expect(fetchP).toContain('auto');
  });
});

test.describe('配置解析与结果契约', { platforms: ['node'], tags: ['logic', 'smoke'] }, () => {
  test('公开插件加载拒绝非法布尔、负数与未知枚举，合法配置由宿主校验并注册默认来源', async () => {
    for (const bad of [
      { tavilyEnabled: 'not-boolean' },
      { searchMode: 'not-a-mode' },
      { fastMaxFallbacks: -5 },
      { qualityMaxEngines: 0 },
      { enrichTopN: 'abc' },
    ]) {
      const host = await createConfigHost();
      let failure: unknown;
      try {
        await host.root.plugin(plugin as never, bad as never);
      } catch (error) {
        failure = error;
      }
      expect(failure instanceof ValidationError).toBe(true);
      expect(host.search).toEqual([]);
      expect(host.fetch).toEqual([]);
    }
    const host = await createConfigHost();
    const fiber = host.root.plugin(plugin as never, { fastMaxFallbacks: 0, searchMode: 'fast' } as never);
    try {
      await fiber;
      expect(host.search.map((provider) => provider.id)).toContain('auto');
      expect(host.fetch.map((provider) => provider.id)).toContain('auto');
      expect(host.search.find((provider) => provider.id === 'tavily')?.available?.()).toBe(true);
    } finally {
      await fiber.dispose();
    }
  });
});
