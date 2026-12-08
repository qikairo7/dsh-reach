import { ok, same, equal } from '../gates-lib.mjs';
import { authorityBoost, sortByAuthority } from '../../src/authority.ts';
import { enrichSources } from '../../src/enrich.ts';
import { classifyIntent } from '../../src/intent.ts';
import { countFreshSources, NEWS_FRESHNESS_MIN_DATED, NEWS_FRESHNESS_WINDOW_DAYS, newsBoostValue } from '../../src/news.ts';
import { qualitySettings, fakeSearch, makeEngine, recordingSink, sourceAt } from './lib.mjs';

async function officialDocsRow({ queryHits, hasOfficialSource, withSite, withDate }) {
  const supplement = [];
  const query = `${queryHits ? 'node.js fs promises' : 'quiet harbor'}${withSite ? ' site:example.com' : ''}${withDate ? ' after:2026-01-01' : ''}`;
  const providerSources = hasOfficialSource
    ? [sourceAt('https://nodejs.org/api/fs.html')]
    : [sourceAt('https://stackoverflow.com/questions/1')];
  const settings = () =>
    qualitySettings({
      officialDocsEnabled: true,
      anysearch: { enabled: true },
      tavily: { enabled: true },
      searchCacheMaxEntries: 0,
    });
  const providers = {
    anysearch: fakeSearch({ sources: providerSources, truncated: false }, [], 'anysearch'),
    tavily: {
      id: 'tavily',
      available: () => true,
      ready: async () => true,
      async search() {
        return { sources: [], truncated: false };
      },
      async searchWithDomains() {
        supplement.push('official-docs');
        return { sources: [], truncated: false };
      },
    },
  };
  const engine = makeEngine({ settings, providers });
  await engine.search({ query, maxResults: 10 });
  return supplement;
}

export async function c48OfficialDocsFourConditions() {
  let rows = 0;
  for (const queryHits of [true, false]) {
    for (const hasOfficialSource of [true, false]) {
      for (const withSite of [true, false]) {
        for (const withDate of [true, false]) {
          const expected = queryHits && !hasOfficialSource && !withSite && !withDate;
          const supplement = await officialDocsRow({ queryHits, hasOfficialSource, withSite, withDate });
          equal(
            supplement.length,
            expected ? 1 : 0,
            `official-docs supplement with queryHits=${queryHits} hasOfficialSource=${hasOfficialSource} withSite=${withSite} withDate=${withDate}`,
          );
          rows += 1;
        }
      }
    }
  }
  equal(rows, 16, 'the official-docs truth table did not cover all sixteen rows');
  const disabled = [];
  const settings = () => qualitySettings({ officialDocsEnabled: false, anysearch: { enabled: true }, tavily: { enabled: true } });
  const engine = makeEngine({
    settings,
    providers: {
      anysearch: fakeSearch({ sources: [sourceAt('https://stackoverflow.com/questions/1')], truncated: false }, [], 'anysearch'),
      tavily: {
        id: 'tavily',
        available: () => true,
        ready: async () => true,
        async searchWithDomains() {
          disabled.push('official-docs');
          return { sources: [], truncated: false };
        },
      },
    },
  });
  await engine.search({ query: 'node.js fs promises', maxResults: 10 });
  equal(disabled.length, 0, 'officialDocsEnabled: false did not switch the supplement off');
}

