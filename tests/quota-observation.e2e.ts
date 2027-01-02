import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { test } from 'e2e';
import { apply, Config, inject, name } from '../src/index.ts';

type RouteHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

type RouteRegistration = {
  readonly kind: 'exact';
  readonly path: string;
  readonly handler: RouteHandler;
};
type WebServerService = {
  register(route: RouteRegistration): () => void;
};
type FixtureRequest = {
  readonly url: string;
  readonly method: string;
  readonly credential?: string;
};
type FixtureOutcome = {
  readonly status: number;
  readonly body: unknown;
};
type FixtureHandler = (request: FixtureRequest) => Promise<FixtureOutcome> | FixtureOutcome;
type JsonRecord = Record<string, unknown>;
type QuotaBody = {
  readonly ok: true;
  readonly providers: Record<string, JsonRecord>;
};
type HttpResult = {
  readonly status: number;
  readonly body: string;
};
type QuotaHost = {
  readonly quotas: (payload: JsonRecord) => Promise<QuotaBody>;
  readonly search: (query: string) => Promise<void>;
};
type HostOptions = {
  readonly clock: { readonly now: number };
  readonly credentials: Readonly<Record<string, string>>;
  readonly fixture: FixtureHandler;
  readonly pluginConfig: Readonly<Record<string, unknown>>;
};

const QUOTA_PATH = '/dsh-reach/quotas';
const STATE_DIR_ENV = 'DSH_REACH_STATE_DIR';

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isProviderMap(value: unknown): value is Record<string, JsonRecord> {
  return isRecord(value) && Object.values(value).every(isRecord);
}

function pluginConfig(overrides: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return {
    anysearchEnabled: false,
    keenableEnabled: false,
    exaEnabled: false,
    tavilyEnabled: false,
    firecrawlEnabled: false,
    tinyfishEnabled: false,
    crawl4aiEnabled: false,
    zhihuEnabled: false,
    httpEnabled: false,
    searchMode: 'fast',
    fastPrimaryProvider: 'tavily',
    fastMaxFallbacks: 0,
    intentRouting: false,
    languageRouting: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    searchCacheTtlMs: 1,
    breakerFailureThreshold: 100,
    requestTimeoutMs: 5_000,
    ...overrides,
  };
}

function tavilyQuota(remaining: number): JsonRecord {
  return {
    key: { usage: 100 - remaining, limit: 100 },
    account: {
      current_plan: 'paid',
      plan_usage: 100 - remaining,
      plan_limit: 100,
      paygo_enabled: false,
      paygo_limit: 0,
      paygo_usage: 0,
    },
  };
}

function tavilySearch(title: string): JsonRecord {
  return {
    results: [
      {
        url: 'https://example.org/quota-observation',
        title,
        content: `${title} usable result body for search verification`,
      },
    ],
  };
}

function readingOf(body: QuotaBody, providerId: string): JsonRecord {
  const reading = body.providers[providerId];
  assert.ok(isRecord(reading), `${providerId} quota reading must be an object`);
  return reading;
}

function fixtureRequest(input: string | URL | Request, init?: RequestInit): FixtureRequest {
  const url = input instanceof Request ? input.url : String(input);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  const bearer = headers.get('authorization')?.replace(/^Bearer\s+/iu, '');
  const apiKey = headers.get('x-api-key') ?? undefined;
  const credential = bearer ?? apiKey;
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  return {
    url,
    method,
    ...(credential === undefined ? {} : { credential }),
  };
}

async function closeServer(server: http.Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
    server.closeAllConnections();
  });
}

