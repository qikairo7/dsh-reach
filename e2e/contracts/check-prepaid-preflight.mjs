#!/usr/bin/env node
import '../lib/offline-guard.mjs';
import { installDnsGuard } from '../lib/network-guard.mjs';
import { clearProviderUsage } from '../../src/quotaStore.ts';
import { equal, ok, runChecks } from '../../scripts/gates-lib.mjs';
import { mountPlugin } from './helpers/apply-host.mjs';

const FETCH_URL = 'https://example.com/prepaid-page';
const PREPAID_BODY = '# Prepaid page\n\nPrepaid page body with enough visible text for cloud policy validation and retrieval.';
const FALLBACK_BODY = '# Fallback page\n\nFallback page body with enough visible text for cloud policy validation and retrieval.';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const PREPAID_PROVIDERS = [
  {
    id: 'crawl4ai',
    keyRef: 'CRAWL4AI_API_KEY',
    key: 'synthetic-prepaid-key',
    balanceHost: 'api.crawl4ai.com',
    balancePath: '/v1/billing/balance',
    balancePayload: (balance) => ({
      allowance_mc: 0,
      billing_email: '',
      credit: Number(balance).toFixed(2),
      credit_mc: Math.round(Number(balance) * 1000),
      free: '0.00',
      free_mc: 0,
      free_period: '2026-12',
      has_card: false,
      plan: '',
      plan_cancels: false,
      plan_month_mc: 0,
      plan_name: '',
      plan_renews: '',
      recharge: {},
      spend_cap_mc: 0,
      spend_month: '0.00',
      spend_month_mc: 0,
      tier: 'community',
      topups: 0,
    }),
    balanceHeader: (key) => ['authorization', `Bearer ${key}`],
    searchHost: 'api.crawl4ai.com',
    searchPath: '/tools/search',
    searchPayload: () => ({
      rows: [{ title: 'Prepaid result', url: 'https://prepaid.example/result', snippet: 'prepaid snippet' }],
    }),
    fetchHost: 'api.crawl4ai.com',
    fetchPath: '/tools/scrape',
    fetchPayload: () => ({ data: { markdown: PREPAID_BODY } }),
    config: { crawl4aiEnabled: true },
  },
  {
    id: 'tinyfish',
    keyRef: 'TINYFISH_API_KEY',
    key: 'tinyfish-prepaid-key',
    balanceHost: 'agent.tinyfish.ai',
    balancePath: '/v1/wallet',
    balancePayload: (balance) => ({ available_balance: balance, currency: 'USD' }),
    balanceHeader: (key) => ['x-api-key', key],
    searchHost: 'api.search.tinyfish.ai',
    searchPath: '/',
    searchPayload: () => ({
      results: [{ title: 'Prepaid result', url: 'https://prepaid.example/result', snippet: 'prepaid snippet' }],
    }),
    fetchHost: 'api.fetch.tinyfish.ai',
    fetchPath: '/',
    fetchPayload: () => ({
      results: [
        {
          url: FETCH_URL,
          final_url: FETCH_URL,
          title: 'Prepaid page',
          text: PREPAID_BODY,
          format: 'markdown',
        },
      ],
      errors: [],
    }),
    config: {
      tinyfishEnabled: true,
      tinyfishBaseURL: 'https://api.search.tinyfish.ai',
      tinyfishFetchBaseURL: 'https://api.fetch.tinyfish.ai',
    },
  },
];

const defaultResponse = (url, method, provider) => {
  const parsed = new URL(url);
  if (parsed.hostname === provider.searchHost && parsed.pathname === provider.searchPath) {
    return json(provider.searchPayload());
  }
  if (parsed.hostname === provider.fetchHost && parsed.pathname === provider.fetchPath) {
    return json(provider.fetchPayload());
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
          markdown: FALLBACK_BODY,
          metadata: { url: FETCH_URL, statusCode: 200 },
        },
      });
    }
  }
  return json({ error: `unexpected ${method} ${parsed.pathname}` }, 599);
};

