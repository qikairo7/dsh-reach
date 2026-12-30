import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import type { WebFetchProvider, WebSearchProvider } from '@deepseek-ai/dsh-web/types';
import { test } from 'e2e';
import { apply, Config } from '../src/index.ts';

const BASE = 'https://203.0.113.42';
const PAGE = BASE + '/guide';
const EXTRACT = 'https://api.keenable.ai/v1/fetch/public';
const SEARCH = 'https://api.keenable.ai/v1/search/public';
const TEXT = 'TypeScript compiler options control strict type checking, module resolution and declaration output for a project.';
const HEADER = 'eyJ' + 'a'.repeat(12);
const JWT = [HEADER, 'payload123', 'signature123'].join('.');

function register(mode: 'direct' | 'cloud' | 'search-only' | 'enrich') {
  const fetchers = new Map<string, WebFetchProvider>();
  const searchers = new Map<string, WebSearchProvider>();
  apply(
    {
      credentials: { resolve: async () => undefined },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: () => undefined }),
      web: {
        registerSearchProvider: (provider: WebSearchProvider) => searchers.set(provider.id, provider),
        registerFetchProvider: (provider: WebFetchProvider) => fetchers.set(provider.id, provider),
      },
    } as never,
    Config({
      fetchMode: 'fast',
      fetchOrder: mode === 'cloud' ? 'keenable' : 'http',
      fetchViaHostProxy: true,
      httpEnabled: mode === 'direct' || mode === 'enrich',
      searchMode: 'quality',
      qualityMaxEngines: 1,
      officialDocsEnabled: false,
      newsFreshnessEnabled: false,
      enrichEnabled: mode === 'enrich',
      enrichTopN: 1,
      keenableEnabled: mode !== 'direct',
      keenableFetchEnabled: mode === 'cloud',
      keenableSearchEnabled: true,
      keenableApiKeyEnv: 'DSH_E2E_PUBLIC_CACHE_KEENABLE_KEY',
      keenableNetworkMode: 'host',
      anysearchEnabled: false,
      tavilyEnabled: false,
      firecrawlEnabled: false,
      exaEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
      zhihuEnabled: false,
      fetchCacheTtlMs: 600_000,
      fetchCacheMaxEntries: 100,
    }),
  );
  const auto = fetchers.get('auto');
  const direct = fetchers.get('http');
  const cloud = fetchers.get('keenable');
  const search = searchers.get('keenable');
  const autoSearch = searchers.get('auto');
  assert.ok(auto && direct && cloud && search && autoSearch);
  return { auto, direct, cloud, search, autoSearch };
}

interface Network {
  sent: string[];
  targets: unknown[];
  status: number;
  content: string;
}

async function withNetwork(run: (network: Network) => Promise<void>) {
  const network: Network = { sent: [], targets: [], status: 200, content: TEXT };
  const previous = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  const originalFetch = globalThis.fetch;
  const originalHttp = http.request;
  const originalHttps = https.request;
  const unexpectedSocket = () => {
    network.sent.push('unexpected socket');
    throw new Error('Unexpected request outside the host transport');
  };
  try {
    delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    http.request = unexpectedSocket;
    https.request = unexpectedSocket;
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      network.sent.push(url);
      const { status, content } = network;
      if (url === SEARCH || url === EXTRACT) {
        assert.equal(init?.method, 'POST');
        assert.equal(new Headers(init?.headers).has('x-api-key'), false);
        const payload = JSON.parse(String(init?.body));
        if (url === SEARCH) {
          network.targets.push(payload.query);
          return Response.json({ results: [{ title: 'Compiler options', url: PAGE, snippet: 'Short excerpt.' }] });
        }
        network.targets.push(payload.urls);
        return Response.json({ results: [{ content }] }, { status });
      }
      assert.equal(init?.method, 'GET');
      return new Response(content, { status });
    };
    await run(network);
  } finally {
    globalThis.fetch = originalFetch;
    http.request = originalHttp;
    https.request = originalHttps;
    if (previous === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previous;
  }
}

async function checkReads(provider: WebFetchProvider, sent: string[], urls: string[], requests: 1 | 2) {
  for (const url of urls) {
    const before = sent.length;
    const first = await provider.fetch({ url });
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.content, TEXT);
    assert.deepEqual(sent.slice(before), [url]);
    assert.deepEqual(await provider.fetch({ url }), first);
    assert.deepEqual(sent.slice(before), requests === 1 ? [url] : [url, url]);
  }
}

