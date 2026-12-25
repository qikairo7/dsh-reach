import { expect, test } from 'e2e';
import { TavilyProvider } from '../src/providers/tavily.ts';
import { KeenableProvider } from '../src/providers/keenable.ts';
import { ExaProvider } from '../src/providers/exa.ts';
import { FirecrawlProvider } from '../src/providers/firecrawl.ts';
import { AnySearchProvider } from '../src/providers/anysearch.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';
import { expectRejects } from './support/assert-throws.ts';
import { classifyFailure } from '../src/errors.ts';

interface CapturedCall {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

async function withMockedFetch<T>(
  responseFor: (call: CapturedCall) => { status?: number; body: unknown },
  run: (calls: CapturedCall[]) => Promise<T>,
): Promise<T> {
  const calls: CapturedCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string> | Headers; body?: unknown }) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request).url);
    const rawHeaders = init?.headers ?? {};
    const headers: Record<string, string> = {};
    if (rawHeaders instanceof Headers)
      rawHeaders.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
    else for (const [k, v] of Object.entries(rawHeaders)) headers[k.toLowerCase()] = String(v);
    const call: CapturedCall = { url, headers, body: typeof init?.body === 'string' ? init.body : '' };
    calls.push(call);
    const spec = responseFor(call);
    return new Response(typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body), {
      status: spec.status ?? 200,
      headers: { 'content-type': 'application/json', 'mcp-session-id': 'mock-exa-session' },
    });
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

function baseSettings(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...DEFAULT_SETTINGS,
    requestTimeoutMs: 5000,
    ...overrides,
  };
}

