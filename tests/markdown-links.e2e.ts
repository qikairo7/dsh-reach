import { expect, test } from 'e2e';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

function overlongHtml(body: string): string {
  return `${body}<script>${'padding '.repeat(100)}</script>`;
}

async function fetchHtml(
  html: string,
  url = 'https://developer.mozilla.org/en-US/docs/Web/HTTP',
  maxFetchChars = 800,
  calls: string[] = [],
) {
  const provider = new HttpFetchProvider({
    settings: () => ({ ...DEFAULT_SETTINGS, http: { enabled: true }, maxFetchChars }),
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async (requested) => {
      calls.push(requested);
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    },
  });
  const result = await provider.fetch({ url });
  return { result, calls };
}

test.describe('公开 HTTP 抓取的 Markdown 链接与正文结构', { platforms: ['node'], tags: ['logic', 'markdown-links', 'smoke'] }, () => {
  test('相对、绝对和页内 HTTP(S) 链接保留目标，实体与嵌套文字可读', async () => {
    const { result, calls } = await fetchHtml(
      overlongHtml(
        '<main><article><h1 id="http">Web &amp; HTTP</h1><p>Read <a href="/en-US/docs/Web/API">HTTP <code>guide</code></a>, <a href="https://www.rfc-editor.org/rfc/rfc9110">RFC&nbsp;9110</a>, <a href="http://example.com/legacy">legacy spec</a> or <a href="#references">references</a>.</p></article></main>',
      ),
    );

    expect(result.body).toEqual({
      kind: 'text',
      content:
        '# Web & HTTP\n\nRead [HTTP `guide`](https://developer.mozilla.org/en-US/docs/Web/API), [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110), [legacy spec](http://example.com/legacy) or [references](https://developer.mozilla.org/en-US/docs/Web/HTTP#references).',
    });
    expect(result.truncated).toBe(false);
    expect(calls).toEqual(['https://developer.mozilla.org/en-US/docs/Web/HTTP']);
  });

  test('危险协议、凭据和私网链接只保留标签文字，不产生额外请求', async () => {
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
      ['/reset-password/test', 'reset'],
      ['http://127.0.0.1:8080/internal', 'loopback'],
      ['http://10.0.0.1/admin', 'private'],
      ['http://169.254.169.254/latest/meta-data', 'metadata'],
      ['http://[::1]/internal', 'ipv6'],
    ];
    const links = labels.map(([href, label]) => `<a href="${href}">${label}</a>`).join(' or ');
    const { result, calls } = await fetchHtml(overlongHtml(`<main><article><p>${links}</p></article></main>`));

    expect(result.body).toEqual({ kind: 'text', content: labels.map(([, label]) => label).join(' or ') });
    expect(calls).toEqual(['https://developer.mozilla.org/en-US/docs/Web/HTTP']);
  });

  test('文档表格保留链接，按当前页面解析相对地址并转义 Markdown 标记', async () => {
    const { result } = await fetchHtml(
      overlongHtml(
        `<table><tr><th>Element</th><th>Summary</th></tr><tr><td><a title='sample href="/wrong"' href='../HTML/Reference/Elements/a?lang=en&amp;type=html'><code>&lt;a&gt;</code></a></td><td>Hyperlink</td></tr></table><p><a href=/docs/f(x)>API [v1]</a></p>`,
      ),
    );
    expect(result.body.content).toContain(
      '[&lt;a&gt;](https://developer.mozilla.org/en-US/docs/HTML/Reference/Elements/a?lang=en&type=html)',
    );
    expect(result.body.content).toContain('[API \\[v1\\]](https://developer.mozilla.org/docs/f%28x%29)');
  });

  test('链接目标跨过截断边界时保留可读文字，不输出残缺地址', async () => {
    const { result } = await fetchHtml(
      '<p>See <a href="/documentation/getting-started">the guide</a> for details.</p>',
      'https://github.com/org/repo',
      29,
    );
    expect(result.truncated).toBe(true);
    expect(result.body.content).toBe('See the guide');
  });

  test('长 GitHub 页面优先唯一 main，博客缺少 main 时优先唯一 article', async () => {
    const nav = '<nav>' + 'Navigation '.repeat(60) + '</nav>';
    const body = '<article class="markdown-body"><h1>Release notes</h1><p>Main decision.</p></article>';
    const github = await fetchHtml(nav + '<main><p>Repository</p>' + body + '</main>', 'https://github.com/example/project', 240);
    expect(github.result.body.content.startsWith('Repository\n\n# Release notes\n\nMain decision.')).toBe(true);
    const blog = await fetchHtml(nav + body + '<aside>Related</aside>', 'https://blog.example.com/post', 240);
    expect(blog.result.body.content.startsWith('# Release notes\n\nMain decision.')).toBe(true);
    for (const { result } of [github, blog]) {
      expect(result.truncated).toBe(true);
      expect(result.body.content).toHaveLength(240);
      expect(result.body.content).toContain('Navigation');
    }
  });

  test('多个正文区域、空或未闭合的区域均不调整原始顺序', async () => {
    const navigation = 'navigation '.repeat(80);
    for (const regions of [
      '<main>First</main><main>Second</main><article>Post</article>',
      '<article>First</article><article>Second</article>',
      '<main></main><article>Post</article>',
      '<article>Unclosed',
    ]) {
      const { result } = await fetchHtml(`<header>${navigation}</header>${regions}`, 'https://blog.example.com/post', 200);
      expect(result.body).toEqual({ kind: 'text', content: navigation.slice(0, 200) });
      expect(result.truncated).toBe(true);
    }
  });

  test('长页面转换 Markdown 后截断，短 HTML 保持原文', async () => {
    const longText = 'Long readable sentence. '.repeat(40);
    const longResult = await fetchHtml(`<main><h1>Long</h1><p>${longText}</p></main>`, undefined, 400);
    expect(longResult.result.body).toEqual({
      kind: 'text',
      content: `# Long\n\n${longText.trim()}`.slice(0, 400),
    });
    expect(longResult.result.truncated).toBe(true);

    const shortHtml =
      '<!doctype html><html><head><title>Short</title></head><body><main><p>Keep <em>this</em> markup.</p></main></body></html>';
    const shortResult = await fetchHtml(shortHtml, undefined, 400);
    expect(shortResult.result.body).toEqual({ kind: 'html', content: shortHtml });
    expect(shortResult.result.truncated).toBe(false);
  });

  test('含正文链接的登录页仍在 Markdown 转换前拦截', async () => {
    const calls: string[] = [];
    let caught: unknown;
    try {
      await fetchHtml(
        '<main><h1>Sign in to continue</h1><p><a href="/docs">Documentation</a></p></main>',
        'https://github.com/login',
        400,
        calls,
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: 'WebError', code: 'WEB_BLOCKED_URL' });
    expect(calls).toEqual(['https://github.com/login']);
  });
});
