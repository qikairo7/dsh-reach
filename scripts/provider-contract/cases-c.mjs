import { resolve } from 'node:path';
import { PROVIDER_IDS, providerEntry } from '../../src/catalog.ts';
import { apply, inject } from '../../src/index.ts';
import { isRecoverable } from '../../src/errors.ts';
import { AnySearchProvider, anySearchErrorCode } from '../../src/providers/anysearch.ts';
import { AnySearchClientError } from '../../src/providers/anysearchClient.ts';
import { resultList } from '../../src/providers/shared.ts';
import { CRAWL4AI_PROVIDER_ID } from '../../src/providers/crawl4ai.ts';
import { readProviderUsage } from '../../src/quotaStore.ts';
import { resolveSettings } from '../../src/settings.ts';
import { json } from './respond.mjs';
import { ROOT, FETCH_URL, FAKE_API_KEY, CASES } from './fixtures.mjs';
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
  assertFetchShape,
  wireFor,
  applyPatch,
  clone,
} from './lib.mjs';

export async function c1KeylessHeaderTable() {
  const keylessTavily = await runCase('tavily', 'search', { resolveKey: noKeyResolver });
  const headers = keylessTavily.calls[0].headers;
  if (headers['x-tavily-access-mode'] !== 'keyless') throw new Error('Tavily keyless search must send x-tavily-access-mode: keyless');
  if ('authorization' in headers) throw new Error('Tavily keyless search must not send Authorization');
  const keyedTavily = await runCase('tavily', 'search');
  if (keyedTavily.calls[0].headers.authorization !== `Bearer ${FAKE_API_KEY}`) {
    throw new Error('Tavily keyed search must send a Bearer token');
  }
  if ('x-tavily-access-mode' in keyedTavily.calls[0].headers) throw new Error('Tavily keyed search must not send the keyless header');
  const keylessExtract = await runCase('tavily', 'fetch', { resolveKey: noKeyResolver });
  if (keylessExtract.calls[0].headers['x-tavily-access-mode'] !== 'keyless') {
    throw new Error('Tavily keyless extract must send x-tavily-access-mode: keyless');
  }
  if ('authorization' in keylessExtract.calls[0].headers) throw new Error('Tavily keyless extract must not send Authorization');
  const keyedExtract = await runCase('tavily', 'fetch');
  if (keyedExtract.calls[0].headers.authorization !== `Bearer ${FAKE_API_KEY}`) {
    throw new Error('Tavily keyed extract must send a Bearer token');
  }
  const keylessFirecrawl = await runCase('firecrawl', 'search', { resolveKey: noKeyResolver });
  if ('authorization' in keylessFirecrawl.calls[0].headers) throw new Error('Firecrawl keyless search must not send Authorization');
  const keylessScrape = await runCase('firecrawl', 'fetch', { resolveKey: noKeyResolver });
  if ('authorization' in keylessScrape.calls[0].headers) throw new Error('Firecrawl keyless scrape must not send Authorization');
  const keyedScrape = await runCase('firecrawl', 'fetch');
  if (keyedScrape.calls[0].headers.authorization !== `Bearer ${FAKE_API_KEY}`) {
    throw new Error('Firecrawl keyed scrape must send a Bearer token');
  }
  for (const id of ['tavily', 'firecrawl']) {
    const provider = providerFor(
      id,
      defaultSettings(),
      createTransport(() => json({})),
      noKeyResolver,
    );
    if (provider.available() !== true) throw new Error(`${id}: available() must stay true without a credential`);
    if ((await provider.ready()) !== true) throw new Error(`${id}: ready() must stay true without a credential (official keyless route)`);
  }
  return '6 header sets, 2 ready() answers';
}

