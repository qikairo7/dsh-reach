#!/usr/bin/env node

import type { WebFetchRequest, WebSearchRequest } from '@deepseek-ai/dsh-web/types';

import { createProbe } from '../../src/probe.ts';
import { AnySearchProvider } from '../../src/providers/anysearch.ts';
import { ExaProvider } from '../../src/providers/exa.ts';
import { FirecrawlProvider } from '../../src/providers/firecrawl.ts';
import { KeenableProvider } from '../../src/providers/keenable.ts';
import { TavilyProvider } from '../../src/providers/tavily.ts';
import { TinyFishProvider } from '../../src/providers/tinyfish.ts';
import { crawl4aiProvider } from '../../src/providers/crawl4ai.ts';
import { ZhihuProvider, ZhihuSiteProvider } from '../../src/providers/zhihu.ts';
import { installDnsGuard, installFakeChannels } from '../lib/recorder.ts';
import { createInvariantRegistry, equal, runChecks } from '../../scripts/gates-lib.ts';

const { invariant, asEntries } = createInvariantRegistry();

type Mode = 'auto' | 'direct' | 'host';
type Transport = 'host' | 'direct';

interface ObservedRequest {
  readonly url: string;
  readonly method: string;
  readonly body: string;
}

interface Reply {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

type ReplyFor = (request: ObservedRequest) => Reply;

interface TransportCounts {
  host: number;
  direct: number;
  dns: string[];
}

const MODES: readonly Mode[] = ['direct', 'host'];
const SEARCH_REQUEST: WebSearchRequest = { query: 'offline service wiring', maxResults: 1 };
const FETCH_REQUEST: WebFetchRequest = { url: 'https://example.com/' };
const OFFLINE_KEY = 'offline-network-mode-key';
const resolveKey = Object.assign(async (_reference: string | undefined): Promise<string | undefined> => OFFLINE_KEY, {
  all: async (_reference: string | undefined): Promise<string[]> => [OFFLINE_KEY],
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function parseJSON(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function jsonReply(value: unknown, headers: Record<string, string> = {}): Reply {
  return {
    status: 200,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(value),
  };
}

function emptyReply(status: number): Reply {
  return { status, headers: {}, body: '' };
}

function anySearchSettings(networkMode: Mode) {
  return {
    anysearch: {
      enabled: true,
      baseURL: 'https://api.anysearch.invalid',
      networkMode,
    },
    languageRouting: false,
    requestTimeoutMs: 2_000,
    maxSnippetChars: 800,
    maxFetchChars: 2_000,
  };
}

function keenableSettings(networkMode: Mode) {
  return {
    keenable: { enabled: true, baseURL: 'https://api.keenable.invalid', networkMode },
    languageRouting: false,
    requestTimeoutMs: 2_000,
    maxSnippetChars: 800,
    maxFetchChars: 2_000,
  };
}

function tavilySettings(networkMode: Mode) {
  return {
    tavily: { enabled: true, baseURL: 'https://api.tavily.invalid', includeAnswer: true, networkMode },
    languageRouting: false,
    requestTimeoutMs: 2_000,
    maxSnippetChars: 800,
    maxFetchChars: 2_000,
  };
}

function firecrawlSettings(networkMode: Mode) {
  return {
    firecrawl: { enabled: true, baseURL: 'https://api.firecrawl.invalid', networkMode },
    languageRouting: false,
    requestTimeoutMs: 2_000,
    maxSnippetChars: 800,
    maxFetchChars: 2_000,
  };
}

function tinyfishSettings(networkMode: Mode) {
  return {
    tinyfish: {
      enabled: true,
      baseURL: 'https://api.search.tinyfish.invalid',
      fetchBaseURL: 'https://api.fetch.tinyfish.invalid',
      networkMode,
    },
    languageRouting: false,
    requestTimeoutMs: 2_000,
    maxSnippetChars: 800,
    maxFetchChars: 2_000,
  };
}

function crawl4aiSettings(networkMode: Mode) {
  return {
    crawl4ai: { enabled: true, baseURL: 'https://api.crawl4ai.invalid', networkMode },
    requestTimeoutMs: 2_000,
    maxSnippetChars: 800,
    maxFetchChars: 2_000,
  };
}

function exaSettings(networkMode: Mode) {
  return {
    exa: { enabled: true, baseURL: 'https://api.exa.invalid', networkMode },
    languageRouting: false,
    requestTimeoutMs: 2_000,
    maxSnippetChars: 800,
    maxFetchChars: 2_000,
  };
}

function zhihuSettings(networkMode: Mode) {
  return {
    zhihu: { enabled: true, baseURL: 'https://api.zhihu.invalid', networkMode },
    languageRouting: false,
    requestTimeoutMs: 2_000,
    maxSnippetChars: 800,
  };
}

function anySearchReply(request: ObservedRequest): Reply {
  if (request.url.includes('/v1/search')) {
    return jsonReply({
      code: 0,
      data: { results: [{ url: 'https://example.com/', title: 'Example', snippet: 'hello' }] },
    });
  }
  return jsonReply({
    code: 0,
    data: { url: 'https://example.com/', title: 'Example', content: 'hello' },
  });
}

function keenableReply(request: ObservedRequest): Reply {
  if (request.url.includes('/v1/search')) {
    return jsonReply({
      results: [{ url: 'https://example.com/', title: 'Example', snippet: 'hello' }],
    });
  }
  return jsonReply({ results: [{ title: 'Example', content: 'hello' }] });
}

function tavilyReply(request: ObservedRequest): Reply {
  if (request.url.includes('/search')) {
    return jsonReply({
      results: [{ url: 'https://example.com/', title: 'Example', content: 'hello' }],
    });
  }
  return jsonReply({
    results: [{ url: 'https://example.com/', title: 'Example', raw_content: 'hello' }],
  });
}

function firecrawlReply(request: ObservedRequest): Reply {
  if (request.url.includes('/v2/search')) {
    return jsonReply({
      success: true,
      data: { web: [{ url: 'https://example.com/', title: 'Example', description: 'hello' }] },
    });
  }
  return jsonReply({
    success: true,
    data: {
      markdown: 'hello',
      metadata: { url: 'https://example.com/', statusCode: 200 },
    },
  });
}

function tinyfishReply(request: ObservedRequest): Reply {
  if (request.url.includes('search.tinyfish')) {
    return jsonReply({
      results: [{ url: 'https://example.com/', title: 'Example', snippet: 'hello' }],
    });
  }
  return jsonReply({
    results: [{ text: 'hello', final_url: 'https://example.com/' }],
  });
}

function crawl4aiReply(request: ObservedRequest): Reply {
  if (request.url.includes('/tools/search')) {
    return jsonReply({
      rows: [{ url: 'https://example.com/', title: 'Example', snippet: 'hello' }],
    });
  }
  return jsonReply({ data: { markdown: 'hello' } });
}

function exaReply(request: ObservedRequest): Reply {
  const parsed = parseJSON(request.body);
  const method = isRecord(parsed) && typeof parsed.method === 'string' ? parsed.method : '';
  if (method === 'initialize') {
    return jsonReply({ jsonrpc: '2.0', id: 1, result: {} }, { 'mcp-session-id': 'offline-session' });
  }
  if (method === 'notifications/initialized') {
    return emptyReply(202);
  }
  const text = request.body.includes('web_search_exa')
    ? 'Title: Example\nURL: https://example.com/\nPublished: N/A\nAuthor: N/A\nHighlights:\nhello'
    : 'hello';
  return jsonReply({
    jsonrpc: '2.0',
    id: 2,
    result: { content: [{ type: 'text', text }] },
  });
}

function zhihuReply(): Reply {
  return jsonReply({
    Code: 0,
    Data: {
      Items: [
        {
          Url: 'https://www.zhihu.com/question/1',
          Title: 'Example',
          ContentText: 'hello',
        },
      ],
    },
  });
}

async function withTransport(reply: ReplyFor, run: () => Promise<unknown>): Promise<TransportCounts> {
  const originalFetch = globalThis.fetch;
  const dns: string[] = [];
  const counts: TransportCounts = { host: 0, direct: 0, dns };
  const restoreDns = installDnsGuard(dns, async () => [{ address: '93.184.216.34', family: 4 }]);
  const restoreChannels = installFakeChannels((url, request) => {
    counts.direct += 1;
    return reply({
      url,
      method: request.method.toUpperCase(),
      body: typeof request.body === 'string' ? request.body : '',
    });
  });
  globalThis.fetch = async (input, init) => {
    counts.host += 1;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = typeof init?.method === 'string' ? init.method.toUpperCase() : 'GET';
    const body = typeof init?.body === 'string' ? init.body : '';
    const result = reply({ url, method, body });
    return new Response(result.body, { status: result.status, headers: result.headers });
  };
  try {
    await run();
    return counts;
  } finally {
    globalThis.fetch = originalFetch;
    restoreChannels();
    restoreDns();
  }
}

async function expectModes(
  label: string,
  expectedCalls: number,
  reply: ReplyFor,
  exercise: (networkMode: Mode) => Promise<unknown>,
): Promise<void> {
  for (const mode of MODES) {
    const counts = await withTransport(reply, () => exercise(mode));
    equal(counts.host, mode === 'host' ? expectedCalls : 0, `${label} ${mode} host calls`);
    equal(counts.direct, mode === 'direct' ? expectedCalls : 0, `${label} ${mode} direct calls`);
  }
}

async function expectAuto(
  label: string,
  expectedCalls: number,
  expectedTransport: Transport,
  reply: ReplyFor,
  exercise: (networkMode: Mode) => Promise<unknown>,
): Promise<TransportCounts> {
  const counts = await withTransport(reply, () => exercise('auto'));
  equal(counts.host, expectedTransport === 'host' ? expectedCalls : 0, `${label} auto host calls`);
  equal(counts.direct, expectedTransport === 'direct' ? expectedCalls : 0, `${label} auto direct calls`);
  return counts;
}

invariant('N10-01', async () => {
  const exercise = async (networkMode: Mode) => {
    const provider = new AnySearchProvider({ settings: () => anySearchSettings(networkMode), resolveKey });
    await provider.search(SEARCH_REQUEST);
    await provider.fetch(FETCH_REQUEST);
  };
  await expectModes('anysearch', 2, anySearchReply, exercise);
  await expectAuto('anysearch', 2, 'host', anySearchReply, exercise);
});

invariant('N10-02', async () => {
  const exercise = async (networkMode: Mode) => {
    const provider = new KeenableProvider({ settings: () => keenableSettings(networkMode), resolveKey, onUsage: () => {} });
    await provider.search(SEARCH_REQUEST);
    await provider.fetch(FETCH_REQUEST);
  };
  await expectModes('keenable', 2, keenableReply, exercise);
  await expectAuto('keenable', 2, 'host', keenableReply, exercise);
});

invariant('N10-03', async () => {
  const exercise = async (networkMode: Mode) => {
    const provider = new TavilyProvider({ settings: () => tavilySettings(networkMode), resolveKey });
    await provider.search(SEARCH_REQUEST);
    await provider.fetch(FETCH_REQUEST);
    await provider.searchAdvanced({ query: SEARCH_REQUEST.query, maxResults: 1 });
    await provider.searchWithDomains(SEARCH_REQUEST, ['example.com']);
    await provider.extractMany([FETCH_REQUEST.url], {});
  };
  await expectModes('tavily', 5, tavilyReply, exercise);
  await expectAuto('tavily', 5, 'host', tavilyReply, exercise);
});

invariant('N10-04', async () => {
  const exercise = async (networkMode: Mode) => {
    const provider = new FirecrawlProvider({ settings: () => firecrawlSettings(networkMode), resolveKey });
    await provider.search(SEARCH_REQUEST);
    await provider.fetch(FETCH_REQUEST);
  };
  await expectModes('firecrawl', 2, firecrawlReply, exercise);
  await expectAuto('firecrawl', 2, 'host', firecrawlReply, exercise);
});

invariant('N10-05', async () => {
  const exercise = async (networkMode: Mode) => {
    const provider = new TinyFishProvider({ settings: () => tinyfishSettings(networkMode), resolveKey });
    await provider.search(SEARCH_REQUEST);
    await provider.fetch(FETCH_REQUEST);
  };
  await expectModes('tinyfish', 2, tinyfishReply, exercise);
  await expectAuto('tinyfish', 2, 'host', tinyfishReply, exercise);
});

invariant('N10-06', async () => {
  const exercise = async (networkMode: Mode) => {
    const provider = new crawl4aiProvider({ settings: () => crawl4aiSettings(networkMode), resolveKey });
    await provider.search(SEARCH_REQUEST);
    await provider.fetch(FETCH_REQUEST);
  };
  await expectModes('crawl4ai', 2, crawl4aiReply, exercise);
  await expectAuto('crawl4ai', 2, 'host', crawl4aiReply, exercise);
});

invariant('N10-07', async () => {
  const exercise = async (networkMode: Mode) => {
    const provider = new ExaProvider({ settings: () => exaSettings(networkMode), resolveKey });
    await provider.search(SEARCH_REQUEST);
    await provider.fetch(FETCH_REQUEST);
  };
  await expectModes('exa', 6, exaReply, exercise);
  const auto = await expectAuto('exa', 6, 'direct', exaReply, exercise);
  equal(auto.dns.length, 6, 'exa auto public lookups');
  for (const hostname of auto.dns) equal(hostname, 'mcp.exa.ai', 'exa auto public lookup host');
});

invariant('N10-08', async () => {
  const exercise = async (networkMode: Mode) => {
    const globalProvider = new ZhihuProvider({ settings: () => zhihuSettings(networkMode), resolveKey });
    const siteProvider = new ZhihuSiteProvider({ settings: () => zhihuSettings(networkMode), resolveKey });
    await globalProvider.search(SEARCH_REQUEST);
    await siteProvider.search(SEARCH_REQUEST);
  };
  await expectModes('zhihu', 2, zhihuReply, exercise);
  await expectAuto('zhihu', 2, 'host', zhihuReply, exercise);
});

invariant('N10-09', async () => {
  const provider = new AnySearchProvider({ settings: () => anySearchSettings('direct'), resolveKey });
  const probe = createProbe({
    providers: { anysearch: provider },
    settings: () => ({ requestTimeoutMs: 2_000 }),
  });
  const counts = await withTransport(anySearchReply, () => probe('anysearch', 'search'));
  equal(counts.host, 0, 'probe host calls');
  equal(counts.direct, 1, 'probe direct calls');

  const autoProvider = new AnySearchProvider({ settings: () => anySearchSettings('auto'), resolveKey });
  const autoProbe = createProbe({
    providers: { anysearch: autoProvider },
    settings: () => ({ requestTimeoutMs: 2_000 }),
  });
  const autoCounts = await withTransport(anySearchReply, () => autoProbe('anysearch', 'search'));
  equal(autoCounts.host, 1, 'probe auto host calls');
  equal(autoCounts.direct, 0, 'probe auto direct calls');
});

await runChecks(asEntries(), { failure: 'full' });