const config = (provider) => ({
  searchMode: 'fast',
  fetchMode: 'fast',
  intentRouting: false,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  fastPrimaryProvider: provider.id,
  fastMaxFallbacks: 0,
  defaultSearchOrder: [provider.id, 'firecrawl'],
  chineseSearchOrder: [provider.id, 'firecrawl'],
  fetchOrder: [provider.id, 'firecrawl'],
  cleanFetchOrder: [provider.id, 'firecrawl'],
  anysearchEnabled: false,
  keenableEnabled: false,
  tavilyEnabled: false,
  exaEnabled: false,
  firecrawlEnabled: true,
  crawl4aiEnabled: false,
  tinyfishEnabled: false,
  ...provider.config,
  zhihuEnabled: false,
  httpEnabled: false,
  cloudFetchEnabled: true,
  requestTimeoutMs: 1_000,
});

const withHarness = async ({ provider, keyed, balance }, run) => {
  const originalFetch = globalThis.fetch;
  const savedKey = process.env[provider.keyRef];
  delete process.env[provider.keyRef];
  const restoreDns = installDnsGuard([]);
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = String(init?.method ?? 'GET').toUpperCase();
    calls.push({ url, method, headers: new Headers(init?.headers), body: init?.body });
    const parsed = new URL(url);
    if (parsed.hostname === provider.balanceHost && parsed.pathname === provider.balancePath) {
      if (balance === 'network') throw new Error(`synthetic ${provider.id} balance network failure`);
      if (balance === 402 || balance === 429) return json({ error: 'no_credit' }, balance);
      return json(provider.balancePayload(balance));
    }
    return defaultResponse(url, method, provider);
  };
  clearProviderUsage(provider.id);
  clearProviderUsage('firecrawl');
  try {
    const { search, fetch } = mountPlugin({
      config: config(provider),
      credentials: {
        resolve: async (reference) => (keyed && String(reference).trim() === provider.keyRef ? { value: provider.key } : undefined),
      },
    });
    return await run({ search: search.get('auto'), fetch: fetch.get('auto'), calls });
  } finally {
    globalThis.fetch = originalFetch;
    restoreDns();
    if (savedKey === undefined) delete process.env[provider.keyRef];
    else process.env[provider.keyRef] = savedKey;
  }
};

const callsTo = (calls, pathname, hostname) =>
  calls.filter((call) => {
    const parsed = new URL(call.url);
    return parsed.pathname === pathname && (hostname === undefined || parsed.hostname === hostname);
  });

const providerCalls = (calls, provider, capability) =>
  capability === 'search'
    ? callsTo(calls, provider.searchPath, provider.searchHost)
    : callsTo(calls, provider.fetchPath, provider.fetchHost);

const balanceCalls = (calls, provider) => callsTo(calls, provider.balancePath, provider.balanceHost);

