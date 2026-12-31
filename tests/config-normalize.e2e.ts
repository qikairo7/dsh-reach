import { ValidationError } from '@deepseek-ai/cordis';
import { expect, test } from 'e2e';
import { Config } from '../src/index.ts';
import { createConfigHost, plugin } from './support/safety-e2e.ts';

function fieldValue(value: unknown): unknown {
  return typeof value === 'object' && value !== null && 'get' in value && typeof value.get === 'function'
    ? (value as { get: () => unknown }).get()
    : value;
}

test.describe('配置入口归一化', { platforms: ['node'], tags: ['logic', 'smoke'] }, () => {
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
    let accepted = false;
    try {
      Config({ tavilyApiKeyEnv: ' TAVILY_API_KEY ', defaultSearchOrder: ' Tavily; ANYSEARCH ' });
      accepted = true;
    } catch {
      accepted = false;
    }
    expect(accepted).toBe(true);

    for (const bad of [
      { tavilyEnabled: 'true' },
      { searchMode: 'invalid' },
      { qualityMaxEngines: 9 },
      { semanticDedupThreshold: 1.1 },
      { fastMaxFallbacks: '0' },
      { defaultSearchOrder: 'tavily,unknown' },
      { defaultSearchOrder: 'Keenable' },
      { defaultSearchOrder: 'tavily,anyſearch' },
      { defaultSearchOrder: ',,' },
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
        defaultSearchOrder: 'Tavily,\u00a0ANYSEARCH,',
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
