#!/usr/bin/env node

import * as fc from 'fast-check';

import { htmlToText, isGitHubHost } from '../src/clean.ts';
import { SiliconFlowEmbeddings } from '../src/embeddings.ts';
import { enrichSources } from '../src/enrich.ts';
import { filterNewsLanguage, newsBoostValue, newsDomainLanguage } from '../src/news.ts';
import { filterOfficialDocs, isDeprecatedDocUrl, officialDomainsForQuery } from '../src/officialDocs.ts';
import { QualityEngine } from '../src/quality.ts';
import { summarizeTechnicalContent } from '../src/summarize.ts';
import { parseRepoSlug } from '../src/technical.ts';
import { equal, ok, same, withRecordingFetch } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const CASES = [];
const invariant = (id, body) => CASES.push({ id, body });
const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const qualitySettings = (overrides = {}) => ({
  languageRouting: false,
  qualityMaxEngines: 4,
  qualityExcludedProviders: [],
  officialDocsEnabled: true,
  newsFreshnessEnabled: false,
  enrichEnabled: false,
  ...overrides,
});

function engineWith({
  settings = qualitySettings(),
  tavily = {},
  main = { sources: [{ url: 'https://news.example/a', title: 'A' }] },
} = {}) {
  const calls = { domains: 0, search: 0 };
  const provider = {
    available: () => tavily.available ?? true,
    ready: async () => tavily.ready ?? true,
    searchWithDomains: async () => {
      calls.domains += 1;
      if (tavily.domains instanceof Error) throw tavily.domains;
      return tavily.domains ?? { sources: [], truncated: false };
    },
    search: async () => {
      calls.search += 1;
      if (tavily.news instanceof Error) throw tavily.news;
      return tavily.news ?? { sources: [], truncated: false };
    },
  };
  const trail = [];
  const runner = {
    candidates: () => ['keenable'],
    attempt: async () => ({ ...main, truncated: false }),
    recordTrail: (capability, tried, answered) => trail.push({ capability, tried, answered }),
  };
  return {
    engine: new QualityEngine({ settings: () => settings, providers: { tavily: provider }, runner, clock: Date.now }),
    calls,
    trail,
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
  equal(newsBoostValue('https://www.163.com/news/1', 'zh'), 0.5, 'a mainstream Chinese host must get the full boost');
  equal(newsBoostValue('https://m.36kr.com/p/1', 'zh'), 0.12, 'any other matching host must get the small boost');
  equal(newsBoostValue('https://www.bbc.com/news/1', 'zh'), 0, 'a language mismatch must boost nothing');
  equal(newsBoostValue('not a url', 'zh'), 0, 'an unparsable URL must boost nothing');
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
  const longHtml = `<html><body>${'<p>Plain words about gardening with enough detail.</p>'.repeat(20)}</body></html>`;
  const settings = { enrichEnabled: true, enrichTopN: 1, enrichSummaryMinChars: 200, enrichSummaryMaxChars: 600 };
  const sources = [{ url: 'https://acme.example/garden', title: 'Garden notes' }];
  const working = { fetch: async () => ({ url: sources[0].url, statusCode: 200, body: { kind: 'html', content: longHtml } }) };
  const [enriched] = await enrichSources({ sources, query: 'garden', settings, fetcher: working, now: Date.now() });
  ok(typeof enriched.summary === 'string' && enriched.summary.length >= 200, 'an HTML page must be turned into a long enough summary');
  const broken = {
    fetch: async () => {
      throw new Error('upstream is down');
    },
  };
  const [kept] = await enrichSources({ sources, query: 'garden', settings, fetcher: broken, now: Date.now() });
  equal(kept, sources[0], 'a failing fetch must hand back the source untouched');
});

invariant('C325', async () => {
  const base = () => ({ requestTimeoutMs: 5_000, siliconflow: { embeddingsEnabled: true, baseURL: 'https://api.siliconflow.invalid/v1' } });
  const withKey = new SiliconFlowEmbeddings({ settings: base, resolveKey: async () => 'gate-fake-key' });
  const noKey = new SiliconFlowEmbeddings({ settings: base, resolveKey: async () => undefined });
  const disabled = {
    settings: () => ({ ...base(), siliconflow: { ...base().siliconflow, embeddingsEnabled: false } }),
    resolveKey: async () => 'k',
  };
  ok(withKey.available(), 'an enabled SiliconFlow endpoint must be available');
  equal(new SiliconFlowEmbeddings(disabled).available(), false, 'a disabled SiliconFlow endpoint must not be available');
  equal(await withKey.ready(), true, 'a resolved key must make the embedding client ready');
  equal(await noKey.ready(), false, 'a missing key must leave the embedding client unready');
  equal(await noKey.embed(['one']), undefined, 'a missing key must embed nothing');
  const vectors = await withRecordingFetch(() => withKey.embed(['a', 'b']), {
    responder: () =>
      jsonResponse({
        data: [
          { index: 0, embedding: [1, 0] },
          { index: 1, embedding: [0, 1] },
        ],
      }),
  });
  same(
    vectors.value,
    [
      [1, 0],
      [0, 1],
    ],
    'the vectors must come back in input order',
  );
  const refused = await withRecordingFetch(() => withKey.embed(['a']), { responder: () => jsonResponse({ error: 'bad key' }, 401) });
  equal(refused.value, undefined, 'an auth failure on every key must embed nothing');
  const deduped = await withRecordingFetch(
    () =>
      withKey.dedupe(
        [
          { url: 'not a url', title: 'A' },
          { url: 'https://a.example/x', title: 'B' },
        ],
        0.95,
      ),
    {
      responder: () =>
        jsonResponse({
          data: [
            { index: 0, embedding: [1, 0] },
            { index: 1, embedding: [0, 1] },
          ],
        }),
    },
  );
  equal(deduped.value.length, 2, 'a source with an unparsable URL must survive dedupe');
});

invariant('C326', async () => {
  const request = { query: 'typescript generics' };
  for (const [tavily, expected, label] of [
    [{ available: false }, 0, 'an unavailable provider must not be asked for official docs'],
    [{ ready: false }, 0, 'an unready provider must not be asked for official docs'],
    [{ domains: new Error('official docs down') }, 1, 'a ready provider must be asked once'],
  ]) {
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
  const request = { query: 'lunar probe launch', routing: { intent: 'news', language: undefined, syntax: {} } };
  for (const [tavily, expected, label] of [
    [{ available: false }, 0, 'an unavailable provider must not be asked for fresh news'],
    [{ ready: false }, 0, 'an unready provider must not be asked for fresh news'],
    [{ news: new Error('news backend down') }, 1, 'a ready provider must be asked once'],
  ]) {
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

invariant('C328', async () => {
  const settings = qualitySettings({ officialDocsEnabled: false, newsFreshnessEnabled: false });
  const request = { query: 'headline today', routing: { intent: 'news', language: 'en', syntax: {} } };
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

let passed = 0;
let failed = 0;
for (const { id, body } of CASES) {
  try {
    await body();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error?.message ?? error).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