const checksFor = (provider) => [
  [
    `P1:${provider.id}`,
    async () => {
      await withHarness({ provider, keyed: true, balance: 12 }, async ({ search, fetch, calls }) => {
        const searchResult = await search.search({ query: 'prepaid balance search', maxResults: 3 });
        equal(searchResult.sources[0]?.url, 'https://prepaid.example/result', 'positive balance must use prepaid search');
        equal(balanceCalls(calls, provider).length, 1, 'prepaid search must check the official balance once');
        equal(providerCalls(calls, provider, 'search').length, 1, 'prepaid search must call the provider search endpoint');
        equal(callsTo(calls, '/v2/search').length, 0, 'prepaid search must not fall back when balance is positive');
        const [headerName, headerValue] = provider.balanceHeader(provider.key);
        equal(balanceCalls(calls, provider)[0]?.headers.get(headerName), headerValue, 'prepaid balance check must use the configured key');
        const beforeFetch = calls.length;
        const fetchResult = await fetch.fetch({ url: FETCH_URL });
        ok(fetchResult.body.content.includes('Prepaid page'), 'positive balance must use prepaid fetch');
        const fetchCalls = calls.slice(beforeFetch);
        equal(balanceCalls(fetchCalls, provider).length, 1, 'prepaid fetch must check the official balance once');
        equal(providerCalls(fetchCalls, provider, 'fetch').length, 1, 'prepaid fetch must call the provider fetch endpoint');
        equal(callsTo(fetchCalls, '/v2/scrape').length, 0, 'prepaid fetch must not fall back when balance is positive');
      });
      return 'positive prepaid balance allows search and fetch';
    },
  ],
  [
    `P2:${provider.id}`,
    async () => {
      await withHarness({ provider, keyed: true, balance: 0 }, async ({ search, fetch, calls }) => {
        const searchResult = await search.search({ query: 'zero balance search', maxResults: 3 });
        equal(searchResult.sources[0]?.url, 'https://fallback.example/result', 'zero balance search must use the next provider');
        equal(balanceCalls(calls, provider).length, 1, 'zero balance search must check the official balance once');
        equal(providerCalls(calls, provider, 'search').length, 0, 'zero balance search must not call the provider endpoint');
        equal(callsTo(calls, '/v2/search').length, 1, 'zero balance search must fall through to the next provider');
        const beforeFetch = calls.length;
        const fetchResult = await fetch.fetch({ url: FETCH_URL });
        ok(fetchResult.body.content.includes('Fallback page'), 'zero balance fetch must use the next provider');
        const fetchCalls = calls.slice(beforeFetch);
        equal(balanceCalls(fetchCalls, provider).length, 1, 'zero balance fetch must check the official balance once');
        equal(providerCalls(fetchCalls, provider, 'fetch').length, 0, 'zero balance fetch must not call the provider endpoint');
        equal(callsTo(fetchCalls, '/v2/scrape').length, 1, 'zero balance fetch must fall through to the next provider');
      });
      return 'zero balance skips prepaid search and fetch';
    },
  ],
  [
    `P3:${provider.id}`,
    async () => {
      for (const status of [402, 429]) {
        await withHarness({ provider, keyed: true, balance: status }, async ({ search, calls }) => {
          const searchResult = await search.search({ query: 'no credit search', maxResults: 3 });
          equal(searchResult.sources[0]?.url, 'https://fallback.example/result', `${status} search must use the next provider`);
          equal(balanceCalls(calls, provider).length, 1, `${status} search must check the official balance once`);
          equal(providerCalls(calls, provider, 'search').length, 0, `${status} search must not call the provider endpoint`);
        });
        await withHarness({ provider, keyed: true, balance: status }, async ({ fetch, calls }) => {
          const fetchResult = await fetch.fetch({ url: FETCH_URL });
          ok(fetchResult.body.content.includes('Fallback page'), `${status} fetch must use the next provider`);
          equal(balanceCalls(calls, provider).length, 1, `${status} fetch must check the official balance once`);
          equal(providerCalls(calls, provider, 'fetch').length, 0, `${status} fetch must not call the provider endpoint`);
        });
      }
      return '402 and 429 balance failures skip prepaid search and fetch';
    },
  ],
  [
    `P4:${provider.id}`,
    async () => {
      await withHarness({ provider, keyed: false, balance: 12 }, async ({ search, fetch, calls }) => {
        const searchResult = await search.search({ query: 'missing key search', maxResults: 3 });
        equal(searchResult.sources[0]?.url, 'https://fallback.example/result', 'missing key search must use the next provider');
        const fetchResult = await fetch.fetch({ url: FETCH_URL });
        ok(fetchResult.body.content.includes('Fallback page'), 'missing key fetch must use the next provider');
        equal(balanceCalls(calls, provider).length, 0, 'missing key must not send any balance request');
        ok(
          callsTo(calls, '/v2/search').length === 1 && callsTo(calls, '/v2/scrape').length === 1,
          'missing key must fall through both paths',
        );
      });
      return 'missing key skips prepaid search and fetch without a request';
    },
  ],
  [
    `P5:${provider.id}`,
    async () => {
      await withHarness({ provider, keyed: true, balance: 'network' }, async ({ search, calls }) => {
        const searchResult = await search.search({ query: 'network failure search', maxResults: 3 });
        equal(searchResult.sources[0]?.url, 'https://fallback.example/result', 'balance network failure search must use the next provider');
        equal(balanceCalls(calls, provider).length, 1, 'balance network failure search must try the official balance once');
        equal(providerCalls(calls, provider, 'search').length, 0, 'balance network failure search must not call the provider endpoint');
      });
      await withHarness({ provider, keyed: true, balance: 'network' }, async ({ fetch, calls }) => {
        const fetchResult = await fetch.fetch({ url: FETCH_URL });
        ok(fetchResult.body.content.includes('Fallback page'), 'balance network failure fetch must use the next provider');
        equal(balanceCalls(calls, provider).length, 1, 'balance network failure fetch must try the official balance once');
        equal(providerCalls(calls, provider, 'fetch').length, 0, 'balance network failure fetch must not call the provider endpoint');
      });
      return 'balance network failure skips prepaid search and fetch without interrupting routing';
    },
  ],
];

const checks = PREPAID_PROVIDERS.flatMap(checksFor);

await runChecks(checks, { note: 'none' });
