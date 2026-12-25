import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { Context } from '@deepseek-ai/cordis';
import { expect, test } from 'e2e';
import type { KeyResolver } from '../src/credentials.ts';
import type { HealthSettings } from '../src/probe.ts';
import { registerManagementRoutes } from '../src/routes.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';
import type { RouteRequest, RouteResponse } from '../src/trust.ts';

const QUOTAS_PATH = '/dsh-reach/quotas';

type RouteHandler = (req: RouteRequest, res: RouteResponse) => Promise<void>;

interface MockResponse extends RouteResponse {
  readonly emitter: EventEmitter;
  writableEnded: boolean;
  status: number | undefined;
  body: string | undefined;
  readonly ended: () => boolean;
  close: () => void;
}

function createMockResponse(): MockResponse {
  const emitter = new EventEmitter();
  const state = { writableEnded: false, status: undefined as number | undefined, body: undefined as string | undefined };
  const target = {
    get writableEnded() {
      return state.writableEnded;
    },
    set writableEnded(value: boolean) {
      state.writableEnded = value;
    },
    get status() {
      return state.status;
    },
    set status(value: number | undefined) {
      state.status = value;
    },
    get body() {
      return state.body;
    },
    set body(value: string | undefined) {
      state.body = value;
    },
    emitter,
    writeHead(status: number) {
      state.status = status;
      return target;
    },
    end(payload?: string) {
      state.writableEnded = true;
      state.body = payload;
      emitter.emit('finish');
      return target;
    },
    on(event: string, listener: () => void) {
      emitter.on(event, listener);
      return target;
    },
    off(event: string, listener: () => void) {
      emitter.off(event, listener);
      return target;
    },
    ended: () => state.writableEnded,
    close: () => emitter.emit('close'),
  };
  return target as unknown as MockResponse;
}

function createMockRequest(body: unknown): RouteRequest {
  return {
    method: 'POST',
    headers: {
      host: '127.0.0.1:19317',
      origin: 'http://127.0.0.1:19317',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify(body));
    },
  };
}

