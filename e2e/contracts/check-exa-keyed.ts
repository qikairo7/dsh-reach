#!/usr/bin/env node

import assert from 'node:assert/strict';

import type { WebFetchRequest, WebSearchRequest } from '@deepseek-ai/dsh-web/types';

import { classifyFailure, failureStatus } from '../../src/errors.ts';
import { ExaProvider } from '../../src/providers/exa.ts';
import type { ExaRouterSettings } from '../../src/providers/exa.ts';
import { createInvariantRegistry, equal, ok, runChecks, withRecordingFetch } from '../../scripts/gates-lib.ts';
import type { FetchResponder, RecordedFetchCall } from '../../scripts/gates-lib.ts';
import { installDnsGuard, installFakeChannels } from '../lib/recorder.ts';
import { errorTexts } from './helpers/provider-fixtures.ts';

const { invariant, asEntries } = createInvariantRegistry();

const KEY = ['exa', 'synthetic', 'key'].join('-');
const ECHO = ['upstream', 'echo', 'marker'].join('-');
const SEARCH_URL = 'https://api.exa.ai/search';
const CONTENTS_URL = 'https://api.exa.ai/contents';
const MCP_URL = 'https://mcp.exa.ai/mcp';
const FETCH_URL = 'https://example.com/page';
const SEARCH_REQUEST: WebSearchRequest = { query: 'semantic site:example.com', maxResults: 3 };
const FETCH_REQUEST: WebFetchRequest = { url: FETCH_URL };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exaSettings(
  options: { baseURL?: string; networkMode?: string; maxSnippetChars?: number; maxFetchChars?: number } = {},
): ExaRouterSettings {
  return {
    exa: {
      enabled: true,
      apiKeyEnv: 'EXA_API_KEY',
      baseURL: options.baseURL ?? 'https://api.exa.ai',
      networkMode: options.networkMode ?? 'host',
    },
    languageRouting: false,
    requestTimeoutMs: 2_000,
    maxSnippetChars: options.maxSnippetChars ?? 120,
    maxFetchChars: options.maxFetchChars ?? 2_000,
  };
}

function jsonReply(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function mcpReply(init: RequestInit | undefined): Response {
  const raw = typeof init?.body === 'string' ? init.body : '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const method = isRecord(parsed) && typeof parsed.method === 'string' ? parsed.method : '';
  if (method === 'initialize') {
    return jsonReply({ jsonrpc: '2.0', id: 1, result: {} }, 200, { 'mcp-session-id': 'offline-session' });
  }
  if (method === 'notifications/initialized') return new Response('', { status: 202 });
  const text = raw.includes('web_search_exa')
    ? 'Title: Example\nURL: https://example.com/mcp\nPublished: N/A\nAuthor: N/A\nHighlights:\nmcp snippet'
    : 'mcp fetch body';
  return jsonReply({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text }] } });
}

function headerOf(headers: unknown, name: string): string | undefined {
  const wanted = name.toLowerCase();
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (headers === null || typeof headers !== 'object') return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}

function numberField(value: unknown, name: string): number | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  for (const [key, field] of Object.entries(value)) {
    if (key === name && typeof field === 'number') return field;
  }
  return undefined;
}

function nestedNumber(error: unknown, name: string): number | undefined {
  const direct = numberField(error, name);
  if (direct !== undefined) return direct;
  if (error === null || typeof error !== 'object' || !('cause' in error)) return undefined;
  return numberField(error.cause, name);
}

async function captureError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

async function offline<T>(run: () => Promise<T>): Promise<T> {
  const restoreDns = installDnsGuard([]);
  const restoreChannels = installFakeChannels(() => {
    throw new Error('offline Exa test blocked a pinned transport request');
  });
  try {
    return await run();
  } finally {
    restoreChannels();
    restoreDns();
  }
}

function assertOfficialCall(call: RecordedFetchCall, path: string): void {
  equal(call.url, `https://api.exa.ai${path}`, 'official Exa endpoint');
  equal(call.method, 'POST', 'Exa REST method');
  equal(headerOf(call.headers, 'x-api-key'), KEY, 'Exa x-api-key header');
  equal(headerOf(call.headers, 'authorization'), undefined, 'Exa must not use Authorization');
  equal(call.redirect, 'error', 'Exa must reject redirects');
}

function assertNoCredential(call: RecordedFetchCall): void {
  equal(headerOf(call.headers, 'x-api-key'), undefined, 'anonymous Exa call must not send x-api-key');
  equal(headerOf(call.headers, 'authorization'), undefined, 'anonymous Exa call must not send Authorization');
  ok(!call.url.includes(KEY), 'anonymous Exa call URL must not contain the key');
}

