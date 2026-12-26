import { expect, test } from 'e2e';
import { EventEmitter } from 'node:events';
import type { Context } from '@deepseek-ai/cordis';
import { fetchProviderQuota } from '../src/quota.ts';
import { quotaIdentityFor } from '../src/quotaIdentity.ts';
import { invalidateQuotaCaches } from '../src/quotaStore.ts';
import type { HealthSettings } from '../src/probe.ts';
import { registerManagementRoutes } from '../src/routes.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';
import type { RouteRequest, RouteResponse } from '../src/trust.ts';

type RouteHandler = (req: RouteRequest, res: RouteResponse) => Promise<void>;

function routeHandler(key: string, now: () => number): RouteHandler {
  let captured: RouteHandler | undefined;
  const connection = { admit: () => ({ peer: { kind: 'test' } }) };
  const webCtx = {
    plugin(spec: { apply: (ctx: unknown) => unknown }) {
      spec.apply({ get: (name: string) => (name === 'connection' ? connection : undefined) });
      return undefined;
    },
    webServer: {
      register(route: { path: string; handler: RouteHandler }) {
        if (route.path === '/dsh-reach/quotas') captured = route.handler;
        return () => undefined;
      },
    },
  };
  const ctx = {
    inject(_deps: string[], run: (ctx: unknown) => unknown) {
      run(webCtx);
    },
  } as unknown as Context;
  registerManagementRoutes(ctx, {
    settings: () => DEFAULT_SETTINGS as unknown as HealthSettings,
    resolveKey: Object.assign(async () => key, { all: async () => [key] }),
    now,
  });
  if (captured === undefined) throw new Error('quota route was not registered');
  return captured;
}

