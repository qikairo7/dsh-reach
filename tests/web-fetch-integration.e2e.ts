import assert from 'node:assert/strict';
import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const HTTP_CONFIG = {
  httpEnabled: true,
  anysearchEnabled: false,
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  fetchMode: 'fast',
  fetchOrder: 'http',
  cleanFetchOrder: 'http',
  fetchViaHostProxy: true,
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
};

test.describe('web_fetch 公开接口与集成流程', { platforms: ['node'], tags: ['smoke', 'integration', 'fetch'] }, () => {
  test('抓取公开网页返回可读正文并剔除脚本与无关噪声', async () => {
    const url = 'https://example.org/e2e-article';
    const html =
      '<html><head><title>Guide</title><script>alert(1)</script></head><body><nav>menu home nav</nav><article><h1>Integration Guide</h1><p>This guide explains how public fetching delivers clean readable content without script tags.</p><a href="/more">More</a></article></body></html>';
    await withPublicToolRuntime(
      {
        pluginConfig: HTTP_CONFIG,
        fixtures: [{ url, method: 'GET', body: html, headers: { 'content-type': 'text/html; charset=utf-8' } }],
      },
      async ({ execute }) => {
        const out = await execute('web_fetch', { url });
        assert.ok(!out.startsWith('Error:'), out);
        expect(out).toContain('Integration Guide');
        expect(out).toContain('clean readable content');
        assert.ok(!out.includes('alert(1)'), 'script content must not leak into markdown');
      },
    );
  });

  test('公开页面按完整地址缓存并在短期内重复读取命中缓存', async () => {
    const url = 'https://example.org/cache-guide';
    const html = '<html><body><main><h1>Cache Guide</h1><p>Stable page content for cache verification.</p></main></body></html>';
    await withPublicToolRuntime(
      { pluginConfig: HTTP_CONFIG, fixtures: [{ url, method: 'GET', body: html }] },
      async ({ execute, requests }) => {
        const first = await execute('web_fetch', { url });
        const before = requests.length;
        const second = await execute('web_fetch', { url });
        expect(first).toBe(second);
        expect(requests.length).toBe(before);
      },
    );
  });

  test('HTTP 404 与站点登录墙返回真实错误状态而不是伪造成功正文', async () => {
    const missing = 'https://example.org/definitely-missing-page';
    await withPublicToolRuntime(
      {
        pluginConfig: HTTP_CONFIG,
        fixtures: [
          { url: missing, method: 'GET', status: 404, body: 'Not Found' },
          {
            url: 'https://example.org/login-wall',
            method: 'GET',
            body: '<html><head><title>Login required</title></head><body><h1>Please sign in to continue</h1><form><input type="password" name="password"></form></body></html>',
          },
        ],
      },
      async ({ execute }) => {
        const missingOut = await execute('web_fetch', { url: missing });
        assert.ok(missingOut.startsWith('Error:') || missingOut.includes('404'), missingOut);
        const loginOut = await execute('web_fetch', { url: 'https://example.org/login-wall' });
        assert.ok(loginOut.startsWith('Error:'), loginOut);
      },
    );
  });
});