invariant('C-EXA-01', async () => {
  let resolveCalls = 0;
  const resolveKey = async (): Promise<string | undefined> => {
    resolveCalls += 1;
    return 'resolve-key-must-not-be-used';
  };
  const provider = new ExaProvider({
    settings: () => exaSettings({ baseURL: 'https://api.exa.ai/', maxSnippetChars: 12, maxFetchChars: 30 }),
    resolveKey,
    apiKey: KEY,
  });
  equal(provider.available(), true, 'Exa available with official key');
  equal(await provider.ready(), true, 'Exa ready with official key');
  const responder: FetchResponder = (url) => {
    if (url === SEARCH_URL) {
      return jsonReply({
        results: [
          {
            title: 'Search result',
            url: 'https://example.com/result',
            highlights: ['alpha highlight', 'beta highlight'],
            summary: 'summary text',
            text: 'text body',
            publishedDate: '2026-12-20T00:00:00Z',
          },
        ],
      });
    }
    if (url === CONTENTS_URL) {
      return jsonReply({
        results: [
          {
            title: 'Example',
            url: 'https://example.com/final',
            text: '# Example\n\n' + 'body text '.repeat(10),
          },
        ],
      });
    }
    throw new Error(`unexpected Exa URL: ${url}`);
  };
  const run = await offline(() =>
    withRecordingFetch(
      async () => {
        const found = await provider.search(SEARCH_REQUEST);
        const page = await provider.fetch(FETCH_REQUEST);
        return { found, page };
      },
      { responder },
    ),
  );
  equal(resolveCalls, 0, 'ExaProvider must not call resolveKey');
  equal(run.calls.length, 2, 'keyed search and fetch use one official request each');
  const searchCall = run.calls[0];
  const fetchCall = run.calls[1];
  ok(searchCall !== undefined, 'keyed search call missing');
  ok(fetchCall !== undefined, 'keyed fetch call missing');
  assertOfficialCall(searchCall, '/search');
  assertOfficialCall(fetchCall, '/contents');

  const searchBody = searchCall.body;
  ok(searchBody !== undefined, 'search body must be JSON');
  equal(searchBody.query, 'semantic', 'site operator stripped from query');
  equal(searchBody.type, 'auto', 'search type');
  equal(searchBody.numResults, 3, 'search numResults');
  ok(typeof searchBody.objective === 'string' && searchBody.objective.length <= 4096, 'search objective limit');
  const searchContents = isRecord(searchBody.contents) ? searchBody.contents : undefined;
  const searchHighlights = isRecord(searchContents?.highlights) ? searchContents.highlights : undefined;
  equal(searchHighlights?.maxCharacters, 12, 'search highlights maxCharacters');

  const found = run.value.found;
  equal(found.sources.length, 1, 'keyed search source count');
  equal(found.sources[0]?.url, 'https://example.com/result', 'keyed search URL');
  equal(found.sources[0]?.snippet, 'alpha highli', 'keyed search snippet limit');
  equal(found.sources[0]?.publishedAt, '2026-12-20T00:00:00Z', 'keyed search publishedDate');
  ok(typeof found.content === 'string' && found.content.includes('site:'), 'operator note retained');

  const fetchBody = fetchCall.body;
  ok(fetchBody !== undefined, 'fetch body must be JSON');
  assert.deepEqual(fetchBody.urls, [FETCH_URL], 'fetch urls');
  const textOptions = isRecord(fetchBody.text) ? fetchBody.text : undefined;
  equal(textOptions?.maxCharacters, 30, 'fetch text maxCharacters');

  const page = run.value.page;
  equal(page.url, 'https://example.com/final', 'fetch final URL');
  equal(page.statusCode, 200, 'fetch status code');
  equal(page.body.kind, 'text', 'fetch body kind');
  equal(page.body.content.length, 30, 'fetch content limit');
  ok(page.body.content.startsWith('# Example'), 'fetch markdown retained');
  equal(page.truncated, true, 'fetch truncation flag');
  return 'official REST search and fetch with x-api-key, limits, and no resolveKey reads';
});

