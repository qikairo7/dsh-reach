import { expect, test } from 'e2e';
import { AutoFetchProvider } from '../src/providers/router.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

test.describe('HTTP 404 目标页外部行为', { platforms: ['node'], tags: ['logic', 'smoke'] }, () => {
  test('直连 404 不返回伪成功正文，也不把同一 URL 回退给云端抓取', async () => {
    const cloudCalls: string[] = [];
    const settings = {
      ...DEFAULT_SETTINGS,
      fetchMode: 'fast',
      httpEnabled: true,
      fetchOrder: ['http', 'anysearch'],
    };
    const httpProvider = new HttpFetchProvider({
      settings: () => settings,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetch: async (url) =>
        ({
          status: 404,
          ok: false,
          headers: new Headers({ 'content-type': 'text/html' }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('<html><head><title>404</title></head><body>Page not found</body></html>'));
              controller.close();
            },
          }),
          url,
          bodyUsed: false,
        }) as never,
    });
    const cloudProvider = {
      id: 'anysearch',
      available: () => true,
      ready: async () => true,
      fetch: async (req: { url: string }) => {
        cloudCalls.push(req.url);
        return { url: req.url, statusCode: 200, body: { kind: 'text' as const, content: 'cloud extracted body' }, truncated: false };
      },
    };
    const fetchProvider = new AutoFetchProvider({
      settings: () => settings as never,
      providers: { http: httpProvider, anysearch: cloudProvider },
    });

    let caught: unknown;
    let result: unknown;
    try {
      result = await fetchProvider.fetch({ url: 'https://docs.example.test/moved-old-path' });
    } catch (error) {
      caught = error;
    }

    expect(cloudCalls, '目标不存在时不应回退把 URL 发给云端提取').toEqual([]);
    expect(result, '404 不应作为正常抓取结果返回').toBeUndefined();
    expect(String((caught as Error | undefined)?.message ?? '')).toContain('404');
  });

  test('连续 404 不会把直连 provider 计入熔断而阻断后续有效抓取', async () => {
    const cloudCalls: string[] = [];
    const settings = {
      ...DEFAULT_SETTINGS,
      fetchMode: 'fast',
      httpEnabled: true,
      fetchOrder: ['http', 'anysearch'],
    };
    const httpProvider = new HttpFetchProvider({
      settings: () => settings,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetch: async (url) => {
        const missing = url.includes('/missing-');
        const body = missing
          ? '<html><head><title>404</title></head><body>Page not found</body></html>'
          : '<html><head><title>OK</title></head><body><main><h1>Valid Page</h1><p>Useful content present here.</p></main></body></html>';
        return {
          status: missing ? 404 : 200,
          ok: !missing,
          headers: new Headers({ 'content-type': 'text/html' }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(body));
              controller.close();
            },
          }),
          url,
          bodyUsed: false,
        } as never;
      },
    });
    const cloudProvider = {
      id: 'anysearch',
      available: () => true,
      ready: async () => true,
      fetch: async (req: { url: string }) => {
        cloudCalls.push(req.url);
        return { url: req.url, statusCode: 200, body: { kind: 'text' as const, content: 'cloud extracted body' }, truncated: false };
      },
    };
    const fetchProvider = new AutoFetchProvider({
      settings: () => settings as never,
      providers: { http: httpProvider, anysearch: cloudProvider },
    });

    for (let i = 0; i < 3; i += 1) {
      let caught: unknown;
      try {
        await fetchProvider.fetch({ url: `https://docs.example.test/missing-${i}` });
      } catch (error) {
        caught = error;
      }
      expect(String((caught as Error | undefined)?.message ?? '')).toContain('404');
    }
    const ok = await fetchProvider.fetch({ url: 'https://docs.example.test/ok' });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.content).toContain('Useful content');
    expect(cloudCalls).toEqual([]);
  });
});
