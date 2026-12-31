import { ValidationError } from '@deepseek-ai/cordis';
import { expect, test } from 'e2e';
import { createDraft } from '../src/client/draft.ts';
import { Config } from '../src/index.ts';
import { DEFAULT_SETTINGS, resolveSettings } from '../src/settings.ts';
import { createConfigHost, plugin } from './support/safety-e2e.ts';

function fieldValue(value: unknown): unknown {
  return typeof value === 'object' && value !== null && 'get' in value && typeof value.get === 'function'
    ? (value as { get: () => unknown }).get()
    : value;
}

test.describe('配置入口归一化', { platforms: ['node'], tags: ['logic', 'smoke'] }, () => {
  test('客户端顺序校验拒绝 Unicode 折叠别名', () => {
    const draft = createDraft({
      getSnapshot: () => ({ status: 'ready', value: {}, base: {}, user: {}, revision: 1, writable: true }),
      subscribe: () => () => {},
      mutate: async () => true,
    });
    draft.edit('defaultSearchOrder', 'Keenable');
    expect(draft.field('defaultSearchOrder').invalid).toBe(true);
  });

  test('公开配置入口给出统一默认值并拒绝非法值且不注册来源', async () => {
    const defaults = Config({});
    expect(fieldValue(defaults.searchMode)).toBe('auto');
    expect(fieldValue(defaults.fetchMode)).toBe('fast');
    expect(fieldValue(defaults.qualityMaxEngines)).toBe(4);
    expect(fieldValue(defaults.fastMaxFallbacks)).toBe(5);
    expect(fieldValue(defaults.anysearchApiKeyEnv)).toBe('ANYSEARCH_API_KEY');
    expect(fieldValue(defaults.crawl4aiApiKeyEnv)).toBe('CRAWL4AI_API_KEY');
    expect(fieldValue(defaults.anysearchZone)).toBe('auto');
    expect(fieldValue(defaults.anysearchNetworkMode)).toBe('auto');
    expect(fieldValue(defaults.zhihuSearchMode)).toBe('global');
    expect(fieldValue(defaults.fallbackFailureClasses)).toEqual(['quota', 'auth', 'bot-wall', 'transient', 'invalid-response', 'unknown']);
    expect(fieldValue(defaults.defaultSearchOrder)).toBe('anysearch,keenable,exa,tavily,firecrawl,crawl4ai,tinyfish');
    expect(fieldValue(Config({ tavilyApiKeyEnv: '' }).tavilyApiKeyEnv)).toBe('');
    const normalized = resolveSettings(
      Config({ tavilyApiKeyEnv: ' TAVILY_API_KEY ', defaultSearchOrder: ' Tavily; ANYSEARCH ' }) as Readonly<Record<string, unknown>>,
    );
    expect(normalized.defaultSearchOrder).toEqual(['tavily', 'anysearch']);
    expect((normalized.tavily as Record<string, unknown>).apiKeyEnv).toBe('TAVILY_API_KEY');
    expect(DEFAULT_SETTINGS.anysearch.zone).toBe('auto');
    expect(DEFAULT_SETTINGS.tinyfish.fetchBaseURL).toBe('https://api.fetch.tinyfish.ai');
    expect(DEFAULT_SETTINGS.tavily.includeAnswer).toBe(true);
    expect(DEFAULT_SETTINGS.zhihu.searchMode).toBe('global');

    for (const bad of [
      { tavilyEnabled: 'true' },
      { searchMode: 'invalid' },
      { qualityMaxEngines: 9 },
      { semanticDedupThreshold: 1.1 },
      { fastMaxFallbacks: '0' },
      { defaultSearchOrder: 'tavily,unknown' },
      { defaultSearchOrder: 'Keenable' },
      { defaultSearchOrder: 'tavily,anyſearch' },
      { tavilyApiKeyEnv: 'bad reference' },
      { fallbackFailureClasses: ['quota', 'unknown-class'] },
    ]) {
      const host = await createConfigHost();
      let failure: unknown;
      try {
        await host.root.plugin(plugin as never, bad as never);
      } catch (error) {
        failure = error;
      }
      expect(failure instanceof ValidationError).toBe(true);
      expect(host.search).toEqual([]);
      expect(host.fetch).toEqual([]);
    }

    const host = await createConfigHost();
    const fiber = host.root.plugin(
      plugin as never,
      {
        fastMaxFallbacks: 0,
        searchMode: 'fast',
        defaultSearchOrder: 'Tavily; ANYSEARCH',
        fallbackFailureClasses: [],
      } as never,
    );
    try {
      await fiber;
      expect(host.search.map((provider) => provider.id)).toContain('auto');
      expect(host.fetch.map((provider) => provider.id)).toContain('auto');
      expect(host.search.find((provider) => provider.id === 'tavily')?.available?.()).toBe(true);
    } finally {
      await fiber.dispose();
    }
  });
});