invariant('C-EXA-02', async () => {
  let resolveCalls = 0;
  const resolveKey = async (): Promise<string | undefined> => {
    resolveCalls += 1;
    return 'ignored-resolve-key';
  };
  const responder: FetchResponder = (_url, init) => mcpReply(init);
  const run = await offline(() =>
    withRecordingFetch(
      async () => {
        const anonymous = new ExaProvider({ settings: () => exaSettings({ networkMode: 'host' }), resolveKey });
        const found = await anonymous.search({ query: 'anonymous search', maxResults: 1 });
        const page = await anonymous.fetch(FETCH_REQUEST);
        const blank = new ExaProvider({
          settings: () => exaSettings({ networkMode: 'host' }),
          resolveKey,
          apiKey: '   ',
        });
        await blank.search({ query: 'blank key', maxResults: 1 });
        return { found, page };
      },
      { responder },
    ),
  );
  equal(resolveCalls, 0, 'anonymous Exa must not read resolveKey');
  equal(run.calls.length, 9, 'anonymous MCP session calls for search, fetch, and blank key');
  for (const call of run.calls) {
    equal(call.url, MCP_URL, 'anonymous Exa must use public MCP');
    assertNoCredential(call);
  }
  equal(run.value.found.sources[0]?.url, 'https://example.com/mcp', 'MCP search mapping');
  ok(run.value.page.body.content.includes('mcp fetch body'), 'MCP fetch mapping');
  return 'missing or blank apiKey keeps the public MCP path and never reads resolveKey';
});

invariant('C-EXA-03', async () => {
  let resolveCalls = 0;
  const resolveKey = async (): Promise<string | undefined> => {
    resolveCalls += 1;
    return 'ignored-resolve-key';
  };
  const provider = new ExaProvider({
    settings: () => exaSettings({ baseURL: 'https://api.exa.ai.example', networkMode: 'host' }),
    resolveKey,
    apiKey: KEY,
  });
  const run = await offline(() =>
    withRecordingFetch(
      async () => {
        await provider.search({ query: 'nonofficial base', maxResults: 1 });
        await provider.fetch(FETCH_REQUEST);
      },
      { responder: (_url, init) => mcpReply(init) },
    ),
  );
  equal(resolveCalls, 0, 'nonofficial base must not read resolveKey');
  equal(run.calls.length, 6, 'nonofficial base falls back to anonymous MCP');
  for (const call of run.calls) {
    equal(call.url, MCP_URL, 'nonofficial base must not call the configured host');
    assertNoCredential(call);
  }
  return 'nonofficial base URL never receives the configured key';
});

invariant('C-EXA-04', async () => {
  const cases: Array<{ status: number; code: string; failure: string }> = [
    { status: 401, code: 'WEB_PROVIDER_ERROR', failure: 'auth' },
    { status: 403, code: 'WEB_PROVIDER_ERROR', failure: 'auth' },
    { status: 429, code: 'WEB_RATE_LIMITED', failure: 'quota' },
    { status: 503, code: 'WEB_PROVIDER_ERROR', failure: 'transient' },
  ];
  for (const entry of cases) {
    for (const operation of ['search', 'fetch']) {
      const provider = new ExaProvider({
        settings: () => exaSettings({ networkMode: 'host' }),
        resolveKey: async () => undefined,
        apiKey: KEY,
      });
      const responder: FetchResponder = () =>
        jsonReply({ error: `rejected ${KEY} ${ECHO}`, message: ECHO }, entry.status, entry.status === 429 ? { 'retry-after': '1' } : {});
      const run = await offline(() =>
        withRecordingFetch(
          () =>
            captureError(() =>
              operation === 'search' ? provider.search({ query: 'error probe', maxResults: 1 }) : provider.fetch(FETCH_REQUEST),
            ),
          { responder },
        ),
      );
      equal(run.calls.length, 1, `${operation} ${entry.status} one request`);
      const call = run.calls[0];
      ok(call !== undefined, `${operation} ${entry.status} call missing`);
      assertOfficialCall(call, operation === 'search' ? '/search' : '/contents');
      const error = run.value;
      ok(error instanceof Error, `${operation} ${entry.status} must reject`);
      equal(errorCode(error), entry.code, `${operation} ${entry.status} error code`);
      equal(failureStatus(error), entry.status, `${operation} ${entry.status} failure status`);
      equal(classifyFailure(error), entry.failure, `${operation} ${entry.status} failure class`);
      if (entry.status === 429) {
        equal(nestedNumber(error, 'retryAfterMs'), 1_000, `${operation} 429 retryAfterMs`);
      }
      const texts = errorTexts(error).join('\n');
      ok(!texts.includes(KEY), `${operation} ${entry.status} must not echo the key`);
      ok(!texts.includes(ECHO), `${operation} ${entry.status} must not echo the upstream body`);
    }
  }
  return 'HTTP errors keep status, code, retryAfterMs, and do not echo upstream bodies or keys';
});

