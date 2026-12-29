import { expect, test } from 'e2e';
import { withPublicToolRuntime } from './support/plugin-tool-runtime.ts';

const PAGE = 'https://github.com/example/project/blob/main/src/index.ts';
const FRAGMENT = '#L20-L40';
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

const SOURCE_LINES = Array.from({ length: 60 }, (_, index) => `const line${index + 1} = "value ${index + 1}";`);

function scriptPage(lines: string[]): string {
  return (
    '<html><head><title>File</title></head><body><main><div id="read-only-cursor-text-area">Repository navigation</div></main>' +
    '<script type="application/json" data-target="react-app.embeddedData">' +
    JSON.stringify({ payload: { blob: { rawLines: lines } } }) +
    '</script></body></html>'
  );
}

function payloadPage(payload: unknown): string {
  return (
    '<html><body><main><p>Repository navigation</p></main>' +
    '<script type="application/json" data-target="react-app.embeddedData">' +
    JSON.stringify(payload) +
    '</script></body></html>'
  );
}

function tablePage(lines: string[]): string {
  const rows = lines
    .map(
      (line, index) =>
        `<tr><td id="L${index + 1}" data-line-number="${index + 1}" class="blob-num js-line-number"></td><td id="LC${index + 1}" class="blob-code blob-code-inner js-file-line"><span class="pl-k">const</span>${line.slice(5).replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</td></tr>`,
    )
    .join('');
  return '<html><body><main><table><tbody>' + rows + '</tbody></table></main></body></html>';
}

async function withPage(
  html: string,
  run: (page: { read: (url?: string) => Promise<string>; requests: readonly { target: string; matched: boolean }[] }) => Promise<void>,
  options: { readonly maxFetchChars?: number } = {},
) {
  await withPublicToolRuntime(
    {
      pluginConfig: { ...HTTP_CONFIG, ...(options.maxFetchChars === undefined ? {} : { maxFetchChars: options.maxFetchChars }) },
      fixtures: [{ url: PAGE, method: 'GET', headers: { 'content-type': 'text/html; charset=utf-8' }, body: html }],
    },
    async ({ execute, runtime }) =>
      run({
        read: (url = PAGE + FRAGMENT) => execute('web_fetch', { url }),
        requests: runtime.outbound,
      }),
  );
}

test.describe('GitHub 文件行号片段', { platforms: ['node'], tags: ['logic', 'github-lines', 'smoke'] }, () => {
  test('导航等字符串数组排在 rawLines 前时仍只读取显式 rawLines', async () => {
    const payload = { navigation: ['Repository', 'Issues', 'Pull requests'], empty: [], payload: { rawLines: SOURCE_LINES } };
    await withPage(payloadPage(payload), async ({ read, requests }) => {
      const result = await read();
      expect(result).toContain('```\n' + SOURCE_LINES.slice(19, 40).join('\n') + '\n```');
      expect(result.includes('Repository')).toBe(false);
      expect(result.includes('Pull requests')).toBe(false);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });

  test('缺少显式 rawLines 时空数组和其他字符串数组不构成源码', async () => {
    for (const payload of [{ navigation: SOURCE_LINES }, { rawLines: [] }, { rawLines: ['first', 2] }, [SOURCE_LINES]]) {
      await withPage(payloadPage(payload), async ({ read, requests }) => {
        const result = await read();
        expect(result.includes('```\n' + SOURCE_LINES[19])).toBe(false);
        expect(result.includes(SOURCE_LINES[19])).toBe(false);
        expect(requests.map((request) => request.target)).toEqual([PAGE]);
      });
    }
  });

  test('rawLines 按原始 URL 的闭区间交付，保留行序与引用', async () => {
    await withPage(scriptPage(SOURCE_LINES), async ({ read, requests }) => {
      const result = await read();
      expect(result.startsWith(`Fetched ${PAGE}${FRAGMENT} (HTTP 200)`)).toBe(true);
      expect(result).toContain('```\n' + SOURCE_LINES.slice(19, 40).join('\n') + '\n```');
      expect(result.includes(SOURCE_LINES[18])).toBe(false);
      expect(result.includes(SOURCE_LINES[40])).toBe(false);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });

  test('单行、倒序和越界片段不伪造或错误扩大正文', async () => {
    await withPage(scriptPage(SOURCE_LINES), async ({ read, requests }) => {
      const single = await read(PAGE + '#L20');
      expect(single.startsWith(`Fetched ${PAGE}#L20 (HTTP 200)`)).toBe(true);
      expect(single).toContain('```\n' + SOURCE_LINES[19] + '\n```');
      for (const fragment of ['#L40-L20', '#L61-L62', '#L0', '#L20-L']) {
        const result = await read(PAGE + fragment);
        expect(result.includes('```\n' + SOURCE_LINES[19])).toBe(false);
      }
      expect(requests.map((request) => request.target)).toEqual([PAGE, PAGE, PAGE, PAGE, PAGE]);
    });
  });

  test('常见代码表行解析 HTML 实体与语言标记，不执行脚本', async () => {
    const lines = [...SOURCE_LINES];
    lines[19] = 'const markup = "<tag> & text";';
    lines[20] = 'const ticks = "```";';
    await withPage(tablePage(lines), async ({ read, requests }) => {
      const result = await read();
      expect(result).toContain('````\n' + lines.slice(19, 40).join('\n') + '\n````');
      expect(result.includes('Repository navigation')).toBe(false);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });

  test('代码表缺少中间行时不补空行，也不扩展行号范围', async () => {
    const rows = SOURCE_LINES.slice(19, 40)
      .filter((_, index) => index !== 10)
      .map((line, index) => {
        const number = index < 10 ? index + 20 : index + 21;
        return `<tr><td id="L${number}" data-line-number="${number}"></td><td id="LC${number}">${line}</td></tr>`;
      })
      .join('');
    await withPage('<main><table>' + rows + '</table></main>', async ({ read }) => {
      const result = await read();
      expect(result.includes('```\n' + SOURCE_LINES[19])).toBe(false);
    });
  });

  test('代码围栏长度取所有反引号匹配的最大值', async () => {
    const lines = [...SOURCE_LINES];
    lines[19] = 'const first = "`````";';
    lines[20] = 'const second = "``";';
    await withPage(scriptPage(lines), async ({ read }) => {
      const result = await read();
      expect(result).toContain('``````\n' + lines.slice(19, 40).join('\n') + '\n``````');
    });
  });

  test('缺少文件行数据时保留通用 GitHub 页面转换', async () => {
    await withPage('<main><article><h1>Repository</h1><p>Project documentation.</p></article></main>', async ({ read, requests }) => {
      const result = await read();
      expect(result).toContain('Project documentation.');
      expect(result.startsWith(`Fetched ${PAGE} (HTTP 200)`)).toBe(true);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });

  test('登录页仍在行解析前失败，不交付文件内容', async () => {
    await withPage('<main><h1>Sign in to continue</h1></main>' + scriptPage(SOURCE_LINES), async ({ read, requests }) => {
      const result = await read();
      expect(result.startsWith('Error:')).toBe(true);
      expect(result).toContain('challenge or login page');
      expect(result.includes(SOURCE_LINES[19])).toBe(false);
      expect(requests.map((request) => request.target)).toEqual([PAGE]);
    });
  });
});
