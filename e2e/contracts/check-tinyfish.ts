#!/usr/bin/env node

import assert from 'node:assert/strict';

import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';

import { CLOUD_FETCH_PROVIDERS, CloudFetchGuard } from '../../src/cloudPolicy.ts';
import type { KeyResolver } from '../../src/credentials.ts';
import { classifyFailure, failureStatus } from '../../src/errors.ts';
import { FreeBudgetGuard } from '../../src/freeBudget.ts';
import { createProviders } from '../../src/index.ts';
import type { AttemptContext } from '../../src/providerRunner.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../../src/providers/router.ts';
import { TinyFishProvider } from '../../src/providers/tinyfish.ts';
import { fetchProviderQuota } from '../../src/quota.ts';
import { resolveSettings } from '../../src/settings.ts';
import { createInvariantRegistry, equal, ok, runChecks, withRecordingFetch } from '../../scripts/gates-lib.ts';
import { mountPlugin } from './helpers/apply-host.ts';

const { invariant, asEntries } = createInvariantRegistry();

type TestSettings = ReturnType<Parameters<typeof createProviders>[0]['settings']>;
type FetchRegistry = ConstructorParameters<typeof AutoFetchProvider>[0]['providers'];
type CloudRequest = { url: string };
type SearchRequestWithAccess = { query: string; freeAccess?: string };

interface QuotaReading {
  remaining: number;
  currency?: string;
  freeEligible?: boolean;
  access?: string;
  reason: string;
}

const KEY_REF = 'TINYFISH_API_KEY';
const KEY = ['tinyfish', 'gate', 'key'].join('-');
const SEARCH_URL = 'https://api.search.tinyfish.ai';
const FETCH_URL = 'https://api.fetch.tinyfish.ai';
const FETCH_TARGET = 'https://example.com/';

const settingsWith = (overrides: Record<string, unknown> = {}): TestSettings =>
  resolveSettings({
    tinyfishEnabled: true,
    tinyfishApiKeyEnv: KEY_REF,
    tinyfishBaseURL: SEARCH_URL,
    tinyfishFetchBaseURL: FETCH_URL,
    requestTimeoutMs: 5_000,
    maxSnippetChars: 400,
    maxFetchChars: 20_000,
    ...overrides,
  }) as TestSettings;

const keyResolver = (resolve: (reference: string | undefined) => Promise<string | undefined>): KeyResolver =>
  Object.assign(resolve, {
    all: async (reference: string | undefined) => {
      const value = await resolve(reference);
      return value === undefined ? [] : [value];
    },
  });
const withKey = keyResolver(async (reference) => (reference === KEY_REF ? KEY : undefined));
const withoutKey = keyResolver(async () => undefined);

const errorCode = (error: unknown): string | undefined => {
  if (!(error instanceof Error) || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
};

function ensure(condition: unknown, message: string): asserts condition {
  ok(condition, message);
}

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const headerOf = (headers: RequestInit['headers'], name: string): string | undefined => {
  if (headers === undefined || headers instanceof Headers || Array.isArray(headers)) return undefined;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return String(value);
  }
  return undefined;
};

const OPERATIONS: readonly ('search' | 'fetch')[] = ['search', 'fetch'];

const searchPayload = {
  query: 'deepseek harness 最新新闻',
  results: [
    {
      position: 1,
      site_name: 'example.com',
      title: 'Example result',
      snippet: 'TinyFish snippet text',
      url: 'https://example.com/result',
      date: '2026-12-15',
    },
    {
      position: 2,
      site_name: 'docs.example',
      title: 'Second result',
      snippet: 'Second snippet',
      url: 'https://docs.example/result',
    },
  ],
  total_results: 2,
  page: 0,
};

const fetchPayload = {
  results: [
    {
      url: FETCH_TARGET,
      final_url: 'https://example.com/final',
      title: 'Example Domain',
      text: '# Example\n\n' + 'TinyFish body text. '.repeat(50),
      format: 'markdown',
      latency_ms: 12,
    },
  ],
  errors: [],
};

