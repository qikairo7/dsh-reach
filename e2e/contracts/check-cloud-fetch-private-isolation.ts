#!/usr/bin/env node

import assert from 'node:assert/strict';
import http from 'node:http';

import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { createInvariantRegistry, runChecks } from '../../scripts/gates-lib.ts';
import { mountPlugin } from './helpers/apply-host.ts';

const PUBLIC_TARGET = 'https://93.184.216.34/anysearch-private-fixture';
const EXTRACT_ENDPOINT = 'https://api.anysearch.com/v1/extract';
const EXTRACT_BODY = 'Synthetic AnySearch fixture body with enough visible text for the final URL check.';
const originalFetch = globalThis.fetch;

interface LoopbackProbe {
  readonly origin: string;
  readonly hits: string[];
  close(): Promise<void>;
}

interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
}

interface MatrixCase {
  readonly allowPrivate: string;
  readonly anysearchFetchEnabled: boolean;
  readonly kind: 'public' | 'private';
}

interface ResultCase {
  readonly allowPrivate: string;
  readonly kind: string;
  readonly fields: { readonly url?: string };
  readonly accept: boolean;
}

function pluginConfig(anysearchFetchEnabled: boolean): Record<string, unknown> {
  return {
    searchMode: 'fast',
    fetchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    fastMaxFallbacks: 0,
    qualityExcludedProviders: 'keenable,zhihu,zhihu-site,tavily,exa,firecrawl,tinyfish,crawl4ai',
    defaultSearchOrder: 'anysearch',
    chineseSearchOrder: 'anysearch',
    fetchOrder: 'http,anysearch',
    cleanExtractProviders: 'anysearch',
    cleanFetchOrder: 'anysearch',
    anysearchEnabled: true,
    keenableEnabled: false,
    tavilyEnabled: false,
    exaEnabled: false,
    firecrawlEnabled: false,
    tinyfishEnabled: false,
    crawl4aiEnabled: false,
    zhihuEnabled: false,
    httpEnabled: false,
    anysearchFetchEnabled,
    requestTimeoutMs: 1000,
    maxFetchChars: 20000,
    maxSnippetChars: 4000,
  };
}

async function withEnv<T>(name: string, value: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env[name];
  process.env[name] = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
}

async function withFetch<T>(responder: (url: string, body: unknown) => Response, run: (calls: RecordedCall[]) => Promise<T>): Promise<T> {
  const calls: RecordedCall[] = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const raw = init?.body;
    const body: unknown = typeof raw === 'string' ? JSON.parse(raw) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', body });
    return responder(url, body);
  };
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function startLoopbackProbe(): Promise<LoopbackProbe> {
  const hits: string[] = [];
  const server = http.createServer((request, response) => {
    hits.push(`${request.method ?? 'GET'} ${request.url ?? '/'}`);
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('loopback should never be reached');
  });
  await new Promise<void>((settle) => server.listen(0, '127.0.0.1', settle));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object', 'loopback probe must expose an address object');
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    hits,
    close: () =>
      new Promise<void>((settle, reject) => {
        server.close((error) => (error === undefined ? settle() : reject(error)));
      }),
  };
}

async function webFetch(url: string, anysearchFetchEnabled: boolean): Promise<WebFetchResult> {
  const host = mountPlugin({
    config: pluginConfig(anysearchFetchEnabled),
    credentials: { resolve: async () => undefined },
  });
  const provider = host.fetch.get('auto');
  assert.ok(provider !== undefined, 'auto fetch provider must be registered');
  const fetch = provider.fetch;
  assert.ok(fetch !== undefined, 'auto fetch provider must expose fetch');
  return fetch({ url });
}

async function fetchOutcome(url: string, anysearchFetchEnabled: boolean): Promise<boolean> {
  try {
    await webFetch(url, anysearchFetchEnabled);
    return true;
  } catch {
    return false;
  }
}

function matrixCases(): MatrixCase[] {
  const kinds: readonly ('public' | 'private')[] = ['public', 'private'];
  const cases: MatrixCase[] = [];
  for (const anysearchFetchEnabled of [false, true]) {
    for (const allowPrivate of ['0', '1']) {
      for (const kind of kinds) cases.push({ allowPrivate, anysearchFetchEnabled, kind });
    }
  }
  return cases;
}

