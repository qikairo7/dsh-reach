import { expect, test } from 'e2e';
import { ExaProvider } from '../src/providers/exa.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

const MCP_URL = 'https://mcp.exa.ai/mcp';

interface CapturedCall {
  readonly method: string;
  readonly sessionId: string | undefined;
  readonly params?: {
    readonly name?: string;
    readonly arguments?: { readonly query?: string };
  };
}

interface MockResponse {
  readonly status: number;
  readonly body: string;
  readonly headers: Record<string, string>;
}

function searchText(label: string): string {
  return `Title: ${label}\nURL: https://example.com/${encodeURIComponent(label)}\nPublished: N/A\nAuthor: N/A\nHighlights:\nHighlight for ${label}`;
}

function rpcBody(id: number, text: string): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text }], isError: false },
  });
}

function createAnonymousProvider(networkMode = 'host'): ExaProvider {
  return new ExaProvider({
    settings: () =>
      ({
        ...DEFAULT_SETTINGS,
        requestTimeoutMs: 5000,
        exa: { enabled: true, baseURL: 'https://api.exa.ai', networkMode },
      }) as never,
    resolveKey: async () => undefined,
  });
}

async function withMcpServer<T>(
  respond: (call: CapturedCall, index: number) => MockResponse | Promise<MockResponse>,
  run: (calls: CapturedCall[]) => Promise<T>,
): Promise<T> {
  const calls: CapturedCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: { method?: string; headers?: Record<string, string> | Headers; body?: unknown }) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request).url);
    if (url !== MCP_URL) throw new Error(`Unexpected non-MCP request: ${url}`);
    const headers: Record<string, string> = {};
    const raw = init?.headers ?? {};
    if (raw instanceof Headers) raw.forEach((value, key) => (headers[key.toLowerCase()] = value));
    else for (const [key, value] of Object.entries(raw)) headers[key.toLowerCase()] = String(value);
    const payload = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    const call: CapturedCall = {
      method: String(payload.method ?? ''),
      sessionId: headers['mcp-session-id'],
      ...(payload.params === undefined ? {} : { params: payload.params }),
    };
    calls.push(call);
    const spec = await respond(call, calls.length - 1);
    return new Response(spec.body, { status: spec.status, headers: { 'content-type': 'application/json', ...spec.headers } });
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function handshakeResponse(sessionId: string): MockResponse {
  if (sessionId === 'initialize') {
    return {
      status: 200,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: {} } }),
      headers: { 'mcp-session-id': 'sess-1' },
    };
  }
  return { status: 202, body: '', headers: {} };
}