const tinyfishMockResponse = (url: string): Response => {
  const { origin } = new URL(url);
  if (origin === SEARCH_URL) return jsonResponse(searchPayload);
  if (origin === FETCH_URL) return jsonResponse(fetchPayload);
  throw new Error(`unexpected TinyFish origin: ${origin}`);
};

invariant('C572', async () => {
  const settings = settingsWith();
  const provider = new TinyFishProvider({ settings: () => settings, resolveKey: withKey });
  equal(provider.id, 'tinyfish', 'provider id');
  equal(provider.title, 'TinyFish', 'provider title');
  ok(provider.description.en.length > 0 && provider.description.zh.length > 0, 'provider descriptions');
  equal(provider.available(), true, 'provider available');
  equal(await provider.ready(), true, 'provider ready with key');

  const run = await withRecordingFetch(
    async () => {
      const searched = await provider.search(
        { query: 'deepseek harness site:example.com after:2026-01-01 before:2026-12-31 lang:zh 最新新闻', maxResults: 5 },
        undefined,
      );
      const fetched = await provider.fetch({ url: FETCH_TARGET }, undefined);
      return { searched, fetched };
    },
    {
      responder: (url) => tinyfishMockResponse(url),
    },
  );

  equal(run.calls.length, 2, 'search and fetch call count');
  const [searchCall, fetchCall] = run.calls;
  const searchURL = new URL(searchCall.url);
  equal(searchURL.origin, SEARCH_URL, 'search origin');
  equal(searchCall.method, 'GET', 'search method');
  equal(headerOf(searchCall.headers, 'x-api-key'), KEY, 'search X-API-Key');
  equal(headerOf(searchCall.headers, 'authorization'), undefined, 'search must not use Authorization');
  equal(searchURL.searchParams.get('query'), 'deepseek harness 最新新闻', 'search query');
  equal(searchURL.searchParams.get('include_domains'), 'example.com', 'include_domains');
  equal(searchURL.searchParams.get('language'), 'zh', 'language');
  equal(searchURL.searchParams.get('after_date'), '2026-01-01', 'after_date');
  equal(searchURL.searchParams.get('before_date'), '2026-12-31', 'before_date');
  equal(searchURL.searchParams.get('domain_type'), 'news', 'domain_type');

  const searchResult = run.value.searched;
  equal(searchResult.sources.length, 2, 'mapped search source count');
  equal(searchResult.sources[0].url, 'https://example.com/result', 'mapped search url');
  equal(searchResult.sources[0].title, 'Example result', 'mapped search title');
  equal(searchResult.sources[0].snippet, 'TinyFish snippet text', 'mapped search snippet');
  equal(searchResult.sources[0].summary, 'TinyFish snippet text', 'mapped search summary');
  equal(searchResult.sources[0].publishedAt, '2026-12-15', 'mapped search date');
  equal(searchResult.truncated, false, 'mapped search truncated');

  const fetchURL = new URL(fetchCall.url);
  equal(fetchURL.origin, FETCH_URL, 'fetch origin');
  equal(fetchCall.method, 'POST', 'fetch method');
  equal(headerOf(fetchCall.headers, 'x-api-key'), KEY, 'fetch X-API-Key');
  equal(headerOf(fetchCall.headers, 'authorization'), undefined, 'fetch must not use Authorization');
  assert.deepEqual(fetchCall.body, { urls: [FETCH_TARGET], format: 'markdown' }, 'fetch request body');

  const fetched = run.value.fetched;
  equal(fetched.url, 'https://example.com/final', 'fetch final URL');
  equal(fetched.statusCode, 200, 'fetch status code');
  equal(fetched.body.kind, 'text', 'fetch body kind');
  ok(fetched.body.content.includes('# Example'), 'fetch body content');
  equal(fetched.truncated, false, 'fetch truncated');

  const tiny = settingsWith({ maxFetchChars: 24 });
  const truncated = await withRecordingFetch(
    () => new TinyFishProvider({ settings: () => tiny, resolveKey: withKey }).fetch({ url: FETCH_TARGET }),
    {
      responder: () => jsonResponse(fetchPayload),
    },
  );
  equal(truncated.value.truncated, true, 'fetch truncation flag');
  equal(truncated.value.body.content.length, 24, 'fetch truncation length');
});

