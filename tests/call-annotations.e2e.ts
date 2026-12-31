import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { expect, test } from 'e2e';
import { apply, Config, inject, name } from '../src/index.ts';

type FetchHandler = (request: {
  json(): Promise<unknown>;
  text?(): Promise<string>;
  headers?: { get?(name: string): string | null };
}) => Promise<{ status: number; text(): Promise<string> }>;

async function startHost(connectionMode: 'authenticated' | 'absent' = 'authenticated') {
  const root = new Context();
  const routes = new Map<string, FetchHandler>();
  const hostContext = root as unknown as { provide(name: string, value: unknown): void };
  hostContext.provide('tools', {
    get: (tool: string) => (tool === 'web_search' || tool === 'web_fetch' ? { name: tool } : undefined),
    getRegistration: () => undefined,
  });
  hostContext.provide('agents', { list: () => [], on: () => () => undefined });
  hostContext.provide('credentials', { resolve: async () => undefined });
  hostContext.provide('connection', {
    ...(connectionMode === 'authenticated'
      ? {
          admit: () => ({ peer: { id: 'owner' } }),
          fetch: {
            register(route: { path: string; methods: string[]; fetch: FetchHandler }) {
              if (route.methods.includes('POST')) routes.set(route.path, route.fetch);
              return async () => {
                routes.delete(route.path);
              };
            },
          },
        }
      : {}),
  });
  hostContext.provide('webServer', {
    register() {
      return () => undefined;
    },
  });
  await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
  await root.plugin({ name, Config, inject, apply } as never, {} as never);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const post = async (path: string, body: unknown, options?: { contentLength?: string; textBody?: string }) => {
    const handler = routes.get(path);
    if (handler === undefined) throw new Error(`route ${path} was not registered`);
    const contentLength = options?.contentLength;
    const textBody = options?.textBody;
    const response = await handler({
      ...(contentLength === undefined ? {} : { headers: { get: (name: string) => (name === 'content-length' ? contentLength : null) } }),
      ...(textBody === undefined ? {} : { text: async () => textBody }),
      json: async () => {
        if (body === 'INVALID_JSON') throw new SyntaxError('invalid json');
        return body;
      },
    });
    return { status: response.status, body: JSON.parse(await response.text()) as Record<string, unknown> };
  };
  return { root, post, close: () => root.fiber.dispose() };
}

function emitToolResult(root: Context, exec: Record<string, unknown>, result: unknown) {
  return root.emit('tools/result' as never, exec as never, result as never);
}

