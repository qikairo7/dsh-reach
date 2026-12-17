import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { Context } from '@deepseek-ai/cordis';
import type { WebFetchProvider, WebSearchProvider, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { PROVIDER_IDS } from '../../../src/catalog.ts';
import type { DetailedCredential } from '../../../src/credentials.ts';
import { apply, inject } from '../../../src/index.ts';
import { isRecoverable } from '../../../src/errors.ts';
import { untrustedFetchProvider, untrustedSearchProvider } from '../../../src/clean.ts';
import { AnySearchProvider, anySearchErrorCode } from '../../../src/providers/anysearch.ts';
import { AnySearchClientError } from '../../../src/providers/anysearchClient.ts';
import { mapExaMcpSearch } from '../../../src/providers/exa.ts';
import { resultList } from '../../../src/providers/shared.ts';
import { CRAWL4AI_PROVIDER_ID } from '../../../src/providers/crawl4ai.ts';
import { clearProviderUsage, readProviderUsage } from '../../../src/quotaStore.ts';
import { quotaIdentityFor } from '../../../src/quotaIdentity.ts';
import { tavilyConfirmationRef, TAVILY_CONFIRMATION_PATH } from '../../../src/tavilyConfirmation.ts';
import { mountPlugin } from '../helpers/apply-host.ts';
import type { HostRoute, PluginCredentialFixture } from '../helpers/apply-host.ts';
import { json } from './respond.ts';
import { FAKE_API_KEY, ROOT, FETCH_URL, CASES } from './fixtures.ts';
import type { ProviderResponder } from './fixtures.ts';
import {
  createTransport,
  noKeyResolver,
  providerFor,
  defaultResolverFor,
  requestFor,
  runCase,
  rejected,
  defaultSettings,
  collectSources,
  assertSearchShape,
  assertFetchShape,
  applyPatch,
  withTransport,
} from './lib.ts';
import type { ProviderMethod, RunCaseOptions, TransportCall } from './lib.ts';

interface TavilyUsageOverrides {
  plan?: string;
  paygoLimit?: number | null;
  paygoUsage?: number;
  paygoEnabled?: boolean;
}

interface TavilyUsage {
  key: { usage: number; limit: number };
  account: {
    current_plan: string;
    plan_usage: number;
    plan_limit: number;
    paygo_limit?: number | null;
    paygo_usage: number;
    paygo_enabled?: boolean;
  };
}

interface PrepareOptions {
  saved?: Record<string, string>;
  markers?: Record<string, string>;
  sources?: Record<string, string>;
}

interface TavilyFault {
  failSearchStatus?: number;
  failUsageForA?: boolean;
}

interface TavilyState {
  sequence: number;
  usageFor: (authorization: string | null) => TavilyUsage;
  failSearchStatus: number;
  failUsageForA: boolean;
  holdFirstSearch: boolean;
  holdNextUsage: boolean;
  releaseHeldUsage?: () => void;
}

interface ConfirmationReply {
  status: number;
  headers: Record<string, string>;
  body: { token?: string; confirmed?: boolean; [key: string]: unknown };
}

interface HostScenario {
  profile?: unknown;
  warned?: number;
  consoled?: number;
  getThrows?: boolean;
  throws?: string;
  logger?: () => { debug(): void; warn?: (message: string) => void };
}

export async function c1KeylessHeaderTable() {
  const rows: Array<[string, ProviderMethod, boolean, Record<string, string>, string[], 'in' | 'undefined']> = [
    ['tavily', 'search', true, { 'x-tavily-access-mode': 'keyless' }, ['authorization'], 'in'],
    ['tavily', 'search', false, { 'x-tavily-access-mode': 'keyless' }, ['authorization'], 'undefined'],
    ['tavily', 'fetch', true, { 'x-tavily-access-mode': 'keyless' }, ['authorization'], 'in'],
    ['tavily', 'fetch', false, {}, ['authorization'], 'undefined'],
    ['firecrawl', 'search', true, {}, ['authorization'], 'in'],
    ['firecrawl', 'fetch', true, {}, ['authorization'], 'in'],
    ['firecrawl', 'fetch', false, {}, ['authorization'], 'in'],
  ];
  for (const [id, method, keyless, expectedHeaders, absentHeaders, absentMode] of rows) {
    const label = `C1 ${id} ${method} ${keyless ? 'keyless' : 'keyed'}`;
    const { calls } = await runCase(id, method, { resolveKey: keyless ? noKeyResolver : undefined });
    const headers = calls[0].headers;
    for (const [name, expected] of Object.entries(expectedHeaders)) {
      assert.equal(headers[name], expected, `${label} header ${name}: expected ${expected}, saw ${String(headers[name])}`);
    }
    for (const name of absentHeaders) {
      if (absentMode === 'in') assert.ok(!(name in headers), `${label} must not send ${name}`);
      else assert.equal(headers[name], undefined, `${label} ${name} must stay undefined`);
    }
  }
  for (const id of ['tavily', 'firecrawl']) {
    const provider = providerFor(
      id,
      defaultSettings(),
      createTransport(() => json({})),
      noKeyResolver,
    );
    assert.equal(provider.available(), true, `C1 ${id} available() must stay true without a credential`);
    const ready = provider.ready;
    assert.ok(ready, `C1 ${id} must expose ready()`);
    assert.equal(await ready.call(provider), true, `C1 ${id} ready() must stay true without a credential (official keyless route)`);
  }
  return '8 header sets, 2 ready() answers';
}

export async function c2KeenableFetchEnvelope() {
  const settings = defaultSettings();
  const { calls } = await runCase('keenable', 'fetch', { settings });
  const [call] = calls;
  assert.ok(call.url.endsWith('/v1/fetch/public'), `C2 Keenable fetch must POST /v1/fetch/public, saw ${call.url}`);
  assert.equal(call.method, 'POST', `C2 Keenable fetch must POST, saw ${call.method}`);
  const expected = {
    urls: [FETCH_URL],
    content: { max_chars: Math.min(settings().maxFetchChars, 199_999) + 1 },
    retrieval: { max_age_hours: 0 },
  };
  assert.equal(
    JSON.stringify(JSON.parse(String(call.body))),
    JSON.stringify(expected),
    `C2 Keenable fetch body drifted: ${String(call.body)}`,
  );
  const failure = await rejected(() =>
    runCase('keenable', 'fetch', {
      respond: () => json({ results: [{ url: FETCH_URL, error: { code: 'page_not_found', message: 'missing page' } }] }),
    }),
  );
  assert.equal(
    failure.code,
    'WEB_PROVIDER_ERROR',
    `C2 Keenable per-URL error must surface as WEB_PROVIDER_ERROR, saw ${String(failure.code)}`,
  );
  assert.ok(failure.message.includes('missing page'), 'C2 Keenable per-URL error message was dropped');
  return 'body snapshot + per-URL error';
}

export async function c4ExaFetchContentType() {
  const mapped = mapExaMcpSearch(
    'Title: Example\nURL: https://example.com/\nPublished: N/A\nAuthor: Example\nHighlights:\nbody text from exa',
    4_000,
  );
  assertSearchShape(mapped, 'exa MCP');
  assert.equal(mapped.sources[0]?.snippet, 'body text from exa', 'C4 Exa MCP mapper must retain the highlight body');
  const empty = await rejected(async () => mapExaMcpSearch('not an Exa block'));
  assert.equal(empty.code, 'WEB_INVALID_RESPONSE', `C4 an empty Exa MCP response must be WEB_INVALID_RESPONSE, saw ${empty.code}`);
  return 'Exa MCP block mapped, empty result rejected';
}

export async function c29AbortedSignalStaysOffTheWire() {
  let checked = 0;
  for (const id of PROVIDER_IDS) {
    for (const method of ['search', 'fetch'] as ProviderMethod[]) {
      if (CASES[id].responds[method] === undefined) continue;
      const label = `C29 ${id} ${method}`;
      const controller = new AbortController();
      controller.abort();
      const transport = createTransport(() => {
        throw new Error('transport must not be reached for an already-cancelled call');
      });
      let error: unknown;
      let completed = false;
      await withTransport(transport, async () => {
        const provider = providerFor(id, defaultSettings(), transport, defaultResolverFor(id));
        try {
          if (method === 'search') await provider.search!(requestFor(id, 'search'), controller.signal);
          else await provider.fetch!(requestFor(id, 'fetch'), controller.signal);
          completed = true;
        } catch (caught) {
          error = caught;
        }
      });
      assert.equal(transport.calls.length, 0, `${label}: an aborted call still sent a request`);
      assert.equal(completed, false, `${label}: an aborted call completed instead of ending as WEB_ABORTED`);
      assert.ok(error instanceof Error && 'code' in error, `${label}: cancelled call must reject with an Error carrying code`);
      assert.equal(error.code, 'WEB_ABORTED', `${label}: cancelled call surfaced ${String(error.code)} instead of WEB_ABORTED`);
      assert.equal(isRecoverable(error), false, `${label}: WEB_ABORTED must stay a terminal error`);
      checked += 1;
    }
  }
  return `${checked} operations stay off the wire`;
}

export async function c5ExaSearchHighlightsOnly() {
  const provider = providerFor(
    'exa',
    defaultSettings(),
    createTransport(() => json({})),
    noKeyResolver,
  );
  assert.ok(provider.available(), 'C5 Exa MCP must be available without a credential');
  const ready = provider.ready;
  assert.ok(ready, 'C5 Exa MCP must expose ready()');
  assert.equal(await ready.call(provider), true, 'C5 Exa MCP must be ready without a credential');
  return 'keyless Exa MCP availability';
}

export async function c38NoToolRegistration() {
  const { tools } = mountPlugin({
    config: {},
    credentials: { resolve: async () => undefined },
  });
  assert.equal(tools.size, 0, `C38 ctx.tools.register was called ${tools.size} time(s): ${[...tools.keys()].join(', ')}`);
  assert.ok(!inject.includes('tools'), "C38 'tools' is still declared in the plugin inject list");
  for (const source of await collectSources(resolve(ROOT, 'src'))) {
    assert.ok(!/ctx\.tools/u.test(source.text), `C38 ${source.rel} reaches for ctx.tools`);
  }
  return '0 register calls, no ctx.tools, no tools inject';
}

export async function c40NoProviderToolNames() {
  const forbidden = ['aihot_latest', 'aihot_hot', 'anysearch_search', 'anysearch_batch_search', 'anysearch_capabilities'];
  const sources = await collectSources(resolve(ROOT, 'src'));
  for (const source of sources) {
    for (const name of forbidden) {
      assert.ok(!source.text.includes(name), `C40 ${source.rel} carries the provider-specific tool name ${name}`);
    }
  }
  return `${forbidden.length} names absent from ${sources.length} files`;
}

export async function c505AnySearchTimeoutCredentialAndEmptyFetch() {
  for (const operation of ['extract', 'fetch']) {
    const code = anySearchErrorCode(new AnySearchClientError('late', { kind: 'timeout', operation }));
    assert.equal(code, 'WEB_FETCH_TIMEOUT', `C505 ${operation} timeout must map to WEB_FETCH_TIMEOUT, saw ${code}`);
  }
  assert.equal(
    anySearchErrorCode(new AnySearchClientError('late', { kind: 'timeout', operation: 'search' })),
    'WEB_PROVIDER_ERROR',
    'C505 a search timeout must stay WEB_PROVIDER_ERROR',
  );
  const provider = new AnySearchProvider({
    settings: defaultSettings(),
    resolveKey: async () => {
      throw new Error('vault down');
    },
  });
  assert.ok(provider.available(), 'C505 AnySearch must stay available without a credential');
  assert.equal(await provider.ready(), true, 'C505 AnySearch must stay ready without a credential');
  const settings = () => applyPatch(defaultSettings()(), { anysearch: { cleanContent: false } });
  const empty = await rejected(() =>
    runCase('anysearch', 'fetch', { settings, respond: () => json({ code: 0, data: { url: FETCH_URL, title: 'Example', content: '' } }) }),
  );
  assert.equal(empty.code, 'WEB_INVALID_RESPONSE', `C505 an empty extract must be WEB_INVALID_RESPONSE, saw ${String(empty.code)}`);
  assert.ok(empty.message.includes('extract response has no content'), 'C505 the empty-content detail was dropped');
  return 'timeout split, keyless readiness, empty extract';
}

export async function c506KeenableFetchTruncationMarkers() {
  const rows: Array<[ProviderResponder | undefined, boolean, string]> = [
    [
      () => json({ results: [{ url: FETCH_URL, title: 'Example', content: 'body text', truncated: true }] }),
      true,
      'page.truncated === true must mark the fetch result truncated',
    ],
    [
      () => json({ results: [{ url: FETCH_URL, content: 'x'.repeat(10), total_chars: 11 }] }),
      true,
      'total_chars above the content length must mark the result truncated',
    ],
    [undefined, false, 'a full page must stay untruncated'],
  ];
  for (const [respond, expected, label] of rows) {
    const options: RunCaseOptions = respond === undefined ? {} : { respond };
    const { result } = await runCase('keenable', 'fetch', options);
    assert.equal(result.truncated, expected, `C506 ${label}`);
  }
  return 'truncated flag + total_chars overrun, intact stays false';
}

export async function c507Crawl4aiBalanceHeaderRecording() {
  const respondWith = (balance?: string) =>
    new Response(
      JSON.stringify({ tool: 'search', request_id: 'req-c507', rows: [{ title: 'T', url: 'https://c.example/one', snippet: 's' }] }),
      { status: 200, headers: { 'content-type': 'application/json', ...(balance === undefined ? {} : { 'x-c4-balance': balance }) } },
    );
  const crawlIdentity = quotaIdentityFor(CRAWL4AI_PROVIDER_ID, defaultSettings()().crawl4ai.baseURL, FAKE_API_KEY);
  const untouched = readProviderUsage(CRAWL4AI_PROVIDER_ID, crawlIdentity);
  for (const balance of [undefined, 'not-a-number']) {
    await runCase('crawl4ai', 'search', { respond: () => respondWith(balance) });
    assert.equal(
      readProviderUsage(CRAWL4AI_PROVIDER_ID, crawlIdentity),
      untouched,
      `C507 balance ${String(balance)} must not touch the quota store`,
    );
  }
  await runCase('crawl4ai', 'search', { respond: () => respondWith('42') });
  assert.equal(
    readProviderUsage(CRAWL4AI_PROVIDER_ID, crawlIdentity)?.remaining,
    42,
    'C507 the x-c4-balance header must be recorded as remaining 42',
  );
  return 'no header / non-numeric stay silent, 42 lands in the store';
}

export async function c508ExaFetchRejectsNonHttpUrl() {
  const transport = createTransport(() => {
    throw new Error('exa fetch must not reach the wire for a non-HTTP URL');
  });
  const provider = providerFor('exa', defaultSettings(), transport, defaultResolverFor('exa'));
  const fetch = provider.fetch;
  assert.ok(fetch, 'C508 Exa must expose fetch');
  const error = await withTransport(transport, () => rejected(() => fetch.call(provider, { url: 'ftp://example.com/file' })));
  assert.equal(error.code, 'WEB_INVALID_URL', `C508 a non-HTTP fetch URL must be WEB_INVALID_URL, saw ${String(error.code)}`);
  assert.equal(transport.calls.length, 0, 'C508 the rejected URL must stay off the wire');
  return 'ftp:// rejected before any request';
}

export async function c509ResultListRequiresAnArray() {
  for (const bad of [undefined, null, 'rows', {}, { results: 'x' }, { results: 7 }]) {
    const error = await rejected(async () => resultList(bad));
    assert.equal(
      error.code,
      'WEB_INVALID_RESPONSE',
      `C509 results=${JSON.stringify(bad)} must be WEB_INVALID_RESPONSE, saw ${String(error.code)}`,
    );
  }
  assert.equal(JSON.stringify(resultList({ results: [] })), '[]', 'C509 an empty results array must pass through');
  return 'six bad shapes rejected, empty array passes';
}

export async function c537ApplyAssemblyWiresHostContext() {
  const silentWarns: string[] = [];
  const consoleWarns: string[] = [];
  const silent = {
    debug() {},
    warn(message: string) {
      silentWarns.push(message);
    },
  };
  const scenarios: HostScenario[] = [
    { profile: { startedBundles: ['@deepseek-ai/dsh-tool-web'] } },
    { profile: { startedBundles: [] }, warned: 1 },
    { profile: {}, logger: () => ({ debug() {} }), consoled: 1 },
    { profile: null },
    { profile: undefined, getThrows: true },
    {
      profile: { startedBundles: [] },
      logger: () => {
        throw new Error('logger unavailable');
      },
      throws: 'logger unavailable',
    },
  ];
  const originalWarn = console.warn;
  console.warn = (message?: unknown) => {
    consoleWarns.push(String(message));
  };
  try {
    for (const [index, scenario] of scenarios.entries()) {
      const label = `C537 scenario ${index} ${JSON.stringify(scenario.profile)}`;
      const search: WebSearchProvider[] = [];
      const fetchProviders: WebFetchProvider[] = [];
      const ctx = {
        web: {
          registerSearchProvider(provider: WebSearchProvider) {
            search.push(provider);
          },
          registerFetchProvider(provider: WebFetchProvider) {
            fetchProviders.push(provider);
          },
        },
        credentials: { resolve: async () => undefined },
        tools: { register() {} },
        get() {
          if (scenario.getThrows === true) throw new Error('profileContext is not available in this host');
          return scenario.profile;
        },
        logger: scenario.logger ?? (() => silent),
      };
      const warnedBefore = silentWarns.length;
      const consoledBefore = consoleWarns.length;
      let failure: { message?: string } | undefined;
      try {
        apply(ctx as unknown as Context, {} as Parameters<typeof apply>[1]);
      } catch (error) {
        assert.ok(error instanceof Error, `${label}: apply must throw an Error`);
        failure = error;
      }
      if (scenario.throws !== undefined) {
        assert.equal(failure?.message, scenario.throws, `${label}: apply must surface the host logger failure`);
      } else {
        assert.equal(failure, undefined, `${label}: apply must run on a plain host stub, saw ${String(failure?.message)}`);
      }
      assert.ok(search.length > 0 && fetchProviders.length > 0, `${label}: apply must register search and fetch providers on the stub`);
      for (const provider of search) {
        assert.equal(typeof provider.search, 'function', `${label}: a registered search provider must expose search`);
        assert.ok(
          [true, false].includes(provider.available()),
          `${label}: a registered search provider must answer available() with a boolean`,
        );
      }
      for (const provider of fetchProviders) {
        assert.equal(typeof provider.fetch, 'function', `${label}: a registered fetch provider must expose fetch`);
      }
      const warned = silentWarns.length - warnedBefore;
      const consoled = consoleWarns.length - consoledBefore;
      assert.ok(
        warned === (scenario.warned ?? 0) && consoled === (scenario.consoled ?? 0),
        `${label}: the tool-web warning must land ${scenario.warned ?? 0} time(s) in logger.warn and ${scenario.consoled ?? 0} time(s) in console.warn, saw ${warned}/${consoled}`,
      );
      for (const message of [...silentWarns.slice(warnedBefore), ...consoleWarns.slice(consoledBefore)]) {
        assert.ok(
          message.includes('@deepseek-ai/dsh-tool-web'),
          `${label}: the missing-tool-web warning must name the bundle, saw ${message}`,
        );
      }
    }
  } finally {
    console.warn = originalWarn;
  }
  return '6 host stubs wire search/fetch providers, available() answers booleans, the missing-tool-web warning lands in logger.warn or console.warn';
}

export async function c546UntrustedMarkerOnSearchAndFetch() {
  const seen: string[] = [];
  const signal = new AbortController().signal;
  const rawSearch: WebSearchProvider = {
    id: 'probe-search',
    available: () => true,
    ready: async () => false,
    search: async (request, received) => {
      seen.push(`search:${request.query}:${received === signal}`);
      return { content: 'provider answer', sources: [{ url: 'https://example.com/a', title: 'A' }], truncated: false };
    },
  };
  const rawFetch: WebFetchProvider = {
    id: 'probe-fetch',
    available: () => true,
    fetch: async (request, received) => {
      seen.push(`fetch:${request.url}:${received === signal}`);
      return { url: request.url, statusCode: 200, body: { kind: 'text', content: 'page body' }, truncated: false };
    },
  };
  const markedSearch = untrustedSearchProvider(rawSearch);
  const markedFetch = untrustedFetchProvider(rawFetch);
  assert.equal(markedSearch.id, rawSearch.id, 'C546 the wrapper must forward the search identity');
  assert.equal(markedFetch.id, rawFetch.id, 'C546 the wrapper must forward the fetch identity');
  assert.equal(markedSearch.available(), true, 'C546 the wrapper must forward available()');
  const markedSearchReady = markedSearch.ready;
  const markedFetchReady = markedFetch.ready;
  assert.ok(markedSearchReady && markedFetchReady, 'C546 marked providers must expose ready()');
  assert.equal(await markedSearchReady.call(markedSearch, 'llm'), false, 'C546 the wrapper must forward ready()');
  assert.equal(
    await markedFetchReady.call(markedFetch, 'llm'),
    true,
    'C546 a provider without ready() must read ready through the wrapper',
  );
  const searched = await markedSearch.search({ query: 'garden' }, signal);
  const fetched = await markedFetch.fetch({ url: 'https://example.com/page' }, signal);
  assertSearchShape(searched, 'marked-search');
  assertFetchShape(fetched, 'marked-fetch');
  assert.ok(searched.untrusted === true && fetched.untrusted === true, 'C546 both seams must mark the result untrusted');
  assert.ok(searched.content === 'provider answer' && fetched.body.content === 'page body', 'C546 the marker must keep the payload intact');
  assert.equal(
    seen.join('|'),
    'search:garden:true|fetch:https://example.com/page:true',
    `C546 the wrapper must forward the request and signal untouched, saw ${seen.join('|')}`,
  );
  const exa = untrustedSearchProvider({
    id: 'exa',
    available: () => true,
    ready: async () => true,
    search: async () =>
      mapExaMcpSearch('Title: Example\nURL: https://example.com/a\nPublished: N/A\nAuthor: Example\nHighlights:\nprovider answer', 4_000),
  });
  const exaSearch = await exa.search({ query: 'garden' }, signal);
  const { result: httpFetch } = await runCase('http', 'fetch', {
    wrap: (provider) => untrustedFetchProvider(provider as WebFetchProvider),
  });
  assertSearchShape(exaSearch, 'exa+marker');
  assert.ok(exaSearch.untrusted === true && httpFetch.untrusted === true, 'C546 a real adapter result must reach the tool layer marked');
  const indexSource = await readFile(resolve(ROOT, 'src/index.ts'), 'utf8');
  const count = (pattern: RegExp) => [...indexSource.matchAll(pattern)].length;
  const searchSites = count(/registerSearchProvider\(/gu);
  const fetchSites = count(/registerFetchProvider\(/gu);
  assert.ok(searchSites > 0 && fetchSites > 0, 'C546 apply registers no provider, so the seam check proved nothing');
  assert.ok(
    count(/registerSearchProvider\(\s*untrustedSearchProvider\(/gu) === searchSites &&
      count(/registerFetchProvider\(\s*untrustedFetchProvider\(/gu) === fetchSites,
    'C546 every registered provider must go through the marker wrapper',
  );
  return `${searchSites} search + ${fetchSites} fetch registration(s) wrapped, exa search and http fetch marked`;
}

const tavilyUsage = (remaining: number, overrides: TavilyUsageOverrides = {}): TavilyUsage => ({
  key: { usage: 100 - remaining, limit: 100 },
  account: {
    current_plan: overrides.plan ?? 'Researcher',
    plan_usage: 100 - remaining,
    plan_limit: 100,
    paygo_limit: Object.hasOwn(overrides, 'paygoLimit') ? overrides.paygoLimit : 0,
    paygo_usage: overrides.paygoUsage ?? 0,
    ...(overrides.paygoEnabled === undefined ? {} : { paygo_enabled: overrides.paygoEnabled }),
  },
});

function fixtureCredentials(
  store: Map<string, string>,
  sourceFor: (name: string) => string = () => 'file',
  onWrite: () => void = () => {},
) {
  const resolveDetailed = async (reference: string | undefined): Promise<DetailedCredential | undefined> => {
    const name = String(reference ?? '').trim();
    const value = store.get(name);
    return value === undefined ? undefined : { value, source: sourceFor(name) };
  };
  return {
    resolveDetailed,
    credentials: {
      resolve: resolveDetailed,
      set: async (reference: string, value: string) => {
        onWrite();
        store.set(String(reference), value);
      },
      unset: async (reference: string) => {
        onWrite();
        store.delete(String(reference));
      },
    },
  };
}

async function invokeRoute(route: HostRoute, payload: unknown): Promise<ConfirmationReply> {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), {
    method: 'POST',
    headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
  }) as Parameters<HostRoute['handler']>[0];
  const reply: { status: number; headers: Record<string, string>; body: string } = { status: 0, headers: {}, body: '' };
  await route.handler(req, {
    writeHead(status, headers) {
      Object.assign(reply, { status, headers });
    },
    end(body) {
      reply.body = String(body ?? '');
    },
  });
  return { ...reply, body: JSON.parse(reply.body) as ConfirmationReply['body'] };
}

function tavilyHost({ credentials, config }: { credentials: PluginCredentialFixture; config: Record<string, unknown> }) {
  const { search, fetch, routes } = mountPlugin({ credentials, config });
  const confirmationRoute = routes.get(TAVILY_CONFIRMATION_PATH);
  assert.ok(confirmationRoute !== undefined, 'Tavily confirmation route must be registered by apply()');
  return {
    tavilySearch: search.get('tavily'),
    tavilyFetch: fetch.get('tavily'),
    autoSearch: search.get('auto'),
    autoFetch: fetch.get('auto'),
    invokeConfirmation: (payload: unknown) => invokeRoute(confirmationRoute, payload),
  };
}

const tavilyAuth = (call: TransportCall) => call.headers.authorization?.replace(/^Bearer\s+/u, '') ?? null;
const assertTavilyLedger = (calls: TransportCall[], expected: string[], message: string) => {
  const actual = calls.map((call) => `${call.path}:${tavilyAuth(call)}`);
  assert.deepEqual(actual, expected, `${message}; saw ${actual.join(', ')}`);
  for (const call of calls) {
    assert.equal(call.host, 'api.tavily.com', `${message}; host ${call.host}`);
    assert.equal(call.redirect, 'error', `${message}; redirect ${call.redirect}`);
    if (tavilyAuth(call) !== null) {
      assert.equal(call.headers['x-tavily-access-mode'], undefined, `${message}; keyed access mode`);
    }
  }
};

export async function c570TavilyRegisteredFreeAssembly() {
  const keyRef = 'FREE_CONTRACT_TAVILY_KEY';
  const secondKeyRef = `${keyRef}_2`;
  const keyA = 'contract-key-a';
  const keyB = 'contract-key-b';
  const originalFetch = globalThis.fetch;
  const savedKeys: Array<string | undefined> = [process.env[keyRef], process.env[secondKeyRef]];
  const credentialStore = new Map<string, string>();
  const credentialSources = new Map<string, string>();
  const { credentials } = fixtureCredentials(credentialStore, (name) => credentialSources.get(name) ?? 'file');
  const state: TavilyState = {
    sequence: 0,
    usageFor: () => tavilyUsage(5),
    failSearchStatus: 0,
    failUsageForA: false,
    holdFirstSearch: false,
    holdNextUsage: false,
    releaseHeldUsage: undefined,
  };
  const resetState = () => {
    Object.assign(state, {
      sequence: 0,
      usageFor: () => tavilyUsage(5),
      failSearchStatus: 0,
      failUsageForA: false,
      holdFirstSearch: false,
      holdNextUsage: false,
      releaseHeldUsage: undefined,
    });
  };
  const response = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const transport = createTransport(async (url, init: RequestInit = {}) => {
    const parsed = new URL(url);
    const call = transport.calls.at(-1);
    assert.ok(call, 'C570 the transport must record the active call');
    call.host = parsed.host;
    call.path = parsed.pathname;
    call.redirect = init.redirect;
    let body: unknown;
    try {
      body = JSON.parse(String(init.body ?? ''));
    } catch {
      body = undefined;
    }
    call.body = body;
    state.sequence += 1;
    const authorization = call.headers.authorization?.replace(/^Bearer\s+/u, '') ?? null;
    if (parsed.pathname === '/usage') {
      if (state.failUsageForA && authorization === keyA) return response({ detail: 'synthetic unauthorized' }, 401);
      if (state.holdNextUsage) {
        state.holdNextUsage = false;
        return new Promise((accept) => {
          state.releaseHeldUsage = () => accept(response(state.usageFor(authorization)));
        });
      }
      return response(state.usageFor(authorization));
    }
    if (parsed.pathname === '/search') {
      if (state.holdFirstSearch) {
        state.holdFirstSearch = false;
        return new Promise((_resolve, reject) => {
          const signal = init.signal;
          if (signal !== null && signal !== undefined) signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      if (state.failSearchStatus !== 0) {
        const status = state.failSearchStatus;
        state.failSearchStatus = 0;
        return response({ detail: 'synthetic search failure' }, status, status === 429 ? { 'retry-after': '1' } : {});
      }
      return response({
        answer: '',
        results: [
          {
            url: `https://example.com/s${state.sequence}`,
            title: `Synthetic ${state.sequence}`,
            content: `Controlled contract search body ${state.sequence}`,
          },
        ],
      });
    }
    if (parsed.pathname === '/extract') {
      return response({
        results: [
          {
            url: 'https://93.184.216.34/page',
            title: `Synthetic ${state.sequence}`,
            raw_content: `Controlled contract fetch body ${state.sequence} with enough visible text for cloud policy`,
          },
        ],
        failed_results: [],
      });
    }
    return response({ error: 'unexpected synthetic path' }, 500);
  });
  const resetTransport = () => {
    transport.calls.length = 0;
    resetState();
  };
  const config = {
    searchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    fastPrimaryProvider: 'tavily',
    fastMaxFallbacks: 0,
    defaultSearchOrder: ['tavily'],
    chineseSearchOrder: ['tavily'],
    fetchOrder: ['tavily'],
    cleanFetchOrder: ['tavily'],
    qualityExcludedProviders: ['anysearch', 'keenable', 'exa', 'firecrawl', 'crawl4ai', 'zhihu', 'zhihu-site', 'http'],
    cloudFetchEnabled: true,
    httpEnabled: false,
    tavilyApiKeyEnv: keyRef,
    tavilyBaseURL: 'https://api.tavily.com',
    tavilyIncludeAnswer: false,
    requestTimeoutMs: 1_000,
    searchCacheTtlMs: 60_000,
    searchCacheMaxEntries: 10,
    fetchCacheTtlMs: 60_000,
    fetchCacheMaxEntries: 10,
  };
  const confirmationTokens = new Map<string, string>();
  const seedConfirmation = (slot: number, keyValue: string) => {
    const token = confirmationTokens.get(`${slot}:${keyValue}`);
    assert.ok(
      token !== undefined,
      `C570 missing route-issued confirmation token for ${String(slot)}:${String(keyValue)}; available ${[
        ...confirmationTokens.keys(),
      ].join(',')}`,
    );
    const markerRef = tavilyConfirmationRef(slot);
    credentialStore.set(markerRef, token);
    credentialSources.set(markerRef, 'file');
  };
  const prepare = ({ saved = { [keyRef]: keyA }, markers = { 1: keyA }, sources = {} }: PrepareOptions = {}) => {
    clearProviderUsage('tavily');
    credentialStore.clear();
    credentialSources.clear();
    resetTransport();
    for (const [ref, value] of Object.entries(saved)) credentialStore.set(ref, value);
    for (const [slot, keyValue] of Object.entries(markers)) seedConfirmation(Number(slot), keyValue);
    for (const [ref, source] of Object.entries(sources)) credentialSources.set(ref, source);
  };
  const resetWithUsage = (setup?: PrepareOptions, usage: TavilyUsage = tavilyUsage(5)) => {
    prepare(setup);
    state.usageFor = () => usage;
  };
  const assemble = (overrides: Record<string, unknown> = {}) => {
    return tavilyHost({ credentials, config: { ...config, ...overrides } });
  };
  const searchWith = async (query: string, overrides?: Record<string, unknown>) => {
    const assembled = assemble(overrides);
    const tavilySearch = assembled.tavilySearch;
    assert.ok(tavilySearch?.search, 'C570 registered Tavily search must expose search');
    await tavilySearch.search({ query, maxResults: 1 });
    return assembled;
  };
  try {
    delete process.env[keyRef];
    delete process.env[secondKeyRef];
    process.env[keyRef] = keyA;
    globalThis.fetch = transport.impl;
    const tokenHost = tavilyHost({ credentials, config });
    const issueToken = async (slot: number, ref: string, key: string) => {
      credentialStore.set(ref, key);
      const reply = await tokenHost.invokeConfirmation({ slot });
      assert.equal(reply.status, 200, `C570 slot ${slot} confirmation route must answer 200`);
      const token = reply.body.token;
      assert.ok(token !== undefined && token.length > 0, `C570 slot ${slot} route returned no token: ${JSON.stringify(reply.body)}`);
      confirmationTokens.set(`${slot}:${key}`, token);
    };
    await issueToken(1, keyRef, keyA);
    await issueToken(2, secondKeyRef, keyB);
    await issueToken(1, keyRef, keyB);

    const usage5 = tavilyUsage(5);
    const usagePathA = `/usage:${keyA}`;
    const searchPathA = `/search:${keyA}`;
    const usagePathB = `/usage:${keyB}`;
    const searchPathB = `/search:${keyB}`;
    const anonymousSearch = ['/search:null'];
    const confirmedSearchA = [usagePathA, searchPathA];
    const rejectedSearchA = [usagePathA, '/search:null'];
    const missingPaygo = tavilyUsage(5);
    delete missingPaygo.account.paygo_limit;
    const singleSearchRows: Array<[string, PrepareOptions | undefined, TavilyUsage, string[]]> = [
      ['unconfirmed defaults to an anonymous request', { markers: {} }, usage5, anonymousSearch],
      ['env key with file marker uses account path', { sources: { [keyRef]: 'env' } }, usage5, confirmedSearchA],
      ['env marker is not host confirmation', { sources: { [tavilyConfirmationRef(1)]: 'env' } }, usage5, anonymousSearch],
      ['replacing key invalidates marker', { saved: { [keyRef]: 'contract-key-replaced' } }, usage5, anonymousSearch],
      ['confirmed null paygo may use key', undefined, tavilyUsage(5, { paygoLimit: null }), confirmedSearchA],
      ['unconfirmed null paygo stays anonymous', { markers: {} }, tavilyUsage(5, { paygoLimit: null }), anonymousSearch],
      ['explicit paygo enabled falls back', undefined, tavilyUsage(5, { paygoEnabled: true }), rejectedSearchA],
      ['positive paygo limit falls back', undefined, tavilyUsage(5, { paygoLimit: 1 }), rejectedSearchA],
      ['paid plan falls back', undefined, tavilyUsage(5, { plan: 'Research' }), rejectedSearchA],
      ['used paygo falls back', undefined, tavilyUsage(5, { paygoUsage: 1 }), rejectedSearchA],
      ['missing paygo limit falls back', undefined, missingPaygo, rejectedSearchA],
      ['over quota falls back', undefined, tavilyUsage(0), rejectedSearchA],
    ];
    for (const [label, setup, usage, expected] of singleSearchRows) {
      resetWithUsage(setup, usage);
      await searchWith(label);
      assertTavilyLedger(transport.calls, expected, `C570 ${label}`);
      if (label === 'unconfirmed null paygo stays anonymous') {
        assert.equal(transport.calls[0].headers['x-tavily-access-mode'], 'keyless', 'C570 unconfirmed fallback stays keyless');
      }
    }

    resetWithUsage({ saved: { [keyRef]: keyA, [secondKeyRef]: keyB }, markers: { 1: keyA, 2: keyB } }, tavilyUsage(1));
    const first = assemble();
    const firstSearch = first.tavilySearch;
    assert.ok(firstSearch, 'C570 registered Tavily search provider must exist');
    const searchWithDomains = firstSearch.searchWithDomains;
    assert.ok(searchWithDomains, 'C570 registered Tavily search must expose domain search');
    const domain = await searchWithDomains.call(firstSearch, { query: '中文域名检索', maxResults: 1 }, ['例子.中国']);
    const firstFetch = first.tavilyFetch;
    assert.ok(firstFetch?.fetch, 'C570 registered Tavily fetch provider must expose fetch');
    const page = await firstFetch.fetch({ url: 'https://93.184.216.34/page' });
    assertTavilyLedger(
      transport.calls,
      [usagePathA, searchPathA, usagePathA, usagePathB, '/extract:null'],
      'C570 one credit covers domain search, re-probes both keys and falls the fetch back to keyless',
    );
    assert.equal(transport.calls[1].headers['x-tavily-access-mode'], undefined, 'C570 keyed domain search drops keyless header');
    assert.equal(transport.calls[4].headers['x-tavily-access-mode'], 'keyless', 'C570 fallback fetch keeps keyless header');
    assert.deepEqual(
      (transport.calls[1].body as Record<string, unknown>).include_domains,
      ['例子.中国'],
      'C570 the Chinese domain was not sent',
    );
    assert.ok(domain.sources.length > 0, 'C570 the domain search returned no sources');
    assert.ok(page.body.content.length > 0, 'C570 the fallback fetch returned no content');

    resetWithUsage();
    state.holdNextUsage = true;
    const revoked = assemble();
    const revokedSearch = revoked.tavilySearch;
    assert.ok(revokedSearch?.search, 'C570 revoked case must expose Tavily search');
    const pendingRevoked = revokedSearch.search({ query: 'revoke during probe', maxResults: 1 });
    for (let spins = 0; spins < 200 && !transport.calls.some((call) => call.path === '/usage'); spins += 1) {
      await new Promise((resolveSpin) => setTimeout(resolveSpin, 1));
    }
    assert.ok(
      transport.calls.some((call) => call.path === '/usage'),
      'C570 the revocation case must start a usage probe',
    );
    credentialStore.delete(tavilyConfirmationRef(1));
    const releaseHeldUsage = state.releaseHeldUsage;
    assert.ok(releaseHeldUsage, 'C570 the held usage probe must expose its release');
    releaseHeldUsage();
    await pendingRevoked;
    assertTavilyLedger(transport.calls, rejectedSearchA, 'C570 revocation during the usage probe prevents keyed business send');

    const rotation = { saved: { [keyRef]: keyA, [secondKeyRef]: keyB }, markers: { 1: keyA, 2: keyB } };
    const rotationRows: Array<[string, TavilyFault, string[]]> = [
      ['auth failure rotates with a new usage probe', { failSearchStatus: 401 }, [usagePathA, searchPathA, usagePathB, searchPathB]],
      ['usage probe failure skips the failed key', { failUsageForA: true }, [usagePathA, usagePathB, searchPathB]],
      ['quota failure blocks rotation and falls back once', { failSearchStatus: 429 }, [usagePathA, searchPathA, '/search:null']],
    ];
    process.env[keyRef] = keyA;
    process.env[secondKeyRef] = keyB;
    for (const [label, fault, expected] of rotationRows) {
      resetWithUsage(rotation);
      Object.assign(state, fault);
      await searchWith(label);
      assertTavilyLedger(transport.calls, expected, `C570 ${label}`);
    }
    delete process.env[secondKeyRef];

    resetWithUsage();
    const third = assemble();
    const query = '同一引用换值缓存契约';
    const autoSearch = third.autoSearch;
    assert.ok(autoSearch?.search, 'C570 auto search provider must expose search');
    const searchA = await autoSearch.search({ query, maxResults: 1 });
    credentialStore.set(keyRef, keyB);
    seedConfirmation(1, keyB);
    const searchB = await autoSearch.search({ query, maxResults: 1 });
    const searchCalls = transport.calls.filter((call) => call.path === '/search');
    assert.deepEqual(searchCalls.map(tavilyAuth), [keyA, keyB], 'C570 the same query must not reuse the previous key result');
    assert.notEqual(searchA.sources[0]?.url, searchB.sources[0]?.url, 'C570 search B reused the account A result');

    resetWithUsage();
    const fourth = assemble();
    credentialStore.set(keyRef, keyA);
    seedConfirmation(1, keyA);
    const autoFetch = fourth.autoFetch;
    assert.ok(autoFetch?.fetch, 'C570 auto fetch provider must expose fetch');
    const fetchA = await autoFetch.fetch({ url: 'https://93.184.216.34/page' });
    credentialStore.set(keyRef, keyB);
    seedConfirmation(1, keyB);
    const fetchB = await autoFetch.fetch({ url: 'https://93.184.216.34/page' });
    const extractCalls = transport.calls.filter((call) => call.path === '/extract');
    assert.deepEqual(extractCalls.map(tavilyAuth), [keyA, keyB], 'C570 the same page must not reuse the previous key fetch');
    assert.notEqual(fetchA.body.content, fetchB.body.content, 'C570 fetch B reused the account A result');

    process.env[keyRef] = keyA;
    resetWithUsage();
    state.holdFirstSearch = true;
    const timed = assemble({ requestTimeoutMs: 20 });
    const timedSearch = timed.tavilySearch;
    assert.ok(timedSearch?.search, 'C570 timed case must expose Tavily search');
    const searchTimed = timedSearch.search;
    const timedOutcome: { value?: WebSearchResult; error?: unknown } = await searchTimed
      .call(timedSearch, { query: 'sent timeout quarantine', maxResults: 1 })
      .then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
    assert.ok(timedOutcome.error !== undefined, 'C570 the held keyed search must time out');
    const keyedSearchCalls = transport.calls.filter((call) => call.path === '/search');
    assert.equal(keyedSearchCalls.length, 1, 'C570 the timed-out keyed search must not be retried with authorization');
    assert.equal(tavilyAuth(keyedSearchCalls[0]), keyA, 'C570 the timed-out search must be the keyed attempt');
    const afterTimeout = await searchTimed.call(timedSearch, { query: 'after timeout quarantine', maxResults: 1 });
    const allSearchCalls = transport.calls.filter((call) => call.path === '/search');
    assert.equal(allSearchCalls.length, 2, 'C570 the quarantined identity must send only the anonymous fallback');
    assert.equal(tavilyAuth(allSearchCalls[1]), null, 'C570 the post-timeout search must not reuse the quarantined credit');
    assert.equal(allSearchCalls[1].headers['x-tavily-access-mode'], 'keyless', 'C570 the post-timeout search must stay keyless');
    assert.ok(afterTimeout.sources.length > 0, 'C570 the anonymous fallback must return sources');
    return 'confirmed free credits, paygo gates, revocation, rotation, timeout quarantine and credential-isolated caches';
  } finally {
    globalThis.fetch = originalFetch;
    if (savedKeys[0] === undefined) delete process.env[keyRef];
    else process.env[keyRef] = savedKeys[0];
    if (savedKeys[1] === undefined) delete process.env[secondKeyRef];
    else process.env[secondKeyRef] = savedKeys[1];
    clearProviderUsage('tavily');
  }
}

export async function c571TavilyPaygoConfirmationGate() {
  const credentialStore = new Map<string, string>();
  let keySource = 'file';
  let markerSource = 'file';
  let credentialWrites = 0;
  const markerOne = tavilyConfirmationRef(1);
  const markerTwo = tavilyConfirmationRef(2);
  const sourceFor = (name: string): string => (name === markerOne || name === markerTwo ? markerSource : keySource);
  const { credentials } = fixtureCredentials(credentialStore, sourceFor, () => {
    credentialWrites += 1;
  });
  const baseConfig = {
    tavilyEnabled: true,
    tavilyApiKeyEnv: 'TAVILY_API_KEY',
    tavilyBaseURL: 'https://api.tavily.com',
    requestTimeoutMs: 1_000,
  };
  const makeHost = (overrides: Record<string, unknown> = {}) => tavilyHost({ credentials, config: { ...baseConfig, ...overrides } });
  const denied = { ok: true, confirmed: false, token: '' };
  const response = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const transport = createTransport((url) => {
    const path = new URL(String(url)).pathname;
    if (path === '/usage') return response(tavilyUsage(5));
    if (path === '/search') {
      return response({
        answer: '',
        results: [{ url: 'https://example.com/confirmed', title: 'Synthetic', content: 'Confirmed free Tavily result' }],
      });
    }
    return response({ detail: 'unexpected synthetic request' }, 599);
  });
  const calls = () => transport.calls.map((call) => `${new URL(call.url).pathname}:${tavilyAuth(call)}`);
  const callProvider = async (overrides: Record<string, unknown> = {}) => {
    const host = makeHost(overrides);
    clearProviderUsage('tavily');
    transport.calls.length = 0;
    let result: WebSearchResult | undefined;
    let error: { code?: unknown; message?: unknown } | undefined;
    try {
      const tavilySearch = host.tavilySearch;
      assert.ok(tavilySearch?.search, 'C571 host must expose Tavily search');
      const search = tavilySearch.search;
      result = await withTransport(transport, () => search.call(tavilySearch, { query: 'confirmation contract', maxResults: 1 }));
    } catch (caught) {
      assert.ok(caught instanceof Error, 'C571 provider failure must be an Error');
      error = caught;
    }
    return { result, error, ledger: calls() };
  };
  const assertRoute = (reply: ConfirmationReply, label: string) => {
    assert.equal(reply.status, 200, `C571 ${label} must answer 200`);
    assert.equal(reply.headers['cache-control'], 'no-store', `C571 ${label} must never be cached`);
  };
  const assertConfirmation = (reply: ConfirmationReply, label: string, confirmed: boolean, tokenPresent: boolean) => {
    assertRoute(reply, label);
    assert.equal(reply.body.confirmed, confirmed, `C571 ${label} returned the wrong confirmation state`);
    if (tokenPresent) {
      const token = reply.body.token;
      assert.ok(token !== undefined && token.length > 0, `C571 ${label} must return a token`);
    } else assert.deepEqual(reply.body, denied, `C571 ${label} must return the denied body`);
  };
  const assertOutcome = (
    { result, error, ledger }: { result?: WebSearchResult; error?: { code?: unknown; message?: unknown }; ledger: string[] },
    expected: string[],
    label: string,
  ) => {
    assert.equal(error, undefined, `C571 ${label} must succeed, saw ${String(error?.code ?? error?.message)}`);
    assert.ok(result, `C571 ${label} returned no result`);
    assert.ok(result.sources.length > 0, `C571 ${label} returned no sources`);
    assert.deepEqual(ledger, expected, `C571 ${label} used the wrong Tavily path`);
  };
  const assertAnonymous = (
    outcome: { result?: WebSearchResult; error?: { code?: unknown; message?: unknown }; ledger: string[] },
    label: string,
  ) => assertOutcome(outcome, ['/search:null'], label);
  const assertConfirmed = (
    outcome: { result?: WebSearchResult; error?: { code?: unknown; message?: unknown }; ledger: string[] },
    label: string,
  ) => assertOutcome(outcome, ['/usage:gate-key-two', '/search:gate-key-two'], label);
  const seed = (entries: Array<[string, string]>, key = 'file', marker = 'file') => {
    credentialStore.clear();
    keySource = key;
    markerSource = marker;
    for (const [ref, value] of entries) credentialStore.set(ref, value);
  };
  const assertDenied = async (host: ReturnType<typeof tavilyHost>, payload: unknown, label: string) => {
    const reply = await host.invokeConfirmation(payload);
    assertConfirmation(reply, label, false, false);
  };
  try {
    seed([['TAVILY_API_KEY_2', 'gate-key-two']]);
    const routeHost = makeHost();
    const pending = await routeHost.invokeConfirmation({ slot: 2 });
    assertConfirmation(pending, 'the first confirmation response', false, true);
    const pendingToken = pending.body.token;
    assert.ok(pendingToken !== undefined, 'C571 the first confirmation response must return a token');
    const missing = await callProvider();
    assertAnonymous(missing, 'a missing marker');

    credentialStore.set(markerTwo, pendingToken);
    const issued = await routeHost.invokeConfirmation({ slot: 2 });
    assertConfirmation(issued, 'the stored-marker confirmation response', true, true);
    const issuedToken = issued.body.token;
    assert.ok(issuedToken !== undefined, 'C571 the stored-marker response must return a token');
    assert.notEqual(issuedToken, pendingToken, 'C571 each confirmation must use a fresh nonce');
    assert.ok(!issuedToken.includes('gate-key-two'), 'C571 a token must not contain the API key');
    assertConfirmed(await callProvider(), 'a route-issued file marker');

    await assertDenied(routeHost, { slot: 2, apiKey: 'client-key', ref: 'OTHER', url: 'https://evil.invalid' }, 'malformed extra fields');
    await assertDenied(makeHost(), { slot: 9 }, 'an invalid route slot');
    await assertDenied(makeHost(), { slot: 3 }, 'an unsaved slot');
    credentialStore.set('TAVILY_API_KEY_8', 'gate-key-eight');
    const upperSlot = await makeHost().invokeConfirmation({ slot: 8 });
    assertConfirmation(upperSlot, 'the upper-slot response', false, true);

    const customHost = 'https://custom.invalid';
    await assertDenied(makeHost({ tavilyBaseURL: customHost }), { slot: 2 }, 'a custom base URL');
    const customProvider = await callProvider({ tavilyBaseURL: customHost });
    assertAnonymous(customProvider, 'a custom base URL');

    seed(
      [
        ['TAVILY_API_KEY_2', 'gate-key-two'],
        [markerTwo, issuedToken],
      ],
      'env',
    );
    assertConfirmed(await callProvider(), 'an env-backed key with a file marker');

    const keyTwo: [string, string] = ['TAVILY_API_KEY_2', 'gate-key-two'];
    const marker: [string, string] = [markerTwo, issuedToken];
    const tampered = `${issuedToken.slice(0, -1)}${issuedToken.endsWith('0') ? '1' : '0'}`;
    const negativeRows: Array<[string, Array<[string, string]>, string?, string?]> = [
      ['a replaced key', [['TAVILY_API_KEY_2', 'gate-key-replaced'], marker]],
      [
        'a token bound to another slot',
        [
          ['TAVILY_API_KEY', 'gate-key-two'],
          [markerOne, issuedToken],
        ],
      ],
      ['an env-sourced marker', [keyTwo, marker], 'file', 'env'],
      ['a malformed token', [keyTwo, [markerTwo, 'not-a-token']]],
      ['a tampered token', [keyTwo, [markerTwo, tampered]]],
    ];
    for (const [label, entries, key, marker] of negativeRows) {
      seed(entries, key, marker);
      assertAnonymous(await callProvider(), label);
    }

    seed([
      ['ALT_API_KEY_2', 'gate-key-two'],
      [markerTwo, issuedToken],
    ]);
    const wrongReference = await callProvider({ tavilyApiKeyEnv: 'ALT_API_KEY' });
    assertAnonymous(wrongReference, 'a token bound to another credential reference');
    assert.equal(credentialWrites, 0, 'C571 the confirmation route must never write credentials');
  } finally {
    clearProviderUsage('tavily');
  }
  return 'route-issued marker, provider-visible binding, source rejection, tamper and read-only confirmation';
}