test.describe('宿主抓取缓存与出网边界', { platforms: ['node'], tags: ['cache', 'safety', 'cloud-policy'] }, () => {
  test('公开 HTTP、HTTPS 和 IPv6 页面按完整地址缓存，空片段和普通路径允许复用', { tags: ['good'] }, async () => {
    await withNetwork(async ({ sent }) => {
      const { auto } = register('direct');
      const urls = [
        PAGE,
        'http://203.0.113.42/guide',
        BASE + '/search?q=typescript&page=2',
        BASE + '/search?q=typescript&page=3',
        PAGE + '?X-Amz-Date=now',
        PAGE + '?rate%25=1',
        PAGE + '?%252578-amz-credential-guide=1',
        PAGE + '?rate%25ZZ%2578-goog-credential-guide=1',
        PAGE + '?q=rate%2525',
        PAGE + '?q=rate%2525ff',
        PAGE + '?q=%252573ketch',
        PAGE + '?q=%2525E4%2525B8%2525AD',
        PAGE + '?rate%25ff=1',
        PAGE + '?pct%25part%2520amount=1',
        PAGE + '?unit%25%E6%B5%8B=1',
        PAGE + '?X-Goog-Credential-Guide=demo',
        PAGE + '?label=X-Amz-Credential',
        PAGE + '?prefixed-x-amz-security-token=1',
        'https://[2606:4700:4700::1111]/guide',
        BASE + '/#',
        PAGE + '/token-guide',
      ];
      await checkReads(auto, sent, urls, 1);
    });
  });

  test('带片段、敏感参数或编码异常的查询即使返回 200 也不复用', async () => {
    await withNetwork(async ({ sent }) => {
      const { auto } = register('direct');
      const keys = ['token', 'api_key', 'apiKey', 'X-Amz-Signature', 'access_token', 'auth'];
      const values = [
        JWT,
        'sk_live_abcdefghijk',
        'ghp_1234567890123456789012345',
        'github_pat_12345678901234567890',
        'AKIA' + 'A'.repeat(16),
        'Bearer%20abcdefgh',
        'Basic%20abcdefgh',
      ];
      const urls = [
        PAGE + '#section',
        ...keys.map((key) => PAGE + '?' + key + '=abc'),
        ...values.map((value) => PAGE + '?value=' + value),
        PAGE + '?q=sk_live_abcdefghijk',
        PAGE + '?q=%2573k_live_abcdefghijk',
        PAGE + '?q=%E0%A4%A',
      ];
      await checkReads(auto, sent, urls, 2);
    });
  });

  test('临时凭据即使没有签名也只走直连，每次读取新正文且不影响公开缓存', { tags: ['smoke'] }, async () => {
    await withNetwork(async (network) => {
      const direct = register('direct').auto;
      const cloud = register('cloud').auto;
      const ordinary = PAGE + '?page=2&%2578-amz-credential-guide=1&x-goog-credential-guide=1&x-amz-date=today';
      const first = await direct.fetch({ url: ordinary });
      const urls = [
        ...['x-amz-credential', 'x-amz-security-token', 'x-goog-credential'].flatMap((key) => [
          PAGE + '?' + key + '=fixture',
          PAGE + '?p=1&%58-' + key.slice(2).toUpperCase().replaceAll('-', '%2D') + '=fixture',
          PAGE + '?%2578-' + key.slice(2) + '=fixture',
          PAGE + '?p=1&' + key + '=&' + key + '=',
        ]),
        PAGE + '?%252578-amz-security-token=fixture',
        PAGE + '?q=%252573k_fixture',
        PAGE + '?q=s%25256B_fixture',
        PAGE + '?q=Bearer%252520example',
        PAGE + '?q=%252542asic%20example',
        PAGE + '?q=%252567hp_testcredential',
        PAGE + '?q=%252541KIA' + 'A'.repeat(16),
        PAGE + '?q=rate%2525ZZ%252573k_fixture',
        PAGE + '?q=%252573k_fixture%2525ZZ',
        PAGE + '?rate%25=1&q=plain&q=%252573k_fixture',
        PAGE + '?q=%25ZZ',
        PAGE + '?%2578-amz-security-token%2525ZZ=fixture',
        PAGE + '?q%ZZ=1',
        PAGE + '?%E0%A4%A=1',
        PAGE + '?%FF=1',
        PAGE + '?%2578-amz-security-token%25ZZ=fixture',
        PAGE + '?%25ZZ%2578-goog-credential=fixture',
        PAGE + '?rate%25=1&%2578-goog-credential=fixture',
        PAGE + '?%2578-amz-security-token=fixture&rate%25=1',
        PAGE + '?rate%25=Bearer%20abcdefgh',
        PAGE + '?refresh-token=fixture',
        PAGE + '?ticket=fixture',
        PAGE + '?client_secret=fixture',
        PAGE + '?sessionid=fixture',
      ];
      const expected = [ordinary];
      for (const url of urls) {
        await assert.rejects(cloud.fetch({ url }), { code: 'WEB_BLOCKED_URL' });
        assert.deepEqual(network.sent, expected);
        for (const revision of ['First', 'Second']) {
          network.content = revision + ' edition. ' + TEXT;
          const result = await direct.fetch({ url });
          assert.equal(result.statusCode, 200);
          assert.equal(result.body.content, network.content);
          expected.push(url);
          assert.deepEqual(network.sent, expected);
        }
      }
      assert.deepEqual(await direct.fetch({ url: ordinary }), first);
      assert.deepEqual(network.sent, expected);
      assert.deepEqual(network.targets, []);
    });
  });

  test('敏感路径、非法编码、控制字符、反斜杠和超长地址不写入缓存', { tags: ['good'] }, async () => {
    await withNetwork(async ({ sent }) => {
      const { auto } = register('direct');
      const paths = [
        '/api/token/abc',
        '/token=abc',
        '/auth/api_key/value',
        '/client/secret',
        '/reset-password/step',
        '/invite/abc',
        '/webhooks/hook',
        '/docs/%74oken/abc',
        '/' + JWT,
        '/' + HEADER,
        '/bad%ZZescape',
        '/bad%5Cescape',
        '/bad%25escape',
        '/%E0%A4%A',
        '/line\nbreak',
        '\\path',
        '/' + 'a'.repeat(8_200),
      ];
      const urls = paths.map((path) => BASE + path);
      await checkReads(auto, sent, urls, 2);
    });
  });

  test('私网默认禁止出网，允许本地调试后只可直连且每次重新读取', async () => {
    await withNetwork(async ({ sent }) => {
      const { auto } = register('direct');
      const hosts = ['localhost', 'foo.localhost', '127.0.0.1', '10.0.0.1', '192.168.1.2', '[::1]'];
      const urls = hosts.map((host) => 'http://' + host + '/guide');
      for (const url of urls) await assert.rejects(auto.fetch({ url }), { code: 'WEB_PRIVATE_URL' });
      assert.deepEqual(sent, []);
      process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '1';
      const cloudOnly = register('cloud');
      for (const url of urls) await assert.rejects(cloudOnly.auto.fetch({ url }), { code: 'WEB_PRIVATE_URL' });
      assert.deepEqual(sent, []);
      await checkReads(auto, sent, urls, 2);
    });
  });

  test('非法请求、异常属性、非 HTTP 协议和用户信息均不触发请求，后续正常抓取仍可缓存', async () => {
    await withNetwork(async ({ sent }) => {
      const { auto } = register('direct');
      for (const request of [undefined, null]) {
        await assert.rejects(Reflect.apply(auto.fetch, auto, [request]), TypeError);
      }
      for (const request of [PAGE, 42, {}, { url: 123 }]) {
        await assert.rejects(Reflect.apply(auto.fetch, auto, [request]), {
          name: 'WebError',
          code: 'WEB_INVALID_URL',
          message: 'url must be an absolute HTTP(S) URL',
        });
      }
      const failure = new Error('url getter failed');
      const broken = {
        get url(): string {
          throw failure;
        },
      };
      await assert.rejects(auto.fetch(broken), (error) => error === failure);
      const urls = [
        '',
        'not a url',
        'ftp://203.0.113.42/file',
        'file:///etc/passwd',
        'https://user@203.0.113.42/guide',
        'https://user:pass@203.0.113.42/guide',
      ];
      for (const url of urls) await assert.rejects(auto.fetch({ url }), { code: 'WEB_INVALID_URL' });
      assert.deepEqual(sent, []);
      await checkReads(auto, sent, [PAGE], 1);
    });
  });

  test('敏感搜索重复补抓同一公开页面时不复用正文，显式抓取后才可命中缓存', async () => {
    await withNetwork(async (network) => {
      const { auto, autoSearch } = register('enrich');
      const query = 'TypeScript compiler options api_key=fixture';
      for (const edition of ['First', 'Second']) {
        network.content = edition + ' edition. ' + (TEXT + ' ').repeat(10);
        const result = await autoSearch.search({ query, maxResults: 1 });
        assert.equal(result.sources[0].url, PAGE);
        assert.ok(result.sources[0].summary?.includes(edition + ' edition.'));
      }
      assert.deepEqual(network.sent, [SEARCH, PAGE, SEARCH, PAGE]);
      assert.deepEqual(network.targets, [query, query]);
      network.content = TEXT;
      await checkReads(auto, network.sent, [PAGE], 1);
    });
  });

  test('直连返回非成功状态或抛出 HTTP 错误时，重试会再次出网', { tags: ['good'] }, async () => {
    await withNetwork(async (network) => {
      const { auto } = register('direct');
      for (const status of [400, 404, 500]) {
        network.status = status;
        const url = BASE + '/status/' + status;
        const before = network.sent.length;
        for (let attempt = 0; attempt < 2; attempt++) {
          if (status === 400) {
            const page = await auto.fetch({ url });
            assert.equal(page.statusCode, status);
            assert.equal(page.body.content, TEXT);
          } else {
            await assert.rejects(auto.fetch({ url }), { status, code: 'WEB_PROVIDER_ERROR' });
          }
        }
        assert.deepEqual(network.sent.slice(before), [url, url]);
      }
    });
  });

  test('云端拒绝非法地址、凭据和仅限直连的页面，公开页面可提取并缓存', async () => {
    await withNetwork(async ({ sent, targets }) => {
      const { auto, cloud } = register('cloud');
      const invalid = ['not a url', 'file:///tmp/page', BASE + '\\page', BASE + '/\npage', BASE + '/' + 'a'.repeat(8_192)];
      const blocked = [
        'https://user:pass@203.0.113.42/page',
        PAGE + '#section',
        PAGE + '?token=abc',
        PAGE + '?q=Bearer%20abc',
        BASE + '/%74oken/abc',
        PAGE + '?q=%E0%A4%A',
        PAGE + '?q=typescript',
      ];
      for (const url of invalid) await assert.rejects(auto.fetch({ url }), { code: 'WEB_INVALID_URL' });
      for (const url of blocked) await assert.rejects(auto.fetch({ url }), { code: 'WEB_BLOCKED_URL' });
      await assert.rejects(Reflect.apply(cloud.fetch, cloud, [{}]), {
        message: /cloud fetch request has no URL/u,
        failure: { code: 'WEB_INVALID_URL', message: 'Cloud fetch requires an absolute HTTP(S) URL' },
      });
      assert.deepEqual(sent, []);
      assert.deepEqual(targets, []);
      for (const url of [PAGE, BASE + '/page']) {
        const first = await auto.fetch({ url });
        assert.equal(first.statusCode, 200);
        assert.equal(first.url, url);
        assert.equal(first.body.content, TEXT);
        assert.deepEqual(await auto.fetch({ url }), first);
      }
      assert.deepEqual(sent, [EXTRACT, EXTRACT]);
      assert.deepEqual(targets, [[PAGE], [BASE + '/page']]);
    });
  });

  test('云端 404 不写入缓存，恢复后才复用成功结果', { tags: ['good'] }, async () => {
    await withNetwork(async (network) => {
      const { auto } = register('cloud');
      network.status = 404;
      for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(auto.fetch({ url: PAGE }), /HTTP 404/u);
      assert.deepEqual(network.sent, [EXTRACT, EXTRACT]);
      network.status = 200;
      const page = await auto.fetch({ url: PAGE });
      assert.equal(page.statusCode, 200);
      assert.equal(page.body.content, TEXT);
      assert.deepEqual(await auto.fetch({ url: PAGE }), page);
      assert.deepEqual(network.sent, [EXTRACT, EXTRACT, EXTRACT]);
      assert.deepEqual(network.targets, [[PAGE], [PAGE], [PAGE]]);
    });
  });

  test('禁用抓取不会禁用同一来源的搜索，短摘要保留在搜索结果中', async () => {
    await withNetwork(async ({ sent, targets }) => {
      const { auto, cloud, search } = register('search-only');
      await assert.rejects(cloud.fetch({ url: PAGE }), /fetch is disabled for this service/u);
      await assert.rejects(auto.fetch({ url: PAGE }), { code: 'WEB_PROVIDER_UNAVAILABLE' });
      assert.deepEqual(sent, []);
      const query = 'TypeScript compiler options';
      const result = await search.search({ query, maxResults: 1 });
      assert.equal(result.sources.length, 1);
      assert.equal(result.sources[0].url, PAGE);
      assert.equal(result.sources[0].snippet, 'Short excerpt.');
      assert.deepEqual(sent, [SEARCH]);
      assert.deepEqual(targets, [query]);
    });
  });

  test('直连保留短正文，云端拒绝相同正文，后续可重新提取', async () => {
    await withNetwork(async (network) => {
      network.content = 'Compiler options.';
      const { direct } = register('direct');
      const { cloud } = register('cloud');
      const result = await direct.fetch({ url: PAGE });
      assert.equal(result.statusCode, 200);
      assert.equal(result.body.content, network.content);
      await assert.rejects(cloud.fetch({ url: PAGE }), { code: 'WEB_INVALID_RESPONSE', message: /visible characters/u });
      network.content = TEXT;
      assert.equal((await cloud.fetch({ url: PAGE })).body.content, TEXT);
      assert.deepEqual(network.sent, [PAGE, EXTRACT, EXTRACT]);
      assert.deepEqual(network.targets, [[PAGE], [PAGE]]);
    });
  });
});