invariant('C-EXA-05', async () => {
  const provider = new ExaProvider({
    settings: () => exaSettings({ maxSnippetChars: 100, maxFetchChars: 1_000 }),
    resolveKey: async () => undefined,
    apiKey: KEY,
  });
  const searchPayload = {
    results: [
      {
        url: 'https://example.com/highlights',
        title: 'Highlights',
        highlights: ['alpha', 'beta'],
        publishedDate: '2026-12-20T00:00:00Z',
      },
      { url: 'https://example.com/summary', title: 'Summary', summary: 'summary text' },
      { url: 'https://example.com/text', title: 'Text', text: 'text body' },
      { url: 'https://example.com/snippet', title: 'Snippet', snippet: 'snippet body' },
      { url: 'javascript:alert(1)', title: 'Bad scheme', text: 'bad' },
      { url: 'not a url', title: 'Bad URL', text: 'bad' },
      { url: 'ftp://example.com/file', title: 'FTP', text: 'bad' },
      { url: 'https://example.com/missing-title', text: 'no title' },
    ],
  };
  const searchRun = await offline(() =>
    withRecordingFetch(() => provider.search({ query: 'variants', maxResults: 8 }), {
      responder: () => jsonReply(searchPayload),
    }),
  );
  const sources = searchRun.value.sources;
  equal(sources.length, 5, 'invalid search result URLs dropped');
  assert.deepEqual(
    sources.map((source) => source.url),
    [
      'https://example.com/highlights',
      'https://example.com/summary',
      'https://example.com/text',
      'https://example.com/snippet',
      'https://example.com/missing-title',
    ],
    'valid result URLs retained',
  );
  equal(sources[0]?.snippet, 'alpha\nbeta', 'highlights array mapped');
  equal(sources[0]?.publishedAt, '2026-12-20T00:00:00Z', 'publishedDate mapped');
  equal(sources[1]?.snippet, 'summary text', 'summary mapped');
  equal(sources[2]?.snippet, 'text body', 'text mapped');
  equal(sources[3]?.snippet, 'snippet body', 'snippet mapped');
  equal(sources[4]?.title, undefined, 'missing title omitted');
  equal(sources[4]?.snippet, 'no title', 'fallback text mapped');

  const fetchCases: Array<{ body: unknown; expectedURL: string; expectedText: string }> = [
    {
      body: { results: [{ url: 'https://example.com/a', text: '# A\n\nbody A' }] },
      expectedURL: 'https://example.com/a',
      expectedText: '# A',
    },
    {
      body: { results: [{ url: 'https://example.com/b', content: '# B\n\nbody B' }] },
      expectedURL: 'https://example.com/b',
      expectedText: '# B',
    },
    {
      body: { results: [{ url: 'https://example.com/c', raw_content: '# C\n\nbody C' }] },
      expectedURL: 'https://example.com/c',
      expectedText: '# C',
    },
    {
      body: { results: [{ url: 'https://example.com/d', highlights: ['highlight D'] }] },
      expectedURL: 'https://example.com/d',
      expectedText: 'highlight D',
    },
    {
      body: { results: [{ url: 'https://example.com/e', summary: 'summary E' }] },
      expectedURL: 'https://example.com/e',
      expectedText: 'summary E',
    },
    {
      body: { results: [{ text: '# Missing URL\n\nbody' }] },
      expectedURL: FETCH_URL,
      expectedText: '# Missing URL',
    },
  ];
  for (const item of fetchCases) {
    const run = await offline(() =>
      withRecordingFetch(() => provider.fetch(FETCH_REQUEST), {
        responder: () => jsonReply(item.body),
      }),
    );
    equal(run.value.url, item.expectedURL, 'fetch URL mapping');
    ok(run.value.body.content.includes(item.expectedText), 'fetch body variant mapped');
    equal(run.value.truncated, false, 'short fetch not truncated');
  }

  const invalidURL = await offline(() =>
    withRecordingFetch(() => captureError(() => provider.fetch(FETCH_REQUEST)), {
      responder: () => jsonReply({ results: [{ url: 'file:///tmp/page', text: 'bad' }] }),
    }),
  );
  ok(invalidURL.value instanceof Error, 'invalid fetch result URL must reject');
  equal(errorCode(invalidURL.value), 'WEB_INVALID_RESPONSE', 'invalid fetch result URL code');

  const empty = await offline(() =>
    withRecordingFetch(() => captureError(() => provider.fetch(FETCH_REQUEST)), {
      responder: () => jsonReply({ results: [] }),
    }),
  );
  ok(empty.value instanceof Error, 'empty fetch results must reject');
  equal(errorCode(empty.value), 'WEB_INVALID_RESPONSE', 'empty fetch results code');

  const malformed = await offline(() =>
    withRecordingFetch(() => captureError(() => provider.search({ query: 'bad shape' })), {
      responder: () => jsonReply({ results: 'nope' }),
    }),
  );
  ok(malformed.value instanceof Error, 'malformed search must reject');
  equal(errorCode(malformed.value), 'WEB_INVALID_RESPONSE', 'malformed search code');
  return 'official response variants map, invalid result URLs are rejected or dropped, malformed shapes fail';
});