async function newsFreshnessRow({ enabled, isNews, isAi, withDate, freshCount }) {
  const supplement = [];
  const base = isNews ? (isAi ? '2026年11月 AI 行业新闻' : '2026年11月 行业新闻') : 'quiet harbor';
  const query = `${base}${withDate ? ' after:2026-01-01' : ''}`;
  const publishedAt = new Date().toISOString();
  const sources = Array.from({ length: Math.max(freshCount, 1) }, (_, index) =>
    sourceAt(`https://www.sohu.com/a/${index + 1}`, { publishedAt: index < freshCount ? publishedAt : '2020-01-01T00:00:00Z' }),
  );
  const settings = () =>
    qualitySettings({ newsFreshnessEnabled: enabled, keenable: { enabled: true }, tavily: { enabled: true }, searchCacheMaxEntries: 0 });
  const providers = {
    keenable: fakeSearch({ sources, truncated: false }, [], 'keenable'),
    tavily: {
      id: 'tavily',
      available: () => true,
      ready: async () => true,
      async search() {
        supplement.push('news-freshness');
        return { sources: [sourceAt('https://www.sohu.com/a/fresh', { publishedAt })], truncated: false };
      },
    },
  };
  const engine = makeEngine({ settings, providers });
  await engine.search({ query, maxResults: 10 });
  return supplement;
}

export async function c49NewsFreshnessFiveGates() {
  let rows = 0;
  for (const enabled of [true, false]) {
    for (const isNews of [true, false]) {
      for (const isAi of [true, false]) {
        for (const withDate of [true, false]) {
          for (const freshCount of [0, 3]) {
            const expected = enabled && isNews && !isAi && !withDate && freshCount < 3;
            const supplement = await newsFreshnessRow({ enabled, isNews, isAi, withDate, freshCount });
            equal(
              supplement.length,
              expected ? 1 : 0,
              `news supplement with enabled=${enabled} isNews=${isNews} isAi=${isAi} withDate=${withDate} fresh=${freshCount}`,
            );
            rows += 1;
          }
        }
      }
    }
  }
  equal(rows, 32, 'the news-freshness truth table did not cover all thirty-two rows');
  equal(NEWS_FRESHNESS_MIN_DATED, 3, 'the fresh-source threshold changed');
}

export async function c50SupplementFailuresDegrade() {
  const officialFailing = makeEngine({
    settings: () => qualitySettings({ officialDocsEnabled: true }),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://stackoverflow.com/questions/1')], truncated: false }, [], 'keenable'),
      tavily: {
        id: 'tavily',
        available: () => true,
        ready: async () => true,
        async searchWithDomains() {
          throw new Error('tavily down');
        },
      },
    },
  });
  const kept = await officialFailing.search({ query: 'node.js fs promises', maxResults: 10 });
  ok(kept !== undefined, 'a failing official-docs supplement discarded the whole search');
  same(
    kept.sources.map((source) => source.url),
    ['https://stackoverflow.com/questions/1'],
    'a failing supplement lost the merged sources',
  );

  const newsFailing = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://www.sohu.com/a/free')], truncated: false }, [], 'keenable'),
      tavily: {
        id: 'tavily',
        available: () => true,
        ready: async () => true,
        async search() {
          throw new Error('tavily down');
        },
      },
    },
  });
  const news = await newsFailing.search({ query: '2026年11月 行业新闻', maxResults: 10 });
  same(
    news.sources.map((source) => source.url),
    ['https://www.sohu.com/a/free'],
    'a failing news supplement lost the free sources',
  );

  const exhausted = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      keenable: fakeSearch(undefined, [], 'keenable', { fail: true }),
      anysearch: fakeSearch(undefined, [], 'anysearch', { fail: true }),
      zhihu: fakeSearch(undefined, [], 'zhihu', { fail: true }),
    },
  });
  equal(await exhausted.search({ query: '普通查询' }, undefined), undefined, 'an all-failed quality search did not return undefined');
}

