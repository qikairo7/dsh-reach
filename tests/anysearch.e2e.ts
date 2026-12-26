import { expect, test } from 'e2e';
import { AnySearchProvider } from '../src/providers/anysearch.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
}

type AnySearchSettings = ReturnType<ConstructorParameters<typeof AnySearchProvider>[0]['settings']>;

function settings(): AnySearchSettings {
  return {
    ...DEFAULT_SETTINGS,
    requestTimeoutMs: 5_000,
    maxSnippetChars: 800,
    anysearch: { enabled: true, baseURL: 'https://api.anysearch.com', networkMode: 'host' },
  };
}

async function withResponse(body: unknown, run: (calls: CapturedRequest[]) => Promise<void>): Promise<void> {
  const calls: CapturedRequest[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: input instanceof Request ? input.url : String(input),
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : '',
    });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  try {
    await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

test.describe('AnySearch 公开搜索结果', { platforms: ['node'], tags: ['providers', 'anysearch'] }, () => {
  test('无 URL 和非法 URL 结果不消耗正文预算，搜索请求保留数量与操作符限制', { tags: ['smoke'] }, async () => {
    const marker = '有效结果摘要';
    await withResponse(
      {
        code: 0,
        data: {
          results: [
            { title: '非法链接', url: 'javascript:alert(1)', content: marker },
            { title: '无链接', snippet: '不应公开', content: '无链接正文'.repeat(35_000) },
            { title: '空链接', url: '', content: '无'.repeat(200_000) },
            {
              title: '有效结果',
              url: 'https://example.com/valid',
              snippet: '公开摘要',
              content: `${marker}\n${'正文'.repeat(55_000)}`,
              published_at: '2026-12-26',
            },
          ],
        },
      },
      async (calls) => {
        const provider = new AnySearchProvider({ settings: () => settings() });
        const result = await provider.search({ query: `${marker} site:example.com lang:zh after:2026-01-01`, maxResults: 50 });
        expect(calls).toHaveLength(1);
        const [call] = calls;
        if (!call) throw new Error('未收到搜索请求');
        expect(JSON.parse(call.body)).toEqual({ query: marker, max_results: 10, language: 'zh' });
        expect(call.headers.get('authorization')).toBeNull();
        expect(result.sources).toHaveLength(1);
        expect(result.sources[0]).toMatchObject({
          url: 'https://example.com/valid',
          title: '有效结果',
          snippet: '公开摘要',
          publishedAt: '2026-12-26',
        });
        expect(result.sources[0]?.summary).toContain(marker);
        expect(result.content).toContain('site:');
        expect(result.content).toContain('after:');
      },
    );
  });

  test('有效结果共享 200000 字符预算，后续结果按剩余预算截断', async () => {
    const marker = '超出预算';
    await withResponse(
      {
        code: 0,
        data: {
          results: [
            { title: '第一项', url: 'https://example.com/one', content: '甲'.repeat(199_997) },
            { title: '第二项', url: 'https://example.com/two', content: `乙乙乙${marker}` },
          ],
        },
      },
      async () => {
        const provider = new AnySearchProvider({ settings: () => settings() });
        const result = await provider.search({ query: marker });
        expect(result.sources).toHaveLength(2);
        expect(result.sources[0]?.summary).toHaveLength(800);
        expect(result.sources[1]?.summary).toBe('乙乙乙');
      },
    );
  });
});
