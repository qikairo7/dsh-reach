import { expect, test } from 'e2e';
import { apply, Config } from '../src/index.ts';
import { startNetworkFixtureServer } from './agent-eval/network.ts';
import { cloudConfig, KEY_ENVS, providerFixture, PUBLIC_TARGET } from './support/network-security-fixtures.ts';

interface RegisteredSearchProvider {
  readonly id: string;
  available(): boolean;
  ready(): Promise<boolean>;
  search(request: { query: string }): Promise<{ sources: unknown[]; untrusted: boolean }>;
}

interface RegisteredFetchProvider {
  readonly id: string;
  available(): boolean;
  ready(): Promise<boolean>;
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

function createHostHarness(
  options: {
    searchProvider?: string;
    fetchProvider?: string;
    bundles?: readonly string[];
    profile?: () => unknown;
    session?: boolean;
    fxOnly?: boolean;
    providerConfig?: ReturnType<typeof cloudConfig>;
    minimal?: 'no-services' | 'no-debug' | 'logger-error';
  } = {},
): HostHarness {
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
      if (name === 'profileContext' && options.profile) return options.profile();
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
  const services =
    options.minimal === 'no-services'
      ? { ...ctx, get: undefined, logger: undefined }
      : options.minimal === 'no-debug'
        ? { ...ctx, logger: () => ({}) }
        : options.minimal === 'logger-error'
          ? {
              ...ctx,
              logger: () => {
                throw new Error('Logger unavailable');
              },
            }
          : ctx;
  const config = options.fxOnly
    ? { xSessionEnabled: false, fxEmbedEnabled: true, httpEnabled: false }
    : options.session
      ? { xSessionEnabled: true, httpEnabled: false }
      : (options.providerConfig ?? {});
  apply(services as never, Config(config));
  return host;
}

test.describe('宿主路由自检', { platforms: ['node'], tags: ['logic', 'smoke'] }, () => {
  test('精简宿主的配置服务异常或缺少组件清单时，仍能注册并识别已启用的会话来源', async () => {
    for (const profile of [
      () => {
        throw new Error('Profile service offline');
      },
      () => null,
      () => ({}),
      () => ({ startedBundles: null }),
      () => ({ startedBundles: ['@deepseek-ai/dsh-web-app'] }),
    ]) {
      const host = createHostHarness({ profile, session: true });
      for (const providers of [host.search, host.fetch]) {
        const auto = providers.find((p) => p.id === 'auto');
        expect(auto?.available()).toBe(true);
        expect(await auto?.ready()).toBe(true);
      }
      expect(host.writes).toBe(0);
    }
  });

  test('缺少日志或配置服务仍可注册，单独启用公开嵌入来源时无需凭据即可抓取', async () => {
    for (const minimal of ['no-services', 'no-debug', 'logger-error'] as const) {
      const host = createHostHarness({ minimal, fxOnly: true, bundles: ['@deepseek-ai/dsh-tool-web'] });
      const provider = host.fetch.find((p) => p.id === 'auto');
      expect(provider?.available()).toBe(true);
      expect(await provider?.ready()).toBe(true);
      expect(host.warnings).toEqual([]);
      expect(host.writes).toBe(0);
    }
  });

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
    const origin = 'https://api.anysearch.com';
    const providerConfig = cloudConfig('anysearch', origin, KEY_ENVS.anysearch);
    const search = origin + '/v1/search';
    const extract = origin + '/v1/extract';
    const network = await startNetworkFixtureServer(
      [search, extract].map((url) => ({ url, method: 'POST', body: providerFixture('anysearch') })),
    );
    try {
      for (const selection of [
        { searchProvider: undefined, fetchProvider: undefined },
        { searchProvider: 'auto', fetchProvider: 'auto' },
        { searchProvider: 'keenable', fetchProvider: 'tavily' },
      ]) {
        const host = createHostHarness({ ...selection, providerConfig });
        expect(host.warnings).toEqual([]);
        const autoSearch = host.search.find((provider) => provider.id === 'auto');
        const autoFetch = host.fetch.find((provider) => provider.id === 'auto');
        expect((await autoSearch?.search({ query: 'host selection' }))?.untrusted).toBe(true);
        expect((await autoFetch?.fetch({ url: PUBLIC_TARGET }))?.untrusted).toBe(true);
        expect(host.warnings).toEqual([]);
        host.selection.searchProvider = 'deepseek-official';
        host.selection.fetchProvider = 'http';
        await autoSearch?.search({ query: 'host selection changed' });
        await autoFetch?.fetch({ url: PUBLIC_TARGET });
        expect(host.warnings).toHaveLength(2);
        await autoSearch?.search({ query: 'host selection repeated' });
        expect(host.warnings).toHaveLength(2);
        expect(host.writes).toBe(0);
      }
      const targets = network.records.map((record) => record.target);
      expect(targets).toContain(search);
      expect(targets).toContain(extract);
      expect(network.records.filter((record) => !record.matched)).toEqual([]);
    } finally {
      await network.close();
    }
  });
});