function createManagementHandler(options: { now?: () => number; resolveKey?: KeyResolver } = {}): RouteHandler {
  let captured: RouteHandler | undefined;
  const connection = { admit: () => ({ peer: { kind: 'test' } }) };
  const webCtx = {
    plugin(spec: { apply: (ctx: unknown) => unknown }) {
      spec.apply({ get: (name: string) => (name === 'connection' ? connection : undefined) });
      return undefined;
    },
    webServer: {
      register(route: { path: string; handler: RouteHandler }) {
        if (route.path === QUOTAS_PATH) captured = route.handler;
        return () => undefined;
      },
    },
  };
  const ctx = {
    inject(_deps: string[], run: (ctx: unknown) => unknown) {
      run(webCtx);
    },
  } as unknown as Context;
  const resolveKey = options.resolveKey ?? Object.assign(async () => 'test-quota-key', { all: async () => ['test-quota-key'] });
  registerManagementRoutes(ctx, {
    settings: () => DEFAULT_SETTINGS as unknown as HealthSettings,
    resolveKey,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  if (captured === undefined) throw new Error('quota route was not registered');
  return captured;
}

function makeKeyResolver(prefix: string): KeyResolver {
  const fn = async (reference: string | undefined) => `${prefix}-${reference ?? 'anon'}`;
  return Object.assign(fn, { all: async (reference: string | undefined) => [`${prefix}-${reference ?? 'anon'}`] });
}

function delayedResponse(url: string, init: RequestInit | undefined, delayMs: number): Promise<Response> {
  const signal = init?.signal;
  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(quotaResponseFor(url));
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function quotaResponseFor(url: string, status = 200): Response {
  let payload: unknown;
  if (url.startsWith('https://api.tavily.com/')) {
    payload = { key: { usage: 10, limit: 100 }, account: { plan_usage: 10, plan_limit: 100 } };
  } else if (url.startsWith('https://api.firecrawl.dev/')) {
    payload = status === 500 ? { error: 'upstream unavailable' } : { data: { remainingCredits: 77, planCredits: 100 } };
  } else if (url.startsWith('https://developer.zhihu.com/')) {
    payload = {
      Data: [
        { APIID: 'global_search', RemainingQuota: 55, TotalQuota: 100, TotalUsed: 45 },
        { APIID: 'zhihu_search', RemainingQuota: 66, TotalQuota: 100, TotalUsed: 34 },
      ],
    };
  } else {
    payload = { available_balance: 12.5, currency: 'USD' };
  }
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

async function withPatchedFetch<T>(mock: (input: unknown, init?: RequestInit) => Promise<Response>, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = mock as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

test.describe('管理路由批量额度并发与断连取消', { platforms: ['node'] }, () => {
  test('非 slot 批量查询并发执行、去重重复 id 且保留各来源正确额度值', { tags: ['smoke'] }, async () => {
    const calls: string[] = [];
    let clock = Date.now() + 10_000_000;
    await withPatchedFetch(
      async (input) => {
        const url = String(input);
        calls.push(url);
        return delayedResponse(url, undefined, 800);
      },
      async () => {
        const handler = createManagementHandler({ now: () => clock, resolveKey: makeKeyResolver('concurrency') });
        clock += 120_000;
        const res = createMockResponse();
        const startedAt = performance.now();
        await handler(createMockRequest({ providerIds: ['tavily', 'firecrawl', 'zhihu', 'tinyfish', 'tavily'] }), res);
        const elapsed = performance.now() - startedAt;
        expect(res.status).toBe(200);
        const body = JSON.parse(res.body ?? '{}') as {
          ok?: boolean;
          providers?: Record<string, { ok?: boolean; remaining?: number; global?: { remaining?: number } }>;
        };
        expect(body.ok).toBe(true);
        expect(Object.keys(body.providers ?? {}).sort()).toEqual(['firecrawl', 'tavily', 'tinyfish', 'zhihu']);
        expect(body.providers?.tavily?.ok).toBe(true);
        expect(body.providers?.tavily?.remaining).toBe(90);
        expect(body.providers?.firecrawl?.ok).toBe(true);
        expect(body.providers?.firecrawl?.remaining).toBe(77);
        expect(body.providers?.zhihu?.ok).toBe(true);
        expect(body.providers?.zhihu?.global?.remaining).toBe(55);
        expect(body.providers?.tinyfish?.ok).toBe(true);
        expect(body.providers?.tinyfish?.remaining).toBe(12.5);
        expect(calls.length).toBe(4);
        expect(elapsed).toBeLessThan(800 * 2.2);
      },
    );
  });

  test('客户端连接断开后中止进行中请求、停止派发剩余来源且不再写响应', async () => {
    const urls: string[] = [];
    let abortedFetches = 0;
    let clock = Date.now() + 20_000_000;
    await withPatchedFetch(
      async (input, init) => {
        const url = String(input);
        urls.push(url);
        return delayedResponse(url, init, 1500).catch((error: unknown) => {
          abortedFetches += 1;
          throw error;
        });
      },
      async () => {
        const handler = createManagementHandler({ now: () => clock, resolveKey: makeKeyResolver('disconnect') });
        clock += 120_000;
        const res = createMockResponse();
        const startedAt = performance.now();
        const running = handler(createMockRequest({ providerIds: ['tavily', 'firecrawl', 'tinyfish', 'zhihu', 'zhihu-site', 'exa'] }), res);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(urls.length).toBe(3);
        res.close();
        const closedAt = performance.now();
        await Promise.race([
          running,
          new Promise((_, reject) => setTimeout(() => reject(new Error('handler did not finish after client close')), 500)),
        ]);
        const settleAfterCloseMs = performance.now() - closedAt;
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(settleAfterCloseMs).toBeLessThan(500);
        expect(performance.now() - startedAt).toBeLessThan(900);
        expect(urls.length).toBe(3);
        expect(abortedFetches).toBe(3);
        expect(res.ended()).toBe(false);
      },
    );
  });

  test('单个来源网络拒绝或 HTTP 500 不影响其余来源且保持 failurePayload 与 200 响应契约', async () => {
    const fakeKey = 'super-secret-key-should-not-leak';
    const resolveKey = Object.assign(async () => fakeKey, { all: async () => [fakeKey] });
    let clock = Date.now() + 30_000_000;
    await withPatchedFetch(
      async (input) => {
        const url = String(input);
        if (url.startsWith('https://api.tavily.com/')) {
          throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        }
        if (url.startsWith('https://api.firecrawl.dev/')) {
          return quotaResponseFor(url, 500);
        }
        return quotaResponseFor(url);
      },
      async () => {
        const handler = createManagementHandler({ now: () => clock, resolveKey });
        clock += 120_000;
        const res = createMockResponse();
        await handler(createMockRequest({ providerIds: ['tavily', 'firecrawl', 'tinyfish'] }), res);
        expect(res.status).toBe(200);
        const body = JSON.parse(res.body ?? '{}') as {
          ok?: boolean;
          providers?: Record<string, Record<string, unknown>>;
        };
        expect(body.ok).toBe(true);
        const providers = body.providers ?? {};
        for (const id of ['tavily', 'firecrawl']) {
          const entry = providers[id];
          expect(isRecord(entry)).toBe(true);
          expect(entry?.ok).toBe(false);
          expect(entry?.providerId).toBe(id);
          expect(typeof entry?.code).toBe('string');
          expect(typeof entry?.message).toBe('string');
          expect(String(entry?.message)).not.toContain(fakeKey);
        }
        expect(providers.tinyfish?.ok).toBe(true);
        expect(providers.tinyfish?.remaining).toBe(12.5);
      },
    );
  });

  test('保留 3s 短缓存与 zhihu 额度读取契约', async () => {
    let tavilyFetches = 0;
    let zhihuFetches = 0;
    let clock = Date.now() + 40_000_000;
    await withPatchedFetch(
      async (input) => {
        const url = String(input);
        if (url.startsWith('https://api.tavily.com/')) tavilyFetches += 1;
        if (url.startsWith('https://developer.zhihu.com/')) zhihuFetches += 1;
        return quotaResponseFor(url);
      },
      async () => {
        const handler = createManagementHandler({ now: () => clock, resolveKey: makeKeyResolver('cache') });
        clock += 120_000;
        const firstRes = createMockResponse();
        await handler(createMockRequest({ providerIds: ['tavily', 'zhihu'] }), firstRes);
        expect(tavilyFetches).toBe(1);
        expect(zhihuFetches).toBe(1);
        clock += 1_000;
        const secondRes = createMockResponse();
        await handler(createMockRequest({ providerIds: ['tavily', 'zhihu'] }), secondRes);
        const second = JSON.parse(secondRes.body ?? '{}') as {
          providers: Record<string, { ok?: boolean }>;
        };
        expect(second.providers.tavily?.ok).toBe(true);
        expect(tavilyFetches).toBe(1);
        expect(second.providers.zhihu?.ok).toBe(true);
        clock += 3_000;
        const thirdRes = createMockResponse();
        await handler(createMockRequest({ providerIds: ['tavily'] }), thirdRes);
        expect(tavilyFetches).toBe(1);
        const third = JSON.parse(thirdRes.body ?? '{}') as { providers: Record<string, { ok?: boolean; remaining?: number }> };
        expect(third.providers.tavily).toMatchObject({ ok: true, remaining: 90 });
      },
    );
  });

  test('真实 Node HTTP 客户端提前断开时触发 close 并取消上游请求', async () => {
    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    let clock = Date.now() + 50_000_000;
    let resolveAborted!: () => void;
    const abortedOnce = new Promise<void>((resolve) => {
      resolveAborted = resolve;
    });
    await withPatchedFetch(
      async (input, init) => {
        const url = String(input);
        if (url.startsWith('http://127.0.0.1:')) return originalFetch(input as string, init);
        urls.push(url);
        return delayedResponse(url, init, 1500).catch((error: unknown) => {
          resolveAborted();
          throw error;
        });
      },
      async () => {
        const handler = createManagementHandler({ now: () => clock, resolveKey: makeKeyResolver('real-http') });
        clock += 120_000;
        const server = http.createServer((req, res) => {
          void handler(req as unknown as RouteRequest, res as unknown as RouteResponse);
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
        try {
          const address = server.address();
          if (address === null || typeof address === 'string') throw new Error('no server port');
          const clientController = new AbortController();
          const responsePromise = originalFetch(`http://127.0.0.1:${address.port}${QUOTAS_PATH}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', connection: 'keep-alive' },
            body: JSON.stringify({ providerIds: ['tavily', 'firecrawl', 'tinyfish', 'zhihu', 'zhihu-site', 'exa'] }),
            signal: clientController.signal,
          });
          const responseOutcome = responsePromise.catch(() => 'client-aborted');
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(urls.length).toBe(3);
          clientController.abort();
          const outcome = await Promise.race([
            responseOutcome,
            new Promise<string>((resolve) => setTimeout(() => resolve('response-arrived'), 800)),
          ]);
          await Promise.race([abortedOnce, new Promise((resolve) => setTimeout(resolve, 500))]);
          await new Promise((resolve) => setTimeout(resolve, 100));
          expect(outcome).toBe('client-aborted');
          expect(urls.length).toBe(3);
        } finally {
          server.closeAllConnections();
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }
      },
    );
  });
});