export async function c2KeenableFetchEnvelope() {
  const settings = defaultSettings();
  const { calls, result } = await runCase('keenable', 'fetch', { settings });
  const url = calls[0].url;
  if (!url.endsWith('/v1/fetch')) throw new Error(`Keenable fetch must POST /v1/fetch, saw ${url}`);
  if (calls[0].method !== 'POST') throw new Error(`Keenable fetch must POST, saw ${calls[0].method}`);
  const body = JSON.parse(String(calls[0].body));
  const expected = {
    urls: [FETCH_URL],
    content: { max_chars: Math.min(settings().maxFetchChars, 199_999) + 1 },
    retrieval: { max_age_hours: 0 },
  };
  if (JSON.stringify(body) !== JSON.stringify(expected)) {
    throw new Error(`Keenable fetch body drifted: ${JSON.stringify(body)}`);
  }
  assertFetchShape(result, 'keenable');
  const failure = await rejected(() =>
    runCase('keenable', 'fetch', {
      respond: () => json({ results: [{ url: FETCH_URL, error: { code: 'page_not_found', message: 'missing page' } }] }),
    }),
  );
  if (failure.code !== 'WEB_PROVIDER_ERROR') {
    throw new Error(`Keenable per-URL error must surface as WEB_PROVIDER_ERROR, saw ${String(failure.code)}`);
  }
  if (!failure.message.includes('missing page')) throw new Error('Keenable per-URL error message was dropped');
  return 'body snapshot + per-URL error';
}

export async function c4ExaFetchContentType() {
  const settings = defaultSettings();
  const { calls, result } = await runCase('exa', 'fetch', {
    settings,
    respond: () => json({ results: [{ url: FETCH_URL, text: 'body text from exa', highlights: ['HIGHLIGHT-MARKER'] }] }),
  });
  if (!calls[0].url.endsWith('/contents')) throw new Error(`Exa fetch must POST /contents, saw ${calls[0].url}`);
  const body = JSON.parse(String(calls[0].body));
  const expected = {
    urls: [FETCH_URL],
    text: { maxCharacters: Math.min(settings().maxFetchChars, 199_999) + 1 },
    maxAgeHours: 0,
  };
  if (JSON.stringify(body) !== JSON.stringify(expected))
    throw new Error(`Exa fetch body must buy one content type only: ${JSON.stringify(body)}`);
  if (!result.body.content.includes('body text from exa')) throw new Error('Exa fetch must read results[0].text');
  if (result.body.content.includes('HIGHLIGHT-MARKER')) throw new Error('Exa fetch must not fall back to results[0].highlights');
  return 'text-only body, results[0].text';
}

export async function c29AbortedSignalStaysOffTheWire() {
  let checked = 0;
  for (const id of PROVIDER_IDS) {
    for (const method of ['search', 'fetch']) {
      if (CASES[id].responds[method] === undefined) continue;
      const controller = new AbortController();
      controller.abort();
      const transport = createTransport(() => {
        throw new Error('transport must not be reached for an already-cancelled call');
      });
      const wire = wireFor(id, transport);
      const originalFetch = globalThis.fetch;
      if (id !== 'x' && id !== 'bilibili' && id !== 'xhs') globalThis.fetch = transport.impl;
      let error;
      let completed = false;
      try {
        const provider = providerFor(id, defaultSettings(), transport, defaultResolverFor(id), wire);
        try {
          await provider[method](requestFor(id, method), controller.signal);
          completed = true;
        } catch (caught) {
          error = caught;
        }
      } finally {
        globalThis.fetch = originalFetch;
      }
      if (transport.calls.length !== 0) throw new Error(`${id} ${method}: an aborted call still sent a request`);
      if (completed) throw new Error(`${id} ${method}: an aborted call completed instead of ending as WEB_ABORTED`);
      if (error.code !== 'WEB_ABORTED')
        throw new Error(`${id} ${method}: cancelled call surfaced ${String(error.code)} instead of WEB_ABORTED`);
      if (isRecoverable(error) !== false) throw new Error(`${id} ${method}: WEB_ABORTED must stay a terminal error`);
      checked += 1;
    }
  }
  return `${checked} operations stay off the wire`;
}

