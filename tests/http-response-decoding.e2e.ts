import { gzipSync } from 'node:zlib';
import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const HTTP_PLUGIN = {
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

test.describe('直连正文可读性', { platforms: ['node'], tags: ['smoke', 'fetch'] }, () => {
  test('仅保留网页声明的发布时间，区分修改日期并忽略冲突、正文伪标签和非法时间', async () => {
    const url = 'https://example.org/article';
    const body = '<main><h1>新闻标题</h1><p>封河长度为 3 公里。</p></main>';
    for (const [key, value] of [
      ['name="publishdate"', '2026-12-27'],
      ['property="article:published_time"', '2025-05-19T15:58:38.000Z'],
      ['itemprop="datePublished"', '2026-12-27T20:45:03+08:00'],
    ]) {
      const html =
        '<head><meta property="article:modified_time" content="2026-12-28"><meta ' + key + ' content="' + value + '"></head>' + body;
      await withPublicToolRuntime(
        {
          pluginConfig: HTTP_PLUGIN,
          fixtures: [{ url, method: 'GET', headers: { 'content-type': 'text/html; charset=utf-8' }, body: html }],
        },
        async ({ execute }) => {
          const result = await execute('web_fetch', { url });
          expect(result).toContain('封河长度为 3 公里。');
          expect(result).toContain('datePublished: ' + value);
          expect(result.includes('2026-12-28')).toBe(false);
        },
      );
    }
    const conflict =
      '<meta property="article:published_time" content="2026-12-27"><meta name="publishdate" content="2025-02-03">' +
      '<main><p>发布于 2026-12-27；封河长度为 3 公里。</p></main>';
    await withPublicToolRuntime({ pluginConfig: HTTP_PLUGIN, fixtures: [{ url, method: 'GET', body: conflict }] }, async ({ execute }) => {
      const result = await execute('web_fetch', { url });
      expect(result.includes('datePublished:')).toBe(false);
      expect(result).toContain('发布于 2026-12-27');
    });
  });

  test('通过 DSH Web 保留有声明字符集的短文本，按字符上限截断并拒绝超出字节上限的压缩正文', async () => {
    const url = 'https://example.org/sample';
    await withPublicToolRuntime(
      {
        pluginConfig: HTTP_PLUGIN,
        fixtures: [
          {
            url,
            method: 'GET',
            headers: { 'content-type': 'text/plain; charset=windows-1252' },
            bodyBytes: Buffer.from('café', 'latin1'),
          },
        ],
      },
      async ({ execute }) => {
        expect(await execute('web_fetch', { url })).toContain('café');
      },
    );
    for (const [prefix, body] of [
      ['a'.repeat(100), 'a'.repeat(50_000) + 'TAIL_MARKER'],
      ['中文'.repeat(50), '中文'.repeat(2_000) + 'TAIL_MARKER'],
    ] as const) {
      await withPublicToolRuntime(
        {
          pluginConfig: { ...HTTP_PLUGIN, maxFetchChars: 1024 },
          fixtures: [{ url, method: 'GET', headers: { 'content-type': 'text/plain' }, body }],
        },
        async ({ execute }) => {
          const result = await execute('web_fetch', { url });
          expect(result.startsWith('Fetched https://example.org/sample (HTTP 200)')).toBe(true);
          expect(result).toContain(prefix);
          expect(result.includes('TAIL_MARKER')).toBe(false);
          expect(result.includes('Content truncated')).toBe(true);
          expect(result.length).toBeLessThan(1400);
        },
      );
    }
    const oversized = gzipSync('X'.repeat(5_000_001));
    await withPublicToolRuntime(
      {
        pluginConfig: HTTP_PLUGIN,
        fixtures: [
          {
            url,
            method: 'GET',
            headers: { 'content-type': 'text/plain', 'content-encoding': 'gzip' },
            bodyBytes: oversized,
          },
        ],
      },
      async ({ execute }) => {
        const result = await execute('web_fetch', { url });
        expect(result.startsWith('Error:')).toBe(true);
        expect(result).toContain('5000000');
        expect(result.includes('XXXX')).toBe(false);
      },
    );
  });

  test('gzip 来源 JSON 只解压一次，损坏 gzip 在 web_search 中成为可见失败', async () => {
    const json = JSON.stringify({
      code: 0,
      data: { results: [{ url: 'https://example.org/article', title: '新闻标题', snippet: '封河长度为 3 公里。' }] },
    });
    const gzip = gzipSync(json);
    const damaged = gzip.subarray(0, -4);
    const url = 'https://api.anysearch.com/v1/search';
    const config = {
      ...HTTP_PLUGIN,
      httpEnabled: false,
      anysearchEnabled: true,
      anysearchBaseURL: 'https://api.anysearch.com',
      anysearchNetworkMode: 'host',
      searchMode: 'fast',
    };
    await withPublicToolRuntime(
      {
        pluginConfig: config,
        fixtures: [{ url, method: 'POST', headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, bodyBytes: gzip }],
      },
      async ({ execute }) => {
        const result = await execute('web_search', { queries: ['news'] });
        expect(result).toContain('新闻标题');
        expect(result).toContain('封河长度为 3 公里。');
      },
    );
    await withPublicToolRuntime(
      {
        pluginConfig: config,
        fixtures: [
          { url, method: 'POST', headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, bodyBytes: damaged },
        ],
      },
      async ({ execute }) => {
        const result = await execute('web_search', { queries: ['news'] });
        expect(result.startsWith('Error:')).toBe(true);
        expect(result.includes('新闻标题')).toBe(false);
      },
    );
  });

  test('空壳、纯导航和严重损坏正文对用户返回失败，短文和偶发缺字仍保留', async () => {
    const url = 'https://example.org/article';
    for (const html of [
      ' \t\n',
      '<head><title>新闻</title></head><body></body>',
      '<nav>' + '首页 目录 联系我们 '.repeat(12) + '</nav>',
      '<body> </body>',
      '<head><title>新闻</title></head><nav>首页</nav>',
      '<p>' + '�'.repeat(100) + '</p>',
    ]) {
      await withPublicToolRuntime({ pluginConfig: HTTP_PLUGIN, fixtures: [{ url, method: 'GET', body: html }] }, async ({ execute }) => {
        expect((await execute('web_fetch', { url })).startsWith('Error:')).toBe(true);
      });
    }
    for (const html of ['<nav>首页<main><p>正文仍在。</p></main>', '短文。', '<nav>首页</nav><p>缺字示例 �。</p>']) {
      await withPublicToolRuntime(
        {
          pluginConfig: HTTP_PLUGIN,
          fixtures: [{ url, method: 'GET', headers: { 'content-type': 'text/plain' }, body: html }],
        },
        async ({ execute }) => {
          const result = await execute('web_fetch', { url });
          if (html.includes('正文仍在')) expect(result).toContain('正文仍在');
          else if (html === '短文。') expect(result).toContain('短文。');
          else expect(result).toContain('缺字示例');
        },
      );
    }
  });
});