async function runMatrixCase(entry: MatrixCase, probe: LoopbackProbe): Promise<string> {
  const target = entry.kind === 'public' ? PUBLIC_TARGET : `${probe.origin}/anysearch-private-fixture`;
  const before = probe.hits.length;
  return withEnv('DSH_WEB_HTTP_ALLOW_PRIVATE', entry.allowPrivate, async () => {
    return withFetch(
      (url, body) => {
        const echoed = typeof body === 'object' && body !== null && 'url' in body ? body.url : undefined;
        return new Response(JSON.stringify({ code: 0, data: { content: EXTRACT_BODY, title: 'Synthetic', url: echoed } }), {
          headers: { 'content-type': 'application/json' },
          status: 200,
        });
      },
      async (calls) => {
        const accepted = await fetchOutcome(target, entry.anysearchFetchEnabled);
        const attempted = entry.anysearchFetchEnabled && entry.kind === 'public';
        const expectedCalls: RecordedCall[] = attempted ? [{ url: EXTRACT_ENDPOINT, method: 'POST', body: { url: PUBLIC_TARGET } }] : [];
        assert.deepEqual(calls, expectedCalls, `${entry.kind} target requests must follow anysearchFetchEnabled only`);
        assert.equal(accepted, attempted, `${entry.kind} target acceptance must follow anysearchFetchEnabled only`);
        assert.equal(probe.hits.length - before, 0, 'private target must receive zero egress');
        return `${entry.kind} allow=${entry.allowPrivate} enabled=${String(entry.anysearchFetchEnabled)} calls=${String(calls.length)}`;
      },
    );
  });
}

function resultCases(): ResultCase[] {
  const cases: ResultCase[] = [];
  for (const allowPrivate of ['0', '1']) {
    cases.push(
      { allowPrivate, kind: 'public', fields: { url: PUBLIC_TARGET }, accept: true },
      { allowPrivate, kind: 'equivalent', fields: { url: 'https://93.184.216.34:443/anysearch-private-fixture' }, accept: true },
      { allowPrivate, kind: 'mismatch', fields: { url: 'https://93.184.216.34/other' }, accept: false },
      { allowPrivate, kind: 'missing', fields: {}, accept: true },
      { allowPrivate, kind: 'empty', fields: { url: '' }, accept: true },
      { allowPrivate, kind: 'private', fields: { url: 'http://127.0.0.1/anysearch-private-fixture' }, accept: false },
      { allowPrivate, kind: 'malformed', fields: { url: 'https://[bad' }, accept: false },
      { allowPrivate, kind: 'non-http', fields: { url: 'ftp://93.184.216.34/article' }, accept: false },
    );
  }
  return cases;
}

async function runResultCase(entry: ResultCase, probe: LoopbackProbe): Promise<string> {
  const before = probe.hits.length;
  return withEnv('DSH_WEB_HTTP_ALLOW_PRIVATE', entry.allowPrivate, async () => {
    return withFetch(
      () =>
        new Response(JSON.stringify({ code: 0, data: { content: EXTRACT_BODY, title: 'Synthetic', ...entry.fields } }), {
          headers: { 'content-type': 'application/json' },
          status: 200,
        }),
      async (calls) => {
        let outcome: { readonly accepted: boolean; readonly url?: string; readonly content?: string };
        try {
          const result = await webFetch(PUBLIC_TARGET, true);
          outcome = { accepted: true, url: result.url, content: result.body.content };
        } catch {
          outcome = { accepted: false };
        }
        assert.deepEqual(
          calls,
          [{ url: EXTRACT_ENDPOINT, method: 'POST', body: { url: PUBLIC_TARGET } }],
          'result echo check must still perform exactly one AnySearch extract request',
        );
        assert.equal(probe.hits.length - before, 0, 'result echo check must not reach the loopback fixture');
        if (entry.accept) {
          assert.equal(outcome.accepted, true, `${entry.kind} echo must be accepted`);
          assert.equal(outcome.url, PUBLIC_TARGET, `${entry.kind} echo must retain the request URL`);
          assert.equal(outcome.content, EXTRACT_BODY, `${entry.kind} echo must keep the extracted body`);
        } else {
          assert.equal(outcome.accepted, false, `${entry.kind} echo must be rejected`);
        }
        return `${entry.kind} allow=${entry.allowPrivate} accepted=${String(outcome.accepted)}`;
      },
    );
  });
}

async function cloudFetchPrivateIsolationMatrix(): Promise<string> {
  const probe = await startLoopbackProbe();
  try {
    const details: string[] = [];
    for (const entry of matrixCases()) details.push(await runMatrixCase(entry, probe));
    assert.equal(probe.hits.length, 0, 'loopback fixture must receive zero requests across the matrix');
    return details.join('; ');
  } finally {
    await probe.close();
  }
}

async function cloudFetchResultUrlEcho(): Promise<string> {
  const probe = await startLoopbackProbe();
  try {
    const details: string[] = [];
    for (const entry of resultCases()) details.push(await runResultCase(entry, probe));
    assert.equal(probe.hits.length, 0, 'loopback fixture must receive zero requests across result cases');
    return details.join('; ');
  } finally {
    await probe.close();
  }
}

const registry = createInvariantRegistry();

registry.invariant('cloud-fetch-private-isolation-matrix', cloudFetchPrivateIsolationMatrix);
registry.invariant('cloud-fetch-result-url-echo', cloudFetchResultUrlEcho);

await runChecks(registry.asEntries(), { failure: 'full', failStream: 'error' });