async function postQuota(handler: RouteHandler, body: unknown): Promise<Record<string, unknown>> {
  const emitter = new EventEmitter();
  let status = 0;
  let text = '';
  const req: RouteRequest = {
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
  const res = {
    writeHead(code: number) {
      status = code;
    },
    end(payload?: string) {
      text = payload ?? '';
      emitter.emit('finish');
    },
    on(event: string, listener: () => void) {
      emitter.on(event, listener);
    },
    off(event: string, listener: () => void) {
      emitter.off(event, listener);
    },
  } as unknown as RouteResponse;
  await handler(req, res);
  expect(status).toBe(200);
  return JSON.parse(text) as Record<string, unknown>;
}

const OFFICIAL_BASE_URL: Record<string, string> = {
  tavily: 'https://api.tavily.com',
  firecrawl: 'https://api.firecrawl.dev',
  tinyfish: 'https://api.search.tinyfish.ai',
};

function quotaResponse(providerId: string, remaining: number): Response {
  if (providerId === 'tavily') {
    return Response.json({ key: { usage: 100 - remaining, limit: 100 }, account: { current_plan: 'free' } });
  }
  if (providerId === 'firecrawl') return Response.json({ data: { remainingCredits: remaining, planCredits: 100 } });
  return Response.json({ available_balance: remaining, currency: 'USD' });
}

function queryQuota(providerId: string, key: string, slot?: number): Promise<Record<string, unknown>> {
  return fetchProviderQuota(providerId, {
    settings: () => ({
      requestTimeoutMs: 30_000,
      [providerId]: { enabled: true, apiKeyEnv: 'QUOTA_ORDER_TEST_KEY', baseURL: OFFICIAL_BASE_URL[providerId] },
    }),
    resolveKey: Object.assign(async () => key, { all: async () => [key] }),
    providers: undefined,
    now: () => Date.now(),
    ...(slot === undefined ? {} : { slot }),
  }) as Promise<Record<string, unknown>>;
}

test.describe('配额缓存乱序写入', { platforms: ['node'], tags: ['smoke'] }, () => {
  for (const providerId of ['tavily', 'firecrawl', 'tinyfish']) {
    for (const slot of [undefined, 1]) {
      test(`${providerId}（slot=${slot ?? 'default'}）A 先发 B 先回 10、A 后回 0 时缓存保持 10`, async () => {
        const originalFetch = globalThis.fetch;
        const firstStarted = Promise.withResolvers<void>();
        const firstReply = Promise.withResolvers<Response>();
        const key = `order-${providerId}-${slot ?? 'default'}`;
        let requests = 0;
        globalThis.fetch = async () => {
          requests += 1;
          if (requests === 1) {
            firstStarted.resolve();
            return firstReply.promise;
          }
          return quotaResponse(providerId, 10);
        };
        try {
          const early = queryQuota(providerId, key, slot);
          await firstStarted.promise;
          expect(await queryQuota(providerId, key, slot)).toMatchObject({ remaining: 10 });
          firstReply.resolve(quotaResponse(providerId, 0));
          const lateReading = await early;
          expect(lateReading).toMatchObject({ remaining: 0 });
          expect(lateReading.cached).toBeUndefined();
          expect(await queryQuota(providerId, key, slot)).toMatchObject({ remaining: 10, cached: true });
          expect(requests).toBe(2);
        } finally {
          firstReply.resolve(quotaResponse(providerId, 0));
          globalThis.fetch = originalFetch;
        }
      });
    }
  }

  for (const slot of [undefined, 1]) {
    test(`缓存失效后旧请求不得把失效前的值写回缓存（slot=${slot ?? 'default'}）`, async () => {
      const originalFetch = globalThis.fetch;
      const oldStarted = Promise.withResolvers<void>();
      const oldReply = Promise.withResolvers<Response>();
      const key = `quota-invalidate-order-key-${slot ?? 'default'}`;
      let requests = 0;
      globalThis.fetch = async () => {
        requests += 1;
        if (requests === 1) {
          oldStarted.resolve();
          return oldReply.promise;
        }
        return quotaResponse('tavily', 7);
      };
      try {
        const staleRequest = queryQuota('tavily', key, slot);
        await oldStarted.promise;
        const identity = quotaIdentityFor('tavily', OFFICIAL_BASE_URL.tavily, key);
        invalidateQuotaCaches({ providerId: 'tavily', identity }, Date.now());
        oldReply.resolve(quotaResponse('tavily', 80));
        const staleReading = await staleRequest;
        expect(staleReading).toMatchObject({ remaining: 80 });
        expect(staleReading.cached).toBeUndefined();
        expect(await queryQuota('tavily', key, slot)).toMatchObject({ remaining: 7 });
        expect(await queryQuota('tavily', key, slot)).toMatchObject({ remaining: 7, cached: true });
        expect(requests).toBe(2);
      } finally {
        oldReply.resolve(quotaResponse('tavily', 80));
        globalThis.fetch = originalFetch;
      }
    });
  }
});

test.describe('配额路由外层缓存乱序写入', { platforms: ['node'], tags: ['smoke'] }, () => {
  for (const slot of [undefined, 1]) {
    for (const mode of ['reorder', 'expiry'] as const) {
      test(`registerManagementRoutes 外层缓存拒绝旧响应覆盖（slot=${slot ?? 'default'}, ${mode}）`, async () => {
        const originalFetch = globalThis.fetch;
        let clock = Date.now() + 100_000_000;
        const firstStarted = Promise.withResolvers<void>();
        const firstReply = Promise.withResolvers<Response>();
        const key = `route-order-${slot ?? 'default'}-${mode}-${clock}`;
        let requests = 0;
        globalThis.fetch = async () => {
          requests += 1;
          if (requests === 1) {
            firstStarted.resolve();
            return firstReply.promise;
          }
          if (requests === 3) return quotaResponse('tavily', 12);
          return quotaResponse('tavily', 10);
        };
        const handler = routeHandler(key, () => clock);
        const body = slot === undefined ? { providerIds: ['tavily'] } : { providerIds: ['tavily'], slot };
        const remainingOf = (response: Record<string, unknown>) =>
          (response.providers as Record<string, { remaining: number }>).tavily.remaining;
        try {
          const early = postQuota(handler, body);
          await firstStarted.promise;
          const latest = await postQuota(handler, body);
          expect(remainingOf(latest)).toBe(10);
          if (mode === 'expiry') clock += 61_000;
          else clock += 1_000;
          firstReply.resolve(quotaResponse('tavily', 0));
          expect(remainingOf(await early)).toBe(0);
          if (mode === 'expiry') clock += 4_000;
          expect(remainingOf(await postQuota(handler, body))).toBe(mode === 'reorder' ? 10 : 12);
          expect(remainingOf(await postQuota(handler, body))).toBe(mode === 'reorder' ? 10 : 12);
          expect(requests).toBe(mode === 'reorder' ? 2 : 3);
        } finally {
          firstReply.resolve(quotaResponse('tavily', 0));
          globalThis.fetch = originalFetch;
        }
      });
    }
  }
});
