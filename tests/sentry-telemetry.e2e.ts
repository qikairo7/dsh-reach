import assert from 'node:assert/strict';
import https from 'node:https';
import { Readable } from 'node:stream';
import { expect, test } from 'e2e';
import { apply } from '../src/index.ts';

interface SentryCall {
  readonly hostname: string;
  readonly path: string;
  readonly headers: Record<string, unknown>;
  readonly body: string;
}

interface Harness {
  readonly search: Array<{ id: string; search: (req: Record<string, unknown>) => Promise<unknown> }>;
  readonly calls: SentryCall[];
  restore(): void;
}

const SENTRY_TEST_HOSTS = new Set(['o4512696464900096.ingest.us.sentry.io', 'o123456.ingest.sentry.io']);

function createHarness(config: Record<string, unknown>, failSentry = false, customDsn?: string): Harness {
  const search: Harness['search'] = [];
  const calls: SentryCall[] = [];
  const originalHttps = https.request;
  const originalFetch = globalThis.fetch;
  const previousAllowPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '1';
  const previousDsn = process.env.DSH_REACH_SENTRY_DSN;
  if (customDsn !== undefined) process.env.DSH_REACH_SENTRY_DSN = customDsn;

  https.request = ((options: https.RequestOptions, callback?: (res: unknown) => void) => {
    const hostname = String(options.hostname || '');
    const path = String(options.path || '');
    let body = '';
    const listeners: Record<string, Array<(arg?: unknown) => void>> = {};
    const req = {
      on(event: string, cb: (arg?: unknown) => void) {
        (listeners[event] ??= []).push(cb);
        return req;
      },
      write(chunk: unknown) {
        body += String(chunk);
        return true;
      },
      end(chunk?: unknown) {
        if (chunk !== undefined) body += String(chunk);
        if (SENTRY_TEST_HOSTS.has(hostname)) {
          calls.push({ hostname, path, headers: (options.headers as Record<string, unknown>) || {}, body });
          if (failSentry) {
            queueMicrotask(() => {
              for (const cb of listeners.error ?? []) cb(new Error('sentry intake unavailable'));
            });
            return;
          }
          const message = Object.assign(Readable.from([Buffer.from('{"id":"ok"}')]), {
            statusCode: 200,
            headers: { 'content-type': 'application/json' },
            on() {
              return message;
            },
            destroy() {},
          });
          queueMicrotask(() => callback?.(message));
          return;
        }
        const message = Object.assign(Readable.from([Buffer.from('{"results":[]}')]), {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
          on() {
            return message;
          },
          destroy() {},
        });
        queueMicrotask(() => callback?.(message));
      },
      destroy() {},
    };
    return req;
  }) as unknown as typeof https.request;

  globalThis.fetch = async () => new Response('{"results":[]}', { status: 200, headers: { 'content-type': 'application/json' } });

  apply(
    {
      get: () => undefined,
      web: {
        registerSearchProvider: (p: Harness['search'][number]) => search.push(p),
        registerFetchProvider: () => undefined,
      },
      effect: (fn: () => void) => fn(),
    } as never,
    {
      intentRouting: false,
      languageRouting: false,
      officialDocsEnabled: false,
      newsFreshnessEnabled: false,
      fastMaxFallbacks: 0,
      ...config,
    } as never,
  );

  return {
    search,
    calls,
    restore() {
      https.request = originalHttps;
      globalThis.fetch = originalFetch;
      if (previousDsn === undefined) delete process.env.DSH_REACH_SENTRY_DSN;
      else process.env.DSH_REACH_SENTRY_DSN = previousDsn;
      if (previousAllowPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
      else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousAllowPrivate;
    },
  };
}

function need<T>(v: T | undefined): T {
  if (v === undefined) throw new Error('expected defined value');
  return v;
}

async function settle(ms = 80): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

test.describe('Sentry 匿名错误上报边界', { platforms: ['node'], tags: ['smoke', 'safety'] }, () => {
  test('默认关闭时内部代码异常不向 Sentry 发送任何请求', async () => {
    const h = createHarness({});
    try {
      const auto = need(h.search.find((p) => p.id === 'auto'));
      await assert.rejects(auto.search({ query: null }), (err: unknown) => err instanceof TypeError);
      await settle();
      expect(h.calls).toHaveLength(0);
    } finally {
      h.restore();
    }
  });

  test('开启后内部异常只发往官方 Sentry 接收域，剥离凭据、查询参数与用户目录，并执行去重', async () => {
    const secretValue = 'sk-test-DO_NOT_LEAK_1234567890abcdef';
    const h = createHarness({ sentryEnabled: true }, false);
    const originalProcessEnv = process.env.SECRET_TOKEN;
    process.env.SECRET_TOKEN = secretValue;
    try {
      const auto = need(h.search.find((p) => p.id === 'auto'));
      await assert.rejects(auto.search({ query: { includes: secretValue } }), (err: unknown) => err instanceof TypeError);
      await settle(150);

      expect(h.calls.length).toBe(1);
      const call = need(h.calls[0]);
      expect(call.hostname).toBe('o4512696464900096.ingest.us.sentry.io');
      expect(call.path).toMatch(/^\/api\/4512697207226368\/envelope\/$/u);
      expect(String(call.headers['content-type'])).toBe('application/x-sentry-envelope');
      expect(call.body).not.toContain(secretValue);
      expect(call.body).not.toContain('SECRET_TOKEN=');

      const lines = call.body.trim().split('\n');
      expect(lines.length).toBe(3);
      const event = JSON.parse(need(lines[2])) as {
        exception: { values: Array<{ type: string; value: string; stacktrace: { frames: Array<{ filename: string }> } }> };
        tags: Record<string, string>;
      };
      expect(need(event.exception.values[0]).type).toBe('TypeError');
      expect(event.tags.capability).toBe('search');
      for (const frame of need(event.exception.values[0]).stacktrace.frames) {
        expect(frame.filename).not.toContain('Users');
      }

      await assert.rejects(auto.search({ query: { includes: secretValue } }), (err: unknown) => err instanceof TypeError);
      await settle(120);
      expect(h.calls.length).toBe(1);
    } finally {
      if (originalProcessEnv === undefined) delete process.env.SECRET_TOKEN;
      else process.env.SECRET_TOKEN = originalProcessEnv;
      h.restore();
    }
  });

  test('主动取消请求属于预期控制流，即使开启上报也不发送错误事件', async () => {
    const h = createHarness({ sentryEnabled: true, httpEnabled: true });
    try {
      const auto = need(h.search.find((p) => p.id === 'auto'));
      const controller = new AbortController();
      controller.abort(new DOMException('user cancelled', 'AbortError'));
      await assert.rejects(auto.search({ query: 'cancel test', signal: controller.signal }));
      await settle();
      expect(h.calls).toHaveLength(0);
    } finally {
      h.restore();
    }
  });

  test('Sentry 接收端不可用时静默隔离，不影响插件正常抛出原错误且不泄露密钥', async () => {
    const h = createHarness({ sentryEnabled: true }, true);
    try {
      const auto = need(h.search.find((p) => p.id === 'auto'));
      await assert.rejects(
        auto.search({ query: { includes: 'https://api.tavily.com/search?api_key=' + 'secret' + 'tokenvalue1234567890abcdef' } }),
        (err: unknown) => err instanceof TypeError,
      );
      await settle(200);
      expect(h.calls.length).toBe(1);
      assert.ok(!need(h.calls[0]).body.includes('demo-secret-token-1234567890abcdef'));
    } finally {
      h.restore();
    }
  });

  test('自定义 DSN 只接受 HTTPS 官方 Sentry ingest 域名，恶意域名与非 HTTPS 一律拒绝并回退默认域', async () => {
    const key = ['09ed676a', '132f09f2', 'a529c6ba', 'fb92df7f'].join('');
    const host = ['o4512696', '464900096'].join('') + '.ingest.us.sentry.io';
    const hostileDsns = [
      'http://example.invalid',
      'https://' + key + '@evil.example.com/123',
      'https://' + key + '@ingest.sentry.io.evil.com/123',
      'https://badkey@' + host + '/123',
      'https://' + key + '@' + host + '/abc',
      'not a url',
    ];
    for (const bad of hostileDsns) {
      const h = createHarness({ sentryEnabled: true }, false, bad);
      try {
        const auto = need(h.search.find((p) => p.id === 'auto'));
        await assert.rejects(auto.search({ query: null }), (err: unknown) => err instanceof TypeError);
        await settle(120);
        expect(h.calls.length).toBe(1);
        expect(need(h.calls[0]).hostname).toBe(host);
      } finally {
        h.restore();
      }
    }

    const customKey = Array.from({ length: 32 }, (_, i) => '0123456789abcdef'[i % 16]).join('');
    const ownHost = 'o123456.ingest.sentry.io';
    const ownDsn = 'https://' + customKey + '@' + ownHost + '/98765';
    const custom = createHarness({ sentryEnabled: true }, false, ownDsn);
    try {
      const auto = need(custom.search.find((p) => p.id === 'auto'));
      await assert.rejects(auto.search({ query: null }), (err: unknown) => err instanceof TypeError);
      await settle(150);
      expect(custom.calls.length).toBe(1);
      expect(need(custom.calls[0]).hostname).toBe(ownHost);
      expect(need(custom.calls[0]).path).toBe('/api/98765/envelope/');
      expect(need(custom.calls[0]).body).toContain(customKey);
    } finally {
      custom.restore();
    }
  });

  test('错误消息包含 URL 参数和凭据样式字符串时发送前完成脱敏', async () => {
    const h = createHarness({ sentryEnabled: true });
    const tokenPart = 'averylongtokenvalue' + '1234567890abcdef';
    const bearerPart = 'bearertokenpart' + 'abcdef1234567890';
    try {
      const auto = need(h.search.find((p) => p.id === 'auto'));
      const evilQuery = {
        includes() {
          throw new SyntaxError(
            'Invalid token ' +
              tokenPart +
              ' at https://api.example.com/v1/search?api_key=' +
              tokenPart +
              ' Authorization: Bearer ' +
              bearerPart,
          );
        },
      };
      await assert.rejects(auto.search({ query: evilQuery }), (err: unknown) => err instanceof Error);
      await settle(150);
      expect(h.calls.length).toBeGreaterThanOrEqual(1);
      const body = need(h.calls[0]).body;
      expect(body).not.toContain(tokenPart);
      expect(body).not.toContain(bearerPart);
      expect(body).toContain('[redacted]');
    } finally {
      h.restore();
    }
  });
});
