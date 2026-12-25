import { expect, test } from 'e2e';
import type { WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { FAILURE_CLASSES } from '../src/errors.ts';
import { ProviderRequestError } from '../src/http.ts';
import { ProviderRunner } from '../src/providerRunner.ts';
import { QualityEngine } from '../src/quality.ts';
import type { QualitySettings } from '../src/quality.ts';
import type { RunnerSettings } from '../src/providerRunner.ts';

function blogResult(url: string, title: string): WebSearchResult {
  return {
    sources: [{ url, title, snippet: 'community blog summary' }],
    truncated: false,
  };
}

function createFixture(overrides: Partial<QualitySettings> = {}) {
  const settings: QualitySettings = {
    languageRouting: true,
    enrichEnabled: false,
    enrichTopN: 0,
    qualityMaxEngines: 4,
    qualityExcludedProviders: [],
    officialDocsEnabled: true,
    newsFreshnessEnabled: true,
    ...overrides,
  };
  const runnerSettings: RunnerSettings = {
    fallbackFailureClasses: [...FAILURE_CLASSES],
    breakerCooldownMs: 300_000,
    breakerFailureThreshold: 3,
  };
  let tavilyHealthy = false;
  const counts = { search: 0, searchWithDomains: 0 };
  const otherEngine = (name: string) => ({
    available: () => true,
    ready: async () => true,
    search: async () => blogResult(`https://blog.example.com/${name}`, `${name} article`),
  });
  const tavily = {
    available: () => true,
    ready: async () => true,
    search: async () => {
      counts.search += 1;
      if (!tavilyHealthy) {
        throw new ProviderRequestError('Tavily upstream 503', { status: 503 });
      }
      return blogResult('https://news.example.com/latest', 'Latest news');
    },
    searchWithDomains: async () => {
      counts.searchWithDomains += 1;
      return blogResult('https://www.typescriptlang.org/docs/handbook/intro.html', 'TypeScript Handbook');
    },
  };
  const providers = {
    anysearch: otherEngine('anysearch'),
    keenable: otherEngine('keenable'),
    exa: otherEngine('exa'),
    firecrawl: otherEngine('firecrawl'),
    tavily,
  };
  const runner = new ProviderRunner({
    settings: () => runnerSettings,
    providers,
    clock: Date.now,
  });
  const engine = new QualityEngine({
    settings: () => settings,
    providers,
    runner,
    clock: Date.now,
  });
  const coolDownTavily = async (): Promise<void> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await runner.attempt('tavily', 'search', { query: 'breaker warmup' }).catch(() => undefined);
    }
  };
  return {
    runner,
    engine,
    counts,
    coolDownTavily,
    setTavilyHealthy: (healthy: boolean) => {
      tavilyHealthy = healthy;
    },
  };
}

test.describe('quality 补充搜索尊重来源熔断状态', { platforms: ['node'] }, () => {
  test('tavily 处于熔断冷却时跳过官方文档补充且不发起 searchWithDomains', async () => {
    const { runner, engine, counts, coolDownTavily } = createFixture();
    await coolDownTavily();
    expect(runner.health.blocked('tavily', undefined)).toBe(true);
    counts.searchWithDomains = 0;

    const result = await engine.search({ query: 'TypeScript official documentation' });

    expect(result).toBeDefined();
    expect(counts.searchWithDomains).toBe(0);
    expect(result?.sources.some((source) => source.url === 'https://blog.example.com/anysearch')).toBe(true);
  });

  test('tavily 未冷却时正常执行官方文档补充并合并官方来源', async () => {
    const { runner, engine, counts } = createFixture();

    const result = await engine.search({ query: 'TypeScript official documentation' });

    expect(counts.searchWithDomains).toBe(1);
    expect(runner.health.blocked('tavily', undefined)).toBe(false);
    expect(result?.sources.some((source) => source.url === 'https://www.typescriptlang.org/docs/handbook/intro.html')).toBe(true);
  });

  test('tavily 处于熔断冷却时跳过新闻新鲜度补充且不发起额外 search', async () => {
    const { runner, engine, counts, coolDownTavily, setTavilyHealthy } = createFixture({ qualityMaxEngines: 1 });
    await coolDownTavily();
    setTavilyHealthy(true);
    expect(runner.health.blocked('tavily', undefined)).toBe(true);
    counts.search = 0;

    const result = await engine.search({ query: 'global market news update' });

    expect(result).toBeDefined();
    expect(counts.search).toBe(0);
  });
});