export async function c55SiteRecheckAndSupplementTrail() {
  const dropping = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://github.com/deepseek-ai/DeepSeek-V3')], truncated: false }, [], 'keenable'),
      anysearch: fakeSearch(
        {
          sources: [sourceAt('https://github.com/deepseek-ai/DeepSeek-R1'), sourceAt('https://deepseek-harness.github.io/guide')],
          truncated: false,
        },
        [],
        'anysearch',
      ),
    },
  });
  const outcome = await dropping.search({ query: 'deepseek harness site:github.com', maxResults: 10 });
  same(
    outcome.sources.map((source) => source.url),
    ['https://github.com/deepseek-ai/DeepSeek-V3', 'https://github.com/deepseek-ai/DeepSeek-R1'],
    'the merge step let an off-domain source through a site: query',
  );

  const emptyNarrowing = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      anysearch: fakeSearch({ sources: [sourceAt('https://deepseek-harness.github.io/guide')], truncated: false }, [], 'anysearch'),
    },
  });
  same(
    await emptyNarrowing.search({ query: 'deepseek harness site:github.com', maxResults: 10 }),
    { sources: [], truncated: false },
    'a fully filtered site: result did not report the empty narrowing, so the caller falls back to fast mode',
  );

  const sink = recordingSink();
  const trailEngine = makeEngine({
    settings: () => qualitySettings({ officialDocsEnabled: true }),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://stackoverflow.com/questions/8752138')], truncated: false }, [], 'keenable'),
      tavily: {
        id: 'tavily',
        available: () => true,
        ready: async () => true,
        async searchWithDomains() {
          return { sources: [], truncated: false };
        },
      },
    },
    debug: sink.debug,
  });
  await trailEngine.search({ query: 'node.js fs promises', maxResults: 10 });
  const emptyTrail = sink.trails.find((trail) => trail.fields?.capability === 'search');
  same(emptyTrail.fields.tried, ['keenable', 'official-docs'], 'a supplement that ran and found nothing left the trail');
  same(emptyTrail.fields.answered, ['keenable'], 'a zero-yield supplement was recorded as an answerer');

  const answeredSink = recordingSink();
  const answeredEngine = makeEngine({
    settings: () => qualitySettings({ officialDocsEnabled: true }),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://stackoverflow.com/questions/8752138')], truncated: false }, [], 'keenable'),
      tavily: {
        id: 'tavily',
        available: () => true,
        ready: async () => true,
        async searchWithDomains() {
          return { sources: [sourceAt('https://nodejs.org/api/fs.html')], truncated: false };
        },
      },
    },
    debug: answeredSink.debug,
  });
  await answeredEngine.search({ query: 'node.js fs promises', maxResults: 10 });
  const answeredTrail = answeredSink.trails.find((trail) => trail.fields?.capability === 'search');
  same(answeredTrail.fields.tried, ['keenable', 'official-docs'], 'the official-docs supplement left the trail');
  same(answeredTrail.fields.answered, ['keenable', 'official-docs'], 'the official-docs supplement was not recorded as an answerer');

  const skippedSink = recordingSink();
  const skippedEngine = makeEngine({
    settings: () => qualitySettings({ officialDocsEnabled: true, tavily: { enabled: false } }),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://stackoverflow.com/questions/1')], truncated: false }, [], 'keenable'),
      tavily: {
        id: 'tavily',
        available: () => true,
        ready: async () => true,
        async searchWithDomains() {
          return { sources: [], truncated: false };
        },
      },
    },
    debug: skippedSink.debug,
  });
  await skippedEngine.search({ query: 'node.js fs promises', maxResults: 10 });
  const skippedTrail = skippedSink.trails.find((trail) => trail.fields?.capability === 'search');
  same(skippedTrail.fields.tried, ['keenable'], 'a supplement skipped before any call was recorded as tried');
}

async function withYear(year, fn) {
  const RealDate = globalThis.Date;
  const fixed = RealDate.UTC(year, 5, 1);
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixed);
      else super(...args);
    }

    static now() {
      return fixed;
    }
  }
  globalThis.Date = FakeDate;
  try {
    return await fn();
  } finally {
    globalThis.Date = RealDate;
  }
}