invariant('C573', async () => {
  const provider = new TinyFishProvider({ settings: settingsWith, resolveKey: withoutKey });
  equal(provider.available(), true, 'available without key');
  equal(await provider.ready(), false, 'ready without key');

  const noWire = await withRecordingFetch(async () => {
    for (const operation of OPERATIONS) {
      let failure: unknown;
      try {
        if (operation === 'search') await provider.search({ query: 'no key' });
        else await provider.fetch({ url: FETCH_TARGET });
      } catch (error) {
        failure = error;
      }
      equal(errorCode(failure), 'WEB_PROVIDER_CREDENTIAL_MISSING', `${operation} missing key code`);
      ensure(failure instanceof Error, `${operation} missing key must reject`);
      equal(failure.message.includes('TinyFish API key'), true, `${operation} missing key message`);
    }
  });
  equal(noWire.calls.length, 0, 'missing key must not send a request');

  const settings = () =>
    settingsWith({
      searchMode: 'fast',
      intentRouting: false,
      officialDocsEnabled: false,
      newsFreshnessEnabled: false,
      enrichEnabled: false,
      httpEnabled: false,
      qualityExcludedProviders: ['anysearch', 'keenable', 'zhihu', 'zhihu-site', 'exa', 'tavily', 'firecrawl', 'crawl4ai'],
      defaultSearchOrder: 'tinyfish',
      chineseSearchOrder: 'tinyfish',
      fetchOrder: 'tinyfish',
      cleanFetchOrder: 'tinyfish',
      fastMaxFallbacks: 0,
    });
  const providers = createProviders({ settings, resolveKey: withoutKey });
  const search = new AutoSearchProvider({ settings, providers });
  const fetch = new AutoFetchProvider({ settings, providers: providers as FetchRegistry });
  const autoNoWire = await withRecordingFetch(async () => {
    let searchFailure;
    let fetchFailure;
    try {
      await search.search({ query: 'no key' });
    } catch (error) {
      searchFailure = error;
    }
    try {
      await fetch.fetch({ url: FETCH_TARGET });
    } catch (error) {
      fetchFailure = error;
    }
    return { searchFailure, fetchFailure };
  });
  equal(autoNoWire.calls.length, 0, 'auto routing without key must not send a request');
  equal(errorCode(autoNoWire.value.searchFailure), 'WEB_PROVIDER_UNAVAILABLE', 'auto search without key');
  equal(errorCode(autoNoWire.value.fetchFailure), 'WEB_PROVIDER_UNAVAILABLE', 'auto fetch without key');
});

