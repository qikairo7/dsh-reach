#!/usr/bin/env node
import '../lib/offline-guard.mjs';
import { installDnsGuard } from '../lib/network-guard.mjs';
import { clearProviderUsage } from '../../src/quotaStore.ts';
import { equal, ok, runChecks } from '../../scripts/gates-lib.mjs';
import { mountPlugin } from './helpers/apply-host.mjs';

const CRAWL_KEY = 'synthetic-prepaid-key';
const BALANCE_PATH = '/v1/billing/balance';
const SEARCH_PATH = '/tools/search';
const SCRAPE_PATH = '/tools/scrape';
const FETCH_URL = 'https://example.com/prepaid-page';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const defaultResponse = (url, method) => {
  const parsed = new URL(url);
  if (parsed.hostname === 'api.crawl4ai.com') {
    if (parsed.pathname === BALANCE_PATH) return json({ credits: 12 });
    if (parsed.pathname === SEARCH_PATH) {
      return json({
        rows: [{ title: 'Prepaid result', url: 'https://prepaid.example/result', snippet: 'prepaid snippet' }],
      });
    }
    if (parsed.pathname === SCRAPE_PATH) {
      return json({
        data: {
          markdown: '# Prepaid page\n\nPrepaid page body with enough visible text for cloud policy validation and retrieval.',
        },
      });
    }
  }
  if (parsed.hostname === 'api.firecrawl.dev') {
    if (parsed.pathname === '/v2/search') {
      return json({
        success: true,
        data: { web: [{ url: 'https://fallback.example/result', title: 'Fallback result', description: 'fallback snippet' }] },
      });
    }
    if (parsed.pathname === '/v2/scrape') {
      return json({
        success: true,
        data: {
          markdown: '# Fallback page\n\nFallback page body with enough visible text for cloud policy validation and retrieval.',
          metadata: { url: FETCH_URL, statusCode: 200 },
        },
      });
    }
  }
  return json({ error: `unexpected ${method} ${parsed.pathname}` }, 599);
};

const config = () => ({
  searchMode: 'fast',
  fetchMode: 'fast',
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  fastPrimaryProvider: 'crawl4ai',
  fastMaxFallbacks: 0,
  defaultSearchOrder: ['crawl4ai', 'firecrawl'],
  chineseSearchOrder: ['crawl4ai', 'firecrawl'],
  fetchOrder: ['crawl4ai', 'firecrawl'],
  cleanFetchOrder: ['crawl4ai', 'firecrawl'],
  anysearchEnabled: false,
  keenableEnabled: false,
  tavilyEnabled: false,
  exaEnabled: false,
  firecrawlEnabled: true,
  crawl4aiEnabled: true,
  zhihuEnabled: false,
  httpEnabled: false,
  cloudFetchEnabled: true,
  requestTimeoutMs: 1_000,
});

const withHarness = async ({ keyed, balance }, run) => {
  const originalFetch = globalThis.fetch;
  const savedKey = process.env.CRAWL4AI_API_KEY;
  delete process.env.CRAWL4AI_API_KEY;
  const restoreDns = installDnsGuard([]);
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = String(init?.method ?? 'GET').toUpperCase();
    calls.push({ url, method, headers: new Headers(init?.headers), body: init?.body });
    if (new URL(url).pathname === BALANCE_PATH) {
      if (balance === 'network') throw new Error('synthetic balance network failure');
      if (balance === 'no_credit') return json({ error: 'no_credit' }, 402);
      return json({ credits: balance });
    }
    return defaultResponse(url, method);
  };
  clearProviderUsage('crawl4ai');
  clearProviderUsage('firecrawl');
  try {
    const { search, fetch } = mountPlugin({
      config: config(),
      credentials: {
        resolve: async (reference) => (keyed && String(reference).trim() === 'CRAWL4AI_API_KEY' ? { value: CRAWL_KEY } : undefined),
      },
    });
    return await run({ search: search.get('auto'), fetch: fetch.get('auto'), calls });
  } finally {
    globalThis.fetch = originalFetch;
    restoreDns();
    if (savedKey === undefined) delete process.env.CRAWL4AI_API_KEY;
    else process.env.CRAWL4AI_API_KEY = savedKey;
  }
};

const callsTo = (calls, pathname, hostname) =>
  calls.filter((call) => {
    const parsed = new URL(call.url);
    return parsed.pathname === pathname && (hostname === undefined || parsed.hostname === hostname);
  });