async function withHost(options: HostOptions, run: (host: QuotaHost) => Promise<void>): Promise<void> {
  const root = new Context();
  const routes = new Map<string, RouteHandler>();
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalStateDir = process.env[STATE_DIR_ENV];
  let server: http.Server | undefined;
  try {
    delete process.env[STATE_DIR_ENV];
    Date.now = () => options.clock.now;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const outcome = await options.fixture(fixtureRequest(input, init));
      return new Response(JSON.stringify(outcome.body), {
        status: outcome.status,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const httpServer = http.createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const handler = routes.get(pathname);
      if (handler === undefined) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }
      void Promise.resolve(handler(req, res)).catch(() => {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
        if (!res.writableEnded) res.end('error');
      });
    });
    server = httpServer;
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const address = httpServer.address();
    if (address === null || typeof address === 'string') throw new Error('quota host did not expose a loopback port');
    const port = address.port;
    const origin = `http://127.0.0.1:${port}`;
    const provide = (service: string, value: unknown) => {
      (root as unknown as { provide(key: string, item: unknown): void }).provide(service, value);
    };
    provide('tools', {
      include: () => undefined,
      get: (tool: string) => (tool === 'web_search' || tool === 'web_fetch' ? { name: tool } : undefined),
      getRegistration: () => undefined,
    });
    provide('systemPrompt', {
      getSectionOrder: () => 100,
      section: () => undefined,
    });
    provide('credentials', {
      resolve: async (reference: unknown) => {
        const key = typeof reference === 'string' ? reference : '';
        const value = options.credentials[key];
        return value === undefined ? undefined : { value };
      },
    });
    provide('agents', {
      list: () => [],
      on: () => () => undefined,
    });
    const webServer: WebServerService = {
      register(route) {
        routes.set(route.path, route.handler);
        return () => {
          if (routes.get(route.path) === route.handler) routes.delete(route.path);
        };
      },
    };
    provide('webServer', webServer);
    await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
    await root.plugin({ name, Config, inject, apply } as never, options.pluginConfig as never);
    const registrationDeadline = performance.now() + 2_000;
    while (!routes.has(QUOTA_PATH)) {
      if (performance.now() > registrationDeadline) throw new Error('quota management route was not registered');
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
    const post = (payload: JsonRecord) =>
      new Promise<HttpResult>((resolve, reject) => {
        const body = JSON.stringify(payload);
        const outgoing = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: QUOTA_PATH,
            method: 'POST',
            headers: {
              host: `127.0.0.1:${port}`,
              origin,
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(body),
              connection: 'close',
            },
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer | string) => {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            });
            response.on('end', () => {
              resolve({
                status: response.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              });
            });
            response.on('error', reject);
          },
        );
        outgoing.on('error', reject);
        outgoing.end(body);
      });
    const quotas = async (payload: JsonRecord): Promise<QuotaBody> => {
      const result = await post(payload);
      assert.equal(result.status, 200, `quota route returned HTTP ${result.status}: ${result.body}`);
      const parsed: unknown = JSON.parse(result.body);
      assert.ok(isRecord(parsed), 'quota response must be an object');
      assert.equal(parsed.ok, true, `quota route failed: ${result.body}`);
      assert.ok(isProviderMap(parsed.providers), 'quota response providers must contain object readings');
      return { ok: true, providers: parsed.providers };
    };
    const web = (
      root as unknown as {
        get(service: string): { search(request: { query: string; maxResults: number }): Promise<unknown> };
      }
    ).get('web');
    const search = async (query: string): Promise<void> => {
      const result = await web.search({ query, maxResults: 3 });
      assert.ok(isRecord(result) && Array.isArray(result.sources) && result.sources.length > 0, 'public search must return sources');
    };
    await run({ quotas, search });
  } finally {
    try {
      if (server?.listening === true) await closeServer(server).catch(() => undefined);
      await root.fiber.dispose().catch(() => undefined);
    } finally {
      Date.now = originalNow;
      globalThis.fetch = originalFetch;
      if (originalStateDir === undefined) delete process.env[STATE_DIR_ENV];
      else process.env[STATE_DIR_ENV] = originalStateDir;
    }
  }
}

