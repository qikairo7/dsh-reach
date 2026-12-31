import { AsyncLocalStorage } from 'node:async_hooks';
import { PROVIDER_IDS } from '../catalog.ts';
import { resolveCredentialSlots } from '../credentials.ts';
import type { KeyResolver } from '../credentials.ts';
import { createAccountGuard } from '../freeBudget.ts';
import { createMultiKeyProvider } from '../keyring.ts';
import { quotaIdentityFor } from '../quotaIdentity.ts';
import { recordProviderUsage } from '../quotaStore.ts';
import { ProviderSkipError } from '../providerRunner.ts';
import { isOfficialEndpoint, providerSettings } from '../settings.ts';
import { isProviderEntry, keyedSkip, safeKeyedFailure } from './guards.ts';
import type { ProviderEntry } from './guards.ts';

import { createXProvider, xSpecialistEnabled } from './x.ts';
import type { XProviderSettings } from './x.ts';
import type { AnySearchProvider } from './anysearch.ts';
import type { KeenableProvider } from './keenable.ts';
import type { ExaProvider } from './exa.ts';
import type { TavilyProvider } from './tavily.ts';
import type { FirecrawlProvider } from './firecrawl.ts';
import type { TinyFishProvider } from './tinyfish.ts';
import type { crawl4aiProvider } from './crawl4ai.ts';
import type { ZhihuProvider, ZhihuSiteProvider } from './zhihu.ts';
import type { HttpFetchProvider } from './http.ts';
import type { AutoFetchProvider, AutoSearchProvider } from './router.ts';

type ReaderSettings<O> = O extends { settings: () => infer Settings } ? Settings : never;

type ClassSettings<C> = ReaderSettings<C extends abstract new (...args: never[]) => unknown ? ConstructorParameters<C>[0] : never>;

type DeclaredSettings = XProviderSettings &
  ClassSettings<typeof AnySearchProvider> &
  ClassSettings<typeof KeenableProvider> &
  ClassSettings<typeof ExaProvider> &
  ClassSettings<typeof TavilyProvider> &
  ClassSettings<typeof FirecrawlProvider> &
  ClassSettings<typeof TinyFishProvider> &
  ClassSettings<typeof crawl4aiProvider> &
  ClassSettings<typeof ZhihuProvider> &
  ClassSettings<typeof ZhihuSiteProvider> &
  ClassSettings<typeof HttpFetchProvider> &
  ClassSettings<typeof AutoFetchProvider> &
  ClassSettings<typeof AutoSearchProvider>;

export type ProviderSettings = { [Key in keyof DeclaredSettings]: DeclaredSettings[Key] };

type ProviderId = (typeof PROVIDER_IDS)[number];
type ResolveKey = (reference: string | undefined) => Promise<string | undefined>;
type OptionsOf<T extends abstract new (...args: never[]) => unknown> = ConstructorParameters<T>[0];

interface ProviderSection {
  readonly enabled?: boolean;
  readonly baseURL?: unknown;
  readonly fetchBaseURL?: unknown;
  readonly searchMode?: string;
}

interface ProviderFactory<Options extends { settings: () => object }> {
  readonly id: ProviderId;
  readonly title: string;
  readonly description: { readonly en: string; readonly zh: string };
  readonly probeUrl?: string;
  readonly search: boolean;
  readonly fetch: boolean;
  readonly immediateReady?: boolean;
  readonly make?: (options: Options) => ProviderEntry;
  load(options: Options): Promise<ProviderEntry>;
  available(settings: object, id: string): boolean;
}

interface ProviderHandle<Options extends { settings: () => object }> extends ProviderFactory<Options> {
  create(options: Options): ProviderEntry;
}

function defineProvider<Options extends { settings: () => object }>(
  id: ProviderId,
  factory: Omit<ProviderFactory<Options>, 'id'>,
): ProviderHandle<Options> {
  const full = { ...factory, id };
  return {
    ...full,
    create: (options) => (factory.make ? factory.make(options) : createFacade(full, options)),
  };
}

function section(settings: object, id: string): ProviderSection | undefined {
  const value = providerSettings(settings, id);
  return value as ProviderSection | undefined;
}

