import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { expect, test } from 'e2e';
import { credentialFailureKind } from '../src/errors.ts';
import { readResponseText, requestJSON } from '../src/http.ts';
import { isPrivateAddress } from '../src/host.ts';
import { fetchPinned } from '../src/pinnedFetch.ts';
import { createProbe } from '../src/probe.ts';

async function rejectionOf(run: () => Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await run();
  } catch (error) {
    return error as Record<string, unknown>;
  }
  throw new Error('expected promise to reject');
}

test.describe('垃圾清理审计缺陷回归：凭据错误分类', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('明确的鉴权失败信号优先于泛化 forbidden 站点拦截文本', () => {
    expect(credentialFailureKind({ message: 'forbidden: invalid api key' })).toBe('auth');
    expect(credentialFailureKind({ message: '403 forbidden: invalid api key' }, 401)).toBe('auth');
    expect(credentialFailureKind({ message: '403 Forbidden' }, 403)).toBe('auth');
    expect(credentialFailureKind({ message: 'Access denied: unauthorized' })).toBe('auth');
  });

  test('真正的目标站人机验证与登录墙仍判为 blocked', () => {
    expect(credentialFailureKind({ message: 'Cloudflare challenge' })).toBe('blocked');
    expect(credentialFailureKind({ message: 'Just a moment... checking your browser' })).toBe('blocked');
    expect(credentialFailureKind({ message: 'Authentication required - please log in' })).toBe('blocked');
    expect(credentialFailureKind({ message: 'login wall' })).toBe('blocked');
    expect(credentialFailureKind({ message: 'too many requests' })).toBe('rate');
  });
});

test.describe('垃圾清理审计缺陷回归：HTTP 响应处理', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('readResponseText 在 response.body 为 null 时仍按字节数执行 maxBytes 上限', async () => {
    const oversized = await rejectionOf(() =>
      readResponseText(
        {
          status: 200,
          headers: new Headers({ 'content-type': 'text/plain; charset=utf-8' }),
          body: null,
          text: async () => 'a'.repeat(50_000),
        },
        { maxBytes: 1024, provider: 'test', operation: 'fetch', tooLargeCode: 'WEB_FETCH_TOO_LARGE' },
      ),
    );
    expect(oversized.code).toBe('WEB_FETCH_TOO_LARGE');
    expect(String(oversized.message)).toContain('exceeded 1024 bytes');

    const multibyte = await rejectionOf(() =>
      readResponseText(
        {
          status: 200,
          headers: new Headers(),
          body: null,
          text: async () => '中文'.repeat(200),
        },
        { maxBytes: 1024, provider: 'test', operation: 'fetch', tooLargeCode: 'WEB_FETCH_TOO_LARGE' },
      ),
    );
    expect(multibyte.code).toBe('WEB_FETCH_TOO_LARGE');

    const okText = await readResponseText(
      {
        status: 200,
        headers: new Headers(),
        body: null,
        text: async () => 'ok',
      },
      { maxBytes: 1024 },
    );
    expect(okText).toBe('ok');
  });

  test('direct 直连模式收到 204/205 状态码时不抛 TypeError 并返回对应状态', async () => {
    const bindAddress = Object.values(networkInterfaces())
      .flat()
      .find((entry) => entry?.family === 'IPv4' && !isPrivateAddress(entry.address))?.address;
    expect(typeof bindAddress).toBe('string');
    if (bindAddress === undefined) return;

    const server = http.createServer((req, res) => {
      if (req.url === '/no-content') {
        res.statusCode = 204;
        res.end();
        return;
      }
      if (req.url === '/reset-content') {
        res.statusCode = 205;
        res.end();
        return;
      }
      if (req.url === '/not-modified') {
        res.statusCode = 304;
        res.end();
        return;
      }
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, bindAddress, resolve);
    });
    const { port } = server.address() as AddressInfo;
    try {
      const noContent = await requestJSON(`http://${bindAddress}:${port}/no-content`, {
        networkMode: 'direct',
        parse: 'text',
        timeoutMs: 5_000,
      });
      expect(noContent.response.status).toBe(204);
      expect(noContent.data).toBe('');

      const resetContent = await requestJSON(`http://${bindAddress}:${port}/reset-content`, {
        networkMode: 'direct',
        parse: 'text',
        timeoutMs: 5_000,
      });
      expect(resetContent.response.status).toBe(205);

      const notModified = await rejectionOf(() =>
        requestJSON(`http://${bindAddress}:${port}/not-modified`, {
          networkMode: 'direct',
          parse: 'text',
          timeoutMs: 5_000,
        }),
      );
      expect(notModified.status).toBe(304);
      expect(notModified.code).toBe('WEB_PROVIDER_ERROR');
      expect(String(notModified.message)).toBe('provider request failed (HTTP 304)');

      const head = await requestJSON(`http://${bindAddress}:${port}/no-content`, {
        networkMode: 'direct',
        method: 'HEAD',
        parse: 'text',
        timeoutMs: 5_000,
      });
      expect(head.response.status).toBe(204);
      expect(head.data).toBe('');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test.describe('垃圾清理审计缺陷回归：host 代理与探测', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('fetchPinned 的 viaHostProxy 分支透传 method 与 body', async () => {
    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const hostFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), init });
      return new Response('proxied');
    }) as typeof fetch;

    const response = await fetchPinned('https://example.com/echo', {
      viaHostProxy: true,
      method: 'POST',
      body: 'a=1',
      fetch: hostFetch,
    });
    expect(response.status).toBe(200);
    expect(seen[0]?.init?.method).toBe('POST');
    expect(seen[0]?.init?.body).toBe('a=1');

    await fetchPinned('https://example.com/default', { viaHostProxy: true, fetch: hostFetch });
    expect(seen[1]?.init?.method).toBe('GET');
    expect(seen[1]?.init?.body).toBeUndefined();
  });

  test('createProbe 对 fetch 返回 4xx/5xx statusCode 抛出失败而对 2xx/3xx 返回 ok', async () => {
    const settings = () => ({ requestTimeoutMs: 5_000 });
    for (const statusCode of [401, 403, 429, 500]) {
      const probe = createProbe({
        providers: {
          http: {
            fetch: async () => ({ statusCode }),
          },
        },
        settings,
      });
      const failure = await rejectionOf(() => probe('http', 'fetch'));
      expect(failure.code).toBe(statusCode === 429 ? 'WEB_RATE_LIMITED' : 'WEB_PROVIDER_ERROR');
      expect(failure.status).toBe(statusCode);
    }

    for (const statusCode of [200, 301]) {
      const probe = createProbe({
        providers: {
          http: {
            fetch: async () => ({ statusCode }),
          },
        },
        settings,
      });
      const result = await probe('http', 'fetch');
      expect(result.ok).toBe(true);
      expect(result.statusCode).toBe(statusCode);
    }
  });
});