export async function c5ExaSearchHighlightsOnly() {
  const { calls } = await runCase('exa', 'search');
  const body = JSON.parse(String(calls[0].body));
  if (JSON.stringify(body.contents) !== JSON.stringify({ highlights: true })) {
    throw new Error(`Exa search must ask for one content view, saw ${JSON.stringify(body.contents)}`);
  }
  return 'contents.highlights only';
}

export async function c38NoToolRegistration() {
  const tools = [];
  const ctx = {
    web: { registerSearchProvider() {}, registerFetchProvider() {} },
    credentials: { resolve: async () => undefined },
    tools: {
      register(definition) {
        tools.push(definition?.name);
      },
    },
  };
  apply(ctx, {});
  if (tools.length !== 0) throw new Error(`ctx.tools.register was called ${tools.length} time(s)`);
  if (inject.includes('tools')) throw new Error("'tools' is still declared in the plugin inject list");
  const sources = await collectSources(resolve(ROOT, 'src'));
  for (const source of sources) {
    if (/ctx\.tools/u.test(source.text)) throw new Error(`${source.rel} reaches for ctx.tools`);
  }
  return '0 register calls, no ctx.tools, no tools inject';
}

export async function c39NoXSearchTool() {
  const entry = providerEntry('x');
  if (entry === undefined) throw new Error("catalog no longer declares the 'x' backend");
  if (entry.capabilities.join(',') !== 'search') throw new Error(`X must stay a search-only backend, saw ${entry.capabilities.join(',')}`);
  const sources = await collectSources(resolve(ROOT, 'src'));
  const offenders = sources.filter((source) => source.text.includes('x_search'));
  if (offenders.length > 0) throw new Error(`x_search appears in ${offenders.map((source) => source.rel).join(', ')}`);
  return 'x is a backend, no x_search tool name';
}

export async function c40NoProviderToolNames() {
  const forbidden = ['aihot_latest', 'aihot_hot', 'anysearch_search', 'anysearch_batch_search', 'anysearch_capabilities'];
  const sources = await collectSources(resolve(ROOT, 'src'));
  for (const source of sources) {
    for (const name of forbidden) {
      if (source.text.includes(name)) throw new Error(`${source.rel} carries the provider-specific tool name ${name}`);
    }
  }
  return `${forbidden.length} names absent from ${sources.length} files`;
}

export async function c505AnySearchTimeoutCredentialAndEmptyFetch() {
  for (const operation of ['extract', 'fetch']) {
    const code = anySearchErrorCode(new AnySearchClientError('late', { kind: 'timeout', operation }));
    if (code !== 'WEB_FETCH_TIMEOUT') throw new Error(`${operation} timeout must map to WEB_FETCH_TIMEOUT, saw ${code}`);
  }
  if (anySearchErrorCode(new AnySearchClientError('late', { kind: 'timeout', operation: 'search' })) !== 'WEB_PROVIDER_ERROR') {
    throw new Error('a search timeout must stay WEB_PROVIDER_ERROR');
  }
  const provider = new AnySearchProvider({
    settings: defaultSettings(),
    resolveKey: async () => {
      throw new Error('vault down');
    },
  });
  const credential = await rejected(() => provider.search({ query: 'deepseek harness' }));
  if (credential.code !== 'WEB_PROVIDER_ERROR') {
    throw new Error(`a non-client error must surface as WEB_PROVIDER_ERROR, saw ${String(credential.code)}`);
  }
  if (!credential.message.includes('vault down')) {
    throw new Error(`the plain error message must survive, saw ${credential.message}`);
  }
  const settings = () => applyPatch(clone(resolveSettings()), { anysearch: { cleanContent: false } });
  const empty = await rejected(() =>
    runCase('anysearch', 'fetch', { settings, respond: () => json({ code: 0, data: { url: FETCH_URL, title: 'Example', content: '' } }) }),
  );
  if (empty.code !== 'WEB_INVALID_RESPONSE') {
    throw new Error(`an empty extract must be WEB_INVALID_RESPONSE, saw ${String(empty.code)}`);
  }
  if (!empty.message.includes('extract response has no content')) throw new Error('the empty-content detail was dropped');
  return 'timeout split, plain-error fallback, empty extract';
}