export async function d28NewsYearTableRebuilds() {
  const lastYear = await withYear(2026, async () => classifyIntent(`${new Date().getFullYear() - 1} 行业盘点`));
  equal(lastYear, 'news', 'the previous year no longer counts as a news year in the year it follows');
  const twoYearsBack = await withYear(2027, async () => classifyIntent('2025 行业盘点'));
  ok(twoYearsBack !== 'news', 'the news year table did not rebuild after the year rolled over');
  const currentInTwoYears = await withYear(2027, async () => classifyIntent('2026 行业盘点'));
  equal(currentInTwoYears, 'news', 'the year the table rebuilt from no longer counts as news');
  const current = await withYear(2026, async () => classifyIntent('2026 行业盘点'));
  equal(current, 'news', 'the current year does not count as a news year');
  const stale = await withYear(2026, async () => classifyIntent('2019 行业盘点'));
  ok(stale !== 'news', 'a year outside the two-year window counts as news');
}

export async function d18AuthorityScoreTable() {
  const table = [
    ['https://developer.mozilla.org/en-US/docs/Web', 0.2, 'official docs'],
    ['https://deepseek-harness.github.io/docs', 0.2, 'github pages docs'],
    ['https://www.python.org/doc/', 0.2, 'official docs behind www'],
    ['https://www.nasa.gov/mission', 0.15, 'a .gov host'],
    ['https://www.mit.edu/admissions', 0.15, 'a .edu host'],
    ['https://github.com/deepseek-ai/deepseek-harness', 0.1, 'github'],
    ['https://stackoverflow.com/questions/1', 0.1, 'stackoverflow'],
    ['https://en.wikipedia.org/wiki/Search', 0.05, 'wikipedia'],
    ['https://example.com/article', 0, 'a generic host'],
  ];
  for (const [url, expected, label] of table) equal(authorityBoost(url), expected, `the authority prior for ${label}`);
  const deprecated = [
    { source: sourceAt('https://nodejs.org/download/release/v8.0.0/'), score: 0.5, index: 0 },
    { source: sourceAt('https://example.com/blog'), score: 0.5, index: 1 },
  ];
  same(
    sortByAuthority(deprecated).map((entry) => entry.source.url),
    ['https://example.com/blog', 'https://nodejs.org/download/release/v8.0.0/'],
    'a deprecated Node.js release doc still outranks a plain page, so the -0.3 penalty is gone or too small',
  );
  const tied = [
    { source: sourceAt('https://example.com/b'), score: 0.5, index: 1 },
    { source: sourceAt('https://example.com/a'), score: 0.5, index: 0 },
  ];
  same(
    sortByAuthority(tied).map((entry) => entry.source.url),
    ['https://example.com/a', 'https://example.com/b'],
    'equal scores are not stable by index',
  );
  const ranked = [
    { source: sourceAt('https://example.com/b'), score: 0.5, rank: 1 },
    { source: sourceAt('https://example.com/a'), score: 0.5, rank: 0 },
  ];
  same(
    sortByAuthority(ranked).map((entry) => entry.source.url),
    ['https://example.com/a', 'https://example.com/b'],
    'equal scores are not stable by rank',
  );
}

export async function d19TruncatedFromCandidateCount() {
  const sources = Array.from({ length: 12 }, (_, index) => sourceAt(`https://freshgreens.net/log-${index}`));
  for (const enrichEnabled of [false, true]) {
    const engine = makeEngine({
      settings: () => qualitySettings({ enrichEnabled, enrichTopN: 1 }),
      providers: { keenable: fakeSearch({ sources, truncated: false }, [], 'keenable') },
      fetcher: enrichEnabled ? { fetch: async () => ({ body: { kind: 'text', content: 'short' } }) } : undefined,
    });
    const outcome = await engine.search({ query: 'quiet harbor', maxResults: 5 });
    equal(outcome.sources.length, 5, 'the engine returned the wrong number of sources');
    equal(outcome.truncated, true, `truncated is not derived from candidates > target (enrichEnabled=${enrichEnabled})`);
  }
  const few = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://a.example/'), sourceAt('https://b.example/')], truncated: false }, [], 'keenable'),
    },
  });
  const outcome = await few.search({ query: 'quiet harbor', maxResults: 5 });
  equal(outcome.truncated, false, 'a result set under the target is still reported as truncated');
}

