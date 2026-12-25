import { expect, test } from 'e2e';
import { CloudFetchGuard } from '../src/cloudPolicy.ts';
import { requestJSON } from '../src/http.ts';
import { TinyFishProvider } from '../src/providers/tinyfish.ts';
import { crawl4aiProvider } from '../src/providers/crawl4ai.ts';
import { ZhihuProvider, ZhihuSiteProvider } from '../src/providers/zhihu.ts';
import { ExaProvider, type ExaRouterSettings } from '../src/providers/exa.ts';
import { FirecrawlProvider } from '../src/providers/firecrawl.ts';
import { TavilyProvider } from '../src/providers/tavily.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

async function rejectionOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected promise to reject');
}

function providerSettings(provider: string, baseURL: string): Record<string, unknown> {
  return {
    ...DEFAULT_SETTINGS,
    requestTimeoutMs: 5_000,
    [provider]: {
      ...(DEFAULT_SETTINGS as unknown as Record<string, Record<string, unknown>>)[provider],
      enabled: true,
      baseURL,
      fetchBaseURL: baseURL,
      networkMode: 'host',
      searchMode: 'global',
    },
  };
}

interface CapturedCall {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

async function withMockedFetch(
  responseFor: (call: CapturedCall) => { status?: number; body: unknown },
  run: (calls: CapturedCall[]) => Promise<void>,
): Promise<void> {
  const calls: CapturedCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string> | Headers; body?: unknown }) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request).url);
    const rawHeaders = init?.headers ?? {};
    const headers: Record<string, string> = {};
    if (rawHeaders instanceof Headers)
      rawHeaders.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    else for (const [key, value] of Object.entries(rawHeaders)) headers[key.toLowerCase()] = String(value);
    const call = { url, headers, body: typeof init?.body === 'string' ? init.body : '' };
    calls.push(call);
    const spec = responseFor(call);
    return new Response(typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body), {
      status: spec.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

test.describe('网络与凭据审计补充回归', { platforms: ['node'], tags: ['audit-network-providers', 'smoke'] }, () => {
  test('非法协议与私网地址保持不同错误码，不把统一 rejection 当作契约', async () => {
    for (const url of ['not-a-url', 'ftp://example.com/file']) {
      expect(hasCode(await rejectionOf(() => requestJSON(url, { networkMode: 'direct', timeoutMs: 1_000 })), 'WEB_INVALID_URL')).toBe(true);
    }
    expect(
      hasCode(
        await rejectionOf(() => requestJSON('http://127.0.0.1:9/private', { networkMode: 'direct', timeoutMs: 1_000 })),
        'WEB_PRIVATE_URL',
      ),
    ).toBe(true);
  });

  test('带可见正文的客户端脚本壳仍被识别为脚本壳', async () => {
    const guard = new CloudFetchGuard<
      { url: string },
      { url: string; statusCode: number; body: { kind: 'html' | 'text'; content: string }; truncated: boolean }
    >({
      settings: () => ({ keenable: { enabled: true, fetchEnabled: true } }),
      lookup: async () => [{ address: '203.0.113.10', family: 4 }],
    });
    const context = { provider: 'keenable', capability: 'fetch' as const, request: { url: 'https://example.com/article' }, settings: {} };
    const decision = await guard.begin(context);
    expect('permit' in decision).toBe(true);
    if (!('permit' in decision)) return;
    const error = await rejectionOf(() =>
      guard.commit(
        decision.permit,
        {
          url: 'https://example.com/article',
          statusCode: 200,
          body: {
            kind: 'html',
            content:
              '<html><body><div id="root"><p>client rendered application placeholder content for shell check</p></div><script>window.__INITIAL_STATE__ = {}</script></body></html>',
          },
          truncated: false,
        },
        context,
      ),
    );
    expect(hasCode(error, 'WEB_INVALID_RESPONSE')).toBe(true);
  });

  test('非官方 provider 端点拒绝请求时给出明确凭据错误码', async () => {
    const key = 'audit-isolation-key';
    const tiny = new TinyFishProvider({
      settings: () => providerSettings('tinyfish', 'http://127.0.0.1:9') as never,
      resolveKey: async () => key,
    });
    const crawl = new crawl4aiProvider({
      settings: () => providerSettings('crawl4ai', 'http://127.0.0.1:9') as never,
      resolveKey: async () => key,
    });
    const zhihu = new ZhihuProvider({
      settings: () => providerSettings('zhihu', 'http://127.0.0.1:9') as never,
      resolveKey: async () => key,
    });
    const zhihuSite = new ZhihuSiteProvider({
      settings: () => providerSettings('zhihu', 'http://127.0.0.1:9') as never,
      resolveKey: async () => key,
    });
    for (const attempt of [
      () => tiny.search({ query: 'test' }),
      () => tiny.fetch({ url: 'https://example.com/a' }),
      () => crawl.search({ query: 'test' }),
      () => crawl.fetch({ url: 'https://example.com/a' }),
      () => zhihu.search({ query: 'test' }),
      () => zhihuSite.search({ query: 'test' }),
    ]) {
      expect(hasCode(await rejectionOf(attempt), 'WEB_PROVIDER_CREDENTIAL_MISSING')).toBe(true);
    }
  });

  test('Tavily 401 与 402 保留 HTTP 分类且错误消息脱敏', async () => {
    const key = 'audit-tavily-secret';
    for (const [status, expected] of [
      [401, 'WEB_PROVIDER_ERROR'],
      [402, 'WEB_PROVIDER_ERROR'],
    ] as const) {
      await withMockedFetch(
        () => ({ status, body: { error: `failure ${key}` } }),
        async () => {
          const provider = new TavilyProvider({
            settings: () => providerSettings('tavily', 'https://api.tavily.com') as never,
            resolveKey: async () => key,
            apiKey: key,
          });
          const error = await rejectionOf(() => provider.search({ query: 'test' }));
          expect(hasCode(error, expected)).toBe(true);
          expect(String((error as Error).message)).toContain(`HTTP ${status}`);
          expect(String((error as Error).message)).not.toContain(key);
        },
      );
    }
  });

  test('Exa 非官方 baseURL 的 MCP 请求不携带已配置 Key', async () => {
    const key = 'audit-exa-secret';
    await withMockedFetch(
      () => ({ body: { results: [] } }),
      async (calls) => {
        const provider = new ExaProvider({
          settings: () => ({
            ...providerSettings('exa', 'https://api.exa.ai.evil.example'),
            requestTimeoutMs: DEFAULT_SETTINGS.requestTimeoutMs,
            maxSnippetChars: DEFAULT_SETTINGS.maxSnippetChars,
            maxFetchChars: DEFAULT_SETTINGS.maxFetchChars,
            exa: {
              ...DEFAULT_SETTINGS.exa,
              enabled: true,
              baseURL: 'https://api.exa.ai.evil.example',
              networkMode: 'host',
            } satisfies ExaRouterSettings['exa'],
          }),
          resolveKey: async () => key,
          apiKey: key,
        });
        await provider.search({ query: 'test' }).then(
          () => false,
          () => true,
        );
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.every((call) => call.url.startsWith('https://mcp.exa.ai/'))).toBe(true);
        expect(JSON.stringify(calls.map((call) => call.headers))).not.toContain(key);
        expect(calls.map((call) => call.body).join('\n')).not.toContain(key);
      },
    );
  });

  test('Firecrawl 空正文使用明确无效响应错误码', async () => {
    await withMockedFetch(
      () => ({ body: { success: true, data: { markdown: '   ', metadata: { statusCode: 200 } } } }),
      async () => {
        const provider = new FirecrawlProvider({
          settings: () => providerSettings('firecrawl', 'https://api.firecrawl.dev') as never,
          resolveKey: async () => 'audit-firecrawl-key',
          apiKey: 'audit-firecrawl-key',
        });
        expect(hasCode(await rejectionOf(() => provider.fetch({ url: 'https://example.com/doc' })), 'WEB_INVALID_RESPONSE')).toBe(true);
      },
    );
  });
});