function isHTTPURL(value: unknown): boolean {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function availableByURL(settings: object, id: string): boolean {
  const config = section(settings, id);
  return config?.enabled === true && isHTTPURL(config.baseURL);
}

function availableZhihu(blockedMode: 'site' | 'global') {
  return (settings: object): boolean => {
    const config = section(settings, 'zhihu');
    return (
      config?.enabled === true && config.searchMode !== blockedMode && isHTTPURL(config.baseURL) && isOfficialEndpoint('zhihu', config)
    );
  };
}

const factories = {
  anysearch: defineProvider<OptionsOf<typeof import('./anysearch.ts').AnySearchProvider>>('anysearch', {
    title: 'AnySearch',
    description: {
      en: 'AnySearch search and extraction use your account when configured, or public access without a key.',
      zh: '使用 AnySearch 搜索和提取正文。配置 Key 后使用对应账户，未配置时使用公开通道。',
    },
    search: true,
    fetch: true,
    available: availableByURL,
    immediateReady: true,
    load: async (options: ConstructorParameters<typeof import('./anysearch.ts').AnySearchProvider>[0]) =>
      new (await import('./anysearch.ts')).AnySearchProvider(options),
  }),
  keenable: defineProvider<OptionsOf<typeof import('./keenable.ts').KeenableProvider>>('keenable', {
    title: 'Keenable',
    description: {
      en: 'Keenable search and Markdown extraction use your account when configured, or public access without a key.',
      zh: '使用 Keenable 搜索和提取 Markdown 正文。配置 Key 后使用对应账户，未配置时使用公开通道。',
    },
    search: true,
    fetch: true,
    available: availableByURL,
    immediateReady: true,
    load: async (options: ConstructorParameters<typeof import('./keenable.ts').KeenableProvider>[0]) =>
      new (await import('./keenable.ts')).KeenableProvider(options),
  }),
  exa: defineProvider<OptionsOf<typeof import('./exa.ts').ExaProvider>>('exa', {
    title: 'Exa',
    description: {
      en: 'Exa semantic web search and page fetch through the official API with a configured key.',
      zh: '配置 Key 时通过 Exa 官方接口进行语义网页搜索与网页抓取。',
    },
    search: true,
    fetch: true,
    available: availableByURL,
    load: async (options: ConstructorParameters<typeof import('./exa.ts').ExaProvider>[0]) =>
      new (await import('./exa.ts')).ExaProvider(options),
  }),
  tavily: defineProvider<OptionsOf<typeof import('./tavily.ts').TavilyProvider>>('tavily', {
    title: 'Tavily',
    description: {
      en: 'Tavily Search and Extract use your account when configured, or public access without a key.',
      zh: '使用 Tavily 搜索和提取正文。配置 Key 后使用对应账户，未配置时使用公开通道。',
    },
    search: true,
    fetch: true,
    available: availableByURL,
    immediateReady: true,
    load: async (options: ConstructorParameters<typeof import('./tavily.ts').TavilyProvider>[0]) =>
      new (await import('./tavily.ts')).TavilyProvider(options),
  }),
  firecrawl: defineProvider<OptionsOf<typeof import('./firecrawl.ts').FirecrawlProvider>>('firecrawl', {
    title: 'Firecrawl',
    description: {
      en: 'Firecrawl Search and Scrape use your account when configured, or anonymous access without a key.',
      zh: '使用 Firecrawl 搜索和抓取。配置 Key 后使用对应账户，未配置时匿名访问。',
    },
    search: true,
    fetch: true,
    available: availableByURL,
    immediateReady: true,
    load: async (options: ConstructorParameters<typeof import('./firecrawl.ts').FirecrawlProvider>[0]) =>
      new (await import('./firecrawl.ts')).FirecrawlProvider(options),
  }),
  tinyfish: defineProvider<OptionsOf<typeof import('./tinyfish.ts').TinyFishProvider>>('tinyfish', {
    title: 'TinyFish',
    description: {
      en: 'TinyFish search and cloud fetch use the configured account. You can check your wallet separately.',
      zh: '使用已配置的 TinyFish 账户搜索和抓取。钱包余额可单独查询。',
    },
    search: true,
    fetch: true,
    available: (settings, id) => {
      const config = section(settings, id);
      return config?.enabled === true && isHTTPURL(config.baseURL) && isHTTPURL(config.fetchBaseURL);
    },
    load: async (options: ConstructorParameters<typeof import('./tinyfish.ts').TinyFishProvider>[0]) =>
      new (await import('./tinyfish.ts')).TinyFishProvider(options),
  }),
  crawl4ai: defineProvider<OptionsOf<typeof import('./crawl4ai.ts').crawl4aiProvider>>('crawl4ai', {
    title: 'Crawl4AI',
    description: {
      en: 'Crawl4AI Cloud search and scrape for complex public pages, subject to provider access controls.',
      zh: 'Crawl4AI Cloud 搜索与抓取，面向复杂公开页面并遵守服务商访问控制。',
    },
    search: true,
    fetch: true,
    available: availableByURL,
    load: async (options: ConstructorParameters<typeof import('./crawl4ai.ts').crawl4aiProvider>[0]) =>
      new (await import('./crawl4ai.ts')).crawl4aiProvider(options),
  }),
  zhihu: defineProvider<OptionsOf<typeof import('./zhihu.ts').ZhihuProvider>>('zhihu', {
    title: '知乎全网搜索',
    description: {
      en: 'Zhihu global web search; Chinese queries are supplemented with Zhihu site search.',
      zh: '知乎全网搜索；中文查询会用知乎站内搜索补足结果。',
    },
    search: true,
    fetch: false,
    available: availableZhihu('site'),
    load: async (options: ConstructorParameters<typeof import('./zhihu.ts').ZhihuProvider>[0]) =>
      new (await import('./zhihu.ts')).ZhihuProvider(options),
  }),
  'zhihu-site': defineProvider<OptionsOf<typeof import('./zhihu.ts').ZhihuSiteProvider>>('zhihu-site', {
    title: '知乎站内搜索',
    description: {
      en: 'Zhihu site search only; returns Zhihu answers and articles.',
      zh: '仅搜索知乎站内内容，返回知乎问答与文章。',
    },
    search: true,
    fetch: false,
    available: availableZhihu('global'),
    load: async (options: ConstructorParameters<typeof import('./zhihu.ts').ZhihuSiteProvider>[0]) =>
      new (await import('./zhihu.ts')).ZhihuSiteProvider(options),
  }),
  http: defineProvider<OptionsOf<typeof import('./http.ts').HttpFetchProvider>>('http', {
    title: 'HTTP',
    description: {
      en: 'Fetches pages anonymously over HTTP(S). Converts GitHub HTML to Markdown and tries Markdown before truncating other long HTML pages.',
      zh: '通过 HTTP(S) 匿名直连。GitHub 的 HTML 页面转为 Markdown。其他 HTML 页面超长时，先尝试转为 Markdown 以保留完整正文。',
    },
    search: false,
    fetch: true,
    available: (settings) => section(settings, 'http')?.enabled === true,
    immediateReady: true,
    load: async (options: ConstructorParameters<typeof import('./http.ts').HttpFetchProvider>[0]) =>
      new (await import('./http.ts')).HttpFetchProvider(options),
  }),
  x: defineProvider<{ settings: () => ProviderSettings; resolveKey: ResolveKey }>('x', {
    title: 'X (Twitter)',
    description: {
      en: 'Reads X posts and Articles via X session or public FxEmbed, and searches site:x.com with X session.',
      zh: '使用 X 登录态或 FxEmbed 读取 X 帖子和长文，使用 X 登录态搜索 site:x.com。',
    },
    search: true,
    fetch: true,
    available: (settings) => xSpecialistEnabled(settings),
    make: (options) => createXProvider({ settings: options.settings, resolveKey: options.resolveKey }),
    load: async (options) => createXProvider({ settings: options.settings, resolveKey: options.resolveKey }),
  }),
};

type ProviderBuilder = (settings: () => ProviderSettings, resolveKey: ResolveKey, apiKey?: string) => ProviderEntry;

const builders: Record<ProviderId, ProviderBuilder> = {
  anysearch: (settings, _resolver, apiKey) => factories.anysearch.create({ settings, apiKey }),
  keenable: (settings, _resolver, apiKey) =>
    factories.keenable.create({
      settings,
      apiKey,
      onUsage: (usage, observed) =>
        recordProviderUsage('keenable', usage, observed, Date.now(), quotaIdentityFor('keenable', settings().keenable.baseURL, apiKey)),
    }),
  exa: (settings, _resolver, apiKey) => factories.exa.create({ settings, apiKey }),
  tavily: (settings, resolveKey, apiKey) => factories.tavily.create({ settings, resolveKey, apiKey }),
  firecrawl: (settings, resolveKey, apiKey) => factories.firecrawl.create({ settings, resolveKey, apiKey }),
  tinyfish: (settings, resolveKey) => factories.tinyfish.create({ settings, resolveKey }),
  crawl4ai: (settings, resolveKey) => factories.crawl4ai.create({ settings, resolveKey }),
  zhihu: (settings, resolveKey) => factories.zhihu.create({ settings, resolveKey }),
  'zhihu-site': (settings, resolveKey) => factories['zhihu-site'].create({ settings, resolveKey }),
  http: (settings) => factories.http.create({ settings }),
  x: (settings, resolveKey) => factories.x.create({ settings, resolveKey }),
};

function createFacade<Options extends { settings: () => object }>(factory: ProviderFactory<Options>, options: Options): ProviderEntry {
  let pending: Promise<ProviderEntry> | undefined;
  const instance = () => {
    pending ??= factory.load(options).catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
  const facade: ProviderEntry = {
    id: factory.id,
    title: factory.title,
    description: factory.description,
    ...(factory.probeUrl === undefined ? {} : { probeUrl: factory.probeUrl }),
    available: () => factory.available(options.settings(), factory.id),
    ready: async () => (factory.immediateReady === true ? true : (await instance()).ready()),
    ...(factory.search
      ? {
          search: async (request, signal) => {
            const provider = await instance();
            if (!provider.search) throw new TypeError(factory.id + ' does not implement search');
            return provider.search(request, signal);
          },
          ...(factory.id === 'tavily'
            ? {
                searchWithDomains: async (request, domains, signal) => {
                  const provider = await instance();
                  if (!provider.searchWithDomains) throw new TypeError(factory.id + ' does not implement searchWithDomains');
                  return provider.searchWithDomains(request, domains, signal);
                },
              }
            : {}),
        }
      : {}),
    ...(factory.fetch
      ? {
          fetch: async (request, signal) => {
            const provider = await instance();
            if (!provider.fetch) throw new TypeError(factory.id + ' does not implement fetch');
            return provider.fetch(request, signal);
          },
        }
      : {}),
  };
  return facade;
}

export function createProviders({
  settings,
  resolveKey,
}: {
  settings: () => ProviderSettings;
  resolveKey: KeyResolver;
}): Record<string, ProviderEntry> {
  return Object.fromEntries(
    PROVIDER_IDS.map((id): [string, ProviderEntry] => {
      const provider = builders[id](settings, async () => undefined);
      if (!isProviderEntry(provider)) throw new TypeError(`${id}: provider is missing its identity`);
      if (id === 'http') return [id, provider];
      if (id === 'x') return [id, builders.x(settings, resolveKey)];
      const resolveKeys = async () => {
        const reference = providerSettings(settings(), id)?.apiKeyEnv;
        if (typeof reference !== 'string' || reference.trim().length === 0) return [];
        return resolveCredentialSlots(resolveKey, reference.trim());
      };
      const accountSettings = () => {
        const current = settings();
        const config = providerSettings(current, id);
        if (!config || config.enabled === false || !isOfficialEndpoint(id, config)) {
          throw new ProviderSkipError(`${id}: official endpoint required`);
        }
        return current;
      };
      const pausedMessage = `${id}: temporarily paused for quota or rate-limit cooldown; no new request was sent`;
      const keyed = createMultiKeyProvider({
        providerId: id,
        slots: new AsyncLocalStorage<{ slot: number | undefined }>(),
        clock: Date.now,
        provider,
        factory: (key) => {
          const instance = builders[id](accountSettings, async () => key, key);
          if (!isProviderEntry(instance)) throw new TypeError(`${id}: keyed provider cannot rotate keys`);
          return instance;
        },
        resolveKeys,
        beforeKey: createAccountGuard(id, settings, Date.now),
        fallback: async (method, _args, context) => {
          if (context.skipReason === 'paused') {
            throw new ProviderSkipError(pausedMessage, { attempted: false, code: 'WEB_RATE_LIMITED', message: pausedMessage });
          }
          if (!context.attempted) throw new ProviderSkipError(`${id}: official endpoint required`);
          if (id === 'tinyfish' || id === 'crawl4ai') throw keyedSkip(safeKeyedFailure(id, method, context.lastError));
          throw context.lastError;
        },
      });
      if (!isProviderEntry(keyed)) throw new TypeError(`${id}: keyed provider has no identity`);
      return [id, keyed];
    }),
  );
}