invariant('C574', async () => {
  const provider = new TinyFishProvider({ settings: settingsWith, resolveKey: withKey });
  const rows: Array<[number, { error: { code: string; message: string; details?: { reason: string } } }]> = [
    [402, { error: { code: 'INSUFFICIENT_CREDITS', message: 'Daily free allowance used and wallet is empty' } }],
    [
      429,
      {
        error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Daily free allowance exhausted', details: { reason: 'free_allowance_exhausted' } },
      },
    ],
  ];
  for (const [status, body] of rows) {
    for (const operation of OPERATIONS) {
      const run = await withRecordingFetch(
        async () => {
          try {
            if (operation === 'search') await provider.search({ query: 'quota probe' });
            else await provider.fetch({ url: FETCH_TARGET });
          } catch (error) {
            return error;
          }
          return undefined;
        },
        { responder: () => jsonResponse({ error: { ...body.error, message: body.error.message + ' ' + KEY } }, status) },
      );
      const error = run.value;
      ensure(error instanceof Error, `${operation} HTTP ${status} must reject`);
      equal(classifyFailure(error), 'quota', `${operation} HTTP ${status} failure class`);
      equal(failureStatus(error), status, `${operation} HTTP ${status} failure status`);
      if (status === 429) equal(errorCode(error), 'WEB_RATE_LIMITED', `${operation} HTTP 429 code`);
      else equal(errorCode(error), 'WEB_PROVIDER_ERROR', `${operation} HTTP 402 code`);
      equal(run.calls.length, 1, `${operation} HTTP ${status} must not retry`);
      ok(error.message.includes('HTTP ' + status), `${operation} retains the structured HTTP status`);
      ok(
        status === 402 ? /credits or quota/iu.test(error.message) : /rate limited/iu.test(error.message),
        `${operation} HTTP ${status} recovery guidance`,
      );
      ok(
        !error.message.includes(body.error.message) && !error.message.includes(KEY),
        `${operation} HTTP ${status} must not repeat an upstream message or key`,
      );
    }
  }

  const malformed = await withRecordingFetch(
    async () => {
      try {
        await provider.search({ query: 'bad shape' });
      } catch (error) {
        return error;
      }
      return undefined;
    },
    { responder: () => jsonResponse({ results: 'nope' }) },
  );
  equal(errorCode(malformed.value), 'WEB_INVALID_RESPONSE', 'malformed search response code');

  const perUrlError = await withRecordingFetch(
    async () => {
      try {
        await provider.fetch({ url: FETCH_TARGET });
      } catch (error) {
        return error;
      }
      return undefined;
    },
    {
      responder: () =>
        jsonResponse({
          results: [],
          errors: [{ url: FETCH_TARGET, error: 'bot_blocked' }],
          request_id: 'req-tinyfish-1',
        }),
    },
  );
  equal(errorCode(perUrlError.value), 'WEB_BLOCKED_URL', 'a target refusal stops fallback');
  ensure(perUrlError.value instanceof Error, 'per-URL error must reject');
  ok(perUrlError.value.message.includes('target site blocked'), 'a safe description must identify the site refusal');
  ok(!perUrlError.value.message.includes('bot_blocked'), 'upstream error fields must stay private');
  ok(!perUrlError.value.message.includes('req-tinyfish-1'), 'untrusted per-URL request id must remain private');

  const emptyFetch = await withRecordingFetch(
    async () => {
      try {
        await provider.fetch({ url: FETCH_TARGET });
      } catch (error) {
        return error;
      }
      return undefined;
    },
    { responder: () => jsonResponse({ results: [{ url: FETCH_TARGET, text: null }], errors: [] }) },
  );
  equal(errorCode(emptyFetch.value), 'WEB_INVALID_RESPONSE', 'missing fetch text code');
});

invariant('C575', async () => {
  equal(CLOUD_FETCH_PROVIDERS.has('tinyfish'), true, 'TinyFish must be a cloud fetch provider');
  equal(CLOUD_FETCH_PROVIDERS.has('firecrawl'), true, 'Firecrawl cloud fetch reference');
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const enabled = new CloudFetchGuard<CloudRequest, WebFetchResult>({ settings: () => ({ tinyfish: { fetchEnabled: true } }), lookup });
  const context = (url: string): AttemptContext<CloudRequest> => ({
    provider: 'tinyfish',
    capability: 'fetch',
    request: { url },
    settings: resolveSettings({}),
  });
  const publicDecision = await enabled.begin(context(FETCH_TARGET));
  ensure('permit' in publicDecision, 'public TinyFish fetch must be admitted');
  equal((publicDecision.permit.state as { cloud?: boolean } | undefined)?.cloud, true, 'cloud permit state');
  const privateDecision = await enabled.begin(context('http://127.0.0.1/private'));
  ensure('skip' in privateDecision, 'private TinyFish fetch must be skipped');
  ok(/127\.0\.0\.1/u.test(privateDecision.skip), 'private refusal must name the address');
  const signedDecision = await enabled.begin(context('https://example.com/?token=fixture'));
  ensure('skip' in signedDecision, 'signed TinyFish fetch must be skipped');
  const disabled = new CloudFetchGuard<CloudRequest, WebFetchResult>({ settings: () => ({ tinyfish: { fetchEnabled: false } }), lookup });
  const offDecision = await disabled.begin(context(FETCH_TARGET));
  ensure('skip' in offDecision, 'disabling TinyFish fetch must skip it');
  const committed = await enabled.commit(
    publicDecision.permit,
    {
      url: FETCH_TARGET,
      statusCode: 200,
      body: { kind: 'text', content: 'A public page with enough visible text for cloud policy.' },
      truncated: false,
    },
    context(FETCH_TARGET),
  );
  equal(committed.statusCode, 200, 'public TinyFish commit');
  await assert.rejects(
    () =>
      enabled.commit(
        publicDecision.permit,
        {
          url: 'http://127.0.0.1/private',
          statusCode: 200,
          body: { kind: 'text', content: 'A redirected private page with enough visible text.' },
          truncated: false,
        },
        context(FETCH_TARGET),
      ),
    (error) => errorCode(error) === 'WEB_PRIVATE_URL' || errorCode(error) === 'WEB_BLOCKED_URL',
    'TinyFish result URL must stay under cloud policy',
  );
});

