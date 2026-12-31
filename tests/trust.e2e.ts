import { Context } from '@deepseek-ai/cordis';
import WebRuntime from '@deepseek-ai/dsh-web';
import { expect, test } from 'e2e';
import { apply, Config, inject, name } from '../src/index.ts';

function mockLegacyResponse() {
  const state = { status: 0, body: '' };
  const res = {
    writeHead(status: number) {
      state.status = status;
      return res;
    },
    setHeader() {},
    end(chunk?: string) {
      if (chunk) state.body += chunk;
    },
  };
  return { state, res };
}

function mockLegacyRequest(headers: Record<string, string>): Record<string, unknown> {
  const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    method: 'POST',
    headers: lower,
    async *[Symbol.asyncIterator]() {
      yield Buffer.from('{"providerIds":[]}');
    },
  };
}

async function startLegacyRouteHost(admit?: (req: unknown) => unknown) {
  const root = new Context();
  let quotaHandler: ((req: unknown, res: unknown, peer?: unknown) => Promise<void>) | undefined;
  const hostContext = root as unknown as { provide(name: string, value: unknown): void };
  hostContext.provide('tools', { get: () => undefined, getRegistration: () => undefined });
  hostContext.provide('agents', { list: () => [], on: () => () => undefined });
  hostContext.provide('credentials', { resolve: async () => undefined });
  hostContext.provide('connection', {
    ...(admit === undefined ? {} : { admit }),
    fetch: { register: () => async () => undefined },
  });
  hostContext.provide('webServer', {
    register(route: { path: string; handler: (req: unknown, res: unknown, peer?: unknown) => Promise<void> }) {
      if (route.path.endsWith('quotas')) quotaHandler = route.handler;
      return () => undefined;
    },
  });
  await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
  await root.plugin({ name, Config, inject, apply } as never, {} as never);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const probe = async (headers: Record<string, string>, peer?: unknown) => {
    if (quotaHandler === undefined) throw new Error('quota management route not registered');
    const out = mockLegacyResponse();
    await quotaHandler(mockLegacyRequest(headers), out.res, peer);
    return out.state;
  };
  return { root, probe, close: () => root.fiber.dispose() };
}

test.describe('插件管理接口准入控制（经插件入口挂载验证）', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('准入通过时放行请求，拒绝时透传宿主状态码', async () => {
    const admittedFacts: unknown[] = [];
    const allowed = await startLegacyRouteHost((req) => {
      admittedFacts.push(req);
      const origin = (req as { headers: Record<string, string> }).headers.origin;
      if (origin === 'https://denied.example') return { rejection: 401 };
      if (origin === 'https://forbidden.example') return { rejection: 403 };
      return { peer: { id: 'peer' } };
    });
    try {
      expect((await allowed.probe({ origin: 'https://ok.example', host: 'reach.local' })).status).not.toBe(403);
      expect((await allowed.probe({ origin: 'https://denied.example', host: 'reach.local' })).status).toBe(401);
      expect((await allowed.probe({ origin: 'https://forbidden.example', host: 'reach.local' })).status).toBe(403);
      expect(
        admittedFacts.every((fact) =>
          Object.keys(fact as object).every((key) => ['headers', 'method', 'url', 'signal', 'socket'].includes(key)),
        ),
      ).toBe(true);
    } finally {
      await allowed.close();
    }
  });

  test('复用宿主已准入 owner Peer，避免二次准入返回 503；拒绝非 owner Peer', async () => {
    let admitCalls = 0;
    const host = await startLegacyRouteHost(() => {
      admitCalls += 1;
      return { rejection: 503 };
    });
    try {
      const owner = { id: 'owner-1', principal: { kind: 'owner' }, signal: new AbortController().signal };
      const ok = await host.probe({ host: 'reach.local', 'sec-fetch-site': 'same-origin' }, owner);
      expect(ok.status).toBe(200);
      expect(admitCalls).toBe(0);
      expect(
        (await host.probe({ host: 'reach.local', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, owner)).status,
      ).toBe(403);
      expect((await host.probe({ host: 'reach.local', origin: 'ftp://reach.local' }, owner)).status).toBe(403);
      expect(admitCalls).toBe(0);
      const operator = { id: 'op-1', principal: { kind: 'operator' }, signal: new AbortController().signal };
      expect((await host.probe({ host: 'reach.local' }, operator)).status).toBe(403);
      const dead = { id: 'dead', principal: { kind: 'operator' }, signal: { aborted: true } };
      expect((await host.probe({ host: 'reach.local' }, dead)).status).toBe(401);
      expect(admitCalls).toBe(0);
      expect((await host.probe({ host: 'reach.local', 'sec-fetch-site': 'same-origin' }, null)).status).toBe(503);
      expect(admitCalls).toBe(1);
    } finally {
      await host.close();
    }
  });

  test('连接准入异常时返回 503，无准入时回退同源校验', async () => {
    const broken = await startLegacyRouteHost(() => {
      throw new Error('admission service broken');
    });
    try {
      const refused = await broken.probe({ origin: 'https://other.example', host: 'reach.local' });
      expect(refused.status).toBe(503);
      expect(refused.body).toContain('authentication unavailable');
    } finally {
      await broken.close();
    }
    const noAdmit = await startLegacyRouteHost(undefined);
    try {
      expect((await noAdmit.probe({ origin: 'https://evil.example', host: 'reach.local', 'sec-fetch-site': 'cross-site' })).status).toBe(
        403,
      );
      expect((await noAdmit.probe({ origin: 'http://reach.local', host: 'reach.local', 'sec-fetch-site': 'same-origin' })).status).not.toBe(
        403,
      );
    } finally {
      await noAdmit.close();
    }
    const operatorPeer = await startLegacyRouteHost(() => ({
      peer: { principal: { kind: 'operator' }, signal: new AbortController().signal },
    }));
    try {
      expect(
        (await operatorPeer.probe({ host: 'reach.local', origin: 'http://reach.local', 'sec-fetch-site': 'same-origin' })).status,
      ).toBe(403);
    } finally {
      await operatorPeer.close();
    }
    const abortedPeer = await startLegacyRouteHost(() => ({
      peer: { principal: { kind: 'owner' }, signal: { aborted: true } },
    }));
    try {
      expect((await abortedPeer.probe({ host: 'reach.local', origin: 'http://reach.local', 'sec-fetch-site': 'same-origin' })).status).toBe(
        401,
      );
    } finally {
      await abortedPeer.close();
    }
    const nullPeer = await startLegacyRouteHost(() => ({ peer: null }));
    try {
      expect((await nullPeer.probe({ host: 'reach.local', origin: 'http://reach.local', 'sec-fetch-site': 'same-origin' })).status).toBe(
        503,
      );
    } finally {
      await nullPeer.close();
    }
  });
});
