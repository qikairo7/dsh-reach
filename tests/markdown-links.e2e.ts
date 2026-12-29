import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const PAGE = 'https://developer.mozilla.org/en-US/docs/Web/HTTP';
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

async function withHtml(
  html: string,
  run: (tools: { read: () => Promise<string>; requests: readonly { target: string; matched: boolean }[] }) => Promise<void>,
  options: { readonly url?: string; readonly maxFetchChars?: number } = {},
) {
  const url = options.url ?? PAGE;
  await withPublicToolRuntime(
    {
      pluginConfig: { ...HTTP_CONFIG, ...(options.maxFetchChars === undefined ? {} : { maxFetchChars: options.maxFetchChars }) },
      fixtures: [{ url, method: 'GET', headers: { 'content-type': 'text/html; charset=utf-8' }, body: html }],
    },
    async ({ execute, runtime }) => run({ read: () => execute('web_fetch', { url }), requests: runtime.outbound }),
  );
}

function markdownLinks(markdown: string, baseURL: string): { label: string; href: string }[] {
  return [...markdown.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/gu)].flatMap((match) => {
    const label = match[1];
    const destination = match[2];
    if (label === undefined || destination === undefined) return [];
    try {
      return [{ label, href: new URL(destination, baseURL).href }];
    } catch {
      return [];
    }
  });
}