invariant('C-EXA-06', async () => {
  const lookups: string[] = [];
  const restoreDns = installDnsGuard(lookups);
  const restoreChannels = installFakeChannels(() => {
    throw new Error('offline Exa test blocked pinned transport during auto mode');
  });
  try {
    const provider = new ExaProvider({
      settings: () => exaSettings({ networkMode: 'auto' }),
      resolveKey: async () => undefined,
      apiKey: KEY,
    });
    const run = await withRecordingFetch(() => provider.search({ query: 'auto mode', maxResults: 1 }), {
      responder: () => jsonReply({ results: [{ url: 'https://example.com/auto', title: 'Auto', highlights: ['auto body'] }] }),
    });
    equal(run.calls.length, 1, 'auto keyed search uses host fetch once');
    equal(run.calls[0]?.url, SEARCH_URL, 'auto keyed search official URL');
    equal(headerOf(run.calls[0]?.headers, 'x-api-key'), KEY, 'auto keyed search x-api-key');
    equal(lookups.length, 0, 'auto keyed search does not perform pinned DNS lookup');
  } finally {
    restoreChannels();
    restoreDns();
  }

  const requests: Array<{ url: string; method: string; headers: unknown; body: string }> = [];
  const directLookups: string[] = [];
  const restoreDirectDns = installDnsGuard(directLookups);
  const restoreDirectChannels = installFakeChannels((url, request) => {
    requests.push({ url, method: request.method, headers: request.headers, body: request.body ?? '' });
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        results: [{ url: 'https://example.com/direct', title: 'Direct', highlights: ['direct body'] }],
      }),
    };
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('offline Exa test blocked host fetch during direct mode');
  };
  try {
    const provider = new ExaProvider({
      settings: () => exaSettings({ networkMode: 'direct' }),
      resolveKey: async () => undefined,
      apiKey: KEY,
    });
    const result = await provider.search({ query: 'direct mode', maxResults: 1 });
    equal(result.sources[0]?.url, 'https://example.com/direct', 'direct mode search result');
    equal(requests.length, 1, 'direct keyed search uses pinned channel once');
    const request = requests[0];
    ok(request !== undefined, 'direct pinned request missing');
    const target = new URL(request.url);
    equal(target.origin, 'https://api.exa.ai', 'direct keyed search origin');
    equal(target.pathname, '/search', 'direct keyed search path');
    equal(request.method, 'POST', 'direct keyed search method');
    equal(headerOf(request.headers, 'x-api-key'), KEY, 'direct keyed search x-api-key');
    ok(request.body.includes('"query":"direct mode"'), 'direct keyed search body');
    ok(directLookups.length > 0 && directLookups.every((host) => host === 'api.exa.ai'), 'direct mode validates public DNS');
  } finally {
    globalThis.fetch = originalFetch;
    restoreDirectChannels();
    restoreDirectDns();
  }

  const invalid = await offline(() =>
    withRecordingFetch(
      () =>
        captureError(() =>
          new ExaProvider({
            settings: () => exaSettings({ networkMode: 'invalid' }),
            resolveKey: async () => undefined,
            apiKey: KEY,
          }).search({ query: 'invalid mode', maxResults: 1 }),
        ),
      { responder: () => jsonReply({ results: [] }) },
    ),
  );
  ok(invalid.value instanceof Error, 'invalid networkMode must reject');
  equal(errorCode(invalid.value), 'WEB_PROVIDER_ERROR', 'invalid networkMode code');
  assert.match(invalid.value.message, /invalid networkMode/u);
  equal(invalid.calls.length, 0, 'invalid networkMode sends no request');
  return 'auto/host stay on host fetch, direct uses pinned, invalid mode sends nothing';
});

await runChecks(asEntries(), { failure: 'full' });