test.describe('工具调用注记（经插件入口挂载验证）', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('注记接口挂载在 /api 下、限流保护生效且坏请求拒绝', async () => {
    const host = await startHost();
    try {
      expect(await host.post('/api/dsh-reach/call-annotation', 'INVALID_JSON')).toEqual({
        status: 400,
        body: { ok: false },
      });
      expect(await host.post('/api/dsh-reach/call-annotation', { callId: 'x' }, { contentLength: '20000' })).toEqual({
        status: 413,
        body: { ok: false, code: 'PAYLOAD_TOO_LARGE' },
      });
      expect(await host.post('/api/dsh-reach/call-annotation', { callId: 'x' }, { contentLength: 'invalid' })).toEqual({
        status: 400,
        body: { ok: false },
      });
      const oversized = JSON.stringify({ callId: 'x', padding: 'a'.repeat(20_000) });
      expect(await host.post('/api/dsh-reach/call-annotation', { callId: 'x' }, { textBody: oversized })).toEqual({
        status: 413,
        body: { ok: false, code: 'PAYLOAD_TOO_LARGE' },
      });
      expect(await host.post('/api/dsh-reach/call-annotation', { callId: 'x', padding: 'a'.repeat(20_000) })).toEqual({
        status: 413,
        body: { ok: false, code: 'PAYLOAD_TOO_LARGE' },
      });
      expect(
        await host.post('/api/dsh-reach/call-annotation', { callId: 'absent' }, { textBody: JSON.stringify({ callId: 'absent' }) }),
      ).toEqual({ status: 200, body: { ok: true, annotation: null } });
      const missing = await host.post('/api/dsh-reach/call-annotation', { callId: 'absent' });
      expect(missing.status).toBe(200);
      expect(missing.body).toEqual({ ok: true, annotation: null });
      const statuses: number[] = [];
      for (let index = 0; index < 40; index++) {
        statuses.push((await host.post('/api/dsh-reach/call-annotation', { callId: `x-${index}` })).status);
      }
      expect(statuses).toContain(429);
    } finally {
      await host.close();
    }
  });

  test('工具执行结果生成脱敏注记，拒绝泄漏查询或网址，容量有界', async () => {
    const host = await startHost();
    try {
      const searchResult = {
        value: { sources: [{ url: 'https://example.test/doc?secret=123', title: 'Doc' }, { url: 'https://b.test' }] },
      };
      await host.root.waterfall('tools/execute' as never, { name: 'web_search', callId: 'root:ptc:1' } as never, async () => {
        emitToolResult(host.root, { name: 'web_search', callId: 'root:ptc:1' }, searchResult);
        return searchResult as never;
      });
      emitToolResult(
        host.root,
        { name: 'web_fetch', callId: 'root:ptc:3' },
        {
          isError: true,
          error: { message: 'blocked target', info: { name: 'WebError', code: 'WEB_PRIVATE_URL' } },
        },
      );
      const blocked = await host.post('/api/dsh-reach/call-annotation', { callId: 'root:ptc:3' });
      expect(blocked.body.annotation).toMatchObject({ outcome: 'failed', blocked: true });
      expect(JSON.stringify(blocked.body.annotation)).not.toContain('127.0.0.1');
      const first = await host.post('/api/dsh-reach/call-annotation', { callId: 'root:ptc:1' });
      expect(first.status).toBe(200);
      const annotation = first.body.annotation as Record<string, unknown>;
      expect(annotation).toMatchObject({ capability: 'search', outcome: 'succeeded', sources: 2 });
      expect(JSON.stringify(annotation)).not.toContain('example.test');
      expect(JSON.stringify(annotation)).not.toContain('secret');
      const subExec = { name: 'web_search', callId: 'root-prog:ptc:1', rootCallId: 'root-prog' };
      await host.root.waterfall('tools/execute' as never, subExec as never, async () => {
        emitToolResult(host.root, subExec, { value: { sources: [{ title: 'x' }, { title: 'y' }] } });
        return {} as never;
      });
      const aggregate = await host.post('/api/dsh-reach/call-annotation', { callId: 'root-prog' });
      expect(aggregate.status).toBe(200);
      expect(aggregate.body.annotation).toMatchObject({ capability: 'search', outcome: 'succeeded', sources: 2 });
      expect(aggregate.body.annotation).not.toHaveProperty('failed');
      const invalidExec = { name: 'web_search', callId: 'not a valid id!!' };
      const passedThrough = await host.root.waterfall('tools/execute' as never, invalidExec as never, async () => searchResult as never);
      expect(passedThrough).toBe(searchResult);
      expect((await host.post('/api/dsh-reach/call-annotation', { callId: 'not a valid id!!' })).body).toEqual({
        ok: true,
        annotation: null,
      });

      const invalid = await host.post('/api/dsh-reach/call-annotation', { callId: 'not a valid id!!' });
      expect(invalid.body).toEqual({ ok: true, annotation: null });
      for (let index = 0; index < 600; index++) {
        emitToolResult(host.root, { name: 'web_search', callId: `fill-${index}` }, { value: { sources: [] } });
      }
      const evicted = await host.post('/api/dsh-reach/call-annotation', { callId: 'root:ptc:1' });
      expect(evicted.body).toEqual({ ok: true, annotation: null });
    } finally {
      await host.close();
    }
  });

  test('宿主未提供 connection.fetch 注册器时插件仍正常加载', async () => {
    const host = await startHost('absent');
    try {
      expect(host.root.get('web')).toBeDefined();
    } finally {
      await host.close();
    }
  });
});
