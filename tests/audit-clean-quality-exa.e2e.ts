import { expect, test } from 'e2e';
import { alternativeNoticeText, cleanMarkdown, htmlToMarkdown, htmlToText } from '../src/clean.ts';
import { filterOfficialDocs } from '../src/officialDocs.ts';
import { QualityEngine } from '../src/quality.ts';
import type { QualitySettings } from '../src/quality.ts';
import { ExaProvider } from '../src/providers/exa.ts';
import type { ExaRouterSettings } from '../src/providers/exa.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

async function captureFailure(run: () => Promise<unknown>): Promise<{ code: string | undefined; message: string } | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    return {
      code: typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : undefined,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

test.describe('正文清洗缺陷回归', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('包含 sign in、sign up、reload、navigation menu 的正文句子完整保留', () => {
    const body = [
      'sign in with Google using your email',
      'sign up for our newsletter today',
      'reload the page to continue reading',
      'navigation menu on the left contains links',
    ];
    expect(cleanMarkdown(body.join('\n'))).toBe(body.join('\n'));
  });

  test('短导航标签与方括号导航按钮仍被清除', () => {
    const text = ['Sign in', 'Sign up', 'Navigation menu', 'Skip to content', '[Sign in]', '[Sign in with Google]', 'Reload'].join('\n');
    expect(cleanMarkdown(text)).toBe('');
  });

  test('属性值里的 script、style、template 起始文本不吞掉后续正文', () => {
    const cases = [
      '<div data-x="<script>">safe</div><p>important body</p>',
      '<div data-x="<style>">safe</style></div><p>important body</p>',
      '<div data-x="<template>">safe</template></div><p>important body</p>',
    ];
    for (const html of cases) {
      expect(htmlToText(html)).toContain('important body');
      expect(htmlToMarkdown(html)).toContain('important body');
      expect(alternativeNoticeText(html)).not.toContain('important body');
    }
    expect(htmlToText(cases[0]!)).toContain('safe');
  });

  test('真实 script、style、template 块仍被移除且正文保留', () => {
    const html = '<script>alert(1)</script><style>.hidden{color:red}</style><template><p>hidden template</p></template><p>visible body</p>';
    expect(htmlToText(html)).toBe('visible body');
    expect(htmlToMarkdown(html)).toBe('visible body');
    expect(alternativeNoticeText('<noscript><p>Enable JavaScript</p></noscript><p>visible body</p>')).toBe('Enable JavaScript');
  });
});