function prose(count) {
  return Array.from({ length: count }, (_, index) => `The orbital station log entry number ${index} recorded the daily supply run.`).join(
    '\n',
  );
}

function pageFetcher(content) {
  return { fetch: async () => ({ body: { kind: 'text', content } }) };
}

export async function d23EnrichmentThresholds() {
  const source = [sourceAt('https://freshgreens.net/log', { title: 'Garden log', summary: 'old' })];
  const shortBody = await enrichSources({
    sources: source,
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5 },
    fetcher: pageFetcher('Orbital station log is empty today.'),
  });
  equal(shortBody[0], source[0], 'a body under 200 characters still replaced the summary');

  const shortSummary = await enrichSources({
    sources: source,
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5, enrichSummaryMinChars: 1, enrichSummaryMaxChars: 400 },
    fetcher: pageFetcher(prose(30)),
  });
  equal(shortSummary[0], source[0], 'a candidate summary under 200 characters still replaced the summary');

  const first = await enrichSources({
    sources: source,
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5 },
    fetcher: pageFetcher(prose(60)),
  });
  ok(first[0].summary !== 'old', 'a long body no longer replaces the summary at all');
  const sameLength = 'y'.repeat(first[0].summary.length);
  const equalLength = await enrichSources({
    sources: [sourceAt('https://freshgreens.net/log', { title: 'Garden log', summary: sameLength })],
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5 },
    fetcher: pageFetcher(prose(60)),
  });
  ok(equalLength[0].summary === sameLength, 'a summary of equal length replaced the original, so the rule is not strictly-longer');
  const longer = 'Detailed provider summary. '.repeat(120);
  const kept = await enrichSources({
    sources: [sourceAt('https://freshgreens.net/log', { title: 'Garden log', summary: longer })],
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5 },
    fetcher: pageFetcher(prose(60)),
  });
  equal(kept[0].summary, longer, 'a shorter candidate replaced a longer original summary');

  const nanBound = await enrichSources({
    sources: source,
    query: 'quiet harbor',
    settings: { enrichEnabled: true, enrichTopN: 5, enrichSummaryMinChars: Number.NaN },
    fetcher: pageFetcher(prose(400)),
  });
  ok(
    nanBound[0].summary !== 'old' && nanBound[0].summary.length <= 1_500,
    'a NaN min bound must fall back to the module default: every NaN comparison is false, so an untruncated summary would pass the acceptance ladder and overwrite the provider summary',
  );
}

export async function d24NewsNumbers() {
  equal(NEWS_FRESHNESS_WINDOW_DAYS, 7, 'the freshness window changed');
  equal(NEWS_FRESHNESS_MIN_DATED, 3, 'the fresh-source threshold changed');
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
  equal(countFreshSources([sourceAt('https://a.example/', { publishedAt: now })]), 1, 'a source published now is not fresh');
  equal(countFreshSources([sourceAt('https://a.example/', { publishedAt: old })]), 0, 'a source older than the window is still fresh');
  equal(countFreshSources([sourceAt('https://a.example/')]), 0, 'a source without a date is counted as fresh');
  const table = [
    ['https://www.sohu.com/a/1', 'zh', 0.5, 'a mainstream Chinese outlet'],
    ['https://www.163.com/dy/article/1.html', 'zh', 0.5, 'a mainstream Chinese portal'],
    ['https://www.ithome.com/1', 'zh', 0.12, 'another Chinese news site'],
    ['https://www.reuters.com/technology/', 'en', 0.12, 'an English news site'],
    ['https://www.sohu.com/a/1', 'en', 0, 'a Chinese site against an English query'],
    ['https://example.com/a', 'zh', 0, 'a non-news host'],
  ];
  for (const [url, language, expected, label] of table) equal(newsBoostValue(url, language), expected, `the news boost for ${label}`);
}