invariant('C576', async () => {
  const guard = new FreeBudgetGuard<SearchRequestWithAccess>({
    settings: () => ({ requestTimeoutMs: 1_000, breakerCooldownMs: 300_000 }),
    clock: Date.now,
  });
  const decision = await guard.begin({
    provider: 'tinyfish',
    capability: 'search',
    request: { query: 'free probe' },
    settings: resolveSettings({}),
  });
  ensure('permit' in decision, 'TinyFish must be admitted on the keyed route');
  equal(decision.request?.freeAccess, 'keyed', 'TinyFish must use its key without a wallet preflight');
  assert.deepEqual(decision.permit.state, { provider: 'tinyfish', access: 'keyed' });
});

invariant('C577', async () => {
  const run = await withRecordingFetch(
    () =>
      fetchProviderQuota('tinyfish', {
        settings: settingsWith,
        resolveKey: withKey,
        providers: undefined,
        cacheTtlMs: 0,
      }),
    {
      responder: () =>
        jsonResponse({
          available_balance: '21.44',
          currency: 'USD',
          as_of: '2026-12-16T00:00:00.000Z',
          auto_reload: null,
          pending_top_up: null,
          rates: null,
        }),
    },
  );
  equal(run.calls.length, 1, 'quota read request count');
  equal(run.calls[0].url, 'https://agent.tinyfish.ai/v1/wallet', 'wallet endpoint');
  equal(run.calls[0].method, 'GET', 'wallet method');
  equal(headerOf(run.calls[0].headers, 'x-api-key'), KEY, 'wallet X-API-Key');
  const reading = run.value as QuotaReading;
  equal(reading.remaining, 21.44, 'wallet remaining');
  equal(reading.currency, 'usd', 'wallet currency');
  equal(reading.freeEligible, false, 'wallet balance is not free allowance proof');
  equal(reading.access, 'keyed', 'positive wallet balance must not determine eligibility');
  ok(/allowance/u.test(reading.reason), 'wallet quota must distinguish balance from the free allowance');
  const zeroRun = await withRecordingFetch(
    () =>
      fetchProviderQuota('tinyfish', {
        settings: settingsWith,
        resolveKey: withKey,
        providers: undefined,
        cacheTtlMs: 0,
      }),
    {
      responder: () => jsonResponse({ available_balance: '0', currency: 'USD' }),
    },
  );
  const zeroReading = zeroRun.value as QuotaReading;
  equal(zeroReading.remaining, 0, 'zero wallet remaining');
  equal(zeroReading.access, 'keyed', 'zero wallet balance must not block a configured key');
  ok(/allowance/u.test(zeroReading.reason), 'zero wallet balance must not be presented as exhausted allowance');
});

