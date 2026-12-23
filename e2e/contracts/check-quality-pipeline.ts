#!/usr/bin/env node

import assert from 'node:assert/strict';

import * as fc from 'fast-check';

import type { WebFetchBody, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { htmlToText, isGitHubHost } from '../../src/clean.ts';
import { enrichSources } from '../../src/enrich.ts';
import type { SourceFetcher } from '../../src/enrich.ts';
import { hasErrorCode, webError } from '../../src/errors.ts';
import { filterNewsLanguage, newsDomainLanguage } from '../../src/news.ts';
import { filterOfficialDocs, isDeprecatedDocUrl, officialDomainsForQuery } from '../../src/officialDocs.ts';
import { QualityEngine } from '../../src/quality.ts';
import type { QualitySettings } from '../../src/quality.ts';
import { parseQuerySyntax } from '../../src/query.ts';
import { queryTerms, summarizeTechnicalContent } from '../../src/summarize.ts';
import { parseRepoSlug } from '../../src/technical.ts';
import { equal, ok, same, runChecks, OFFLINE_FETCH_STUB, createInvariantRegistry } from '../../scripts/gates-lib.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const { invariant, asEntries } = createInvariantRegistry();
type TestQualitySettings = QualitySettings & { tavily?: { enabled?: boolean }; [key: string]: unknown };
type QualitySearchRequest = Parameters<QualityEngine['search']>[0];

interface EngineProviderOptions {
  available?: boolean | (() => boolean);
  ready?: boolean | (() => Promise<boolean>);
  domains?: WebSearchResult | Error;
  news?: WebSearchResult | Error;
  abort?: AbortController;
  abortAt?: 'available' | 'ready' | 'domains' | 'news';
}

interface EngineProvider {
  available(): boolean;
  ready(): Promise<boolean>;
  searchWithDomains(request: QualitySearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
  search(request: QualitySearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
}

interface EngineRunner {
  candidates(capability: 'search', order?: string[]): string[];
  attempt(name: string, capability: 'search', request: QualitySearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  recordTrail(capability: 'search', tried: string[], answered: Array<string | undefined>): void;
}

interface EngineOptions {
  settings?: TestQualitySettings;
  tavily?: EngineProviderOptions;
  main?: Pick<WebSearchResult, 'sources'> & Partial<Pick<WebSearchResult, 'content' | 'truncated'>>;
  mainOrder?: string[];
  mainTavily?: boolean;
  attempted?: Set<string>;
}

const qualitySettings = (overrides: Record<string, unknown> = {}): TestQualitySettings =>
  ({
    languageRouting: false,
    qualityMaxEngines: 4,
    qualityExcludedProviders: [],
    officialDocsEnabled: true,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    ...overrides,
  }) as unknown as TestQualitySettings;

function engineWith({
  settings = qualitySettings(),
  tavily = {},
  main = { sources: [{ url: 'https://news.example/a', title: 'A' }] },
  mainOrder = ['keenable'],
  mainTavily = false,
  attempted,
}: EngineOptions = {}) {
  const calls = { domains: 0, search: 0 };
  const provider: EngineProvider = {
    available: () => {
      if (tavily.abortAt === 'available') tavily.abort?.abort(new DOMException('caller cancelled', 'AbortError'));
      return typeof tavily.available === 'function' ? tavily.available() : (tavily.available ?? true);
    },
    ready: async () => {
      if (tavily.abortAt === 'ready') tavily.abort?.abort(new DOMException('caller cancelled', 'AbortError'));
      return typeof tavily.ready === 'function' ? tavily.ready() : (tavily.ready ?? true);
    },
    searchWithDomains: async () => {
      calls.domains += 1;
      if (tavily.abortAt === 'domains') tavily.abort?.abort(new DOMException('caller cancelled', 'AbortError'));
      if (tavily.domains instanceof Error) throw tavily.domains;
      return tavily.domains ?? { sources: [], truncated: false };
    },
    search: async () => {
      calls.search += 1;
      if (tavily.abortAt === 'news') tavily.abort?.abort(new DOMException('caller cancelled', 'AbortError'));
      if (tavily.news instanceof Error) throw tavily.news;
      return tavily.news ?? { sources: [], truncated: false };
    },
  };
  const trail: Array<{ capability: string; tried: string[]; answered: Array<string | undefined> }> = [];
  const runner: EngineRunner = {
    candidates: () => [...mainOrder],
    attempt: async (name, _capability, request, signal) =>
      mainTavily && name === 'tavily' ? provider.search(request, signal) : { truncated: false, ...main },
    recordTrail: (capability: string, tried: string[], answered: Array<string | undefined>) => trail.push({ capability, tried, answered }),
  };
  return {
    engine: new QualityEngine({ settings: () => settings, providers: { tavily: provider }, runner, clock: Date.now }),
    calls,
    trail,
    attempted,
  };
}

const newsSource = fc.record({
  url: fc.constantFrom(
    'https://www.163.com/news/1',
    'https://m.36kr.com/p/1',
    'https://www.bbc.com/news/1',
    'https://acme.example/page',
    'not a url',
    '',
  ),
  title: fc.oneof(fc.constant(''), fc.constant('今日头条新闻'), fc.constant('Daily headline'), fc.string({ maxLength: 12 })),
});

invariant('C320', async () => {
  const blocks = fc
    .array(fc.integer({ min: 0, max: 997 }), { minLength: 24, maxLength: 60 })
    .map((seeds) => seeds.map((seed, index) => `Section ${index} ${'body '.repeat((seed % 7) + 1)}${seed}`).join('\n\n'));
  await fc.assert(
    fc.property(blocks, (text) => {
      const pieces = text.split('\n\n');
      const summary = summarizeTechnicalContent(text, 'body', 120, 320);
      if (summary.length === 0 || summary.length > 320) return false;
      let previous = -1;
      for (const piece of summary.split('\n\n')) {
        const index = pieces.indexOf(piece);
        if (index < 0) continue;
        if (index <= previous) return false;
        previous = index;
      }
      return previous >= 0;
    }),
  );
  const long = fc.sample(blocks, 1)[0];
  equal(summarizeTechnicalContent(long, 'body', 40_000, 320).length, 320, 'a summary over the maximum must be cut to it');
  for (const term of ['row_number', 'jsonb', '18.4']) {
    const buried = `${'背景 '.repeat(240)} ${term} ${'后文 '.repeat(240)}`;
    const summary = summarizeTechnicalContent(buried, term, 200, 320);
    ok(summary.length >= 200 && summary.length <= 320, `${term} must respect the summary bounds`);
    ok(summary.slice(0, 200).includes(term), `${term} after a long lead must stay visible near the summary start`);
  }
  const surrogate = `${'a'.repeat(319)}😀 row_number ${'后文 '.repeat(80)}`;
  ok(
    summarizeTechnicalContent(surrogate, 'row_number', 200, 320).startsWith('😀 row_number'),
    'a chunk boundary must not split a surrogate pair',
  );
  for (const maxChars of [1, 0.5])
    equal(summarizeTechnicalContent(`😀 ${'后文 '.repeat(20)}`, '', 0, maxChars), '', `${maxChars} must terminate`);
});

invariant('C321', async () => {
  await fc.assert(
    fc.property(fc.array(newsSource, { maxLength: 12 }), fc.constantFrom('zh', 'en', undefined), (sources, language) => {
      const kept = filterNewsLanguage(sources, language);
      if (language === undefined && kept.length !== sources.length) return false;
      if (kept.some((source) => language !== undefined && ![undefined, language].includes(newsDomainLanguage(source.url)))) return false;
      let cursor = -1;
      for (const source of kept) {
        cursor = sources.indexOf(source, cursor + 1);
        if (cursor < 0) return false;
      }
      return filterNewsLanguage(kept, language).length === kept.length;
    }),
  );
  equal(newsDomainLanguage('https://www.163.com/news/1'), 'zh', 'a Chinese news host must read as Chinese');
  equal(newsDomainLanguage('https://www.bbc.com/news/1'), 'en', 'an English news host must read as English');
  equal(newsDomainLanguage('not a url'), undefined, 'an unparsable URL must carry no language');
});

invariant('C322', async () => {
  const part = fc
    .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), { maxLength: 9 })
    .map((chars) => `x${chars.join('')}`);
  await fc.assert(
    fc.property(part, part, (owner, repo) => {
      const parsed = parseRepoSlug(`${owner}/${repo}`);
      return parsed !== undefined && parsed.owner === owner && parsed.repo === repo;
    }),
  );
  equal(parseRepoSlug('acme/tools-beta')?.repo, 'tools-beta', 'a dotted repo name must survive the parse');
  for (const skipped of ['quiet harbor', 'acme/tools:extra', 'plainword', '', 'acme/.tools']) {
    equal(parseRepoSlug(skipped), undefined, `"${skipped}" must not parse as a repository slug`);
  }
});

invariant('C323', () => {
  same(officialDomainsForQuery('typescript generics'), ['typescriptlang.org'], 'a TypeScript query must point at its docs');
  same(officialDomainsForQuery('quiet harbor'), [], 'a query with no matching rule must point nowhere');
  same(
    officialDomainsForQuery('Promise.allSettled Array.map'),
    ['developer.mozilla.org'],
    'method names identify JavaScript reference pages',
  );
  same(officialDomainsForQuery('keep a promise.'), [], 'sentence punctuation alone is not a method name');
  equal(
    officialDomainsForQuery('react vue python rust docker kubernetes aws azure github typescript').length,
    4,
    'the list must stop at four hosts',
  );
  const docs = filterOfficialDocs([{ url: 'https://nodejs.org/docs/v18.x/api/' }, { url: 'https://example.com/x' }, { url: 'not a url' }]);
  same(
    docs.map((source) => source.url),
    ['https://example.com/x', 'not a url'],
    'a deprecated versioned Node doc must be dropped',
  );
  equal(isDeprecatedDocUrl('not a url'), false, 'an unparsable URL must not be called a deprecated doc');
  equal(isGitHubHost('http://[::1'), false, 'an unparsable host must not read as GitHub');
  equal(isGitHubHost('www.github.com'), true, 'a bare GitHub host must read as GitHub');
  equal(htmlToText('<p>hello</p><script>evil()</script>'), 'hello', 'a script body must be dropped from the text');
});

invariant('C324', async () => {
  const longHtml = `<html><body>${'<p>Garden words with enough detail.</p>'.repeat(20)}</body></html>`;
  const settings = { enrichEnabled: true, enrichTopN: 1, enrichSummaryMinChars: 200, enrichSummaryMaxChars: 630 };
  const longSnippet = 'snippet '.repeat(100);
  const snippetOnly = { url: 'https://acme.example/long', summary: ' \n\t', snippet: longSnippet };
  const outside = { url: 'https://acme.example/outside', snippet: 'short' };
  const intact = { url: 'https://acme.example/intact', summary: 'Provider summary', snippet: 'ignored' };
  for (const enrichEnabled of [false, true]) {
    let calls = 0;
    const [first, second, third] = await enrichSources({
      sources: [snippetOnly, outside, intact],
      query: 'garden',
      settings: { ...settings, enrichEnabled },
      fetcher: {
        fetch: async (request) => {
          calls += 1;
          return { url: request.url, statusCode: 200, body: { kind: 'html', content: longHtml }, truncated: false };
        },
      },
      now: Date.now(),
    });
    equal(calls, 0, 'a longer snippet must prevent a shorter replacement');
    same(first, { ...snippetOnly, summary: longSnippet }, 'a blank summary must expose the original snippet to the host limit');
    same(second, { ...outside, summary: outside.snippet }, 'the host limit must also apply beyond the fetch depth');
    equal(third, intact, 'an existing summary must keep its original source');
  }

  const sources = [{ url: 'https://acme.example/garden', title: 'Garden notes' }];
  const working: SourceFetcher = {
    fetch: async (request) => ({
      url: request.url,
      statusCode: 200,
      body: { kind: 'html', content: longHtml },
      truncated: false,
    }),
  };
  const [enriched] = await enrichSources({ sources, query: 'garden', settings, fetcher: working, now: Date.now() });
  ok(typeof enriched.summary === 'string' && enriched.summary.length >= 200, 'an HTML page must be turned into a long enough summary');
  const broken = {
    fetch: async () => {
      throw new Error('upstream is down');
    },
  };
  const [kept] = await enrichSources({ sources, query: 'garden', settings, fetcher: broken, now: Date.now() });
  equal(kept, sources[0], 'a failing fetch must hand back the source untouched');

  const complete = `garden ${'detail '.repeat(40)}`;
  const summarySource = (name: string, summary: string): WebSearchSource => ({
    url: `https://acme.example/${name}`,
    title: name,
    summary,
  });
  const single = async (source: WebSearchSource, query = 'garden', body: WebFetchBody = { kind: 'html', content: longHtml }) => {
    let calls = 0;
    const [result] = await enrichSources({
      sources: [source],
      query,
      settings,
      fetcher: {
        fetch: async (request) => {
          calls += 1;
          return { url: request.url, statusCode: 200, body, truncated: false };
        },
      },
      now: Date.now(),
    });
    return { calls, result };
  };
  const first24 = Array.from({ length: 24 }, (_, index) => `word${String.fromCharCode(97 + index)}`).join(' ');
  equal(queryTerms(`文档 ${first24}`).slice(0, 24)[0], '文档', 'Chinese terms before long English must retain scoring order');
  const cases: Array<[string, WebSearchSource, string, number]> = [
    ['complete summary', summarySource('complete', complete), 'Garden', 0],
    ['late query term', summarySource('late', `${first24} garden ${'detail '.repeat(40)}`), 'garden', 0],
    ['query over 24 terms', summarySource('long-query', `${first24} ${'detail '.repeat(40)}`), `${first24} missingword`, 1],
    ['overlapping Chinese term', summarySource('chinese', `查官方文档 ${'detail '.repeat(40)}`), '文档', 0],
    ['cut version', summarySource('cut-version', `acme sdk ${'x'.repeat(187)} 3.10 notice`), 'acme sdk 3.1', 1],
    ['cut word', summarySource('cut-word', `${'x'.repeat(195)} worker sample`), 'work', 1],
    [
      'complete snippet',
      { url: 'https://acme.example/snippet', title: 'Snippet', summary: '', snippet: `Python v3.13 ${'detail '.repeat(40)}` },
      'python v3.13',
      0,
    ],
    ['missing word', summarySource('missing', complete), 'garden plants', 1],
    ['version boundary', summarySource('version', `Python 3.10 ${'detail '.repeat(40)}`), 'python 3.1', 1],
    ['word boundary', summarySource('network', `network ${'detail '.repeat(40)}`), 'work', 1],
    ['trailing ellipsis', summarySource('ellipsis', `${complete}…`), 'garden', 1],
    ['no valid term', summarySource('no-term', complete), '!!!', 1],
  ];
  for (const [name, source, query, expectedCalls] of cases) {
    const { calls, result } = await single(source, query);
    equal(calls, expectedCalls, `${name} made the wrong fetch decision`);
    if (expectedCalls === 0 && source.snippet) same(result, { ...source, summary: source.snippet }, name);
    else if (expectedCalls === 0) equal(result, source, `${name} must leave the source untouched`);
  }

  const partial = summarySource('partial-clue', `Garden ${'original '.repeat(25)}`);
  const sameClueBody: WebFetchBody = { kind: 'text', content: `Garden ${'detail '.repeat(60)}` };
  const sameClue = await single(partial, 'garden plants', sameClueBody);
  equal(sameClue.calls, 1, 'a partial visible query clue must still allow one enrichment read');
  ok(sameClue.result === partial, 'a longer replacement that adds no visible query clue must be rejected');
  const gained = await single(partial, 'garden plants', { kind: 'text', content: `Garden plants ${'detail '.repeat(60)}` });
  const gainedSummary = gained.result.summary;
  const partialSummary = partial.summary;
  assert(gainedSummary !== undefined, 'the gained summary must be present');
  assert(partialSummary !== undefined, 'the partial summary must be present');
  ok(gainedSummary.length > partialSummary.length, 'a longer replacement must still be accepted when it adds a visible query clue');
  ok(gainedSummary.includes('plants'), 'the accepted replacement must expose the added query clue');

  const mixed = [summarySource('complete', complete), summarySource('short', 'Garden')];
  const requested: string[] = [];
  const mixedResult = await enrichSources({
    sources: mixed,
    query: 'garden',
    settings: { ...settings, enrichTopN: 2 },
    fetcher: {
      fetch: async ({ url }) => {
        requested.push(url);
        return { url, statusCode: 200, body: { kind: 'html', content: longHtml }, truncated: false };
      },
    },
    now: Date.now(),
  });
  same(requested, [mixed[1].url], 'one early stop must not skip the remaining source');
  same(
    mixedResult.map((source) => source.url),
    mixed.map((source) => source.url),
    'enrichment must preserve result count and order',
  );
  const mixedShort = mixedResult[1];
  assert(mixedShort !== undefined, 'the short mixed source must be present');
  const mixedShortSummary = mixedShort.summary;
  assert(mixedShortSummary !== undefined, 'the short mixed source must gain a summary');
  ok(mixedShortSummary.length >= 200, 'a short summary must still be replaced by a long enough one');

  const clueSource = summarySource('release', `Garden v2 ${'original '.repeat(25)}…`);
  const [protectedSource] = await enrichSources({
    sources: [clueSource],
    query: 'garden v2',
    settings,
    fetcher: {
      fetch: async (request) => ({
        url: request.url,
        statusCode: 200,
        body: { kind: 'text', content: `Unrelated ${'x'.repeat(90)}.\n`.repeat(10) },
        truncated: false,
      }),
    },
    now: Date.now(),
  });
  equal(protectedSource, clueSource, 'a replacement that loses an original query clue must be rejected');
});

invariant('quality:empty-results-keep-context', async () => {
  const message = 'No sources available for this request.';
  const { engine } = engineWith({ main: { sources: [], content: message, truncated: true } });
  const result = await engine.search({ query: 'quiet harbor' });
  same(result?.sources, [], 'a provider message must not become a source');
  equal(result?.truncated, true, 'a partial upstream response must stay marked even without sources');
  equal(result?.content, message, 'an empty answer keeps the provider explanation');
});

invariant('quality:constrained-official-docs', async () => {
  const ordinary = { url: 'https://example.com/article', title: 'Article', publishedAt: '2026-01-04' };
  const current = { url: 'https://www.typescriptlang.org/docs/handbook/', title: 'Handbook', publishedAt: '2026-01-05' };
  const old = { url: 'https://www.typescriptlang.org/old', title: 'Earlier', publishedAt: '2024-01-01' };
  const { engine, calls } = engineWith({ main: { sources: [ordinary, old, current] } });
  const dated = await engine.search({ query: 'TypeScript after:2026-01-01' });
  same(
    dated?.sources.map((source) => source.url),
    [current.url, ordinary.url],
    'only in-range sources can receive a ranking preference',
  );
  const scoped = await engine.search({ query: 'TypeScript site:example.com' });
  same(
    scoped?.sources.map((source) => source.url),
    [ordinary.url],
    'ranking cannot restore an out-of-scope domain',
  );
  equal(calls.domains, 0, 'explicit dates and sites suppress extra source requests');
});

invariant('C326', async () => {
  const request: QualitySearchRequest = { query: 'typescript generics' };
  for (const [tavily, expected, label] of [
    [{ available: false }, 0, 'an unavailable provider must not be asked for official docs'],
    [{ ready: false }, 0, 'an unready provider must not be asked for official docs'],
    [{ domains: new Error('official docs down') }, 1, 'a ready provider must be asked once'],
  ] as Array<[EngineProviderOptions, number, string]>) {
    const { engine, calls, trail } = engineWith({ tavily });
    const outcome = await engine.search(request);
    ok(outcome !== undefined && outcome.sources.length === 1, `the main results must survive the ${label}`);
    equal(calls.domains, expected, label);
    if (expected === 1) ok(trail[0].tried.includes('official-docs'), 'a swallowed official-docs failure must still show up in the trail');
  }
  const off = engineWith({ settings: qualitySettings({ tavily: { enabled: false } }), tavily: { domains: new Error('never ask') } });
  await off.engine.search(request);
  equal(off.calls.domains, 0, 'a disabled provider must not be asked for official docs');
});

invariant('C327', async () => {
  const settings = qualitySettings({ officialDocsEnabled: false, newsFreshnessEnabled: true });
  const request: QualitySearchRequest = {
    query: 'lunar probe launch',
    routing: { intent: 'news', language: undefined, syntax: parseQuerySyntax('lunar probe launch') },
  };
  for (const [tavily, expected, label] of [
    [{ available: false }, 0, 'an unavailable provider must not be asked for fresh news'],
    [{ ready: false }, 0, 'an unready provider must not be asked for fresh news'],
    [{ news: new Error('news backend down') }, 1, 'a ready provider must be asked once'],
  ] as Array<[EngineProviderOptions, number, string]>) {
    const { engine, calls, trail } = engineWith({ settings, tavily });
    const outcome = await engine.search(request);
    ok(outcome !== undefined && outcome.sources.length === 1, `the main results must survive the ${label}`);
    equal(calls.search, expected, label);
    if (expected === 1) ok(trail[0].tried.includes('news-freshness'), 'a swallowed news failure must still show up in the trail');
  }
  const fresh = { sources: [{ url: 'https://news.example/fresh', title: 'Fresh' }], truncated: false };
  const added = await engineWith({ settings, tavily: { news: fresh } }).engine.search(request);
  ok(
    added !== undefined && added.sources.some((source) => source.url === 'https://news.example/fresh'),
    'a successful news supplement must be merged in',
  );
  const off = engineWith({ settings: { ...settings, tavily: { enabled: false } }, tavily: { news: new Error('never ask') } });
  await off.engine.search(request);
  equal(off.calls.search, 0, 'a disabled provider must not be asked for fresh news');
});

invariant('quality:supplements-share-attempted-providers', async () => {
  const request: QualitySearchRequest = { query: 'python docs release news' };
  const mainTavily = await engineWith({
    mainOrder: ['anysearch', 'tavily'],
    mainTavily: true,
    settings: qualitySettings({ newsFreshnessEnabled: true }),
    tavily: { news: { sources: [{ url: 'https://news.example/main', title: 'Main' }], truncated: false } },
  });
  const mainResult = await mainTavily.engine.search(request);
  equal(mainTavily.calls.search, 1, 'a provider already used by the main batch must not run a domain or news supplement');
  equal(mainTavily.calls.domains, 0, 'official-docs supplement must share the main attempted set');
  ok(mainResult !== undefined, 'the main result must survive');

  const failedMain = await engineWith({
    mainOrder: ['anysearch', 'tavily'],
    mainTavily: true,
    settings: qualitySettings({ newsFreshnessEnabled: true }),
    tavily: { news: new Error('main tavily failed') },
  });
  const failedResult = await failedMain.engine.search(request);
  equal(failedMain.calls.search, 1, 'a failed main provider must not be retried by supplements');
  equal(failedMain.calls.domains, 0, 'a failed main provider must not run a domain supplement');
  ok(failedResult !== undefined, 'other main results must survive a failed supplement candidate');

  const attempted = new Set<string>();
  const officialFirst = await engineWith({
    mainOrder: ['anysearch'],
    attempted,
    settings: qualitySettings({ newsFreshnessEnabled: true }),
  });
  await officialFirst.engine.search(request, undefined, attempted);
  equal(officialFirst.calls.domains, 1, 'an untried provider may run the official-docs supplement');
  equal(officialFirst.calls.search, 0, 'news-freshness supplement must not repeat the official-docs provider');
  equal(attempted.has('tavily'), true, 'the actual supplement provider must be recorded as attempted');
});

invariant('quality:supplement-readiness-and-failure-trail', async () => {
  const request: QualitySearchRequest = { query: 'python docs release news' };
  let readyCalls = 0;
  const readiness = await engineWith({
    mainOrder: ['anysearch'],
    settings: qualitySettings({ newsFreshnessEnabled: true }),
    tavily: {
      ready: async () => {
        readyCalls += 1;
        throw new Error('provider not ready');
      },
    },
  });
  const readinessResult = await readiness.engine.search(request);
  equal(readyCalls, 1, 'a readiness failure must not cause a second supplement readiness check');
  equal(readiness.calls.domains, 0, 'a readiness failure must not dispatch an official-docs request');
  equal(readiness.calls.search, 0, 'a readiness failure must not dispatch a news request');
  equal(readiness.trail[0].tried.includes('official-docs'), false, 'readiness failure is not an official-docs attempt');
  equal(readiness.trail[0].tried.includes('news-freshness'), false, 'readiness failure is not a news-freshness attempt');
  ok(readinessResult !== undefined, 'main results must survive a supplement readiness failure');

  const newsFailure = await engineWith({
    mainOrder: ['anysearch'],
    settings: qualitySettings({ officialDocsEnabled: false, newsFreshnessEnabled: true }),
    tavily: { news: new Error('news down') },
  });
  const newsResult = await newsFailure.engine.search(request);
  equal(newsFailure.calls.search, 1, 'a news request failure must be dispatched once');
  same(
    newsFailure.trail[0].tried,
    ['anysearch', 'tavily', 'news-freshness'],
    'a failed news request must not duplicate its provider in the trail',
  );
  ok(newsResult !== undefined, 'main results must survive a news supplement failure');

  for (const error of [Object.assign(new Error('cancelled'), { name: 'AbortError' }), webError('cancelled', 'WEB_ABORTED')]) {
    for (const point of ['available', 'ready'] as const) {
      const aborted = await engineWith({
        mainOrder: ['anysearch'],
        settings: qualitySettings({ newsFreshnessEnabled: true }),
        tavily:
          point === 'available'
            ? {
                available: () => {
                  throw error;
                },
              }
            : {
                ready: async () => {
                  throw error;
                },
              },
      });
      const abortedResult = await aborted.engine.search(request);
      equal(aborted.calls.domains, 0, `${point} ${error.name} must not dispatch an official-docs request`);
      equal(aborted.calls.search, 0, `${point} ${error.name} must not dispatch a news request`);
      ok(abortedResult !== undefined, `${point} ${error.name} must preserve main results`);
    }
  }

  for (const supplement of ['official-docs', 'news-freshness'] as const) {
    for (const point of ['available', 'ready', 'dispatch'] as const) {
      const controller = new AbortController();
      const failure = new Error('provider failed after caller cancellation');
      const tavily: EngineProviderOptions = {
        abort: controller,
        abortAt: point === 'dispatch' ? (supplement === 'official-docs' ? 'domains' : 'news') : point,
      };
      if (point === 'available') {
        tavily.available = () => {
          throw failure;
        };
      } else if (point === 'ready') {
        tavily.ready = async () => {
          throw failure;
        };
      } else if (supplement === 'official-docs') {
        tavily.domains = failure;
      } else {
        tavily.news = failure;
      }
      const cancelled = await engineWith({
        mainOrder: ['anysearch'],
        settings: qualitySettings({
          officialDocsEnabled: supplement === 'official-docs',
          newsFreshnessEnabled: supplement === 'news-freshness',
        }),
        tavily,
      });
      let thrown: unknown;
      try {
        await cancelled.engine.search(request, controller.signal);
      } catch (error) {
        thrown = error;
      }
      ok(
        hasErrorCode(thrown, 'WEB_ABORTED'),
        `${supplement} ${point} must propagate caller cancellation even when the provider throws an ordinary error`,
      );
    }

    for (const point of ['available', 'ready', 'dispatch'] as const) {
      const controller = new AbortController();
      const tavily: EngineProviderOptions = {
        abort: controller,
        abortAt: point === 'dispatch' ? (supplement === 'official-docs' ? 'domains' : 'news') : point,
      };
      if (point === 'available') {
        tavily.available = () => false;
      } else if (point === 'ready') {
        tavily.ready = async () => false;
      } else if (supplement === 'official-docs') {
        tavily.domains = { sources: [{ url: 'https://docs.python.org/', title: 'Python' }], truncated: false };
      } else {
        tavily.news = { sources: [{ url: 'https://news.example/item', title: 'News' }], truncated: false };
      }
      const cancelled = await engineWith({
        mainOrder: ['anysearch'],
        settings: qualitySettings({
          officialDocsEnabled: supplement === 'official-docs',
          newsFreshnessEnabled: supplement === 'news-freshness',
        }),
        tavily,
      });
      let thrown: unknown;
      try {
        await cancelled.engine.search(request, controller.signal);
      } catch (error) {
        thrown = error;
      }
      ok(
        hasErrorCode(thrown, 'WEB_ABORTED'),
        `${supplement} ${point} must propagate caller cancellation even when the provider succeeds or reports not ready`,
      );
      equal(
        point === 'dispatch' ? (supplement === 'official-docs' ? cancelled.calls.domains : cancelled.calls.search) : 0,
        point === 'dispatch' ? 1 : 0,
        `${supplement} ${point} must not dispatch a supplement before readiness`,
      );
    }
  }
});

invariant('C328', async () => {
  const settings = qualitySettings({ officialDocsEnabled: false, newsFreshnessEnabled: false });
  const request: QualitySearchRequest = {
    query: 'headline today',
    routing: { intent: 'news', language: 'en', syntax: parseQuerySyntax('headline today') },
  };
  const chinese = engineWith({ settings, main: { sources: [{ url: 'https://www.163.com/news/1', title: '新闻' }] } });
  equal(await chinese.engine.search(request), undefined, 'an all-Chinese batch with an English target must fall through to nothing');
  const mixed = engineWith({
    settings,
    main: {
      sources: [
        { url: 'https://www.163.com/news/1', title: '新闻' },
        { url: 'https://acme.example/page', title: '中文标题' },
      ],
    },
  });
  const fallback = (await mixed.engine.search(request))?.sources.map((source) => source.url);
  same(fallback, ['https://acme.example/page'], 'the fallback must keep only the sources with no domain language');
  const english = engineWith({ settings, main: { sources: [{ url: 'https://www.bbc.com/news/1', title: 'Headline' }] } });
  const filtered = (await english.engine.search(request))?.sources.map((source) => source.url);
  same(filtered, ['https://www.bbc.com/news/1'], 'a non-empty filtered batch must be used as is');
});

await runChecks(asEntries());
