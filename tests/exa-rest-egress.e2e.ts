import { expect, test } from 'e2e';
import { ExaProvider } from '../src/providers/exa.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

interface CapturedCall {
  readonly url: string;
  readonly method: string | undefined;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}

function createProvider({
  apiKey,
  baseURL = 'https://api.exa.ai',
  networkMode = 'host',
}: {
  apiKey?: string;
  baseURL?: string;
  networkMode?: string;
} = {}): ExaProvider {
  return new ExaProvider({
    settings: () => ({
      ...DEFAULT_SETTINGS,
      requestTimeoutMs: 5000,
      exa: { enabled: true, baseURL, networkMode },
    }),
    apiKey,
  });
}

async function withRestServer<T>(
  respond: (call: CapturedCall, index: number) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>,
  run: (calls: CapturedCall[]) => Promise<T>,
): Promise<T> {
  const calls: CapturedCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: { method?: string; headers?: Record<string, string> | Headers; body?: unknown }) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request).url);
    const headers: Record<string, string> = {};
    const raw = init?.headers ?? {};
    if (raw instanceof Headers) raw.forEach((value, key) => (headers[key.toLowerCase()] = value));
    else for (const [key, value] of Object.entries(raw)) headers[key.toLowerCase()] = String(value);
    const call: CapturedCall = {
      url,
      method: init?.method,
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : {},
    };
    calls.push(call);
    const spec = await respond(call, calls.length - 1);
    return new Response(JSON.stringify(spec.body), {
      status: spec.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function restSearchResult(label: string) {
  return {
    results: [
      {
        url: `https://example.com/${encodeURIComponent(label)}`,
        title: 'Title ' + label,
        publishedDate: '2026-01-02',
        highlights: ['Highlight for ' + label],
      },
    ],
  };
}

function restFetchResult(url: string, text = 'Fetched body from the official contents endpoint') {
  return { results: [{ url, text }] };
}

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected promise to reject');
}

test.describe('Exa 官方 REST 出网', { platforms: ['node'], tags: ['providers', 'exa-rest'] }, () => {
  test('搜索与抓取只请求官方 REST 端点并携带 Key', { tags: ['smoke'] }, async () => {
    const key = 'exa-rest-test-key';
    await withRestServer(
      (call) => ({ body: call.url.endsWith('/search') ? restSearchResult('search') : restFetchResult('https://example.com/article') }),
      async (calls) => {
        const provider = createProvider({ apiKey: key });
        expect(await provider.ready()).toBe(true);
        const first = await provider.search({ query: 'typescript site:example.com after:2025-01-01', maxResults: 3 });
        expect(first.sources[0]?.url).toBe('https://example.com/search');
        expect(first.sources[0]?.snippet).toBe('Highlight for search');
        expect(first.sources[0]?.publishedAt).toBe('2026-01-02');
        const page = await provider.fetch({ url: 'https://example.com/article' });
        expect(page.body.content).toContain('Fetched body');
        expect(calls.map((call) => call.url)).toEqual(['https://api.exa.ai/search', 'https://api.exa.ai/contents']);
        expect(calls.every((call) => call.method === 'POST')).toBe(true);
        expect(calls.every((call) => call.headers['x-api-key'] === key)).toBe(true);
        expect(calls[0]?.body).toMatchObject({ query: 'typescript', type: 'auto', numResults: 3 });
        expect(JSON.stringify(calls[0]?.body)).not.toContain('site:');
        expect(calls[1]?.body).toMatchObject({
          urls: ['https://example.com/article'],
          text: { maxCharacters: DEFAULT_SETTINGS.maxFetchChars },
        });
        expect(JSON.stringify(calls)).toContain(key);
        expect(calls.map((call) => call.body).join('\n')).not.toContain(key);
      },
    );
  });

  test('缺少 Key、空 Key 或非官方端点时在发网前跳过且不回落 MCP', async () => {
    await withRestServer(
      () => ({ body: restSearchResult('unexpected') }),
      async (calls) => {
        for (const apiKey of [undefined, '', '   ']) {
          const provider = createProvider({ apiKey });
          expect(await provider.ready()).toBe(false);
          for (const run of [() => provider.search({ query: 'test' }), () => provider.fetch({ url: 'https://example.com/article' })]) {
            const error = await failureOf(run);
            expect(error).toMatchObject({ code: 'WEB_PROVIDER_CREDENTIAL_MISSING' });
            expect(String((error as Error).message)).not.toContain('mcp');
          }
        }
        const unofficial = createProvider({ apiKey: 'exa-secret-for-unofficial', baseURL: 'https://api.exa.ai.evil.example' });
        expect(await unofficial.ready()).toBe(false);
        expect(await failureOf(() => unofficial.search({ query: 'test' }))).toMatchObject({ code: 'WEB_PROVIDER_CREDENTIAL_MISSING' });
        expect(await failureOf(() => unofficial.fetch({ url: 'https://example.com/article' }))).toMatchObject({
          code: 'WEB_PROVIDER_CREDENTIAL_MISSING',
        });
        expect(calls).toHaveLength(0);
      },
    );
  });

  test('官方地址校验拒绝伪装域名、路径、查询、凭据与 HTTP', async () => {
    await withRestServer(
      () => ({ body: restSearchResult('unexpected') }),
      async (calls) => {
        for (const baseURL of [
          'http://api.exa.ai',
          'https://api.exa.ai.evil.example',
          'https://api.exa.ai@evil.example',
          'https://evil.example/api.exa.ai',
          'https://api.exa.ai/search',
          'https://api.exa.ai?key=value',
          'https://api.exa.ai#fragment',
          'not-a-url',
        ]) {
          const provider = createProvider({ apiKey: 'exa-secret', baseURL });
          expect(await provider.ready()).toBe(false);
          expect(await failureOf(() => provider.search({ query: 'test' }))).toMatchObject({ code: 'WEB_PROVIDER_CREDENTIAL_MISSING' });
        }
        expect(calls).toHaveLength(0);
      },
    );
  });

  test('实例间并发请求隔离，连续搜索与抓取不建立会话', async () => {
    await withRestServer(
      async (call) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        const urls: unknown = call.body.urls;
        const url = Array.isArray(urls) && typeof urls[0] === 'string' ? urls[0] : '';
        return { body: call.url.endsWith('/search') ? restSearchResult(String(call.body.query)) : restFetchResult(url) };
      },
      async (calls) => {
        const first = createProvider({ apiKey: 'exa-key-first' });
        const second = createProvider({ apiKey: 'exa-key-second' });
        const results = await Promise.all([
          first.search({ query: 'first-a' }),
          first.search({ query: 'first-b' }),
          second.search({ query: 'second-a' }),
          second.fetch({ url: 'https://example.com/one' }),
          first.fetch({ url: 'https://example.com/two' }),
        ]);
        expect(results[0]?.sources[0]?.url).toBe('https://example.com/first-a');
        expect(results[1]?.sources[0]?.url).toBe('https://example.com/first-b');
        expect(results[2]?.sources[0]?.url).toBe('https://example.com/second-a');
        expect(calls).toHaveLength(5);
        expect(calls.map((call) => call.headers['x-api-key'])).toEqual([
          'exa-key-first',
          'exa-key-first',
          'exa-key-second',
          'exa-key-second',
          'exa-key-first',
        ]);
      },
    );
  });

  test('HTTP 鉴权、限流与服务错误不重试且消息不泄露 Key', async () => {
    for (const status of [401, 403, 429, 500]) {
      await withRestServer(
        () => ({ status, body: { error: 'failure exa-rest-secret' } }),
        async (calls) => {
          const provider = createProvider({ apiKey: 'exa-rest-secret' });
          const error = await failureOf(() => provider.search({ query: 'test' }));
          expect(error).toMatchObject({ code: status === 429 ? 'WEB_RATE_LIMITED' : 'WEB_PROVIDER_ERROR' });
          expect(String((error as Error).message)).toContain(`HTTP ${status}`);
          expect(String((error as Error).message)).not.toContain('exa-rest-secret');
          expect(calls).toHaveLength(1);
        },
      );
    }
  });

  test('无效 REST 响应明确失败且不尝试其他端点', async () => {
    for (const response of [{}, { results: 'invalid' }, { results: [] }]) {
      await withRestServer(
        () => ({ body: response }),
        async (calls) => {
          const provider = createProvider({ apiKey: 'exa-rest-secret' });
          const error = await failureOf(() => provider.fetch({ url: 'https://example.com/article' }));
          expect(error).toMatchObject({ code: 'WEB_INVALID_RESPONSE' });
          expect(calls.map((call) => call.url)).toEqual(['https://api.exa.ai/contents']);
        },
      );
    }
    await withRestServer(
      () => ({ body: { results: [{ url: 'https://evil.example/article', text: 'untrusted' }] } }),
      async (calls) => {
        const provider = createProvider({ apiKey: 'exa-rest-secret' });
        expect(await failureOf(() => provider.fetch({ url: 'https://example.com/article' }))).toMatchObject({ code: 'WEB_BLOCKED_URL' });
        expect(calls).toHaveLength(1);
      },
    );
  });
});