const checks = [
  [
    'P1',
    async () => {
      await withHarness({ keyed: true, balance: 12 }, async ({ search, fetch, calls }) => {
        const searchResult = await search.search({ query: 'prepaid balance search', maxResults: 3 });
        equal(searchResult.sources[0]?.url, 'https://prepaid.example/result', 'positive balance must use prepaid search');
        equal(callsTo(calls, BALANCE_PATH).length, 1, 'prepaid search must check the official balance once');
        equal(callsTo(calls, SEARCH_PATH).length, 1, 'prepaid search must call the prepaid search endpoint');
        equal(callsTo(calls, '/v2/search').length, 0, 'prepaid search must not fall back when balance is positive');
        equal(
          callsTo(calls, BALANCE_PATH)[0]?.headers.get('authorization'),
          `Bearer ${CRAWL_KEY}`,
          'prepaid balance check must use the configured bearer key',
        );
        const beforeFetch = calls.length;
        const fetchResult = await fetch.fetch({ url: FETCH_URL });
        ok(fetchResult.body.content.includes('Prepaid page'), 'positive balance must use prepaid fetch');
        const fetchCalls = calls.slice(beforeFetch);
        equal(callsTo(fetchCalls, BALANCE_PATH).length, 1, 'prepaid fetch must check the official balance once');
        equal(callsTo(fetchCalls, SCRAPE_PATH).length, 1, 'prepaid fetch must call the prepaid scrape endpoint');
        equal(callsTo(fetchCalls, '/v2/scrape').length, 0, 'prepaid fetch must not fall back when balance is positive');
      });
      return 'positive prepaid balance allows search and fetch';
    },
  ],
  [
    'P2',
    async () => {
      await withHarness({ keyed: true, balance: 0 }, async ({ search, fetch, calls }) => {
        const searchResult = await search.search({ query: 'zero balance search', maxResults: 3 });
        equal(searchResult.sources[0]?.url, 'https://fallback.example/result', 'zero balance search must use the next provider');
        equal(callsTo(calls, BALANCE_PATH).length, 1, 'zero balance search must check the official balance once');
        equal(callsTo(calls, SEARCH_PATH).length, 0, 'zero balance search must not call the prepaid endpoint');
        equal(callsTo(calls, '/v2/search').length, 1, 'zero balance search must fall through to the next provider');
        const beforeFetch = calls.length;
        const fetchResult = await fetch.fetch({ url: FETCH_URL });
        ok(fetchResult.body.content.includes('Fallback page'), 'zero balance fetch must use the next provider');
        const fetchCalls = calls.slice(beforeFetch);
        equal(callsTo(fetchCalls, BALANCE_PATH).length, 1, 'zero balance fetch must check the official balance once');
        equal(callsTo(fetchCalls, SCRAPE_PATH).length, 0, 'zero balance fetch must not call the prepaid endpoint');
        equal(callsTo(fetchCalls, '/v2/scrape').length, 1, 'zero balance fetch must fall through to the next provider');
      });
      return 'zero balance skips prepaid search and fetch';
    },
  ],
  [
    'P3',
    async () => {
      await withHarness({ keyed: true, balance: 'no_credit' }, async ({ search, calls }) => {
        const searchResult = await search.search({ query: 'no credit search', maxResults: 3 });
        equal(searchResult.sources[0]?.url, 'https://fallback.example/result', '402 search must use the next provider');
        equal(callsTo(calls, BALANCE_PATH).length, 1, '402 search must check the official balance once');
        equal(callsTo(calls, SEARCH_PATH).length, 0, '402 search must not call the prepaid endpoint');
      });
      await withHarness({ keyed: true, balance: 'no_credit' }, async ({ fetch, calls }) => {
        const fetchResult = await fetch.fetch({ url: FETCH_URL });
        ok(fetchResult.body.content.includes('Fallback page'), '402 fetch must use the next provider');
        equal(callsTo(calls, BALANCE_PATH).length, 1, '402 fetch must check the official balance once');
        equal(callsTo(calls, SCRAPE_PATH).length, 0, '402 fetch must not call the prepaid endpoint');
      });
      return '402 balance skips prepaid search and fetch';
    },
  ],
  [
    'P4',
    async () => {
      await withHarness({ keyed: false, balance: 12 }, async ({ search, fetch, calls }) => {
        const searchResult = await search.search({ query: 'missing key search', maxResults: 3 });
        equal(searchResult.sources[0]?.url, 'https://fallback.example/result', 'missing key search must use the next provider');
        const fetchResult = await fetch.fetch({ url: FETCH_URL });
        ok(fetchResult.body.content.includes('Fallback page'), 'missing key fetch must use the next provider');
        equal(
          calls.filter((call) => new URL(call.url).hostname === 'api.crawl4ai.com').length,
          0,
          'missing key must not send any prepaid request',
        );
        ok(
          callsTo(calls, '/v2/search').length === 1 && callsTo(calls, '/v2/scrape').length === 1,
          'missing key must fall through both paths',
        );
      });
      return 'missing key skips prepaid search and fetch without a request';
    },
  ],
  [
    'P5',
    async () => {
      await withHarness({ keyed: true, balance: 'network' }, async ({ search, calls }) => {
        const searchResult = await search.search({ query: 'network failure search', maxResults: 3 });
        equal(searchResult.sources[0]?.url, 'https://fallback.example/result', 'balance network failure search must use the next provider');
        equal(callsTo(calls, BALANCE_PATH).length, 1, 'balance network failure search must try the official balance once');
        equal(callsTo(calls, SEARCH_PATH).length, 0, 'balance network failure search must not call the prepaid endpoint');
      });
      await withHarness({ keyed: true, balance: 'network' }, async ({ fetch, calls }) => {
        const fetchResult = await fetch.fetch({ url: FETCH_URL });
        ok(fetchResult.body.content.includes('Fallback page'), 'balance network failure fetch must use the next provider');
        equal(callsTo(calls, BALANCE_PATH).length, 1, 'balance network failure fetch must try the official balance once');
        equal(callsTo(calls, SCRAPE_PATH).length, 0, 'balance network failure fetch must not call the prepaid endpoint');
      });
      return 'balance network failure skips prepaid search and fetch without interrupting routing';
    },
  ],
];

await runChecks(checks, { note: 'none' });
