import assert from 'node:assert/strict';
import { test } from 'e2e';
import { defaultSnippet, route, withRoutingHost } from './support/host-search-routing.ts';

test.describe('安装预设的搜索意图路由', { platforms: ['node'], tags: ['routing', 'search'] }, () => {
  test('X 和 GitHub 站点约束对每种网页来源生效，知乎站内搜索保持独立', { tags: ['smoke'] }, async () => {
    const engines = ['anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'tinyfish', 'crawl4ai'];
    for (const site of ['x.com', 'github.com']) {
      for (const provider of engines) {
        const { calls, result } = await route('site:' + site + ' archive', {
          settings: { searchMode: 'fast', fastPrimaryProvider: provider, fastMaxFallbacks: 0 },
          sources: () => [
            { url: 'https://' + site + '.example.org/spoof', title: 'offsite', snippet: defaultSnippet },
            { url: 'https://' + site + '/example/archive', title: 'onsite', snippet: defaultSnippet },
          ],
        });
        assert.deepEqual(calls, [provider]);
        assert.deepEqual(
          result.sources.map((source) => source.url),
          ['https://' + site + '/example/archive'],
          provider,
        );
      }
      const empty = await route('site:' + site + ' 中文讨论', {
        empty: engines,
        settings: { searchMode: 'quality', qualityMaxEngines: 8 },
      });
      assert.ok(!empty.calls.some((name) => name.startsWith('zhihu')));
    }
    const zhihu = await route('site:zhihu.com 中文讨论', {
      sources: () => [{ url: 'https://www.zhihu.com/question/123', title: '回答', snippet: defaultSnippet }],
    });
    assert.equal(zhihu.calls[0], 'zhihu-site');
  });
  test('自动搜索各来源正常返回空列表时保留无结果状态，不误报未配置来源', async () => {
    const { calls, result } = await route('unmatched-public-query', {
      settings: { searchMode: 'auto', defaultSearchOrder: 'exa,tavily,keenable' },
      sources: () => [],
    });
    assert.deepEqual(calls, ['exa', 'tavily', 'keenable']);
    assert.deepEqual(result.sources, []);
  });

  test('安装配置的显式日期范围优先 TinyFish，并保留站点与日期后置过滤', { tags: ['smoke'] }, async () => {
    const datedSources = (name: string) => [
      {
        url: 'https://' + (name === 'tinyfish' ? 'example.com' : 'outside.example') + '/in-range',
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
    assert.deepEqual(calls, ['tinyfish']);
    assert.deepEqual(
      result.sources.map((source) => source.url),
      ['https://example.com/in-range'],
    );
    assert.ok(result.content?.includes('超出日期范围 1 条'));
  });

  test('before 日期范围优先 TinyFish，禁用 TinyFish 后继续使用原预设顺序', async () => {
    const query = '项目历史 before:2026-01-01';
    const { calls } = await route(query);
    assert.equal(calls[0], 'tinyfish');
    const disabled = await route(query, {
      settings: { qualityExcludedProviders: ['tinyfish'] },
    });
    assert.equal(disabled.calls.includes('tinyfish'), false);
    assert.equal(disabled.calls[0], 'keenable');
  });

  test('TinyFish 上游超时后按来源 breaker 回退，并在冷却边界恢复', async () => {
    const originalNow = Date.now;
    let now = Date.parse('2026-12-28T00:00:00Z');
    Date.now = () => now;
    try {
      await withRoutingHost(
        {
          settings: {
            requestTimeoutMs: 1_000,
            breakerFailureThreshold: 1,
            breakerCooldownMs: 600_000,
          },
          tinyfishTimeouts: 1,
          sources: (provider) => [
            {
              url: 'https://' + provider + '.example.com/cooldown',
              title: provider + ' cooldown result',
              snippet: defaultSnippet,
              publishedAt: '2025-06-01',
            },
          ],
        },
        async (host) => {
          const failed = await host.search('项目历史 before:2026-01-01 cooldown-probe-first');
          assert.deepEqual(host.calls, ['tinyfish', 'keenable']);
          assert.deepEqual(
            failed.sources.map((source) => source.url),
            ['https://keenable.example.com/cooldown'],
          );

          host.calls.length = 0;
          now += 599_999;
          const cooling = await host.search('项目历史 before:2026-01-01 cooldown-probe-cooling');
          assert.deepEqual(host.calls, ['keenable']);
          assert.deepEqual(
            cooling.sources.map((source) => source.url),
            ['https://keenable.example.com/cooldown'],
          );

          host.calls.length = 0;
          now += 1;
          const recovered = await host.search('项目历史 before:2026-01-01 cooldown-probe-recovered');
          assert.deepEqual(host.calls, ['tinyfish']);
          assert.deepEqual(
            recovered.sources.map((source) => source.url),
            ['https://tinyfish.example.com/cooldown'],
          );
        },
      );
    } finally {
      Date.now = originalNow;
    }
  });

  test('显式日期范围优先于新闻意图，Tavily 禁用后仍保持日期路由', async () => {
    const query = '今天 Typescript 最新新闻 site:example.com before:2026-12-31';
    const { calls, result } = await route(query, {
      sources: () => [{ url: 'https://example.com/news', title: 'news', snippet: 'news', publishedAt: '2026-06-10' }],
    });
    assert.deepEqual(calls, ['tinyfish']);
    assert.deepEqual(
      result.sources.map((source) => source.url),
      ['https://example.com/news'],
    );
    const disabled = await route(query, {
      settings: { qualityExcludedProviders: ['tavily'] },
      sources: () => [{ url: 'https://example.com/news', title: 'news', snippet: 'news', publishedAt: '2026-06-10' }],
    });
    assert.deepEqual(disabled.calls, ['tinyfish']);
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
    assert.deepEqual(calls, ['tavily']);
    const disabled = await route('今天 Typescript 最新新闻 site:example.com', {
      settings: { qualityExcludedProviders: ['tavily'] },
      sources: () => [{ url: 'https://example.com/news', title: 'news', snippet: 'news', publishedAt: '2026-06-10' }],
    });
    assert.deepEqual(disabled.calls, ['keenable']);
    assert.deepEqual(
      disabled.result.sources.map((source) => source.url),
      ['https://example.com/news'],
    );
    assert.deepEqual(
      result.sources.map((source) => source.url),
      ['https://example.com/news'],
    );
    assert.ok(result.content?.includes('站外 1 条'));
  });

  test('技术操作中的 update 与 update-ref 不判为近期新闻，Tavily 不抢先', async () => {
    const queries = [
      'React useEffect cleanup updates',
      'SQL UPDATE statement examples',
      'Git update-ref syntax',
      '数据库 configuration update 报错',
    ];
    for (const query of queries) {
      const { calls, result } = await route(query, { settings: { qualityExcludedProviders: ['anysearch', 'keenable'] } });
      const expected = query.includes('报错') ? 'zhihu' : 'exa';
      assert.deepEqual(calls, [expected]);
      assert.equal(result.sources[0]?.url, 'https://' + expected + '.example.com/result');
    }
  });

  test('安装预设根据真实查询选择技术和新闻来源', async () => {
    const news = await route('今天的人工智能新闻');
    assert.equal(news.calls[0], 'tavily');
    assert.equal(news.result.sources[0]?.url, 'https://tavily.example.com/result');
    for (const query of ['TypeScript generic constraints', 'TypeScript 泛型约束']) {
      const { calls, result } = await route(query, { settings: { qualityExcludedProviders: ['anysearch', 'keenable'] } });
      const expected = query.includes('泛型') ? 'zhihu' : 'exa';
      assert.deepEqual(calls, [expected]);
      assert.equal(result.sources[0]?.url, 'https://' + expected + '.example.com/result');
    }
  });

  test('关闭意图路由后，日期和新闻均遵循安装顺序', async () => {
    for (const query of ['Today OpenAI news', 'TypeScript before:2026-01-01']) {
      const { calls } = await route(query, {
        settings: { intentRouting: false },
        sources: () => [
          { url: 'https://example.org/result', title: 'A dated result', snippet: 'A published article', publishedAt: '2025-05-06' },
        ],
      });
      assert.deepEqual(calls, ['keenable']);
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
        withoutExaCredential: true,
        settings: {
          chineseSearchOrder: undefined,
          defaultSearchOrder: undefined,
        },
        sources: (provider) => [
          {
            url: 'https://' + provider + '.example.com/result',
            title: provider + ' detailed independent result',
            snippet: defaultSnippet,
            publishedAt: query.includes('before:') ? '2025-06-01' : '2026-12-20',
          },
        ],
      });
      assert.deepEqual(calls, order, query);
      assert.ok(result.sources.some((source) => source.url === 'https://' + first + '.example.com/result'));
    }
  });

  test('明确自定义顺序不被安装预设覆盖，质量模式和次数上限保持原行为', async () => {
    const custom = { defaultSearchOrder: 'exa,firecrawl,tinyfish,tavily,keenable,anysearch' };
    const news = await route('Today OpenAI news', { settings: custom });
    assert.equal(news.calls[0], 'exa');
    const bounded = await route('TypeScript after:2026-01-01', {
      settings: custom,
      empty: ['exa', 'firecrawl', 'tavily', 'keenable'],
    });
    assert.deepEqual(bounded.calls, ['exa', 'firecrawl', 'tinyfish']);
    const primary = await route('今天的人工智能新闻', {
      settings: { chineseSearchOrder: custom.defaultSearchOrder, searchMode: 'fast', fastPrimaryProvider: 'tavily' },
    });
    assert.equal(primary.calls[0], 'tavily');
    const chinese = await route('今天的人工智能新闻', {
      settings: { chineseSearchOrder: 'exa,firecrawl,tinyfish,tavily,keenable,anysearch' },
    });
    assert.equal(chinese.calls[0], 'exa');
    const isolatedQuality = await route('Today AI news', {
      settings: { ...custom, searchMode: 'quality', qualityMaxEngines: 1 },
    });
    assert.deepEqual(isolatedQuality.calls, ['anysearch']);
    const boundedQuality = await route('Today AI news', {
      settings: { ...custom, searchMode: 'quality', qualityMaxEngines: 1, qualityExcludedProviders: ['anysearch'] },
    });
    assert.deepEqual(boundedQuality.calls, ['keenable']);
    const quality = await route('Today AI news', {
      settings: { ...custom, searchMode: 'quality', qualityMaxEngines: 2, qualityExcludedProviders: ['anysearch', 'keenable'] },
    });
    assert.deepEqual(quality.calls, ['tavily', 'firecrawl']);
  });
});