test.describe('配额观测顺序与失效公开行为', { platforms: ['node'], tags: ['smoke', 'integration'] }, () => {
  test('公开搜索失效后，迟到账户观测不回写且新余额保持有效', async () => {
    const clock = { now: Date.UTC(2042, 0, 10, 4) };
    const reference = 'DSH_E2E_QUOTA_ACCOUNT_OBSERVATION';
    const key = 'fixture-account-observation';
    const usage = Promise.withResolvers<FixtureOutcome>();
    const firstStarted = Promise.withResolvers<void>();
    let remaining = 90;
    let usageCalls = 0;
    let searchCalls = 0;
    await withHost(
      {
        clock,
        credentials: { [reference]: key },
        fixture: async (request) => {
          if (request.url === 'https://api.tavily.com/usage' && request.credential === key) {
            usageCalls += 1;
            if (usageCalls === 1) {
              firstStarted.resolve();
              return await usage.promise;
            }
            return { status: 200, body: tavilyQuota(remaining) };
          }
          if (request.url === 'https://api.tavily.com/search' && request.credential === key) {
            searchCalls += 1;
            return { status: 200, body: tavilySearch('account observation invalidation') };
          }
          throw new Error(`unexpected fixture request ${request.method} ${request.url}`);
        },
        pluginConfig: pluginConfig({
          tavilyEnabled: true,
          tavilyApiKeyEnv: reference,
          tavilyNetworkMode: 'host',
        }),
      },
      async (host) => {
        let stale: Promise<QuotaBody> | undefined;
        try {
          stale = host.quotas({ providerIds: ['tavily'] });
          await firstStarted.promise;
          await host.search('account observation public invalidation');
          remaining = 10;
          const fresh = await host.quotas({ providerIds: ['tavily'] });
          assert.equal(readingOf(fresh, 'tavily').remaining, 10);
          assert.equal(usageCalls, 2);
          usage.resolve({ status: 200, body: tavilyQuota(90) });
          const late = await stale;
          assert.equal(readingOf(late, 'tavily').remaining, 90);
          const immediate = await host.quotas({ providerIds: ['tavily'] });
          assert.equal(readingOf(immediate, 'tavily').remaining, 10);
          assert.equal(usageCalls, 2);
          clock.now += 3_000;
          const cached = await host.quotas({ providerIds: ['tavily'] });
          assert.equal(readingOf(cached, 'tavily').remaining, 10);
          assert.equal(readingOf(cached, 'tavily').cached, true);
          assert.equal(usageCalls, 2);
          assert.equal(searchCalls, 1);
        } finally {
          usage.resolve({ status: 200, body: tavilyQuota(90) });
          await stale?.catch(() => undefined);
        }
      },
    );
  });

  test('公开搜索失效后，迟到槽位观测不回写且新槽位余额保持有效', async () => {
    const clock = { now: Date.UTC(2042, 0, 11, 4) };
    const reference = 'DSH_E2E_QUOTA_SLOT_OBSERVATION';
    const key = 'fixture-slot-observation';
    const usage = Promise.withResolvers<FixtureOutcome>();
    const firstStarted = Promise.withResolvers<void>();
    let remaining = 80;
    let usageCalls = 0;
    let searchCalls = 0;
    await withHost(
      {
        clock,
        credentials: { [`${reference}_2`]: key },
        fixture: async (request) => {
          if (request.url === 'https://api.tavily.com/usage' && request.credential === key) {
            usageCalls += 1;
            if (usageCalls === 1) {
              firstStarted.resolve();
              return await usage.promise;
            }
            return { status: 200, body: tavilyQuota(remaining) };
          }
          if (request.url === 'https://api.tavily.com/search' && request.credential === key) {
            searchCalls += 1;
            return { status: 200, body: tavilySearch('slot observation invalidation') };
          }
          throw new Error(`unexpected fixture request ${request.method} ${request.url}`);
        },
        pluginConfig: pluginConfig({
          tavilyEnabled: true,
          tavilyApiKeyEnv: reference,
          tavilyNetworkMode: 'host',
        }),
      },
      async (host) => {
        let stale: Promise<QuotaBody> | undefined;
        try {
          stale = host.quotas({ providerIds: ['tavily'], slot: 2 });
          await firstStarted.promise;
          await host.search('slot observation public invalidation');
          remaining = 25;
          const fresh = await host.quotas({ providerIds: ['tavily'], slot: 2 });
          const freshReading = readingOf(fresh, 'tavily');
          assert.equal(freshReading.remaining, 25);
          assert.equal(freshReading.slot, 2);
          assert.equal(usageCalls, 2);
          usage.resolve({ status: 200, body: tavilyQuota(80) });
          const late = await stale;
          assert.equal(readingOf(late, 'tavily').remaining, 80);
          const immediate = await host.quotas({ providerIds: ['tavily'], slot: 2 });
          assert.equal(readingOf(immediate, 'tavily').remaining, 25);
          assert.equal(usageCalls, 2);
          clock.now += 3_000;
          const cached = await host.quotas({ providerIds: ['tavily'], slot: 2 });
          const cachedReading = readingOf(cached, 'tavily');
          assert.equal(cachedReading.remaining, 25);
          assert.equal(cachedReading.cached, true);
          assert.equal(cachedReading.slot, 2);
          assert.equal(usageCalls, 2);
          assert.equal(searchCalls, 1);
        } finally {
          usage.resolve({ status: 200, body: tavilyQuota(80) });
          await stale?.catch(() => undefined);
        }
      },
    );
  });

  test('公开搜索失效后，缓存过期时重新联网且无关槽位保留旧缓存', async () => {
    const clock = { now: Date.UTC(2042, 0, 13, 4) };
    const reference = 'DSH_E2E_QUOTA_CACHE_EXPIRY';
    const firstKey = 'fixture-cache-expiry-first';
    const secondKey = 'fixture-cache-expiry-second';
    const remaining = new Map([
      [firstKey, 90],
      [secondKey, 70],
    ]);
    const usageRequests: string[] = [];
    await withHost(
      {
        clock,
        credentials: { [reference]: firstKey, [`${reference}_2`]: secondKey },
        fixture: (request) => {
          if (request.url === 'https://api.tavily.com/usage') {
            const key = request.credential;
            assert.ok(key === firstKey || key === secondKey);
            usageRequests.push(key);
            return { status: 200, body: tavilyQuota(remaining.get(key) ?? 0) };
          }
          if (request.url === 'https://api.tavily.com/search' && request.credential === firstKey) {
            return { status: 200, body: tavilySearch('cached quota invalidation') };
          }
          throw new Error(`unexpected fixture request ${request.method} ${request.url}`);
        },
        pluginConfig: pluginConfig({ tavilyEnabled: true, tavilyApiKeyEnv: reference, tavilyNetworkMode: 'host' }),
      },
      async (host) => {
        const firstBefore = readingOf(await host.quotas({ providerIds: ['tavily'], slot: 1 }), 'tavily');
        const secondBefore = readingOf(await host.quotas({ providerIds: ['tavily'], slot: 2 }), 'tavily');
        assert.equal(firstBefore.remaining, 90);
        assert.equal(secondBefore.remaining, 70);
        assert.deepEqual(usageRequests, [firstKey, secondKey]);
        await host.search('cached quota public invalidation');
        assert.deepEqual(usageRequests, [firstKey, secondKey]);
        remaining.set(firstKey, 35);
        clock.now += 3_001;
        const fresh = readingOf(await host.quotas({ providerIds: ['tavily'], slot: 1 }), 'tavily');
        assert.equal(fresh.remaining, 35);
        assert.equal(fresh.slot, 1);
        assert.equal(fresh.cached, undefined);
        assert.deepEqual(usageRequests, [firstKey, secondKey, firstKey]);
        const unrelated = readingOf(await host.quotas({ providerIds: ['tavily'], slot: 2 }), 'tavily');
        assert.equal(unrelated.remaining, 70);
        assert.equal(unrelated.slot, 2);
        assert.equal(unrelated.cached, true);
        assert.deepEqual(usageRequests, [firstKey, secondKey, firstKey]);
      },
    );
  });

  test('无密钥本地配额仍可经公开管理路由读取', async () => {
    const clock = { now: Date.UTC(2042, 0, 12, 4) };
    let fetchCalls = 0;
    await withHost(
      {
        clock,
        credentials: {},
        fixture: () => {
          fetchCalls += 1;
          throw new Error('local quota must not perform network requests');
        },
        pluginConfig: pluginConfig({ httpEnabled: true }),
      },
      async (host) => {
        const body = await host.quotas({ providerIds: ['http'] });
        const reading = readingOf(body, 'http');
        assert.equal(reading.ok, true);
        assert.equal(reading.providerId, 'http');
        assert.equal(reading.access, 'local');
        assert.equal(reading.freeEligible, true);
        assert.equal(fetchCalls, 0);
      },
    );
  });
});