invariant('C578', async () => {
  const settings = () =>
    settingsWith({
      searchMode: 'fast',
      intentRouting: false,
      officialDocsEnabled: false,
      newsFreshnessEnabled: false,
      enrichEnabled: false,
      httpEnabled: false,
      qualityExcludedProviders: ['anysearch', 'keenable', 'zhihu', 'zhihu-site', 'exa', 'tavily', 'firecrawl', 'crawl4ai'],
      defaultSearchOrder: 'tinyfish',
      chineseSearchOrder: 'tinyfish',
      fetchOrder: 'tinyfish',
      cleanFetchOrder: 'tinyfish',
      fastMaxFallbacks: 0,
    });
  const providers = createProviders({ settings, resolveKey: withKey });
  const search = new AutoSearchProvider({ settings, providers });
  const fetch = new AutoFetchProvider({ settings, providers: providers as FetchRegistry });
  const run = await withRecordingFetch(
    async () => {
      const searched = await search.search({ query: 'deepseek harness' });
      const fetched = await fetch.fetch({ url: FETCH_TARGET });
      return { searched, fetched };
    },
    {
      responder: (url) => {
        if (url === 'https://agent.tinyfish.ai/v1/wallet') {
          return jsonResponse({ available_balance: '21.44', currency: 'USD' });
        }
        return tinyfishMockResponse(url);
      },
    },
  );
  equal(run.calls.length, 2, 'one search and one fetch without reading the wallet');
  equal(new URL(run.calls[0].url).origin, SEARCH_URL, 'auto search origin');
  equal(new URL(run.calls[1].url).origin, FETCH_URL, 'auto fetch origin');
  equal(headerOf(run.calls[0].headers, 'x-api-key'), KEY, 'auto search X-API-Key');
  equal(headerOf(run.calls[1].headers, 'x-api-key'), KEY, 'auto fetch X-API-Key');
  equal(run.value.searched.sources[0]?.url, 'https://example.com/result', 'auto search parsed source');
  equal(run.value.fetched.url, 'https://example.com/final', 'auto fetch parsed final URL');
});

invariant('C588', async () => {
  const target = 'https://93.184.216.34/start';
  const { fetch } = mountPlugin({
    config: { tinyfishEnabled: true, httpEnabled: false, fetchOrder: 'tinyfish', fetchMode: 'fast' },
    credentials: { resolve: async () => ({ value: KEY }) },
  });
  const auto = fetch.get('auto');
  assert.ok(auto !== undefined && auto.fetch !== undefined, 'auto fetch provider 必须注册');
  const autoFetch = auto.fetch.bind(auto);
  const fetchPage = () => autoFetch({ url: target });
  const publicURL = 'https://93.184.216.34/final';
  for (const finalURL of [publicURL, 'https://127.0.0.1/final']) {
    const run = await withRecordingFetch(
      async () => {
        if (finalURL === publicURL) equal((await fetchPage()).url, publicURL, 'public TinyFish final URL');
        else await assert.rejects(fetchPage, { code: 'WEB_PRIVATE_URL' }, 'private TinyFish final URL');
      },
      {
        responder: (url) => {
          if (url === 'https://agent.tinyfish.ai/v1/wallet') return jsonResponse({ available_balance: '21.44', currency: 'USD' });
          return jsonResponse({ ...fetchPayload, results: [{ ...fetchPayload.results[0], url: target, final_url: finalURL }] });
        },
      },
    );
    equal(run.calls.length, 1, 'no wallet lookup before a public or rejected result');
    const requests = run.calls.filter((call) => new URL(call.url).origin === FETCH_URL);
    equal(requests.length, 1, 'one TinyFish fetch before checking the final URL');
    assert.ok(requests[0].body !== undefined, 'TinyFish fetch must send a JSON body');
    assert.deepEqual(requests[0].body.urls, [target]);
  }
});

invariant('C591', async () => {
  const searchResponse = tinyfishMockResponse(`${SEARCH_URL}/search?query=probe`);
  equal(searchResponse.status, 200, 'search mock status');
  assert.deepEqual(await searchResponse.json(), searchPayload, 'search mock payload');
  const fetchResponse = tinyfishMockResponse(`${FETCH_URL}/`);
  equal(fetchResponse.status, 200, 'fetch mock status');
  assert.deepEqual(await fetchResponse.json(), fetchPayload, 'fetch mock payload');

  for (const url of [
    'https://api.search.tinyfish.ai.evil.example/search',
    'https://api.fetch.tinyfish.ai.evil.example/',
    'http://api.search.tinyfish.ai/search',
    'https://api.fetch.tinyfish.ai:444/',
    'https://example.com/',
  ]) {
    assert.throws(() => tinyfishMockResponse(url), /unexpected TinyFish origin/u, `unexpected TinyFish origin: ${url}`);
  }
});

await runChecks(asEntries(), { failure: 'full' });
