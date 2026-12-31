import assert from 'node:assert/strict';
import https from 'node:https';
import { Readable } from 'node:stream';
import type { WebFetchProvider } from '@deepseek-ai/dsh-web/types';
import { test } from 'e2e';
import { apply, Config } from '../src/index.ts';

const BASE = 'https://203.0.113.42';
const CLOUD_ENDPOINT = 'https://api.tavily.com/extract';
const TAVILY_KEY_ENV = 'DSH_E2E_FETCH_NOT_FOUND_TAVILY_KEY';
const CLOUD_TEXT = 'Cloud extracted body with enough readable content for a public page response.';

const BASE_CONFIG = {
  searchMode: 'fast',
  fetchMode: 'fast',
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  httpEnabled: true,
  fetchOrder: 'http,tavily',
  cleanFetchOrder: 'http,tavily',
  anysearchEnabled: false,
  keenableEnabled: false,
  tavilyEnabled: true,
  tavilyFetchEnabled: true,
  tavilySearchEnabled: false,
  tavilyNetworkMode: 'host',
  tavilyApiKeyEnv: TAVILY_KEY_ENV,
  firecrawlEnabled: false,
  exaEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  requestTimeoutMs: 5_000,
  fetchCacheTtlMs: 600_000,
  fetchCacheMaxEntries: 100,
} as const;

interface DirectResponse {
  readonly status: number;
  readonly html: string;
}

function registerAuto() {
  const fetchers = new Map<string, WebFetchProvider>();
  apply(
    {
      credentials: { resolve: async () => undefined },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: () => undefined,
        registerFetchProvider: (provider: WebFetchProvider) => fetchers.set(provider.id, provider),
      },
    } as never,
    Config(BASE_CONFIG) as never,
  );
  const auto = fetchers.get('auto');
  assert.ok(auto);
  return auto;
}

function installDirectTransport(respond: (url: string) => DirectResponse) {
  const original = https.request;
  const requested: string[] = [];
  https.request = ((options: https.RequestOptions, callback?: (message: unknown) => void) => {
    const url = `https://${String(options.hostname)}${String(options.path)}`;
    requested.push(url);
    const reply = respond(url);
    const message = Object.assign(Readable.from([Buffer.from(reply.html)]), {
      statusCode: reply.status,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    if (callback !== undefined) queueMicrotask(() => callback(message));
    const request = {
      on() {
        return request;
      },
      end: () => undefined,
    };
    return request;
  }) as unknown as typeof https.request;
  return {
    requested,
    restore() {
      https.request = original;
    },
  };
}

function installCloudTransport() {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push(url);
    if (url !== CLOUD_ENDPOINT) throw new Error(`Unexpected cloud request: ${url}`);
    const payload = JSON.parse(String(init?.body ?? '{}')) as { urls?: string[] };
    const target = payload.urls?.[0] ?? BASE + '/moved-old-path';
    return Response.json({ results: [{ url: target, raw_content: CLOUD_TEXT }] });
  }) as typeof fetch;
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

async function withFetchHost<T>(
  respond: (url: string) => DirectResponse,
  run: (auto: WebFetchProvider, direct: { readonly requested: string[] }, cloudCalls: string[]) => Promise<T>,
): Promise<T> {
  const previousKey = process.env[TAVILY_KEY_ENV];
  process.env[TAVILY_KEY_ENV] = 'fixture-tavily-key';
  const direct = installDirectTransport(respond);
  const cloud = installCloudTransport();
  try {
    const auto = registerAuto();
    return await run(auto, direct, cloud.calls);
  } finally {
    direct.restore();
    cloud.restore();
    if (previousKey === undefined) delete process.env[TAVILY_KEY_ENV];
    else process.env[TAVILY_KEY_ENV] = previousKey;
  }
}

test.describe('HTTP 404 目标页外部行为', { platforms: ['node'], tags: ['logic', 'smoke'] }, () => {
  test('直连 404 不返回伪成功正文，也不把同一 URL 回退给云端抓取', { tags: ['good'] }, async () => {
    const target = BASE + '/moved-old-path';
    await withFetchHost(
      () => ({
        status: 404,
        html: '<html><head><title>404</title></head><body>Page not found</body></html>',
      }),
      async (auto, direct, cloudCalls) => {
        let caught: unknown;
        let result: unknown;
        try {
          result = await auto.fetch({ url: target });
        } catch (error) {
          caught = error;
        }
        assert.deepEqual(cloudCalls, []);
        assert.equal(result, undefined);
        assert.ok(caught instanceof Error);
        assert.match(caught.message, /404/u);
        assert.deepEqual(direct.requested, [target]);
      },
    );
  });

  test('连续 404 不会把直连 provider 计入熔断而阻断后续有效抓取', { tags: ['good'] }, async () => {
    await withFetchHost(
      (url) => {
        const missing = url.includes('/missing-');
        return {
          status: missing ? 404 : 200,
          html: missing
            ? '<html><head><title>404</title></head><body>Page not found</body></html>'
            : '<html><head><title>OK</title></head><body><main><h1>Valid Page</h1><p>Useful content present here.</p></main></body></html>',
        };
      },
      async (auto, direct, cloudCalls) => {
        for (let index = 0; index < 3; index += 1) {
          let caught: unknown;
          try {
            await auto.fetch({ url: `${BASE}/missing-${index}` });
          } catch (error) {
            caught = error;
          }
          assert.ok(caught instanceof Error);
          assert.match(caught.message, /404/u);
        }
        const ok = await auto.fetch({ url: BASE + '/ok' });
        assert.equal(ok.statusCode, 200);
        assert.match(ok.body.content, /Useful content/u);
        assert.deepEqual(direct.requested, [BASE + '/missing-0', BASE + '/missing-1', BASE + '/missing-2', BASE + '/ok']);
        assert.deepEqual(cloudCalls, []);
      },
    );
  });
});
