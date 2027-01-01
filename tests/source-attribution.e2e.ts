import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { expect, test } from 'e2e';
import { apply, Config, inject, name } from '../src/index.ts';

type AnnotationRouteFetch = (request: {
  json(): Promise<unknown>;
  text?(): Promise<string>;
  headers?: { get?(name: string): string | null };
}) => Promise<{ status: number; text(): Promise<string> }>;

async function startAnnotationHost() {
  const root = new Context();
  const routes = new Map<string, AnnotationRouteFetch>();
  const provide = (service: string, value: unknown) =>
    (root as unknown as { provide(k: string, v: unknown): void }).provide(service, value);
  provide('tools', {
    get: (tool: string) => (tool === 'web_search' || tool === 'web_fetch' ? { name: tool } : undefined),
    getRegistration: () => undefined,
  });
  provide('agents', { list: () => [], on: () => () => undefined });
  provide('credentials', { resolve: async () => undefined });
  provide('connection', {
    admit: () => ({ peer: { id: 'owner' } }),
    fetch: {
      register(route: { path: string; methods: string[]; fetch: AnnotationRouteFetch }) {
        if (route.methods.includes('POST')) routes.set(route.path, route.fetch);
        return async () => {
          routes.delete(route.path);
        };
      },
    },
  });
  provide('webServer', { register: () => () => undefined });
  await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
  await root.plugin(
    { name, Config, inject, apply } as never,
    {
      anysearchEnabled: true,
      keenableEnabled: true,
      tavilyEnabled: false,
      exaEnabled: false,
      firecrawlEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
      zhihuEnabled: false,
      httpEnabled: false,
      searchMode: 'fast',
      fastPrimaryProvider: 'anysearch',
      fastMaxFallbacks: 2,
      intentRouting: false,
      languageRouting: false,
      officialDocsEnabled: false,
      newsFreshnessEnabled: false,
      enrichEnabled: false,
    } as never,
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  const query = async (callId: string) => {
    const handler = routes.get('/api/dsh-reach/call-annotation');
    assert.ok(handler, 'annotation route registered');
    const response = await handler({
      text: async () => JSON.stringify({ callId }),
      json: async () => ({ callId }),
    });
    assert.equal(response.status, 200);
    const body = JSON.parse(await response.text()) as { ok: boolean; annotation: Record<string, unknown> | null };
    assert.equal(body.ok, true);
    return body.annotation;
  };
  return { root, query, close: () => root.fiber.dispose() };
}

test.describe('会话来源注记公开契约', { platforms: ['node'], tags: ['smoke', 'integration'] }, () => {
  test('来源注记经公开路由返回脱敏结果，私网拦截不泄露地址', async () => {
    const host = await startAnnotationHost();
    try {
      const searchCall = { name: 'web_search', callId: 'ann-search-1' };
      await host.root.waterfall('tools/execute' as never, searchCall as never, async () => {
        host.root.emit(
          'tools/result' as never,
          searchCall as never,
          { value: { sources: [{ url: 'https://secret-source.example/doc?token=leak-probe' }] } } as never,
        );
        return { value: { sources: [{ url: 'https://secret-source.example/doc?token=leak-probe' }] } } as never;
      });
      const searchNote = await host.query('ann-search-1');
      assert.ok(searchNote);
      expect(searchNote).toMatchObject({ version: 1, capability: 'search', outcome: 'succeeded', sources: 1 });
      expect(JSON.stringify(searchNote)).not.toContain('secret-source.example');
      expect(JSON.stringify(searchNote)).not.toContain('leak-probe');

      host.root.emit(
        'tools/result' as never,
        { name: 'web_fetch', callId: 'ann-blocked-1' } as never,
        {
          isError: true,
          error: {
            message: 'HTTP fetch blocked: host is a private or reserved address (127.0.0.1)',
            info: { name: 'WebError', code: 'WEB_PRIVATE_URL' },
          },
        } as never,
      );
      const blockedNote = await host.query('ann-blocked-1');
      assert.ok(blockedNote);
      expect(blockedNote).toMatchObject({ outcome: 'failed', blocked: true, reason: 'blocked' });
      expect(JSON.stringify(blockedNote)).not.toContain('127.0.0.1');
      expect(await host.query('never-seen-call')).toBeNull();
    } finally {
      await host.close();
    }
  });

  test('真实搜索限流回退在来源注记中区分失败服务与最终提供结果的服务', async () => {
    const host = await startAnnotationHost();
    const originalFetch = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith('https://api.anysearch.com/')) {
        seen.push('anysearch');
        return new Response(JSON.stringify({ message: 'Too Many Requests' }), {
          status: 429,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.startsWith('https://api.keenable.ai/')) {
        seen.push('keenable');
        return Response.json({
          results: [
            { url: 'https://public-doc.example/fallback-proof', title: 'Fallback proof', snippet: 'healthy fallback result content' },
          ],
        });
      }
      return originalFetch(input as never, init);
    }) as typeof fetch;
    try {
      const web = (host.root as unknown as { get(service: string): { search(req: unknown): Promise<unknown> } }).get('web');
      const exec = { name: 'web_search', callId: 'ann-real-fallback-1' };
      const outcome = await host.root.waterfall('tools/execute' as never, exec as never, async () => {
        try {
          const value = (await web.search({ query: 'e2e-anysearch-rate-limited fallback verification', maxResults: 3 })) as {
            sources: unknown[];
          };
          const result = { value };
          host.root.emit('tools/result' as never, exec as never, result as never);
          return result;
        } catch (error) {
          const result = { isError: true, error };
          host.root.emit('tools/result' as never, exec as never, result as never);
          return result;
        }
      });
      expect(seen).toContain('anysearch');
      expect(seen).toContain('keenable');
      expect(outcome).not.toHaveProperty('isError', true);
      const note = await host.query('ann-real-fallback-1');
      assert.ok(note);
      expect(note).toMatchObject({ capability: 'search', outcome: 'succeeded', fallbacks: 1, providers: ['keenable'] });
      const steps = (note.steps ?? []) as Array<{ provider: string; status: string; httpStatus?: number; reason?: string }>;
      expect(steps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ provider: 'anysearch', status: 'failed', reason: 'rate-limit', httpStatus: 429 }),
          expect.objectContaining({ provider: 'keenable', status: 'used' }),
        ]),
      );
      expect(JSON.stringify(note)).not.toContain('public-doc.example');
      expect(JSON.stringify(note)).not.toContain('e2e-anysearch-rate-limited');
    } finally {
      globalThis.fetch = originalFetch;
      await host.close();
    }
  });

  test('来源注记对来源 ID 与原因字段执行白名单约束并隔离迟到结果上下文', async () => {
    const host = await startAnnotationHost();
    try {
      const leakyCall = { name: 'web_search', callId: 'ann-leak-probe' };
      await host.root.waterfall('tools/execute' as never, leakyCall as never, async () => {
        const sentinel = 'https://sensitive-host.example/path?key=sk-live-secretfragment';
        host.root.emit(
          'tools/result' as never,
          leakyCall as never,
          {
            isError: true,
            error: { message: sentinel, code: sentinel, info: { code: sentinel } },
            value: { sources: [{ url: sentinel }] },
          } as never,
        );
        return { isError: true, error: { message: sentinel } } as never;
      });
      const note = await host.query('ann-leak-probe');
      assert.ok(note);
      expect(note.outcome).toBe('failed');
      expect(JSON.stringify(note)).not.toContain('sensitive-host.example');
      expect(JSON.stringify(note)).not.toContain('sk-live');

      const staleExec = { name: 'web_search', callId: 'ann-stale-context' };
      await host.root.waterfall('tools/execute' as never, staleExec as never, async () => {
        await host.query('ann-leak-probe');
        host.root.emit(
          'tools/result' as never,
          { name: 'web_fetch', callId: 'ann-late-untracked' } as never,
          { value: { statusCode: 200, body: { content: 'ok' } } } as never,
        );
        return {};
      });
      const late = await host.query('ann-late-untracked');
      assert.ok(late);
      expect(late.steps ?? []).toEqual([]);
      expect(late.providers).toEqual([]);
    } finally {
      await host.close();
    }
  });
});
