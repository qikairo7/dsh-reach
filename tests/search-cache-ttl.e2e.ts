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

test.describe('搜索缓存 TTL 与实时数据新鲜度', { platforms: ['node'], tags: ['cache'] }, () => {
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

  test('实时天气与汇率结果保持 30 秒上限且其他结果按配置过期', () => {
    let now = 10_000;
    const cache = new ResultCache<WebSearchResult>('search', () => now);
    const settings = { ...DEFAULT_SETTINGS, searchCacheTtlMs: 300_000 };

    cache.write('weather', webResult(['https://open-meteo.com/']), settings);
    cache.write('fx-api', webResult(['https://www.exchangerate-api.com/']), settings);
    cache.write('fx-fallback', webResult(['https://www.frankfurter.app/']), settings);
    cache.write('subdomain', webResult(['https://api.open-meteo.com/v1/forecast']), settings);
    cache.write('normal-single', webResult(['https://blog.example.com/open-meteo-guide']), settings);
    cache.write('normal-multi', webResult(['https://open-meteo.com/', 'https://example.com/other']), settings);
    cache.write('lookalike', webResult(['https://open-meteo.com.evil.example/']), settings);
    cache.write('invalid-url', webResult(['not a valid url']), settings);

    now += 31_000;
    expect(cache.read('weather', settings)).toBeUndefined();
    expect(cache.read('fx-api', settings)).toBeUndefined();
    expect(cache.read('fx-fallback', settings)).toBeUndefined();
    expect(cache.read('subdomain', settings)).toBeUndefined();
    expect(cache.read('normal-single', settings)?.sources[0]?.url).toBe('https://blog.example.com/open-meteo-guide');
    expect(cache.read('normal-multi', settings)).toBeDefined();
    expect(cache.read('lookalike', settings)).toBeDefined();
    expect(cache.read('invalid-url', settings)).toBeDefined();

    now += 270_000;
    expect(cache.read('normal-single', settings)).toBeUndefined();
  });

  test('非标准缓存值与关闭缓存设置不会触发实时分支误判', () => {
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
