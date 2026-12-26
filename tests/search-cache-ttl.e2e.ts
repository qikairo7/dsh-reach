import type { WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { expect, test } from 'e2e';
import { ResultCache } from '../src/cache.ts';
import { AutoSearchProvider } from '../src/providers/router.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

function webResult(urls: readonly string[]): WebSearchResult {
  return {
    sources: urls.map((url) => ({
      url,
      title: url,
      snippet: 'TypeScript compiler option reference details with examples and explanations.',
    })),
    truncated: false,
  };
}

test.describe('搜索路由与缓存 TTL', { platforms: ['node'], tags: ['cache'] }, () => {
  test('普通搜索在配置的 5 分钟内命中缓存且过期后重新请求上游', async () => {
    const originalNow = Date.now;
    let now = 1_700_000_000_000;
    Date.now = () => now;
    let calls = 0;
    try {
      const settings = {
        ...DEFAULT_SETTINGS,
        fetchOrder: [...DEFAULT_SETTINGS.fetchOrder],
        cleanFetchOrder: [...DEFAULT_SETTINGS.cleanFetchOrder],
        searchCacheTtlMs: 300_000,
      };
      const provider = new AutoSearchProvider({
        settings: () => settings,
        providers: {
          tavily: {
            id: 'tavily',
            available: () => true,
            ready: async () => true,
            search: async () => {
              calls += 1;
              return webResult([
                'https://example.com/typescript-config-1',
                'https://example.com/typescript-config-2',
                'https://example.com/typescript-config-3',
              ]);
            },
          },
        },
      });

      const first = await provider.search({ query: 'typescript 5.8 compiler options guide', maxResults: 10 });
      now += 31_000;
      const second = await provider.search({ query: 'typescript 5.8 compiler options guide', maxResults: 10 });
      now += 31_000;
      const third = await provider.search({ query: 'typescript 5.8 compiler options guide', maxResults: 10 });
      expect(calls).toBe(1);
      expect(second).toEqual(first);
      expect(third).toEqual(first);

      now += 240_000;
      await provider.search({ query: 'typescript 5.8 compiler options guide', maxResults: 10 });
      expect(calls).toBe(2);
    } finally {
      Date.now = originalNow;
    }
  });

  test('天气与汇率按普通搜索路由处理，原样传递查询且不向专用接口发请求', { tags: ['smoke'] }, async () => {
    const queries: string[] = [];
    const destinations: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      destinations.push(input instanceof Request ? input.url : String(input));
      throw new Error('unexpected request');
    };
    try {
      const provider = new AutoSearchProvider({
        settings: () => ({
          ...DEFAULT_SETTINGS,
          fetchOrder: [...DEFAULT_SETTINGS.fetchOrder],
          cleanFetchOrder: [...DEFAULT_SETTINGS.cleanFetchOrder],
        }),
        providers: {
          keenable: {
            id: 'keenable',
            available: () => true,
            ready: async () => true,
            search: async (request) => {
              queries.push(request.query);
              return webResult(['https://example.org/reference']);
            },
          },
        },
      });
      const inputs = ['济南明天天气', '济南周末天气', '美元兑人民币汇率', '2024年1月美元兑人民币历史汇率'];
      for (const query of inputs) {
        const result = await provider.search({ query });
        expect(result.sources[0]?.url).toBe('https://example.org/reference');
      }
      expect(queries).toEqual(inputs);
      expect(destinations).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('搜索来源域名不改变缓存有效期', () => {
    let now = 0;
    const cache = new ResultCache<WebSearchResult>('search', () => now);
    const settings = { ...DEFAULT_SETTINGS, searchCacheTtlMs: 300_000 };
    const sources = [
      'https://open-meteo.com/',
      'https://www.exchangerate-api.com/',
      'https://www.frankfurter.app/',
      'https://api.open-meteo.com/v1/forecast',
    ];
    for (const url of sources) cache.write(url, webResult([url]), settings);
    now = 31_000;
    for (const url of sources) expect(cache.read(url, settings)?.sources[0]?.url).toBe(url);
    now = 300_001;
    for (const url of sources) expect(cache.read(url, settings)).toBeUndefined();
  });

  test('非标准缓存值遵守缓存开关与过期设置', () => {
    let now = 0;
    const cache = new ResultCache<unknown>('search', () => now);
    const settings = { ...DEFAULT_SETTINGS, searchCacheTtlMs: 300_000 };

    cache.write('primitive', 'plain value', settings);
    cache.write('no-sources', { title: 'plain' }, settings);
    cache.write('empty-sources', webResult([]), settings);
    cache.write('bad-source-url', { sources: [{ url: 123 }] }, settings);

    now = 31_000;
    expect(cache.read('primitive', settings)).toBe('plain value');
    expect(cache.read('no-sources', settings)).toEqual({ title: 'plain' });
    expect(cache.read('empty-sources', settings)).toBeDefined();
    expect(cache.read('bad-source-url', settings)).toBeDefined();
    expect(cache.read('primitive', { ...settings, cacheEligibility: false })).toBeUndefined();
    expect(cache.read('primitive', { ...settings, searchCacheTtlMs: 0 })).toBeUndefined();

    const fetchCache = new ResultCache<WebSearchResult>('fetch', () => now);
    fetchCache.write('fetch', webResult(['https://open-meteo.com/']), settings);
    expect(fetchCache.read('fetch', settings)).toBeDefined();
  });
});
