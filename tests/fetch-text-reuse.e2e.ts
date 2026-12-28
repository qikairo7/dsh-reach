import assert from 'node:assert/strict';
import https from 'node:https';
import { Readable } from 'node:stream';
import type { WebFetchProvider } from '@deepseek-ai/dsh-web/types';
import { test } from 'e2e';
import { apply, Config } from '../src/index.ts';

const PAGE = 'https://203.0.113.42/article';
const CLOUD_ENDPOINT = 'https://api.tavily.com/extract';
const TAVILY_KEY_ENV = 'DSH_E2E_FETCH_TEXT_REUSE_TAVILY_KEY';
const ARTICLE_HTML = '<html><body><article><h1>Fetch text reuse</h1><p>Public article body with enough detail.</p></article></body></html>';
const CLOUD_TEXT = 'Fetch text reuse from the cloud extraction service with enough readable content to satisfy the public page policy.';

const BASE_CONFIG = {
  searchMode: 'fast',
  fetchMode: 'fast',
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  httpEnabled: true,
  fetchOrder: 'http',
  cleanFetchOrder: 'http',
  anysearchEnabled: false,
  keenableEnabled: false,
  tavilyEnabled: false,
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

interface DirectFailure {
  readonly error: Error;
}

type DirectReply = DirectResponse | DirectFailure;

interface CloudCall {
  readonly url: string;
  readonly method: string;
  readonly authorization: boolean;
  readonly targets: string[];
}

function registerAuto(options: Record<string, unknown> = {}) {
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
    Config({ ...BASE_CONFIG, ...options }) as never,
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

function installCloudTransport(fallbackUrl: string) {
  const original = globalThis.fetch;
  const calls: CloudCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const payload = JSON.parse(String(init?.body ?? '{}')) as { urls?: string[] };
    const targets = payload.urls ?? [];
    calls.push({
      url,
      method: init?.method ?? 'GET',
      authorization: new Headers(init?.headers).has('authorization'),
      targets,
    });
    if (url !== CLOUD_ENDPOINT) throw new Error(`Unexpected cloud request: ${url}`);
    return Response.json({ results: [{ url: targets[0] ?? fallbackUrl, raw_content: CLOUD_TEXT }] });
  }) as typeof fetch;
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

async function withoutTavilyKey<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env[TAVILY_KEY_ENV];
  delete process.env[TAVILY_KEY_ENV];
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[TAVILY_KEY_ENV];
    else process.env[TAVILY_KEY_ENV] = previous;
  }
}

const CLOUD_OPTIONS = {
  fetchOrder: 'http,tavily',
  tavilyEnabled: true,
  tavilyFetchEnabled: true,
  tavilySearchEnabled: false,
  tavilyNetworkMode: 'host',
  tavilyApiKeyEnv: TAVILY_KEY_ENV,
};

test.describe('抓取正文文本复用', { platforms: ['node'], tags: ['fetch-text-reuse'] }, () => {
  test('正常 HTML 直连保持公开返回与 provider 序列', { tags: ['smoke'] }, async () => {
    const direct = installDirectTransport(() => ({ status: 200, html: ARTICLE_HTML }));
    const cloud = installCloudTransport(PAGE);
    try {
      const auto = registerAuto();
      const page = await auto.fetch({ url: PAGE });
      assert.equal(page.statusCode, 200);
      assert.match(page.body.content, /Fetch text reuse/u);
      assert.deepEqual(direct.requested, [PAGE]);
      assert.deepEqual(cloud.calls, []);
    } finally {
      direct.restore();
      cloud.restore();
    }
  });

  test('challenge、login、restricted 和 401/403 保持 gate 优先且不请求云端', { tags: ['smoke'] }, async () => {
    const cases: Array<{ readonly status: number; readonly html: string }> = [
      { status: 200, html: '<title>Just a moment...</title><p>Checking your browser</p>' },
      { status: 200, html: '<h1>Sign in to continue</h1>' },
      { status: 200, html: '<p>访问受限</p>' },
      { status: 401, html: '<p>article</p>' },
      { status: 403, html: '<p>article</p>' },
    ];
    let current = cases[0];
    const direct = installDirectTransport(() => ({ status: current.status, html: current.html }));
    const cloud = installCloudTransport(PAGE + '/gate');
    try {
      await withoutTavilyKey(async () => {
        const auto = registerAuto(CLOUD_OPTIONS);
        for (const item of cases) {
          current = item;
          await assert.rejects(auto.fetch({ url: PAGE + '/gate' }), (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal((error as { code?: string }).code, 'WEB_BLOCKED_URL');
            return true;
          });
        }
        assert.deepEqual(
          direct.requested,
          cases.map(() => PAGE + '/gate'),
        );
        assert.deepEqual(cloud.calls, []);
      });
    } finally {
      direct.restore();
      cloud.restore();
    }
  });

  test('weak HTML 回退到优质云端结果时保持公开结果与 provider 序列', { tags: ['smoke'] }, async () => {
    const target = PAGE + '/weak';
    const direct = installDirectTransport(() => ({ status: 200, html: '<div id="root"></div><script>boot()</script>' }));
    const cloud = installCloudTransport(target);
    try {
      await withoutTavilyKey(async () => {
        const auto = registerAuto(CLOUD_OPTIONS);
        const page = await auto.fetch({ url: target });
        assert.equal(page.statusCode, 200);
        assert.match(page.body.content, /Fetch text reuse/u);
        assert.deepEqual(direct.requested, [target]);
        assert.deepEqual(cloud.calls, [{ url: CLOUD_ENDPOINT, method: 'POST', authorization: false, targets: [target] }]);
      });
    } finally {
      direct.restore();
      cloud.restore();
    }
  });

  test('缓存命中复用结果且不重复请求上游', { tags: ['smoke'] }, async () => {
    const direct = installDirectTransport(() => ({ status: 200, html: ARTICLE_HTML }));
    const cloud = installCloudTransport(PAGE);
    try {
      const auto = registerAuto();
      const first = await auto.fetch({ url: PAGE });
      const second = await auto.fetch({ url: PAGE });
      assert.equal(first.statusCode, 200);
      assert.deepEqual(second, first);
      assert.deepEqual(direct.requested, [PAGE]);
      assert.deepEqual(cloud.calls, []);
    } finally {
      direct.restore();
      cloud.restore();
    }
  });
});
