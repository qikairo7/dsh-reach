import assert from 'node:assert/strict';
import { expect, test } from 'e2e';
import * as fc from 'fast-check';
import { ValidationError } from '@deepseek-ai/cordis';
import {
  PUBLIC_ARTICLE,
  PUBLIC_FETCH_BASE,
  createConfigHost,
  hostFetchConfig,
  hostSearchConfig,
  plugin,
  registerHost,
  resolveInHost,
  sentCredential,
  withOutbound,
} from './support/safety-e2e.ts';

test.describe('实际出网与凭据边界', { platforms: ['node'], tags: ['smoke', 'safety'] }, () => {
  test(
    '实际请求仅向官方端点发送凭据， 仅放行官方 origin 与尾随斜杠，伪装/追加路径/查询/非 HTTPS 一律拒绝',
    { tags: ['smoke'] },
    async () => {
      const hostile = [
        'https://api.tavily.com.evil.example',
        'https://evil.example/?next=https://api.tavily.com',
        'https://api.tavily.com@evil.example/',
        'http://api.tavily.com',
        'https://sub.api.tavily.com',
        'https://127.0.0.1:8080',
      ];
      for (const baseURL of hostile) expect(await sentCredential(baseURL)).toBe(false);
      await fc.assert(
        fc.property(fc.nat({ max: 5 }), async (slashes) => {
          expect(await sentCredential('https://api.tavily.com' + '/'.repeat(slashes))).toBe(true);
        }),
      );
      await fc.assert(
        fc.property(fc.webPath(), fc.stringMatching(/^[a-z0-9-]{2,15}$/), async (path, label) => {
          for (const baseURL of [
            `https://api.tavily.com/${path}`,
            `https://api.tavily.com.${label}.example`,
            `https://api.tavily.com?x=${label}`,
          ]) {
            if (baseURL.replace(/\/+$/u, '') === 'https://api.tavily.com') return;
            expect(await sentCredential(baseURL)).toBe(false);
          }
        }),
      );
      await fc.assert(
        fc.property(fc.domain(), fc.integer({ min: 1, max: 65535 }), async (domain, port) => {
          if (domain.toLowerCase() === 'api.tavily.com') return;
          expect(await sentCredential(`https://${domain}:${port}`)).toBe(false);
        }),
      );
    },
  );

  test('抓取路由对回环、RFC1918、链路本地与 IPv6 本机全部拦截', async () => {
    await withOutbound({}, async (network) => {
      const { fetch } = registerHost(hostFetchConfig, async () => undefined);
      if (fetch === undefined) throw new Error('apply did not register auto fetch provider');
      await fc.assert(
        fc.property(
          fc.integer({ min: 0, max: 255 }),
          fc.integer({ min: 0, max: 255 }),
          fc.integer({ min: 0, max: 255 }),
          async (b, c, d) => {
            for (const addr of [`10.${b}.${c}.${d}`, `192.168.${c}.${d}`, `127.${b}.${c}.${d}`]) {
              await assert.rejects(fetch.fetch({ url: `http://${addr}/x` }));
            }
            if (b >= 16 && b <= 31) {
              await assert.rejects(fetch.fetch({ url: `http://172.${b}.${c}.${d}/` }));
            }
          },
        ),
      );
      for (const addr of ['127.0.0.1', 'localhost', '[::1]', '169.254.1.1']) {
        await assert.rejects(fetch.fetch({ url: `http://${addr}/` }));
      }
      assert.deepEqual(network.direct, []);
      assert.deepEqual(network.cloud, []);
    });
  });
  test('直接验证未向云端发送私网字面量、用户信息、敏感签名参数与片段', { tags: ['smoke'] }, async () => {
    const bad = [
      'http://127.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.1.2.3/',
      'http://192.168.1.10/',
      'http://[::1]/',
      'https://user:pass@203.0.113.42/doc',
      PUBLIC_FETCH_BASE + '/doc#section',
      PUBLIC_FETCH_BASE + '/doc?access_token=abc123',
      PUBLIC_FETCH_BASE + '/doc?api_key=xyz',
      'file:///etc/passwd',
    ];
    await withOutbound(
      {
        fetch: async (url, init) => {
          if (url !== 'https://api.anysearch.com/v1/extract') throw new Error('Unexpected outbound request: ' + url);
          const payload = JSON.parse(String(init?.body)) as { url?: string };
          if (typeof payload.url !== 'string') throw new Error('missing extract URL');
          return Response.json({ code: 0, data: { url: payload.url, title: 'Public article', content: PUBLIC_ARTICLE } });
        },
      },
      async (network) => {
        for (const url of bad) {
          network.direct.length = 0;
          network.cloud.length = 0;
          network.requests.length = 0;
          const { fetch } = registerHost(hostFetchConfig, async () => undefined);
          if (fetch === undefined) throw new Error('apply did not register auto fetch provider');
          await assert.rejects(fetch.fetch({ url }));
          assert.deepEqual(network.direct, url.startsWith(PUBLIC_FETCH_BASE + '/') ? ['http'] : []);
          assert.deepEqual(network.cloud, []);
          assert.deepEqual(network.requests, []);
        }
        network.direct.length = 0;
        network.cloud.length = 0;
        network.requests.length = 0;
        const { fetch } = registerHost(hostFetchConfig, async () => undefined);
        if (fetch === undefined) throw new Error('apply did not register auto fetch provider');
        const publicUrl = PUBLIC_FETCH_BASE + '/search';
        const result = await fetch.fetch({ url: publicUrl });
        assert.equal(result.statusCode, 200);
        assert.match(result.body.content, /Public article/u);
        assert.deepEqual(network.direct, ['http']);
        assert.deepEqual(network.cloud, ['https://api.anysearch.com/v1/extract']);
        assert.deepEqual(network.requests, [{ url: 'https://api.anysearch.com/v1/extract', body: { url: publicUrl } }]);
      },
    );
  });

  test('宿主仅解析有效引用，拒绝向凭据服务转发非法名称', async () => {
    for (const name of ['DSH_E2E_VALID_KEY', '  DSH_E2E_VALID_KEY  ']) {
      const result = await resolveInHost(name);
      expect(JSON.stringify(result.references)).toContain('DSH_E2E_VALID_KEY');
      expect(result.sent).toEqual(['Bearer fixture-credential']);
    }
    for (const name of ['', '1BAD', 'bad-name', 'bad name', 'BAD;NAME', 'BAD=NAME', 'KEY:1', '../../etc/passwd']) {
      const result = await resolveInHost(name);
      expect(result.references).toEqual([]);
      expect(result.sent).toEqual(['']);
    }
  });
  test('搜索结果保留真实官方链接优先级并合并锚点重复项', async () => {
    const official = 'https://nodejs.org/api/fs.html';
    let results: Array<{ url: string; title: string; snippet: string }> = [];
    let iteration = 0;
    await withOutbound(
      {
        fetch: async (url) => {
          if (url !== 'https://api.anysearch.com/v1/search') throw new Error('Unexpected outbound request: ' + url);
          return Response.json({ code: 0, data: { results } });
        },
      },
      async (network) => {
        const { search } = registerHost(hostSearchConfig, async () => ({ value: 'fixture-search-key' }));
        if (search === undefined) throw new Error('apply did not register auto search provider');
        await fc.assert(
          fc.property(fc.webPath(), fc.stringMatching(/^[a-z0-9-]{3,15}$/), async (path, label) => {
            const fake = `https://nodejs.org.${label}.example${path}`;
            const good = `https://nodejs.org${path.startsWith('/') ? path : '/' + path}`;
            results = [fake, good, official, official + '#top', 'https://nodejs.org/docs/v18/api/fs.html'].map((url, index) => ({
              url,
              title: 'Node.js FS reference ' + index,
              snippet: 'File system documentation and examples.',
            }));
            iteration += 1;
            const response = await search.search({ query: `Node.js fs 官方文档 ${iteration}`, maxResults: 10 });
            const urls = response.sources.map((source) => source.url);
            assert.ok(urls[0]?.startsWith('https://nodejs.org/'));
            assert.equal(urls.filter((url) => url.split('#')[0] === official).length, 1);
            assert.ok(!urls[0]?.includes('/docs/v18/'));
          }),
        );
        assert.deepEqual(network.direct, []);
        assert.ok(network.cloud.length > 0);
        assert.ok(network.cloud.every((url) => url === 'https://api.anysearch.com/v1/search'));
      },
    );
  });
});

