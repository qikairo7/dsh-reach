import { readdir, readFile } from 'node:fs/promises';
import { webError } from '../../src/errors.ts';
import { ProviderRunner } from '../../src/providerRunner.ts';
import { AihotProvider } from '../../src/providers/aihot.ts';
import { AnySearchProvider } from '../../src/providers/anysearch.ts';
import { BingProvider } from '../../src/providers/bing.ts';
import { ExaProvider } from '../../src/providers/exa.ts';
import { FirecrawlProvider } from '../../src/providers/firecrawl.ts';
import { crawl4aiProvider } from '../../src/providers/crawl4ai.ts';
import { GithubProvider } from '../../src/providers/github.ts';
import { HttpFetchProvider } from '../../src/providers/http.ts';
import { KeenableProvider } from '../../src/providers/keenable.ts';
import { TavilyProvider } from '../../src/providers/tavily.ts';
import { XProvider } from '../../src/providers/x.ts';
import { BilibiliProvider } from '../../src/providers/bilibili.ts';
import { XhsProvider } from '../../src/providers/xhs.ts';
import { ZhihuProvider, ZhihuSiteProvider } from '../../src/providers/zhihu.ts';
import { QualityEngine } from '../../src/quality.ts';
import { resolveSettings } from '../../src/settings.ts';

export function fakeResolveKey(value = 'gate-fake-key') {
  return async () => value;
}

export function rawProvider(id, { resolveKey = fakeResolveKey() } = {}) {
  const settings = () => resolveSettings();
  const factories = {
    anysearch: () => new AnySearchProvider({ settings, resolveKey }),
    keenable: () => new KeenableProvider({ settings, resolveKey }),
    tavily: () => new TavilyProvider({ settings, resolveKey }),
    firecrawl: () => new FirecrawlProvider({ settings, resolveKey }),
    crawl4ai: () => new crawl4aiProvider({ settings, resolveKey }),
    zhihu: () => new ZhihuProvider({ settings, resolveKey }),
    'zhihu-site': () => new ZhihuSiteProvider({ settings, resolveKey }),
    aihot: () => new AihotProvider({ settings }),
    exa: () => new ExaProvider({ settings, resolveKey }),
    bing: () => new BingProvider({ settings }),
    github: () => new GithubProvider({ settings, resolveKey }),
    x: () => new XProvider({ settings, resolveKey }),
    bilibili: () => new BilibiliProvider({ settings, resolveKey }),
    xhs: () => new XhsProvider({ settings, resolveKey }),
    http: () => new HttpFetchProvider({ settings }),
  };
  return factories[id]();
}

export function routerSettings(overrides = {}) {
  return {
    searchMode: 'fast',
    fetchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    chineseSearchOrder: [],
    defaultSearchOrder: [],
    fetchOrder: [],
    searchCacheTtlMs: 10_000,
    searchCacheMaxEntries: 10,
    fetchCacheTtlMs: 10_000,
    fetchCacheMaxEntries: 10,
    breakerFailureThreshold: 3,
    breakerCooldownMs: 60_000,
    ...overrides,
  };
}

export function qualitySettings(overrides = {}) {
  return routerSettings({
    searchMode: 'quality',
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    keenable: { enabled: true },
    anysearch: { enabled: true },
    zhihu: { enabled: true },
    tavily: { enabled: true },
    ...overrides,
  });
}

export function fakeSearch(result, calls = [], name = 'probe', { fail = false } = {}) {
  return {
    id: name,
    available: () => true,
    ready: async () => true,
    async search() {
      calls.push(name);
      if (fail) throw new Error(`${name} failed`);
      return typeof result === 'function' ? result() : result;
    },
  };
}

export function makeEngine({ settings, providers, embeddings, fetcher, debug }) {
  return new QualityEngine({
    settings,
    providers,
    runner: new ProviderRunner({ settings, providers, debug, clock: Date.now }),
    embeddings,
    fetcher,
    clock: Date.now,
  });
}

export function recordingSink() {
  const trails = [];
  return { trails, debug: (message, fields) => trails.push({ message, fields }) };
}

export function sourceAt(url, extra = {}) {
  return { url, title: url, ...extra };
}

const SOURCE_DIR = new URL('../../src/', import.meta.url);

export async function readSources() {
  const files = new Map();
  const walk = async (dir, prefix) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await walk(new URL(`${entry.name}/`, dir), `${rel}/`);
      else if (entry.name.endsWith('.ts')) files.set(rel, await readFile(new URL(entry.name, dir), 'utf8'));
    }
  };
  await walk(SOURCE_DIR, '');
  return files;
}

const FAILURE_SHAPES = {
  quota: () => Object.assign(new Error('quota exhausted'), { status: 429 }),
  auth: () => Object.assign(new Error('unauthorized'), { status: 401 }),
  'bot-wall': () => Object.assign(new Error('blocked'), { code: 'WEB_BLOCKED_URL' }),
  transient: () => Object.assign(new Error('timed out'), { code: 'WEB_FETCH_TIMEOUT' }),
  'invalid-response': () => Object.assign(new Error('bad body'), { code: 'WEB_INVALID_RESPONSE' }),
  unknown: () => new Error('network down'),
  terminal: () => webError('search aborted', 'WEB_ABORTED'),
};

export async function runWhitelistCell(failureClass, whitelist, { threshold = 99, runs = 1 } = {}) {
  const calls = [];
  const error = FAILURE_SHAPES[failureClass]();
  const providers = {
    bad: {
      id: 'bad',
      available: () => true,
      ready: async () => true,
      async search() {
        calls.push('bad');
        throw error;
      },
    },
    good: fakeSearch({ sources: [sourceAt('https://good.example/')], truncated: false }, calls, 'good'),
  };
  const settings = routerSettings({
    chineseSearchOrder: ['bad', 'good'],
    defaultSearchOrder: ['bad', 'good'],
    breakerFailureThreshold: threshold,
    breakerCooldownMs: 60_000,
    fallbackFailureClasses: whitelist,
    bad: { enabled: true },
    good: { enabled: true },
  });
  const runner = new ProviderRunner({ settings: () => settings, providers, clock: Date.now });
  let thrown;
  for (let run = 0; run < runs; run += 1) {
    try {
      await runner.run({ capability: 'search', order: ['bad', 'good'], request: { query: 'quiet harbor' } });
    } catch (caught) {
      thrown = caught;
    }
  }
  return { calls, thrown, error };
}

export const ZHIHU_SETTINGS = () => ({
  ...resolveSettings(),
  zhihu: { ...resolveSettings().zhihu, baseURL: 'https://zhihu.gate.invalid', searchMode: 'global' },
});
