import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const PAGE = 'https://example.org/article';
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

async function withPage(
  body: string,
  run: (page: { read: (url?: string) => Promise<string>; requests: readonly { target: string; matched: boolean }[] }) => Promise<void>,
  options: { readonly url?: string; readonly maxFetchChars?: number } = {},
) {
  const url = options.url ?? PAGE;
  await withPublicToolRuntime(
    {
      pluginConfig: { ...HTTP_CONFIG, ...(options.maxFetchChars === undefined ? {} : { maxFetchChars: options.maxFetchChars }) },
      fixtures: [{ url, method: 'GET', headers: { 'content-type': 'text/html; charset=utf-8' }, body }],
    },
    async ({ execute, runtime }) =>
      run({
        read: (target = url) => execute('web_fetch', { url: target }),
        requests: runtime.outbound,
      }),
  );
}

test.describe('文章内容通过 DSH Web 工具交付', { platforms: ['node'], tags: ['smoke', 'host-article-content'] }, () => {
  test('移除文章外的密集站点链接，保留作者、日期、正文链接和附录入口', async () => {
    const menu = '<a href="/home">站点首页</a><a href="/download">下载应用</a><a href="/plans">会员订阅</a>';
    const body =
      '<header>' +
      menu +
      '</header><header><time>2026-12-27</time><a rel="author" href="/by">署名</a>' +
      menu +
      '</header><article><h1>项目公告</h1><p>核验结果来自<a href="/record">原始记录</a>。</p></article>' +
      '<nav><a href="#appendix">附录</a>' +
      menu +
      '</nav><section id="appendix">附录保留</section><footer><a href="/jobs">招聘</a>' +
      menu +
      '</footer><footer><h2>站点资源</h2><ul><li>' +
      menu +
      '</li></ul><h2>服务</h2><ul><li>' +
      menu +
      '</li></ul><p>© 2026</p></footer>';
    await withPage(body, async ({ read, requests }) => {
      const result = await read();
      expect(result).toContain('2026-12-27');
      expect(result).toContain('署名');
      expect(result).toContain('附录保留');
      expect(result).toContain('#appendix');
      expect(result).toContain('[原始记录](https://example.org/record)');
      expect(result.includes('招聘')).toBe(false);
      expect(result.includes('站点首页')).toBe(true);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });

  test('高链接密度区域中的论文标题、参考文献和证据仍由公开抓取完整交付', async () => {
    const links = '<a href="/a">论文甲</a><a href="/b">论文乙</a><a href="/c">论文丙</a>';
    const body =
      '<header><h1>论文汇编</h1>' +
      links +
      '</header><article><h2>主要发现</h2><p>研究主要结论来自实验数据。</p><table><tr><th>模型</th><td>41.8</td></tr></table>' +
      '<footer role="doc-bibliography"><h2>参考资料</h2>' +
      links +
      '</footer></article>';
    await withPage(body, async ({ read }) => {
      const result = await read();
      expect(result).toContain('论文汇编');
      expect(result).toContain('研究主要结论来自实验数据。');
      expect(result).toContain('41.8');
      expect(result).toContain('论文乙');
    });
  });

  test('正文链接、实体、公式、表格和嵌套标签从 web_fetch 保持可读', async () => {
    const body =
      '<article><h1>Web &amp; HTTP</h1><p>现价 10&nbsp;&euro; — ✓。Read <a href="/guide">HTTP <code>guide</code></a> and <a href="#references">references</a>.</p>' +
      '<p>公式 <math><semantics><msup><mi>x</mi><mn>2</mn></msup><mo>&lt;</mo><mn>3</mn>' +
      '<annotation encoding="application/x-tex">x^2 &lt; 3</annotation></semantics></math>。<a href="javascript:alert(1)">危险标签</a></p>' +
      '<div hidden>旧价格</div><p aria-hidden="true">重复内容</p>' +
      '<table><tr><th rowspan="2">Model</th><td colspan="2">BLEU</td></tr><tr><td>EN-DE</td><td>EN-FR</td></tr><tr><th>Big</th><td>28.4</td><td>41.8</td></tr></table></article>';
    await withPage(body, async ({ read }) => {
      const result = await read(PAGE + '#references');
      expect(result).toContain('Web & HTTP');
      expect(result).toContain('现价 10 €');
      expect(result).toContain('HTTP');
      expect(result).toContain('guide');
      expect(result).toContain('references');
      expect(result).toContain('x^2 < 3');
      expect(result).toContain('28.4');
      expect(result).toContain('41.8');
      expect(result.includes('旧价格')).toBe(false);
      expect(result.includes('重复内容')).toBe(false);
      expect(result.includes('javascript:')).toBe(false);
    });
  });

  test('章节预览提供真实目录入口，超长正文标记截断并保留有用前文', async () => {
    const text = 'Background. '.repeat(2_000);
    const body = '<main><h1>Guide</h1><p>' + text + '</p><section id="rules"><h2>Cache rules</h2><p>Actual rule.</p></section></main>';
    await withPage(
      body,
      async ({ read }) => {
        const preview = await read(PAGE + '#missing');
        expect(preview.startsWith('Fetched https://example.org/article (HTTP 200)')).toBe(true);
        expect(preview).toContain('Guide');
        expect(preview).toContain('Cache rules');
        expect(preview).toContain('Background.');
        expect(preview.includes('Actual rule.')).toBe(false);
        expect(preview.includes('Content truncated')).toBe(true);
        const full = await read();
        expect(full).toContain('Guide');
        expect(full).toContain('Cache rules');
        expect(full.includes('Actual rule.')).toBe(false);
        expect(full.includes('Content truncated')).toBe(true);
        const section = await read(PAGE + '#rules');
        expect(section.startsWith('Fetched https://example.org/article#rules (HTTP 200)')).toBe(true);
        expect(section).toContain('Actual rule.');
        expect(section.includes('Content truncated')).toBe(false);
      },
      { maxFetchChars: 16_000 },
    );
  });

  test('动态空壳通过公开 web_fetch 返回失败，静态短文仍可读且仅直连原页', async () => {
    const shell = '<html><body><div id="root"></div><script src="app.js"></script></body></html>';
    await withPage(shell, async ({ read, requests }) => {
      const result = await read();
      expect(result.startsWith('Error:')).toBe(true);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
    await withPage('<article><h1>新闻</h1><p>正文仍在。</p></article>', async ({ read, requests }) => {
      const result = await read();
      expect(result).toContain('正文仍在。');
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });
});
