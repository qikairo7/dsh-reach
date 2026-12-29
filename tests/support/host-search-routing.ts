import { Context } from '@deepseek-ai/cordis';
import { applyWebSearchTool } from '@deepseek-ai/dsh-tool-web';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import type { WebSearchResult } from '@deepseek-ai/dsh-web/types';
import WebRuntime from '@deepseek-ai/dsh-web';
import { apply, Config, inject, name } from '../../src/index.ts';
import { readInstalledConfig } from './installed-config.ts';

const installedConfig = readInstalledConfig();
const plugin = { name, Config, inject, apply };
export const defaultSnippet = 'Public search result with enough detail for routing verification.';

interface FixtureSource {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
  readonly publishedAt?: string;
}

interface FixtureOptions {
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly empty?: readonly string[];
  readonly withoutExaCredential?: boolean;
  readonly tinyfishTimeouts?: number;
  readonly sources?: (name: string) => readonly FixtureSource[];
}

function defaultSources(name: string): readonly FixtureSource[] {
  return [{ url: 'https://' + name + '.example.com/result', title: name + ' result', snippet: defaultSnippet }];
}

function providerOf(rawURL: string): string {
  const url = new URL(rawURL);
  if (url.hostname === 'api.anysearch.com' && url.pathname === '/v1/search') return 'anysearch';
  if (url.hostname === 'api.keenable.ai' && url.pathname.startsWith('/v1/search')) return 'keenable';
  if (url.hostname === 'api.exa.ai' && url.pathname === '/search') return 'exa';
  if (url.hostname === 'api.tavily.com' && url.pathname === '/search') return 'tavily';
  if (url.hostname === 'api.firecrawl.dev' && url.pathname === '/v2/search') return 'firecrawl';
  if (url.hostname === 'api.search.tinyfish.ai') return 'tinyfish';
  if (url.hostname === 'api.crawl4ai.com' && url.pathname === '/tools/search') return 'crawl4ai';
  if (url.hostname === 'developer.zhihu.com' && url.pathname === '/api/v1/content/global_search') return 'zhihu';
  if (url.hostname === 'developer.zhihu.com' && url.pathname === '/api/v1/content/zhihu_search') return 'zhihu-site';
  throw new Error('Unexpected network target in routing fixture: ' + url.hostname + url.pathname);
}

function responseFor(provider: string, sources: readonly FixtureSource[]) {
  switch (provider) {
    case 'anysearch':
      return {
        code: 0,
        data: {
          results: sources.map((source) => ({
            url: source.url,
            title: source.title,
            snippet: source.snippet,
            ...(source.publishedAt === undefined ? {} : { date: source.publishedAt }),
          })),
        },
      };
    case 'keenable':
      return {
        results: sources.map((source) => ({
          url: source.url,
          title: source.title,
          snippet: source.snippet,
          ...(source.publishedAt === undefined ? {} : { published_at: source.publishedAt }),
        })),
      };
    case 'exa':
      return {
        results: sources.map((source) => ({
          url: source.url,
          title: source.title,
          highlights: [source.snippet],
          ...(source.publishedAt === undefined ? {} : { publishedDate: source.publishedAt }),
        })),
      };
    case 'tavily':
      return {
        results: sources.map((source) => ({
          url: source.url,
          title: source.title,
          raw_content: source.snippet,
          ...(source.publishedAt === undefined ? {} : { published_date: source.publishedAt }),
        })),
      };
    case 'firecrawl':
      return {
        success: true,
        data: {
          web: sources.map((source) => ({
            url: source.url,
            title: source.title,
            description: source.snippet,
            ...(source.publishedAt === undefined ? {} : { date: source.publishedAt }),
          })),
        },
      };
    case 'tinyfish':
      return {
        results: sources.map((source) => ({
          url: source.url,
          title: source.title,
          snippet: source.snippet,
          ...(source.publishedAt === undefined ? {} : { date: source.publishedAt }),
        })),
      };
    case 'crawl4ai':
      return {
        rows: sources.map((source) => ({
          url: source.url,
          title: source.title,
          snippet: source.snippet,
        })),
      };
    case 'zhihu':
    case 'zhihu-site':
      return {
        Code: 0,
        Data: {
          Items: sources.map((source) => ({
            Url: source.url,
            Title: source.title,
            ContentText: source.snippet,
            ...(source.publishedAt === undefined ? {} : { EditTime: Math.floor(Date.parse(source.publishedAt) / 1000) }),
          })),
        },
      };
    default:
      throw new Error('Unsupported provider fixture: ' + provider);
  }
}

