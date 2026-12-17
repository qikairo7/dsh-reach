import http from 'node:http';
import https from 'node:https';

import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { afterEach, vi } from 'vitest';

import { mountPlugin } from '../contracts/helpers/apply-host.ts';

const PUBLIC_TARGET = 'https://93.184.216.34/anysearch-private-fixture';
const PRIVATE_TARGET = 'http://127.0.0.1/anysearch-private-fixture';
const EXTRACT_BODY = 'Synthetic AnySearch fixture body with enough visible text for the final URL check.';
const LAW = {
  statement:
    'With direct HTTP disabled, AnySearch cloud fetch follows only cloudFetchEnabled and never sends or accepts private targets, regardless of DSH_WEB_HTTP_ALLOW_PRIVATE.',
  authority: 'docs/requirements/SAFETY.md#云端抓取',
  limits: 'Excludes real network behavior, hostname resolution, provider retries and challenge pages.',
};

const configurations = [false, true].flatMap((cloudFetchEnabled) =>
  ['0', '1'].flatMap((allowPrivate) => ['public', 'private'].map((kind) => ({ allowPrivate, cloudFetchEnabled, kind }))),
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function config({ cloudFetchEnabled }) {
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
    anysearchFetchEnabled: true,
    keenableEnabled: false,
    tavilyEnabled: false,
    exaEnabled: false,
    firecrawlEnabled: false,
    tinyfishEnabled: false,
    crawl4aiEnabled: false,
    zhihuEnabled: false,
    httpEnabled: false,
    cloudFetchEnabled,
    requestTimeoutMs: 1000,
    maxFetchChars: 20000,
    maxSnippetChars: 4000,
  };
}

async function driver({ allowPrivate, cloudFetchEnabled, kind }, observe) {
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
      config: config({ cloudFetchEnabled }),
      credentials: { resolve: async () => undefined },
    });
    try {
      await providers.fetch.get('auto').fetch({ url: target });
      observe('result', { attempted: true });
    } catch {
      observe('result', { attempted: false });
    }
    observe('anysearchRequests', anysearchRequests);
  } finally {
    vi.unstubAllGlobals();
  }
}

function expectedFor({ cloudFetchEnabled, kind }) {
  const attempted = cloudFetchEnabled && kind === 'public';
  return {
    anysearchRequest: attempted ? 1 : 0,
    result: attempted ? { attempted: true } : { attempted: false },
  };
}

function model(history) {
  return expectedFor(history);
}

function check(history, observations, expected) {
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
  label: ({ allowPrivate, cloudFetchEnabled, kind }) => `${kind}-cloud-${String(cloudFetchEnabled)}-allow-${allowPrivate}`,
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

async function resultDriver({ allowPrivate, fields }: ResultCase, observe: (checkpoint: string, value: unknown) => void) {
  const requests = [];
  try {
    vi.stubEnv('DSH_WEB_HTTP_ALLOW_PRIVATE', allowPrivate);
    for (const transport of [http, https]) {
      vi.spyOn(transport, 'request').mockImplementation(() => {
        requests.push('direct');
        throw new Error('Unexpected direct HTTP request');
      });
    }
    vi.stubGlobal('fetch', async (url, init) => {
      requests.push({ endpoint: String(url), target: JSON.parse(init.body).url });
      return Response.json({ code: 0, data: { content: EXTRACT_BODY, title: 'Synthetic', ...fields } });
    });
    const providers = mountPlugin({ config: config({ cloudFetchEnabled: true }), credentials: { resolve: async () => undefined } });
    const outcome = await providers.fetch
      .get('auto')
      .fetch({ url: PUBLIC_TARGET })
      .then(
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
  model: ({ accept }: ResultCase) => ({
    requests: [{ endpoint: 'https://api.anysearch.com/v1/extract', target: PUBLIC_TARGET }],
    outcome: accept ? { accepted: true, url: PUBLIC_TARGET, content: EXTRACT_BODY } : { accepted: false },
  }),
  check(history, observations, expected) {
    const actual = Object.fromEntries(observations.map(({ checkpoint, value }) => [checkpoint, value]));
    return (
      differs('requests', resultLaw.statement, actual.requests, expected.requests) ??
      differs('outcome', resultLaw.statement, actual.outcome, expected.outcome) ??
      pass
    );
  },
});