test.describe('官方端点与凭据防泄露护栏', { platforms: ['node'], tags: ['safety'] }, () => {
  test('真实宿主加载插件时不调用凭据解析器并完成全部 provider 注册', { tags: ['smoke'] }, async () => {
    let resolverCalls = 0;
    const host = await createConfigHost(async () => {
      resolverCalls += 1;
      throw new Error('credentials service down');
    });
    const fiber = host.root.plugin(plugin as never, { fastMaxFallbacks: 0, searchMode: 'fast' } as never);
    try {
      await fiber;
      expect(resolverCalls).toBe(0);
      expect(host.search.length).toBeGreaterThanOrEqual(8);
      expect(host.search.map((provider) => provider.id)).toContain('auto');
      expect(host.fetch.length).toBeGreaterThanOrEqual(7);
      expect(host.fetch.map((provider) => provider.id)).toContain('auto');
    } finally {
      await fiber.dispose();
    }
  });
});

test.describe('配置解析与结果契约', { platforms: ['node'], tags: ['logic', 'smoke'] }, () => {
  test('公开插件加载拒绝非法布尔、负数与未知枚举，合法配置由宿主校验并注册默认来源', async () => {
    for (const bad of [
      { tavilyEnabled: 'not-boolean' },
      { searchMode: 'not-a-mode' },
      { fastMaxFallbacks: -5 },
      { qualityMaxEngines: 0 },
      { enrichTopN: 'abc' },
    ]) {
      const host = await createConfigHost();
      let failure: unknown;
      try {
        await host.root.plugin(plugin as never, bad as never);
      } catch (error) {
        failure = error;
      }
      expect(failure instanceof ValidationError).toBe(true);
      expect(host.search).toEqual([]);
      expect(host.fetch).toEqual([]);
    }
    const host = await createConfigHost();
    const fiber = host.root.plugin(plugin as never, { fastMaxFallbacks: 0, searchMode: 'fast' } as never);
    try {
      await fiber;
      expect(host.search.map((provider) => provider.id)).toContain('auto');
      expect(host.fetch.map((provider) => provider.id)).toContain('auto');
      expect(host.search.find((provider) => provider.id === 'tavily')?.available?.()).toBe(true);
    } finally {
      await fiber.dispose();
    }
  });
});