test.describe('公开 HTTP 抓取的 Markdown 链接与正文结构', { platforms: ['node'], tags: ['logic', 'markdown-links', 'smoke'] }, () => {
  test('相对、绝对和页内 HTTP(S) 链接保留目标，实体与嵌套文字可读', async () => {
    const body =
      '<main><article><h1 id="http">Web &amp; HTTP</h1><p>Read <a href="/en-US/docs/Web/API">HTTP <code>guide</code></a>, ' +
      '<a href="https://www.rfc-editor.org/rfc/rfc9110">RFC&nbsp;9110</a>, <a href="http://example.com/legacy">legacy spec</a> or ' +
      '<a href="#references">references</a>.</p></article></main>';
    await withHtml(body, async ({ read, requests }) => {
      const result = await read();
      expect(result).toContain('Web & HTTP');
      expect(result).toContain('https://developer.mozilla.org/en-US/docs/Web/API');
      expect(result).toContain('https://www.rfc-editor.org/rfc/rfc9110');
      expect(result).toContain('http://example.com/legacy');
      expect(result).toContain('https://developer.mozilla.org/en-US/docs/Web/HTTP#references');
      expect(result).toContain('RFC 9110');
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });

  test('危险协议、凭据和私网链接只保留标签文字，不产生请求', async () => {
    const labels = [
      ['javascript:alert(1)', 'script'],
      ['data:text/html,secret', 'data'],
      ['file:///etc/passwd', 'file'],
      ['https://alice:test-password@example.com/private', 'credentials'],
      ['https://example.com/callback?access_token=test-password', 'query token'],
      ['https://example.com/docs?token=test-password&signature=test-password', 'signature'],
      ['https://example.com/docs#access_token=test-password', 'fragment token'],
      ['//localhost./docs', 'local'],
      ['/docs?x-amz-credential=test', 'signed'],
      ['/docs#access_token%3Dtest', 'encoded fragment'],
      ['/docs#references&amp;access_token=test', 'mixed fragment'],
      ['/docs#%ff', 'invalid fragment'],
      ['/docs?%74oken=test', 'encoded query'],
      ['/reset-value/test', 'reset'],
      ['http://127.0.0.1:8080/internal', 'loopback'],
      ['http://10.0.0.1/admin', 'private'],
      ['http://169.254.169.254/latest/meta-data', 'metadata'],
      ['http://[::1]/internal', 'ipv6'],
    ];
    const links = labels.map(([href, label]) => '<a href="' + href + '">' + label + '</a>').join(' or ');
    await withHtml('<main><article><p>' + links + '</p></article></main>', async ({ read, requests }) => {
      const result = await read();
      for (const [, label] of labels) expect(result).toContain(label);
      expect(result.includes('127.0.0.1')).toBe(false);
      expect(result.includes('169.254.169.254')).toBe(false);
      expect(result.includes('access_token')).toBe(false);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });

  test('文档表格中的链接按当前页面解析并转义 Markdown 标记', async () => {
    const body =
      '<main><article><h1>API names</h1><p>Read <a href="/docs/f(x)">API [v1]</a>.</p>' +
      '<table><tr><th>Name</th><th>Reference</th></tr>' +
      '<tr><td>alpha|beta</td><td><a href="../Guide#First"><code>&lt;entry&gt;</code></a></td></tr>' +
      '<tr><td>nested</td><td><a href="https://example.com/a_(b)">external</a></td></tr></table></article></main>';
    await withHtml(body, async ({ read }) => {
      const result = await read();
      expect(result).toContain('| Name | Reference |');
      expect(result).toContain('alpha\\|beta');
      expect(result).toContain('[API \\[v1\\]](https://developer.mozilla.org/docs/f%28x%29)');
      expect(result).toContain('[&lt;entry&gt;](https://developer.mozilla.org/en-US/docs/Guide#First)');
      expect(result).toContain('[external](https://example.com/a_%28b%29)');
    });
  });

  test('长链接跨过截断边界时保留锚点文字，不交付残缺地址', async () => {
    const body =
      '<main><article><h1>Release notes</h1><p>Main decision.</p><p>' +
      'navigation '.repeat(15) +
      '</p><p><a href="https://example.com/long">Endpoint reference</a></p></article></main>';
    await withHtml(
      body,
      async ({ read }) => {
        const result = await read();
        expect(result).toContain('Release notes');
        expect(result).toContain('Main decision.');
        expect(result).toContain('Endpoint reference');
        const links = markdownLinks(result, PAGE);
        expect(links.some((link) => link.href === new URL('https://example.com/long').href)).toBe(false);
        expect(links.some((link) => link.label === 'Endpoint reference')).toBe(false);
        expect(result.includes('Content truncated')).toBe(true);
      },
      { maxFetchChars: 240 },
    );
  });

  test('长 GitHub 页面优先唯一 main，博客缺少 main 时优先唯一 article', async () => {
    const navigation = 'Navigation '.repeat(80);
    const article = '<article><h1>Release notes</h1><p>Main decision.</p></article>';
    for (const [url, html, lead] of [
      [
        'https://github.com/example/project',
        '<header>' + navigation + '</header><main><p>Repository</p>' + article + '</main>',
        'Repository',
      ],
      ['https://blog.example.com/post', '<header>' + navigation + '</header>' + article + '<aside>Related</aside>', 'Release notes'],
    ]) {
      await withHtml(
        html,
        async ({ read }) => {
          const result = await read();
          expect(result).toContain(lead);
          expect(result).toContain('Main decision.');
          expect(result.includes('Related')).toBe(false);
          expect(result.includes('truncated')).toBe(true);
        },
        { url, maxFetchChars: 240 },
      );
    }
  });

  test('多个正文区域、空或未闭合区域保持原顺序且不合成虚假文章', async () => {
    const navigation = 'navigation '.repeat(80);
    for (const regions of [
      '<main>First</main><main>Second</main><article>Post</article>',
      '<article>First</article><article>Second</article>',
      '<main></main><article>Post</article>',
      '<article>Unclosed',
    ]) {
      await withHtml(
        '<header>' + navigation + '</header>' + regions,
        async ({ read }) => {
          const result = await read();
          expect(result).toContain('navigation');
          expect(result.includes('truncated')).toBe(true);
        },
        { url: 'https://blog.example.com/post', maxFetchChars: 200 },
      );
    }
  });

  test('长页面的 Markdown 截断仍完整，短 HTML 保留为用户可读内容', async () => {
    const longText = 'Long readable sentence. '.repeat(40);
    await withHtml(
      '<main><h1>Long</h1><p>' + longText + '</p></main>',
      async ({ read }) => {
        const result = await read();
        expect(result).toContain('# Long');
        expect(result).toContain('Long readable sentence.');
        expect(result.includes('truncated')).toBe(true);
      },
      { maxFetchChars: 400 },
    );
    const shortHtml =
      '<!doctype html><html><head><title>Short</title></head><body><main><p>Keep <em>this</em> markup.</p></main></body></html>';
    await withHtml(
      shortHtml,
      async ({ read }) => {
        const result = await read();
        expect(result).toContain('Short');
        expect(result).toContain('Keep');
        expect(result).toContain('this');
      },
      { maxFetchChars: 400 },
    );
  });

  test('登录页通过 web_fetch 返回安全失败，不向页面附带正文链接', async () => {
    const url = 'https://github.com/login';
    await withHtml(
      '<main><h1>Sign in to continue</h1><p><a href="/docs">Documentation</a></p></main>',
      async ({ read, requests }) => {
        const result = await read();
        expect(result.startsWith('Error:')).toBe(true);
        expect(result).toContain('challenge or login page');
        expect(result.includes('Sign in to continue')).toBe(false);
        expect(result.includes('Documentation')).toBe(false);
        expect(requests.map((request) => request.target)).toEqual([url]);
      },
      { url },
    );
  });
});
