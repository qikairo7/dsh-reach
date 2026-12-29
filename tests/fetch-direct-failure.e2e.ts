import assert from 'node:assert/strict';
import https from 'node:https';
import { Readable } from 'node:stream';
import type { WebFetchProvider } from '@deepseek-ai/dsh-web/types';
import { test } from 'e2e';
import { apply, Config } from '../src/index.ts';

const BASE = 'https://203.0.113.42';
const FIRECRAWL_KEY_ENV = 'DSH_E2E_FETCH_DIRECT_FAILURE_FIRECRAWL_KEY';

const BASE_CONFIG = {
  searchMode: 'fast',
  fetchMode: 'fast',
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  httpEnabled: true,
  fetchOrder: 'http,firecrawl',
  cleanFetchOrder: 'http,firecrawl',
  anysearchEnabled: false,
  keenableEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: true,
  firecrawlFetchEnabled: true,
  firecrawlSearchEnabled: false,
  firecrawlNetworkMode: 'host',
  firecrawlApiKeyEnv: FIRECRAWL_KEY_ENV,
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

interface DirectFailure {
  readonly error: Error;
}

type DirectReply = DirectResponse | DirectFailure;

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

function installDirectTransport(respond: (url: string) => DirectReply) {
  const original = https.request;
  const requested: string[] = [];
  https.request = ((options: https.RequestOptions, callback?: (message: unknown) => void) => {
    const url = `https://${String(options.hostname)}${String(options.path)}`;
    requested.push(url);
    const reply = respond(url);
    if ('error' in reply) throw reply.error;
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

async function fetchFailure(path: string, respond: (url: string) => DirectReply): Promise<string> {
  const originalFetch = globalThis.fetch;
  const previousKey = process.env[FIRECRAWL_KEY_ENV];
  const cloudCalls: string[] = [];
  process.env[FIRECRAWL_KEY_ENV] = 'fixture-firecrawl-key';
  globalThis.fetch = (async (input: string | URL | Request) => {
    cloudCalls.push(input instanceof Request ? input.url : String(input));
    throw new Error('Unexpected cloud request');
  }) as typeof fetch;
  const direct = installDirectTransport(respond);
  try {
    const auto = registerAuto();
    const target = BASE + '/hidden-path' + path;
    let caught: unknown;
    try {
      await auto.fetch({ url: target });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error);
    const failure = caught as Error & { code?: string; cause?: unknown };
    assert.deepEqual(direct.requested, [target]);
    assert.deepEqual(cloudCalls, []);
    assert.equal(failure.cause, undefined);
    assert.doesNotMatch(failure.message, /203[.]0[.]113[.]42|hidden-path|query-marker|secret-marker|header-marker|Bearer/iu);
    assert.equal(failure.code, 'WEB_BLOCKED_URL');
    assert.match(failure.message, /cloud fallback.*(?:safety|policy)/iu);
    return failure.message;
  } finally {
    direct.restore();
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env[FIRECRAWL_KEY_ENV];
    else process.env[FIRECRAWL_KEY_ENV] = previousKey;
  }
}

test.describe('直连失败且安全策略限制云端回退', { platforms: ['node'], tags: ['smoke', 'cloud-policy'] }, () => {
  test('普通查询串保留目标站点的 HTTP 状态', async () => {
    const message = await fetchFailure('?q=query-marker', () => ({ status: 503, html: '' }));
    assert.match(message, /HTTP 503/u);
  });

  test('签名链接保留超时原因，不暴露网络异常中的 URL 和请求头', async () => {
    const message = await fetchFailure('?signature=secret-marker', (url) => {
      const failure = new Error(url + ' Bearer header-marker');
      failure.name = 'TimeoutError';
      return { error: failure };
    });
    assert.match(message, /HTTP.*timed out/iu);
  });

  test('普通传输错误不转发原始异常文本或嵌套原因', async () => {
    const message = await fetchFailure('/token/secret-marker', (url) => ({ error: new Error(url + ' Bearer header-marker') }));
    assert.match(message, /HTTP.*failed/iu);
  });

  test('查询页缺少可读正文时说明直连内容问题', async () => {
    const message = await fetchFailure('?page=2', () => ({ status: 200, html: '   ' }));
    assert.match(message, /no readable/iu);
  });
});
