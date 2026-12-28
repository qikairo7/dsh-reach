import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const PAGE = 'https://example.org/manual';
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

async function withDocument(
  body: string,
  run: (tools: {
    read: (fragment?: string) => Promise<string>;
    requests: readonly { target: string; matched: boolean }[];
  }) => Promise<void>,
) {
  await withPublicToolRuntime(
    {
      pluginConfig: HTTP_CONFIG,
      fixtures: [{ url: PAGE, method: 'GET', headers: { 'content-type': 'text/html; charset=utf-8' }, body }],
    },
    async ({ execute, runtime }) =>
      run({
        read: (fragment = '') => execute('web_fetch', { url: PAGE + fragment }),
        requests: runtime.outbound,
      }),
  );
}

test.describe('长文档的定位与续读', { platforms: ['node'], tags: ['smoke', 'fetch'] }, () => {
  test('仅用标题 ID 的长文档也能定位正文，排除重名标题和跨站链接', async () => {
    const intro = '<main><h1>Web reference</h1><p>Overview content. ' + 'Background. '.repeat(500) + '</p>';
    const unique =
      intro +
      '<h2 id="same">Original heading</h2><p>Only the original heading is relevant.</p>' +
      '<h2>Original heading</h2><p>Duplicate text.</p>' +
      '<p>See <a href="https://other.example/guide#same">other guide</a>.</p></main>';
    await withDocument(unique, async ({ read, requests }) => {
      const result = await read('#same');
      expect(result.startsWith('Fetched https://example.org/manual#same (HTTP 200)')).toBe(true);
      expect(result).toContain('Original heading');
      expect(result).toContain('Only the original heading is relevant.');
      expect(result.includes('Overview content.')).toBe(false);
      expect(result.includes('Duplicate text.')).toBe(false);
      expect(result.includes('other guide')).toBe(false);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
    const ambiguous =
      intro +
      '<h2 id="same">Original heading</h2><p>Only the original heading is relevant.</p>' +
      '<h2 id="same">Original heading</h2><p>Duplicate text.</p>' +
      '<p>See <a href="https://other.example/guide#same">other guide</a>.</p></main>';
    await withDocument(ambiguous, async ({ read }) => {
      const result = await read('#same');
      expect(result.startsWith('Fetched https://example.org/manual (HTTP 200)')).toBe(true);
      expect(result).toContain('Overview content.');
      expect(result.includes('Original heading')).toBe(false);
      expect(result.includes('Duplicate text.')).toBe(false);
      expect(result.includes('#same')).toBe(false);
      expect(result.includes('Content truncated')).toBe(true);
    });
  });

  test('密集多层目录提供可继续阅读的深层锚点而不重复完整手册', async () => {
    const chapters = Array.from({ length: 48 }, (_, chapter) => {
      const details = Array.from(
        { length: 4 },
        (_, section) =>
          '<section id="chapter-' +
          chapter +
          '-' +
          section +
          '"><h3>Section ' +
          chapter +
          '.' +
          section +
          '</h3><p>Details ' +
          chapter +
          '.' +
          section +
          '.</p></section>',
      ).join('');
      return '<section><h2>Chapter ' + chapter + '</h2><p>Chapter summary.</p>' + details + '</section>';
    }).join('');
    await withDocument('<main><h1>Operator manual</h1>' + chapters + '</main>', async ({ read }) => {
      const result = await read('#chapter-47-3');
      expect(result).toContain('Section 47.3');
      expect(result).toContain('Details 47.3.');
      expect(result.includes('Details 0.0.')).toBe(false);
      expect(result.includes('Details 47.2.')).toBe(false);
    });
  });

  test('跨章节链接保留原站唯一入口，重复、隐藏和未闭合锚点不误定位', async () => {
    const body =
      '<main><section id="intro"><h2>Introduction</h2><p>Start here.</p></section>' +
      '<section id="chapter-6"><h2>Chapter 6</h2><p>See <a href="#chapter-6-results">results below</a>.</p>' +
      '<section id="chapter-6-results"><h3>Results</h3><p>Observation count is 27.</p></section>' +
      '<section id="appendix"><h3>Appendix</h3><p>Calibration values.</p></section></section>' +
      '<section id="hidden" hidden><h2>Hidden section</h2><p>Private text.</p></section>' +
      `<script>const fake = '<h2 id="scripted">Fake</h2>'</script>` +
      '<!-- <section id="comment"><h2>Comment</h2></section> --></main>';
    await withDocument(body, async ({ read }) => {
      const result = await read('#chapter-6-results');
      expect(result).toContain('Results');
      expect(result).toContain('Observation count is 27.');
      expect(result.includes('Start here.')).toBe(false);
      expect(result.includes('Calibration values.')).toBe(false);
      for (const fragment of ['#hidden', '#scripted', '#comment']) {
        const preview = await read(fragment);
        expect(preview.includes('Private text.')).toBe(false);
        expect(preview.includes('Fake')).toBe(false);
        expect(preview.includes('Comment')).toBe(false);
      }
    });
  });

  test('不存在的章节通过公开工具返回目录预览并保留真实小节链接', async () => {
    const body =
      '<main><h1>Manual</h1><p>' +
      'Shared background. '.repeat(700) +
      '</p><section id="install"><h2>Install</h2><p>Install the application.</p></section>' +
      '<section id="configure"><h2>Configure</h2><p>Set the request timeout.</p></section></main>';
    await withDocument(body, async ({ read, requests }) => {
      const preview = await read('#missing');
      expect(preview).toContain('Manual');
      expect(preview).toContain('Install');
      expect(preview).toContain('Configure');
      expect(preview.includes('Install the application.')).toBe(false);
      expect(preview.includes('Set the request timeout.')).toBe(false);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });

  test('大型规范的末尾表格和章节证据仍可由直接链接阅读', async () => {
    const sections = Array.from(
      { length: 120 },
      (_, index) =>
        '<section id="requirement-' +
        index +
        '"><h2>Requirement ' +
        index +
        '</h2><p>Requirement text ' +
        index +
        ' describes a verifiable rule.</p></section>',
    ).join('');
    const table =
      '<figure id="Table-99"><figcaption>Table 99</figcaption><table><tr><th>Method</th><th>Score</th></tr>' +
      '<tr><td>Large</td><td>41.8</td></tr></table></figure>';
    await withDocument('<main><h1>Specification</h1>' + sections + table + '</main>', async ({ read }) => {
      const section = await read('#requirement-119');
      expect(section).toContain('Requirement 119');
      expect(section).toContain('Requirement text 119 describes a verifiable rule.');
      expect(section.includes('Requirement text 0 describes a verifiable rule.')).toBe(false);
      const figure = await read('#Table-99');
      expect(figure).toContain('Table 99');
      expect(figure).toContain('41.8');
      expect(figure.includes('Requirement text 119')).toBe(false);
    });
  });
});