function installNetwork(
  sources: (name: string) => readonly FixtureSource[],
  empty: readonly string[],
  calls: string[],
  tinyfishTimeouts: number,
) {
  const originalFetch = globalThis.fetch;
  let tinyfishTimeoutsRemaining = tinyfishTimeouts;
  globalThis.fetch = async (input, init) => {
    const rawURL = input instanceof Request ? input.url : String(input);
    const provider = providerOf(rawURL);
    calls.push(provider);
    if (provider === 'tinyfish' && tinyfishTimeoutsRemaining > 0) {
      tinyfishTimeoutsRemaining -= 1;
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      if (signal === undefined) throw new Error('TinyFish timeout fixture requires an abort signal');
      if (signal.aborted) throw signal.reason;
      await new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    const logical = provider === 'zhihu-site' ? 'zhihu' : provider;
    const rows = empty.includes(provider) || empty.includes(logical) ? [] : sources(logical);
    return Response.json(responseFor(provider, rows));
  };
  return () => {
    globalThis.fetch = originalFetch;
  };
}

function searchResultOf(result: unknown): WebSearchResult {
  if (result === null || typeof result !== 'object') throw new Error('web_search returned no result');
  const candidate = result as { readonly isError?: unknown; readonly value?: unknown; readonly error?: unknown };
  if (candidate.isError !== false) throw new Error('web_search failed: ' + JSON.stringify(candidate.error));
  const value = candidate.value;
  if (value === null || typeof value !== 'object' || !('sources' in value) || !Array.isArray(value.sources)) {
    throw new Error('web_search result does not expose sources');
  }
  return value as WebSearchResult;
}

function firstToolResult(batch: unknown): unknown {
  if (batch === null || typeof batch !== 'object' || !('results' in batch) || !Array.isArray(batch.results)) {
    throw new Error('web_search batch did not expose results');
  }
  const first = batch.results[0];
  if (first === null || typeof first !== 'object' || !('result' in first)) return undefined;
  return first.result;
}

interface RoutingHost {
  readonly calls: string[];
  search(query: string): Promise<WebSearchResult>;
}

export async function withRoutingHost<T>(options: FixtureOptions, run: (host: RoutingHost) => Promise<T>): Promise<T> {
  const calls: string[] = [];
  const restore = installNetwork(options.sources ?? defaultSources, options.empty ?? [], calls, options.tinyfishTimeouts ?? 0);
  let callId = 0;
  const config: Record<string, unknown> = {
    ...installedConfig,
    enrichEnabled: false,
    httpEnabled: false,
    anysearchEnabled: true,
    keenableEnabled: true,
    zhihuEnabled: true,
    exaEnabled: true,
    tavilyEnabled: true,
    firecrawlEnabled: true,
    tinyfishEnabled: true,
    crawl4aiEnabled: true,
    anysearchNetworkMode: 'host',
    keenableNetworkMode: 'host',
    zhihuNetworkMode: 'host',
    exaNetworkMode: 'host',
    tavilyNetworkMode: 'host',
    firecrawlNetworkMode: 'host',
    tinyfishNetworkMode: 'host',
    crawl4aiNetworkMode: 'host',
  };
  for (const [key, value] of Object.entries(options.settings ?? {})) {
    if (value === undefined) {
      delete config[key];
      continue;
    }
    config[key] = key === 'qualityExcludedProviders' && Array.isArray(value) ? value.join(',') : value;
  }
  const agent = {
    id: 'routing-agent',
    model: { current: () => ({ provider: 'e2e' }) },
    session: { requestContext: () => ({ provider: 'e2e' }) },
  };
  const root = new Context();
  try {
    await root.plugin(
      {
        name: 'routing-host-fixture',
        apply(ctx: unknown) {
          const provide = (ctx as { provide(name: string, value: unknown): void }).provide.bind(ctx);
          provide('systemPrompt', {
            tools: () => undefined,
            section: () => () => undefined,
            getSectionOrder: () => 100,
          });
          provide('credentials', {
            resolve: async (reference: unknown) => {
              if (options.withoutExaCredential === true && String(reference).startsWith('EXA_API_KEY')) return undefined;
              return { value: 'fixture-key' };
            },
          });
          provide('agents', {
            list: () => [agent],
            get: (id: string) => (id === agent.id ? agent : undefined),
          });
        },
      } as never,
      {} as never,
    );
    await root.plugin(ToolsService);
    root.tools.setRoot(new NativeToolRegistry());
    await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
    await root.plugin(plugin as never, config as never);
    applyWebSearchTool(root, 1, 1, 800, 30_000, () => false);
    await root.serial('agent/created' as never, { agent } as never);
    return await run({
      calls,
      search: async (query) => {
        callId += 1;
        const outcome = await root.tools.execute({
          calls: [
            {
              type: 'tool-call',
              id: ('call-' + callId) as never,
              name: 'web_search',
              arguments: JSON.stringify({ queries: [query] }),
            },
          ],
          signal: new AbortController().signal,
          agent: agent as never,
        });
        return searchResultOf(firstToolResult(outcome));
      },
    });
  } finally {
    try {
      await root.fiber.dispose();
    } finally {
      restore();
    }
  }
}

export async function route(query: string, options: FixtureOptions = {}) {
  return withRoutingHost(options, async (host) => ({ calls: host.calls, result: await host.search(query) }));
}
