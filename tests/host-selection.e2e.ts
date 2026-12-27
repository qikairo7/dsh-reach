import { expect, test } from 'e2e';
import { apply, Config } from '../src/index.ts';

interface RegisteredSearchProvider {
  readonly id: string;
  search(request: { query: string }): Promise<{ sources: unknown[]; untrusted: boolean }>;
}

interface RegisteredFetchProvider {
  readonly id: string;
  fetch(request: { url: string }): Promise<{ statusCode: number; body: { content: string }; untrusted: boolean }>;
}

interface HostHarness {
  readonly search: RegisteredSearchProvider[];
  readonly fetch: RegisteredFetchProvider[];
  readonly warnings: string[];
  readonly credentials: { resolve(): Promise<string | undefined> };
  readonly selection: { searchProvider: string | undefined; fetchProvider: string | undefined };
  readonly writes: number;
}

function createHostHarness(options: { searchProvider?: string; fetchProvider?: string; bundles?: readonly string[] } = {}): HostHarness {
  const search: RegisteredSearchProvider[] = [];
  const fetch: RegisteredFetchProvider[] = [];
  const warnings: string[] = [];
  const writes: string[] = [];
  const host = {
    search,
    fetch,
    warnings,
    credentials: {
      async resolve() {
        throw new Error('host selection diagnostics must not resolve credentials');
      },
    },
    selection: { searchProvider: options.searchProvider, fetchProvider: options.fetchProvider },
    get writes() {
      return writes.length;
    },
  };
  const volatile = (key: 'searchProvider' | 'fetchProvider') => ({
    get: () => host.selection[key],
    set: (value: string | undefined) => {
      host.selection[key] = value;
      writes.push(key);
    },
  });
  const ctx = {
    credentials: host.credentials,
    get(name: string) {
      if (name === 'profileContext') return { startedBundles: options.bundles ?? ['@deepseek-ai/dsh-base'] };
      return undefined;
    },
    logger() {
      return { warn: (message: string) => warnings.push(message), debug: () => undefined };
    },
    web: {
      config: { searchProvider: volatile('searchProvider'), fetchProvider: volatile('fetchProvider') },
      registerSearchProvider(provider: RegisteredSearchProvider) {
        search.push(provider);
      },
      registerFetchProvider(provider: RegisteredFetchProvider) {
        fetch.push(provider);
      },
    },
    inject() {},
  };
  apply(ctx as never, Config({}) as never);
  return host;
}

test.describe('宿主路由自检', { platforms: ['node'], tags: ['logic', 'smoke'] }, () => {
  test('标准与 chat 预设直接路由时提示恢复自动路由且不写配置', () => {
    for (const bundles of [
      ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
      ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-chat'],
    ]) {
      const host = createHostHarness({ searchProvider: 'deepseek-official', fetchProvider: 'http', bundles });
      expect(host.warnings).toHaveLength(2);
      expect(host.warnings[0]).toContain('web.searchProvider is set to "deepseek-official"');
      expect(host.warnings[0]).toContain('web.searchProvider to "auto"');
      expect(host.warnings[1]).toContain('web.fetchProvider is set to "http"');
      expect(host.warnings[1]).toContain('web.fetchProvider to "auto"');
      for (const warning of host.warnings) expect(warning).toContain('DSH-Reach has not changed this selection.');
      expect(host.writes).toBe(0);
      expect(host.selection).toEqual({ searchProvider: 'deepseek-official', fetchProvider: 'http' });
      expect(host.search.map((provider) => provider.id)).toContain('auto');
      expect(host.fetch.map((provider) => provider.id)).toContain('auto');
    }
  });

  test('全局 tool-web 禁用时不误报，直接路由在插件注册前已可诊断', () => {
    const host = createHostHarness({ searchProvider: 'deepseek-official', fetchProvider: 'http', bundles: [] });
    expect(host.warnings).toHaveLength(1);
    expect(host.warnings[0]).toContain('does not declare @deepseek-ai/dsh-tool-web');
    expect(host.warnings.join('\n')).not.toContain('auto routing is bypassed');
    expect(host.writes).toBe(0);
  });

  test('自动路由、未选择与显式插件 provider 不告警，配置变化后再次自检', async () => {
    for (const selection of [
      { searchProvider: undefined, fetchProvider: undefined },
      { searchProvider: 'auto', fetchProvider: 'auto' },
      { searchProvider: 'keenable', fetchProvider: 'tavily' },
    ]) {
      const host = createHostHarness(selection);
      expect(host.warnings).toEqual([]);
      const autoSearch = host.search.find((provider) => provider.id === 'auto');
      const autoFetch = host.fetch.find((provider) => provider.id === 'auto');
      expect(autoSearch).toBeDefined();
      expect(autoFetch).toBeDefined();
      expect((await autoSearch?.search({ query: 'host selection' }))?.untrusted).toBe(true);
      expect((await autoFetch?.fetch({ url: 'https://example.com/' }))?.untrusted).toBe(true);
      expect(host.warnings).toEqual([]);
      host.selection.searchProvider = 'deepseek-official';
      host.selection.fetchProvider = 'http';
      await autoSearch?.search({ query: 'host selection changed' });
      await autoFetch?.fetch({ url: 'https://example.com/' });
      expect(host.warnings).toHaveLength(2);
      await autoSearch?.search({ query: 'host selection repeated' });
      expect(host.warnings).toHaveLength(2);
      expect(host.writes).toBe(0);
    }
  });
});
