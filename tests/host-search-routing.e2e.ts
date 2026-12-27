import { expect, test } from 'e2e';
import { classifyIntent } from '../src/intent.ts';
import { AutoSearchProvider } from '../src/providers/router.ts';
import { DEFAULT_SETTINGS, resolveSettings } from '../src/settings.ts';
import { readInstalledConfig } from './support/installed-config.ts';

type SearchProvider = ConstructorParameters<typeof AutoSearchProvider>[0]['providers'][string];
type RouterSettings = ConstructorParameters<typeof AutoSearchProvider>[0]['settings'] extends () => infer Value ? Value : never;
type SettingsInput = Partial<Record<keyof RouterSettings, unknown>>;

const installedConfig = readInstalledConfig();

interface FixtureOptions {
  readonly settings?: SettingsInput;
  readonly empty?: readonly string[];
  readonly sources?: (name: string) => readonly { url: string; title: string; snippet: string; publishedAt?: string }[];
}

async function route(query: string, options: FixtureOptions = {}) {
  const calls: string[] = [];
  const providers = Object.fromEntries(
    ['anysearch', 'keenable', 'zhihu', 'zhihu-site', 'tavily', 'exa', 'firecrawl', 'tinyfish', 'crawl4ai'].map((name) => [
      name,
      {
        id: name,
        available: () => true,
        ready: async () => true,
        search: async () => {
          calls.push(name);
          if (options.empty?.includes(name) === true) return { sources: [], truncated: false };
          const sources = options.sources?.(name) ?? [
            {
              url: `https://${name}.example.com/result`,
              title: `${name} result`,
              snippet: 'Public search result with enough detail for routing verification.',
            },
          ];
          return { sources: [...sources], truncated: false };
        },
      } satisfies SearchProvider,
    ]),
  );
  const settings = {
    ...DEFAULT_SETTINGS,
    fetchOrder: [...DEFAULT_SETTINGS.fetchOrder],
    cleanFetchOrder: [...DEFAULT_SETTINGS.cleanFetchOrder],
    ...resolveSettings({
      ...installedConfig,
      enrichEnabled: false,
      httpEnabled: false,
      anysearchEnabled: true,
      keenableEnabled: true,
      zhihuEnabled: true,
      exaEnabled: true,
      tavilyEnabled: true,
      firecrawlEnabled: true,
      tinyfishEnabled: true,
      crawl4aiEnabled: true,
      ...options.settings,
    }),
  };
  const provider = new AutoSearchProvider({ settings: () => settings, providers });
  const result = await provider.search({ query, maxResults: 1 });
  return { calls, result };
}