test.describe('Exa 匿名 MCP 会话复用', { platforms: ['node'], tags: ['providers', 'exa-mcp'] }, () => {
  test('连续搜索复用已建立的 MCP 会话，跳过重复 initialize 往返', async () => {
    await withMcpServer(
      (call) => {
        if (call.method === 'initialize') return handshakeResponse('initialize');
        if (call.method === 'notifications/initialized') return handshakeResponse('notify');
        const label = call.params?.name === 'web_search_exa' ? String(call.params.arguments?.query ?? '') : 'fetched-page';
        return { status: 200, body: rpcBody(2, searchText(label)), headers: {} };
      },
      async (calls) => {
        const provider = createAnonymousProvider();
        const first = await provider.search({ query: 'typescript-5', maxResults: 3 });
        expect(first.sources[0]?.url).toBe('https://example.com/typescript-5');
        expect(calls.map((call) => call.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
        expect(calls[2]?.sessionId).toBe('sess-1');

        const second = await provider.search({ query: 'typescript-6', maxResults: 3 });
        expect(second.sources[0]?.url).toBe('https://example.com/typescript-6');
        expect(calls.map((call) => call.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call', 'tools/call']);
        expect(calls[3]?.sessionId).toBe('sess-1');
        expect(calls[3]?.params?.arguments?.query).toBe('typescript-6');

        const page = await provider.fetch({ url: 'https://example.com/article' });
        expect(page.body.content).toContain('Highlight for fetched-page');
        expect(calls).toHaveLength(5);
        expect(calls[4]?.method).toBe('tools/call');
        expect(calls[4]?.sessionId).toBe('sess-1');
      },
    );
  });

  test('不同 provider 实例之间的 MCP 会话互相隔离', async () => {
    await withMcpServer(
      (call) => {
        if (call.method === 'initialize') return handshakeResponse('initialize');
        if (call.method === 'notifications/initialized') return handshakeResponse('notify');
        return { status: 200, body: rpcBody(2, searchText('shared')), headers: {} };
      },
      async (calls) => {
        await createAnonymousProvider().search({ query: 'one' });
        await createAnonymousProvider().search({ query: 'two' });
        expect(calls.map((call) => call.method)).toEqual([
          'initialize',
          'notifications/initialized',
          'tools/call',
          'initialize',
          'notifications/initialized',
          'tools/call',
        ]);
      },
    );
  });

  test('MCP JSON-RPC 报告 session 过期时重建会话，普通工具业务错误不重试', async () => {
    let sessionCount = 0;
    await withMcpServer(
      (call) => {
        if (call.method === 'initialize') {
          sessionCount += 1;
          return { ...handshakeResponse('initialize'), headers: { 'mcp-session-id': `sess-${sessionCount}` } };
        }
        if (call.method === 'notifications/initialized') return handshakeResponse('notify');
        if (call.params?.arguments?.query === 'expired-session') {
          if (call.sessionId === 'sess-1') {
            return {
              status: 200,
              body: JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'Session not found or expired' } }),
              headers: {},
            };
          }
          return { status: 200, body: rpcBody(2, searchText('after-session-reconnect')), headers: {} };
        }
        return {
          status: 200,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            result: { content: [{ type: 'text', text: 'rate limit for query' }], isError: true },
          }),
          headers: {},
        };
      },
      async (calls) => {
        const provider = createAnonymousProvider();
        const reconnected = await provider.search({ query: 'expired-session' });
        expect(reconnected.sources).toHaveLength(1);
        expect(sessionCount).toBe(2);

        const beforeBusinessError = calls.length;
        let failed = false;
        try {
          await provider.search({ query: 'business-error' });
        } catch {
          failed = true;
        }
        expect(failed).toBe(true);
        expect(calls.length - beforeBusinessError).toBe(1);
        expect(sessionCount).toBe(2);
      },
    );
  });

  test('缓存会话收到 HTTP 404 后自动重新握手并用新会话只重试一次成功', async () => {
    let nextSession = 0;
    await withMcpServer(
      (call) => {
        if (call.method === 'initialize') {
          nextSession += 1;
          return { ...handshakeResponse('initialize'), headers: { 'mcp-session-id': `sess-${nextSession}` } };
        }
        if (call.method === 'notifications/initialized') return handshakeResponse('notify');
        if (call.sessionId === 'sess-1' && nextSession >= 1 && call.method === 'tools/call' && call.params?.arguments?.query === 'stale') {
          return { status: 404, body: JSON.stringify({ error: 'session not found' }), headers: {} };
        }
        return { status: 200, body: rpcBody(2, searchText('ok')), headers: {} };
      },
      async (calls) => {
        const provider = createAnonymousProvider();
        const warm = await provider.search({ query: 'warmup' });
        expect(warm.sources[0]?.title).toBe('ok');
        const recovered = await provider.search({ query: 'stale' });
        expect(recovered.sources).toHaveLength(1);
        expect(calls.map((call) => call.method)).toEqual([
          'initialize',
          'notifications/initialized',
          'tools/call',
          'tools/call',
          'initialize',
          'notifications/initialized',
          'tools/call',
        ]);
        expect(calls[3]?.sessionId).toBe('sess-1');
        expect(calls[6]?.sessionId).toBe('sess-2');
      },
    );
  });

  test('TTL 过期后重新握手建立新会话', async () => {
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    let sessionCount = 0;
    try {
      await withMcpServer(
        (call) => {
          if (call.method === 'initialize') {
            sessionCount += 1;
            return { ...handshakeResponse('initialize'), headers: { 'mcp-session-id': `sess-${sessionCount}` } };
          }
          if (call.method === 'notifications/initialized') return handshakeResponse('notify');
          return { status: 200, body: rpcBody(2, searchText('fresh')), headers: {} };
        },
        async (calls) => {
          const provider = createAnonymousProvider();
          await provider.search({ query: 'first' });
          now += 299_000;
          await provider.search({ query: 'within-ttl' });
          now += 2_000;
          await provider.search({ query: 'after-ttl' });
          expect(sessionCount).toBe(2);
          expect(calls.filter((call) => call.method === 'initialize')).toHaveLength(2);
          const toolCalls = calls.filter((call) => call.method === 'tools/call');
          expect(toolCalls.map((call) => call.sessionId)).toEqual(['sess-1', 'sess-1', 'sess-2']);
        },
      );
    } finally {
      Date.now = originalNow;
    }
  });

  test('并发冷启动只做一次握手，并发会话失效共享一次重握手', async () => {
    let sessionCount = 0;
    let invalidatedSession = '';
    await withMcpServer(
      async (call) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (call.method === 'initialize') {
          sessionCount += 1;
          return { ...handshakeResponse('initialize'), headers: { 'mcp-session-id': `sess-${sessionCount}` } };
        }
        if (call.method === 'notifications/initialized') return handshakeResponse('notify');
        if (call.sessionId !== undefined && call.sessionId === invalidatedSession) {
          return { status: 404, body: JSON.stringify({ error: 'session not found' }), headers: {} };
        }
        return { status: 200, body: rpcBody(2, searchText('concurrent')), headers: {} };
      },
      async (calls) => {
        const provider = createAnonymousProvider();
        const coldResults = await Promise.all([
          provider.search({ query: 'cold-a' }),
          provider.search({ query: 'cold-b' }),
          provider.search({ query: 'cold-c' }),
        ]);
        expect(coldResults.every((result) => result.sources.length === 1)).toBe(true);
        expect(sessionCount).toBe(1);

        invalidatedSession = 'sess-1';
        const results = await Promise.all([
          provider.search({ query: 'a' }),
          provider.search({ query: 'b' }),
          provider.search({ query: 'c' }),
        ]);
        expect(results.every((result) => result.sources.length === 1)).toBe(true);
        expect(sessionCount).toBe(2);
        expect(calls.filter((call) => call.method === 'initialize')).toHaveLength(2);
        const toolSessions = calls.filter((call) => call.method === 'tools/call').map((call) => call.sessionId);
        expect(toolSessions.filter((id) => id === 'sess-1')).toHaveLength(6);
        expect(toolSessions.filter((id) => id === 'sess-2')).toHaveLength(3);
      },
    );
  });

  test('重握手后仍返回会话失效时停止重试不陷入死循环', async () => {
    let sessionCount = 0;
    await withMcpServer(
      (call) => {
        if (call.method === 'initialize') {
          sessionCount += 1;
          return { ...handshakeResponse('initialize'), headers: { 'mcp-session-id': `sess-${sessionCount}` } };
        }
        if (call.method === 'notifications/initialized') return handshakeResponse('notify');
        return { status: 401, body: JSON.stringify({ error: 'unauthorized session' }), headers: {} };
      },
      async (calls) => {
        const provider = createAnonymousProvider();
        await provider.search({ query: 'warmup' }).catch(() => undefined);
        const before = calls.length;
        let failed = false;
        try {
          await provider.search({ query: 'always-unauthorized' });
        } catch {
          failed = true;
        }
        expect(failed).toBe(true);
        expect(calls.length - before).toBe(4);
      },
    );
  });
});