test.describe('Provider 公开接口与 Key 出网边界', { platforms: ['node'], tags: ['providers'] }, () => {
  test('Tavily 在官方端点携带 Key 并映射结果；在非官方 baseURL 绝不发送 Key', { tags: ['smoke'] }, async () => {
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
    await withMockedFetch(
      () => ({ body: tavilyResponse }),
      async (calls) => {
        const official = new TavilyProvider({
          settings: () =>
            baseSettings({
              tavily: {
                enabled: true,
                baseURL: 'https://api.tavily.com',
                apiKeyEnv: 'TAVILY_API_KEY',
                includeAnswer: false,
                networkMode: 'auto',
              },
            }) as never,
          resolveKey: async () => fakeKey,
          apiKey: fakeKey,
        });
        const ok = await official.search({ query: 'typescript satisfies', maxResults: 5 });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe('https://api.tavily.com/search');
        expect(JSON.stringify(calls[0]?.headers)).toContain(fakeKey);
        expect(ok.sources.length).toBeGreaterThanOrEqual(1);
        expect(ok.sources[0]?.url).toContain('typescriptlang.org');

        calls.length = 0;
        const unofficial = new TavilyProvider({
          settings: () =>
            baseSettings({
              tavily: {
                enabled: true,
                baseURL: 'https://api.tavily.com.evil.example',
                apiKeyEnv: 'TAVILY_API_KEY',
                includeAnswer: false,
                networkMode: 'auto',
              },
            }) as never,
          resolveKey: async () => fakeKey,
          apiKey: fakeKey,
        });
        await unofficial.search({ query: 'typescript satisfies', maxResults: 5 });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toContain('api.tavily.com.evil.example');
        expect(JSON.stringify(calls[0]?.headers)).not.toContain(fakeKey);
        expect(calls[0]?.body).not.toContain(fakeKey);
      },
    );
  });

  test('Tavily 抓取、Tavily HTTP 402/401 分类与敏感字段脱敏', async () => {
    const secretKey = 'tvly-ULTRA-SECRET-KEY-99887766';
    const settings = () =>
      baseSettings({ tavily: { enabled: true, baseURL: 'https://api.tavily.com', apiKeyEnv: 'TAVILY_API_KEY', networkMode: 'auto' } });
    await withMockedFetch(
      () => ({
        body: {
          results: [{ url: 'https://example.com/a', raw_content: 'Hello **world** \n\n body text content here' }],
          failed_results: [],
        },
      }),
      async (calls) => {
        const p = new TavilyProvider({ settings: settings as never, resolveKey: async () => secretKey, apiKey: secretKey });
        const page = await p.fetch({ url: 'https://example.com/a' });
        expect(page.body.content.length > 0).toBe(true);
        expect(calls[0]?.url).toContain('/extract');
      },
    );
    for (const [status, expectedClass] of [
      [401, 'auth'],
      [402, 'quota'],
    ] as const) {
      await withMockedFetch(
        () => ({ status, body: { error: `upstream failure echoed ${secretKey}` } }),
        async () => {
          const p = new TavilyProvider({ settings: settings as never, resolveKey: async () => secretKey, apiKey: secretKey });
          let captured: unknown;
          try {
            await p.search({ query: 'test' });
          } catch (e) {
            captured = e;
          }
          expect(captured).toBeDefined();
          expect((captured as { code?: string }).code).toBe('WEB_PROVIDER_ERROR');
          expect(classifyFailure(captured)).toBe(expectedClass);
          expect(String((captured as Error)?.message ?? '')).not.toContain(secretKey);
        },
      );
    }
  });

  test('Keenable 未配置 Key 走公开端点且返回结构化结果', async () => {
    const settings = () => baseSettings({ keenable: { enabled: true, baseURL: 'https://api.keenable.ai', networkMode: 'auto' } });
    await withMockedFetch(
      () => ({
        body: {
          results: [
            {
              url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript',
              title: 'MDN JS',
              content: 'JavaScript reference documentation content',
            },
          ],
        },
      }),
      async (calls) => {
        const p = new KeenableProvider({ settings: settings as never, resolveKey: async () => undefined });
        const res = await p.search({ query: 'javascript', maxResults: 3 });
        expect(res.sources.length).toBeGreaterThanOrEqual(1);
        expect(new URL(calls[0]?.url ?? '').origin).toBe('https://api.keenable.ai');
        const authKeys = Object.keys(calls[0]?.headers ?? {}).filter((k) => k === 'authorization' || k === 'x-api-key');
        expect(authKeys).toEqual([]);
      },
    );
  });

  test('Exa 配置 Key 时只向官方 api.exa.ai 发送 Key；非官方 baseURL 不携带 Key', async () => {
    const fakeExa = 'exa-fake-key-abcdef123456';
    const restResponse = { results: [{ url: 'https://example.com', title: 'Example', text: 'Hello example content' }] };
    const mcpSse = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18"}}\n\n';
    const mcpSearchText = 'Title: Example\nURL: https://example.com\nPublished: N/A\nAuthor: N/A\nHighlights:\nHello example content';
    const mcpResult = (id: number, text: string) =>
      `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } })}\n\n`;
    await withMockedFetch(
      (call) => {
        if (call.url === 'https://mcp.exa.ai/mcp') {
          const body = JSON.parse(call.body) as { id?: number; method?: string };
          if (body.method === 'initialize') return { body: mcpSse };
          if (body.method === 'notifications/initialized') return { body: '' };
          return { body: mcpResult(body.id ?? 2, mcpSearchText) };
        }
        return { body: restResponse };
      },
      async (calls) => {
        const official = new ExaProvider({
          settings: () => baseSettings({ exa: { enabled: true, baseURL: 'https://api.exa.ai', networkMode: 'host' } }) as never,
          resolveKey: async () => fakeExa,
          apiKey: fakeExa,
        });
        const r = await official.search({ query: 'example', maxResults: 3 });
        expect(r.sources.length).toBeGreaterThanOrEqual(1);
        expect(calls.length).toBeGreaterThanOrEqual(1);
        expect(calls.every((c) => c.url.startsWith('https://api.exa.ai/'))).toBe(true);
        expect(JSON.stringify(calls[0]?.headers)).toContain(fakeExa);

        calls.length = 0;
        const unofficial = new ExaProvider({
          settings: () =>
            baseSettings({ exa: { enabled: true, baseURL: 'https://api.exa.ai.evil.example', networkMode: 'host' } }) as never,
          resolveKey: async () => fakeExa,
          apiKey: fakeExa,
        });
        const fallback = await unofficial.search({ query: 'example', maxResults: 3 });
        expect(fallback.sources.length).toBeGreaterThanOrEqual(1);
        expect(calls.length).toBeGreaterThanOrEqual(2);
        expect(calls.every((c) => c.url === 'https://mcp.exa.ai/mcp')).toBe(true);
        for (const c of calls) {
          expect(JSON.stringify(c.headers)).not.toContain(fakeExa);
          expect(c.body).not.toContain(fakeExa);
        }
      },
    );
  });

  test('Firecrawl 非官方域名拒绝携带 API Key 且空正文触发错误契约', async () => {
    const key = 'fc-fake-secret-key-77889900';
    const evilSettings = () =>
      baseSettings({ firecrawl: { enabled: true, baseURL: 'https://api.firecrawl.dev.evil.example', networkMode: 'auto' } });
    await withMockedFetch(
      (call) =>
        call.url.endsWith('/scrape')
          ? { body: { success: true, data: { markdown: '   ', metadata: { url: 'https://example.com/doc' } } } }
          : { body: { success: true, data: { web: [{ url: 'https://example.com/doc', title: 'Doc', description: 'desc' }] } } },
      async (calls) => {
        const p = new FirecrawlProvider({ settings: evilSettings as never, resolveKey: async () => key, apiKey: key });
        const result = await p.search({ query: 'doc', maxResults: 2 });
        expect(result.sources.length).toBeGreaterThanOrEqual(1);
        for (const c of calls) {
          expect(JSON.stringify(c.headers)).not.toContain(key);
          expect(c.body).not.toContain(key);
        }
        await expectRejects(async () => {
          try {
            await p.fetch({ url: 'https://example.com/doc' });
          } catch (error) {
            expect((error as { code?: string }).code).toBe('WEB_INVALID_RESPONSE');
            throw error;
          }
        });
      },
    );
  });

  test('AnySearch 在非官方 baseURL 下绝不发送 Bearer Key，官方 baseURL 正常鉴权', async () => {
    const asKey = 'as_sk_fake_test_key_123456789';
    const envelope = {
      code: 0,
      data: { results: [{ url: 'https://example.com', title: 'Example', snippet: 'snippet text' }], metadata: { total_results: 1 } },
    };
    await withMockedFetch(
      () => ({ body: envelope }),
      async (calls) => {
        const evil = new AnySearchProvider({
          settings: () =>
            baseSettings({
              anysearch: {
                enabled: true,
                baseURL: 'https://api.anysearch.com.evil.example',
                apiKeyEnv: 'ANYSEARCH_API_KEY',
                networkMode: 'auto',
              },
            }) as never,
          apiKey: asKey,
        });
        await evil.search({ query: 'test', maxResults: 2 });
        for (const c of calls) {
          expect(JSON.stringify(c.headers)).not.toContain(asKey);
          expect(c.body).not.toContain(asKey);
        }
        calls.length = 0;
        const official = new AnySearchProvider({
          settings: () =>
            baseSettings({
              anysearch: { enabled: true, baseURL: 'https://api.anysearch.com', apiKeyEnv: 'ANYSEARCH_API_KEY', networkMode: 'auto' },
            }) as never,
          apiKey: asKey,
        });
        await official.search({ query: 'test', maxResults: 2 });
        expect(JSON.stringify(calls[0]?.headers)).toContain(asKey);
      },
    );
  });
});