test.describe('安装预设的搜索意图路由', { platforms: ['node'], tags: ['routing', 'search'] }, () => {
  test('自动搜索各来源正常返回空列表时保留无结果状态，不误报未配置来源', async () => {
    const { calls, result } = await route('unmatched-public-query', {
      settings: { searchMode: 'auto', defaultSearchOrder: 'exa,tavily,keenable' },
      sources: () => [],
    });
    expect(calls).toEqual(['exa', 'tavily', 'keenable']);
    expect(result.sources).toEqual([]);
  });

  test('安装配置的显式日期范围优先 TinyFish，并保留站点与日期后置过滤', { tags: ['smoke'] }, async () => {
    const datedSources = (name: string) => [
      {
        url: `https://${name === 'tinyfish' ? 'example.com' : 'outside.example'}/in-range`,
        title: 'in range',
        snippet: 'Range evidence',
        publishedAt: name === 'tinyfish' ? '2026-06-15' : undefined,
      },
      {
        url: 'https://example.com/out-of-range',
        title: 'out of range',
        snippet: 'Range rejection',
        publishedAt: '2025-01-01',
      },
    ];
    const { calls, result } = await route('Typescript 发布公告 site:example.com after:2026-01-01 before:2026-12-31', {
      sources: datedSources,
    });
    expect(calls).toEqual(['tinyfish']);
    expect(result.sources.map((source) => source.url)).toEqual(['https://example.com/in-range']);
    expect(result.content).toContain('超出日期范围 1 条');
  });

  test('before 日期范围优先 TinyFish，禁用 TinyFish 后继续使用原预设顺序', async () => {
    const query = '项目历史 before:2026-01-01';
    const { calls } = await route(query);
    expect(calls[0]).toBe('tinyfish');
    const disabled = await route(query, {
      settings: { qualityExcludedProviders: ['tinyfish'] },
    });
    expect(disabled.calls).not.toContain('tinyfish');
    expect(disabled.calls[0]).toBe('keenable');
  });

  test('显式日期范围优先于新闻意图，Tavily 禁用后仍保持日期路由', async () => {
    const query = '今天 Typescript 最新新闻 site:example.com before:2026-12-31';
    const { calls, result } = await route(query, {
      sources: () => [{ url: 'https://example.com/news', title: 'news', snippet: 'news', publishedAt: '2026-06-10' }],
    });
    expect(calls).toEqual(['tinyfish']);
    expect(result.sources.map((source) => source.url)).toEqual(['https://example.com/news']);
    const disabled = await route(query, {
      settings: { qualityExcludedProviders: ['tavily'] },
      sources: () => [{ url: 'https://example.com/news', title: 'news', snippet: 'news', publishedAt: '2026-06-10' }],
    });
    expect(disabled.calls).toEqual(['tinyfish']);
  });

  test('明确近期新闻优先 Tavily，站点过滤仍然生效', async () => {
    const { calls, result } = await route('今天 Typescript 最新新闻 site:example.com', {
      sources: () => [
        {
          url: 'https://outside.example/news',
          title: 'offsite news',
          snippet: 'offsite',
          publishedAt: '2026-06-10',
        },
        {
          url: 'https://example.com/news',
          title: 'dated news',
          snippet: 'dated',
          publishedAt: '2026-06-10',
        },
      ],
    });
    expect(calls).toEqual(['tavily']);
    const disabled = await route('今天 Typescript 最新新闻 site:example.com', {
      settings: { qualityExcludedProviders: ['tavily'] },
      sources: () => [{ url: 'https://example.com/news', title: 'news', snippet: 'news', publishedAt: '2026-06-10' }],
    });
    expect(disabled.calls).toEqual(['keenable']);
    expect(disabled.result.sources.map((source) => source.url)).toEqual(['https://example.com/news']);
    expect(result.sources.map((source) => source.url)).toEqual(['https://example.com/news']);
    expect(result.content).toContain('站外 1 条');
  });

  test('技术操作中的 update 与 update-ref 不判为近期新闻，Tavily 不抢先', async () => {
    const queries = [
      'React useEffect cleanup updates',
      'SQL UPDATE statement examples',
      'Git update-ref syntax',
      '数据库 configuration update 报错',
    ];
    for (const query of queries) {
      expect(classifyIntent(query, Date.parse('2026-12-26T00:00:00Z'))).not.toBe('news');
      const { calls, result } = await route(query, { settings: { qualityExcludedProviders: ['anysearch', 'keenable'] } });
      const expected = query.includes('报错') ? 'zhihu' : 'exa';
      expect(calls).toEqual([expected]);
      expect(result.sources[0]?.url).toBe(`https://${expected}.example.com/result`);
    }
    expect(classifyIntent('TypeScript generic constraints', Date.parse('2026-12-26T00:00:00Z'))).toBe('technical');
    expect(classifyIntent('TypeScript 泛型约束', Date.parse('2026-12-26T00:00:00Z'))).toBe('technical');
  });

  test('关闭意图路由后，日期和新闻均遵循安装顺序', async () => {
    for (const query of ['Today OpenAI news', 'TypeScript before:2026-01-01']) {
      const { calls } = await route(query, {
        settings: { intentRouting: false },
        sources: () => [
          { url: 'https://example.org/result', title: 'A dated result', snippet: 'A published article', publishedAt: '2025-05-06' },
        ],
      });
      expect(calls).toEqual(['keenable']);
    }
  });

  test('未指定安装预设时，中英文日期、新闻与技术查询保留历史默认路由', async () => {
    const queries = [
      { query: 'TypeScript before:2026-01-01', first: 'tinyfish', order: ['tinyfish'] },
      { query: '项目历史 before:2026-01-01', first: 'tinyfish', order: ['tinyfish'] },
      { query: 'Today OpenAI news', first: 'tavily', order: ['tavily'] },
      { query: '今天 OpenAI 最新新闻', first: 'tavily', order: ['tavily'] },
      { query: 'TypeScript generic constraints', first: 'anysearch', order: ['anysearch'] },
      { query: 'TypeScript 泛型约束', first: 'anysearch', order: ['anysearch'] },
    ];
    for (const { query, first, order } of queries) {
      const { calls, result } = await route(query, {
        settings: {
          chineseSearchOrder: undefined,
          defaultSearchOrder: undefined,
        },
        sources: (provider) => [
          {
            url: `https://${provider}.example.com/result`,
            title: `${provider} detailed independent result`,
            snippet: 'Public search result with enough detail for routing verification.',
            publishedAt: query.includes('before:') ? '2025-06-01' : '2026-12-20',
          },
        ],
      });
      expect(calls, query).toEqual(order);
      expect(result.sources.map((source) => source.url)).toContain(`https://${first}.example.com/result`);
    }
  });

  test('明确自定义顺序不被安装预设覆盖，质量模式和次数上限保持原行为', async () => {
    const custom = { defaultSearchOrder: 'exa,firecrawl,tinyfish,tavily,keenable,anysearch' };
    const news = await route('Today OpenAI news', { settings: custom });
    expect(news.calls[0]).toBe('exa');
    const bounded = await route('TypeScript after:2026-01-01', {
      settings: custom,
      empty: ['exa', 'firecrawl', 'tavily', 'keenable'],
    });
    expect(bounded.calls).toEqual(['exa', 'firecrawl', 'tinyfish']);
    const primary = await route('今天的人工智能新闻', {
      settings: { chineseSearchOrder: custom.defaultSearchOrder, searchMode: 'fast', fastPrimaryProvider: 'tavily' },
    });
    expect(primary.calls[0]).toBe('tavily');
    expect(classifyIntent('今天的人工智能新闻', Date.parse('2026-12-26T00:00:00Z'))).toBe('news');
    const chinese = await route('今天的人工智能新闻', {
      settings: { chineseSearchOrder: 'exa,firecrawl,tinyfish,tavily,keenable,anysearch' },
    });
    expect(chinese.calls[0]).toBe('exa');
    expect(classifyIntent('今天的人工智能新闻', Date.parse('2026-12-26T00:00:00Z'))).toBe('news');
    const isolatedQuality = await route('Today AI news', {
      settings: { ...custom, searchMode: 'quality', qualityMaxEngines: 1 },
    });
    expect(isolatedQuality.calls).toEqual(['anysearch']);
    const boundedQuality = await route('Today AI news', {
      settings: { ...custom, searchMode: 'quality', qualityMaxEngines: 1, qualityExcludedProviders: ['anysearch'] },
    });
    expect(boundedQuality.calls).toEqual(['keenable']);
    const quality = await route('Today AI news', {
      settings: { ...custom, searchMode: 'quality', qualityMaxEngines: 2, qualityExcludedProviders: ['anysearch', 'keenable'] },
    });
    expect(quality.calls).toEqual(['tavily', 'firecrawl']);
  });
});
