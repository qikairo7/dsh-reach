import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Observation, Verdict } from '@tanstack/oracles';
import { afterEach, vi } from 'vitest';

import { mountPlugin, type MountPluginOptions } from '../contracts/helpers/apply-host.ts';

const PUBLIC_TARGET = 'https://93.184.216.34/anysearch-private-fixture';
const PRIVATE_TARGET = 'http://127.0.0.1/anysearch-private-fixture';
const EXTRACT_BODY = 'Synthetic AnySearch fixture body with enough visible text for the final URL check.';
const LAW = {
  statement:
    'With direct HTTP disabled, AnySearch cloud fetch follows only anysearchFetchEnabled and never sends or accepts private targets, regardless of DSH_WEB_HTTP_ALLOW_PRIVATE.',
  authority: 'docs/requirements/SAFETY.md#云端抓取',
  limits: 'Excludes real network behavior, hostname resolution, provider retries and challenge pages.',
};

type MatrixKind = 'public' | 'private';
type MatrixHistory = {
  allowPrivate: string;
  anysearchFetchEnabled: boolean;
  kind: MatrixKind;
};
type MatrixExpected = {
  anysearchRequest: number;
  result: { attempted: boolean };
};
type Observe = (checkpoint: string, value: unknown) => void;

const targetKinds: readonly MatrixKind[] = ['public', 'private'];
const configurations: MatrixHistory[] = [false, true].flatMap((anysearchFetchEnabled) =>
  ['0', '1'].flatMap((allowPrivate) => targetKinds.map((kind): MatrixHistory => ({ allowPrivate, anysearchFetchEnabled, kind }))),
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function config({ anysearchFetchEnabled }: Pick<MatrixHistory, 'anysearchFetchEnabled'>): MountPluginOptions['config'] {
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

async function driver({ allowPrivate, anysearchFetchEnabled, kind }: MatrixHistory, observe: Observe): Promise<void> {
  const target = kind === 'public' ? PUBLIC_TARGET : PRIVATE_TARGET;
  let anysearchRequests = 0;
  vi.stubEnv('DSH_WEB_HTTP_ALLOW_PRIVATE', allowPrivate);
  const fetchStub = vi.fn(async () => {
    anysearchRequests += 1;
    return new Response(JSON.stringify({ code: 0, data: { content: EXTRACT_BODY, title: 'Synthetic', url: target } }), {
      headers: { 'content-type': 'application/json' },
      status: 200,
    });
  });
  vi.stubGlobal('fetch', fetchStub);
  try {
    const providers = mountPlugin({
      config: config({ anysearchFetchEnabled }),
      credentials: { resolve: async () => undefined },
    });
    try {
      const auto = providers.fetch.get('auto');
      assert.ok(auto !== undefined && auto.fetch !== undefined, 'auto fetch provider must be registered');
      await auto.fetch({ url: target });
      observe('result', { attempted: true });
    } catch {
      observe('result', { attempted: false });
    }
    observe('anysearchRequests', anysearchRequests);
  } finally {
    vi.unstubAllGlobals();
  }
}

function expectedFor({ anysearchFetchEnabled, kind }: MatrixHistory): MatrixExpected {
  const attempted = anysearchFetchEnabled && kind === 'public';
  return {
    anysearchRequest: attempted ? 1 : 0,
    result: attempted ? { attempted: true } : { attempted: false },
  };
}

function model(history: MatrixHistory): MatrixExpected {
  return expectedFor(history);
}

function check(history: MatrixHistory, observations: readonly Observation[], expected: MatrixExpected): Verdict {
  const actual = Object.fromEntries(observations.map(({ checkpoint, value }) => [checkpoint, value]));
  return (
    differs('anysearchRequests', LAW.statement, actual.anysearchRequests, expected.anysearchRequest) ??
    differs('result', LAW.statement, actual.result, expected.result) ??
    pass
  );
}

oracleProperty({
  id: 'C585-anysearch-private-matrix',
  owns: ['src/cloudPolicy.ts#CloudFetchGuard.begin'],
  law: LAW,
  histories: { enumerated: configurations },
  label: ({ allowPrivate, anysearchFetchEnabled, kind }) => `${kind}-service-fetch-${String(anysearchFetchEnabled)}-allow-${allowPrivate}`,
  driver,
  model,
  check,
});

type ResultCase = {
  allowPrivate: string;
  kind: string;
  fields: { url?: string };
  accept: boolean;
};
type RecordedFetchRequest = {
  endpoint: string;
  target: string;
};
type RecordedRequest = 'direct' | RecordedFetchRequest;
type ResultExpected = {
  requests: RecordedRequest[];
  outcome: { accepted: true; url: string; content: string } | { accepted: false };
};

const resultCases: ResultCase[] = ['0', '1'].flatMap((allowPrivate) => [
  { allowPrivate, kind: 'public', fields: { url: PUBLIC_TARGET }, accept: true },
  { allowPrivate, kind: 'equivalent', fields: { url: 'https://93.184.216.34:443/anysearch-private-fixture' }, accept: true },
  { allowPrivate, kind: 'mismatch', fields: { url: 'https://93.184.216.34/other' }, accept: false },
  { allowPrivate, kind: 'missing', fields: {}, accept: true },
  { allowPrivate, kind: 'empty', fields: { url: '' }, accept: true },
  { allowPrivate, kind: 'private', fields: { url: PRIVATE_TARGET }, accept: false },
  { allowPrivate, kind: 'malformed', fields: { url: 'https://[bad' }, accept: false },
  { allowPrivate, kind: 'non-http', fields: { url: 'ftp://93.184.216.34/article' }, accept: false },
]);

async function resultDriver({ allowPrivate, fields }: ResultCase, observe: Observe): Promise<void> {
  const requests: RecordedRequest[] = [];
  try {
    vi.stubEnv('DSH_WEB_HTTP_ALLOW_PRIVATE', allowPrivate);
    for (const transport of [http, https]) {
      vi.spyOn(transport, 'request').mockImplementation(() => {
        requests.push('direct');
        throw new Error('Unexpected direct HTTP request');
      });
    }
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body;
      assert.ok(typeof body === 'string', 'AnySearch fetch body must be JSON text');
      const payload: unknown = JSON.parse(body);
      assert.ok(typeof payload === 'object' && payload !== null && 'url' in payload, 'AnySearch fetch body must contain a url');
      const { url: target } = payload;
      assert.ok(typeof target === 'string', 'AnySearch fetch url must be a string');
      requests.push({ endpoint: String(url), target });
      return Response.json({ code: 0, data: { content: EXTRACT_BODY, title: 'Synthetic', ...fields } });
    });
    const providers = mountPlugin({ config: config({ anysearchFetchEnabled: true }), credentials: { resolve: async () => undefined } });
    const auto = providers.fetch.get('auto');
    assert.ok(auto !== undefined && auto.fetch !== undefined, 'auto fetch provider must be registered');
    const outcome = await auto.fetch({ url: PUBLIC_TARGET }).then(
      (result) => ({ accepted: true, url: result.url, content: result.body.content }),
      () => ({ accepted: false }),
    );
    observe('requests', requests);
    observe('outcome', outcome);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
}

const resultLaw = {
  ...LAW,
  statement: 'AnySearch must retain the request URL and reject a nonempty echo unless it is an equivalent HTTP(S) URL.',
};

oracleProperty({
  id: 'C585-anysearch-result-url',
  owns: ['src/providers/anysearchClient.ts#parseExtractData'],
  law: resultLaw,
  histories: { enumerated: resultCases },
  label: ({ allowPrivate, kind }) => `${kind}-result-allow-${allowPrivate}`,
  driver: resultDriver,
  model: ({ accept }: ResultCase): ResultExpected => ({
    requests: [{ endpoint: 'https://api.anysearch.com/v1/extract', target: PUBLIC_TARGET }],
    outcome: accept ? { accepted: true, url: PUBLIC_TARGET, content: EXTRACT_BODY } : { accepted: false },
  }),
  check(history: ResultCase, observations: readonly Observation[], expected: ResultExpected): Verdict {
    const actual = Object.fromEntries(observations.map(({ checkpoint, value }) => [checkpoint, value]));
    return (
      differs('requests', resultLaw.statement, actual.requests, expected.requests) ??
      differs('outcome', resultLaw.statement, actual.outcome, expected.outcome) ??
      pass
    );
  },
});