test.describe('官方文档补搜域名约束', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('官方补搜结果严格限制在目标官方域名集合内', async () => {
    let supplementCalls = 0;
    const settings: QualitySettings = {
      ...DEFAULT_SETTINGS,
      enrichEnabled: false,
      officialDocsEnabled: true,
      newsFreshnessEnabled: false,
      qualityMaxEngines: 1,
    };
    const engine = new QualityEngine({
      settings: () => settings,
      providers: {
        primary: {
          available: () => true,
          ready: async () => true,
          search: async () => ({
            sources: [{ url: 'https://example.com/react-guide', title: 'Community guide' }],
            truncated: false,
          }),
        },
        tavily: {
          available: () => true,
          ready: async () => true,
          searchWithDomains: async (_request, domains) => {
            supplementCalls += 1;
            expect(domains).toContain('react.dev');
            return {
              sources: [
                { url: 'https://react.dev/reference/react', title: 'React official' },
                { url: 'https://react.dev.evil.example/reference', title: 'Lookalike domain' },
                { url: 'https://nodejs.org/api/fs.html', title: 'Unrelated official domain' },
                { url: 'https://blog.example.com/react', title: 'Blog post' },
              ],
              truncated: false,
            };
          },
        },
      },
      runner: {
        candidates: () => ['primary'],
        attempt: async () => ({
          sources: [{ url: 'https://example.com/react-guide', title: 'Community guide' }],
          truncated: false,
        }),
        inspect: async () => ({ provider: {} }),
        recordTrail: () => {},
      },
      clock: () => Date.now(),
    });

    const result = await engine.search({ query: 'react official documentation' });
    expect(supplementCalls).toBe(1);
    const urls = result?.sources.map((source) => source.url) ?? [];
    expect(urls).toContain('https://react.dev/reference/react');
    expect(urls.some((url) => url.includes('react.dev.evil.example'))).toBe(false);
    expect(urls).not.toContain('https://nodejs.org/api/fs.html');
    expect(urls).not.toContain('https://blog.example.com/react');
  });

  test('filterOfficialDocs 保持仅过滤过时 Node.js 文档的契约', () => {
    const kept = filterOfficialDocs([{ url: 'https://blog.example.com/node' }, { url: 'https://nodejs.org/docs/v18/api/fs.html' }]);
    expect(kept).toEqual([{ url: 'https://blog.example.com/node' }]);
  });

  test('任意技术栈的初审都不会把非弃用 Node.js 页面当作目标官方来源', async () => {
    let supplementCalls = 0;
    const settings: QualitySettings = {
      ...DEFAULT_SETTINGS,
      enrichEnabled: false,
      officialDocsEnabled: true,
      newsFreshnessEnabled: false,
      qualityMaxEngines: 1,
    };
    const initial = { sources: [{ url: 'https://nodejs.org/api/fs.html', title: 'Node.js FS' }], truncated: false };
    const engine = new QualityEngine({
      settings: () => settings,
      providers: {
        primary: { available: () => true, ready: async () => true, search: async () => initial },
        tavily: {
          available: () => true,
          ready: async () => true,
          searchWithDomains: async (_request, domains) => {
            supplementCalls += 1;
            expect(domains).toEqual(['react.dev']);
            return { sources: [{ url: 'https://react.dev/reference/react', title: 'React official' }], truncated: false };
          },
        },
      },
      runner: {
        candidates: () => ['primary'],
        attempt: async () => initial,
        inspect: async () => ({ provider: {} }),
        recordTrail: () => {},
      },
      clock: () => Date.now(),
    });
    const result = await engine.search({ query: 'react official documentation' });
    expect(supplementCalls).toBe(1);
    expect(result?.sources.map((source) => source.url)).toContain('https://react.dev/reference/react');
  });
});

test.describe('Exa REST 抓取返回 URL 校验', { platforms: ['node'], tags: ['smoke'] }, () => {
  const fakeKey = 'exa-test-key-for-fetch-echo';
  const requestUrl = 'https://example.com/articles/deep-dive';

  function exaProvider() {
    const settings = () =>
      ({
        ...DEFAULT_SETTINGS,
        requestTimeoutMs: 5_000,
        exa: { ...DEFAULT_SETTINGS.exa, enabled: true, baseURL: 'https://api.exa.ai', networkMode: 'auto' },
      }) as ExaRouterSettings;
    return new ExaProvider({ settings, resolveKey: async () => fakeKey, apiKey: fakeKey });
  }

  async function withExaResponse(pageUrl: string, run: () => Promise<void>): Promise<void> {
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ results: [{ url: pageUrl, text: 'Body text from Exa content endpoint.' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch;
    try {
      await run();
    } finally {
      globalThis.fetch = original;
    }
  }

  test('返回相同 URL 或仅补尾斜杠的规范化 URL 时正常返回正文', async () => {
    for (const returnedUrl of [requestUrl, `${requestUrl}/`]) {
      await withExaResponse(returnedUrl, async () => {
        const page = await exaProvider().fetch({ url: requestUrl });
        expect(page.body.content).toContain('Body text from Exa');
      });
    }
  });

  test('返回不同域名 URL 时拒绝并抛出安全错误码，不采信上游正文', async () => {
    for (const returnedUrl of [
      'https://evil.example/phishing',
      'https://other.example/articles/deep-dive',
      'https://example.com/other-page',
    ]) {
      await withExaResponse(returnedUrl, async () => {
        const failure = await captureFailure(() => exaProvider().fetch({ url: requestUrl }));
        expect(failure).toBeDefined();
        expect(failure?.code).toBe('WEB_BLOCKED_URL');
        expect(failure?.message).not.toContain(returnedUrl);
      });
    }
  });
});