export async function c506KeenableFetchTruncationMarkers() {
  const flagged = await runCase('keenable', 'fetch', {
    respond: () => json({ results: [{ url: FETCH_URL, title: 'Example', content: 'body text', truncated: true }] }),
  });
  if (flagged.result.truncated !== true) throw new Error('page.truncated === true must mark the fetch result truncated');
  const byChars = await runCase('keenable', 'fetch', {
    respond: () => json({ results: [{ url: FETCH_URL, content: 'x'.repeat(10), total_chars: 11 }] }),
  });
  if (byChars.result.truncated !== true) throw new Error('total_chars above the content length must mark the result truncated');
  const intact = await runCase('keenable', 'fetch');
  if (intact.result.truncated !== false) throw new Error('a full page must stay untruncated');
  return 'truncated flag + total_chars overrun, intact stays false';
}

export async function c507Crawl4aiBalanceHeaderRecording() {
  const respond = (balance) =>
    new Response(
      JSON.stringify({ tool: 'search', request_id: 'req-c507', rows: [{ title: 'T', url: 'https://c.example/one', snippet: 's' }] }),
      { status: 200, headers: { 'content-type': 'application/json', ...(balance === undefined ? {} : { 'x-c4-balance': balance }) } },
    );
  const untouched = readProviderUsage(CRAWL4AI_PROVIDER_ID);
  await runCase('crawl4ai', 'search', { respond: () => respond(undefined) });
  if (readProviderUsage(CRAWL4AI_PROVIDER_ID) !== untouched) {
    throw new Error('a response without the balance header must not touch the quota store');
  }
  await runCase('crawl4ai', 'search', { respond: () => respond('not-a-number') });
  if (readProviderUsage(CRAWL4AI_PROVIDER_ID) !== untouched) {
    throw new Error('a non-numeric balance must not be recorded');
  }
  await runCase('crawl4ai', 'search', { respond: () => respond('42') });
  const reading = readProviderUsage(CRAWL4AI_PROVIDER_ID);
  if (reading?.remaining !== 42) {
    throw new Error(`the x-c4-balance header must be recorded as remaining, saw ${String(reading?.remaining)}`);
  }
  return 'no header / non-numeric stay silent, 42 lands in the store';
}

export async function c508ExaFetchRejectsNonHttpUrl() {
  const transport = createTransport(() => {
    throw new Error('exa fetch must not reach the wire for a non-HTTP URL');
  });
  const provider = providerFor('exa', defaultSettings(), transport, defaultResolverFor('exa'));
  const previous = globalThis.fetch;
  globalThis.fetch = transport.impl;
  let error;
  try {
    error = await rejected(() => provider.fetch({ url: 'ftp://example.com/file' }));
  } finally {
    globalThis.fetch = previous;
  }
  if (error.code !== 'WEB_INVALID_URL') throw new Error(`a non-HTTP fetch URL must be WEB_INVALID_URL, saw ${String(error.code)}`);
  if (transport.calls.length !== 0) throw new Error('the rejected URL must stay off the wire');
  return 'ftp:// rejected before any request';
}

export async function c509ResultListRequiresAnArray() {
  for (const bad of [undefined, null, 'rows', {}, { results: 'x' }, { results: 7 }]) {
    const error = await rejected(async () => resultList(bad));
    if (error.code !== 'WEB_INVALID_RESPONSE') {
      throw new Error(`results=${JSON.stringify(bad)} must be WEB_INVALID_RESPONSE, saw ${String(error.code)}`);
    }
  }
  if (JSON.stringify(resultList({ results: [] })) !== '[]') throw new Error('an empty results array must pass through');
  return 'six bad shapes rejected, empty array passes';
}
