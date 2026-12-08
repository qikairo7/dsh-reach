#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';

import { authorityBoost, sortByAuthority } from '../src/authority.ts';
import {
  PROVIDER_CATALOG,
  PROVIDER_IDS,
  keylessSearchFallback,
  paidFetchFallback,
  paidSearchFallback,
  providerEntry,
  providersWithCapability,
  settingsKeyForProvider,
} from '../src/catalog.ts';
import { fetchDeadlineMs, HOST_TOOL_DEADLINE_MS, internalDeadlineMs, remainingMs } from '../src/deadline.ts';
import { enrichSources } from '../src/enrich.ts';
import { FAILURE_CLASSES, webError } from '../src/errors.ts';
import { bilibiliFetchTarget, githubFetchTarget } from '../src/host.ts';
import { createProviders } from '../src/index.ts';
import { classifyIntent, fastOrder, qualityPair, researchDepth } from '../src/intent.ts';
import { countFreshSources, NEWS_FRESHNESS_MIN_DATED, NEWS_FRESHNESS_WINDOW_DAYS, newsBoostValue } from '../src/news.ts';
import { ProviderRunner } from '../src/providerRunner.ts';
import { AihotProvider, normalizeAihotQuery } from '../src/providers/aihot.ts';
import { AnySearchProvider } from '../src/providers/anysearch.ts';
import { BingProvider } from '../src/providers/bing.ts';
import { ExaProvider } from '../src/providers/exa.ts';
import { FirecrawlProvider, mapFirecrawlSearch } from '../src/providers/firecrawl.ts';
import { crawl4aiProvider } from '../src/providers/crawl4ai.ts';
import { GithubProvider, parseGithubDiscussionsQuery } from '../src/providers/github.ts';
import { HttpFetchProvider } from '../src/providers/http.ts';
import { KeenableProvider } from '../src/providers/keenable.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../src/providers/router.ts';
import { dateBoundary, operatorNote, queryWithoutOperators } from '../src/providers/shared.ts';
import { TavilyProvider } from '../src/providers/tavily.ts';
import { XProvider } from '../src/providers/x.ts';
import { BilibiliProvider } from '../src/providers/bilibili.ts';
import { XhsProvider } from '../src/providers/xhs.ts';
import { isZhihuHost, ZhihuProvider, ZhihuSiteProvider } from '../src/providers/zhihu.ts';
import { QualityEngine } from '../src/quality.ts';
import { parseQuerySyntax, wantsBilibili, wantsX, wantsXhs } from '../src/query.ts';
import { DEFAULT_SEARCH_ORDERS, SEARCH_ROLES, searchRole } from '../src/roles.ts';
import { DEFAULT_SETTINGS, providerSettings, resolveSettings } from '../src/settings.ts';
import { isTechnicalQuery, looksLikeErrorText, wantsGithub } from '../src/technical.ts';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

class Skipped extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Skipped';
  }
}

function ok(condition, message) {
  if (condition !== true) throw new Error(message);
}

function same(actual, expected, message) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) throw new Error(`${message}: expected ${right}, got ${left}`);
}

function equal(actual, expected, message) {
  if (Object.is(actual, expected) !== true) throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
}

function fakeResolveKey(value = 'gate-fake-key') {
  return async () => value;
}

function rawProvider(id, { resolveKey = fakeResolveKey() } = {}) {
  const settings = () => resolveSettings();
  const factories = {
    anysearch: () => new AnySearchProvider({ settings, resolveKey }),
    keenable: () => new KeenableProvider({ settings, resolveKey }),
    tavily: () => new TavilyProvider({ settings, resolveKey }),
    firecrawl: () => new FirecrawlProvider({ settings, resolveKey }),
    crawl4ai: () => new crawl4aiProvider({ settings, resolveKey }),
    zhihu: () => new ZhihuProvider({ settings, resolveKey }),
    'zhihu-site': () => new ZhihuSiteProvider({ settings, resolveKey }),
    aihot: () => new AihotProvider({ settings }),
    exa: () => new ExaProvider({ settings, resolveKey }),
    bing: () => new BingProvider({ settings }),
    github: () => new GithubProvider({ settings, resolveKey }),
    x: () => new XProvider({ settings, resolveKey }),
    bilibili: () => new BilibiliProvider({ settings, resolveKey }),
    xhs: () => new XhsProvider({ settings, resolveKey }),
    http: () => new HttpFetchProvider({ settings }),
  };
  return factories[id]();
}

const JSON_BODY = JSON.stringify({
  code: 0,
  message: 'ok',
  results: [],
  items: [],
  success: true,
  data: { results: [], web: [], news: [] },
  Code: 0,
  Message: 'success',
  Data: { Items: [] },
});

async function withRecordingFetch(fn, { responder } = {}) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      redirect: init?.redirect,
    });
    if (responder !== undefined) return responder(url, init, calls.length - 1);
    return new Response(JSON_BODY, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const value = await fn(calls);
    return { calls, value };
  } finally {
    globalThis.fetch = original;
  }
}

function routerSettings(overrides = {}) {
  return {
    searchMode: 'fast',
    fetchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    chineseSearchOrder: [],
    defaultSearchOrder: [],
    fetchOrder: [],
    searchCacheTtlMs: 10_000,
    searchCacheMaxEntries: 10,
    fetchCacheTtlMs: 10_000,
    fetchCacheMaxEntries: 10,
    breakerFailureThreshold: 3,
    breakerCooldownMs: 60_000,
    ...overrides,
  };
}

function qualitySettings(overrides = {}) {
  return routerSettings({
    searchMode: 'quality',
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: false,
    keenable: { enabled: true },
    anysearch: { enabled: true },
    zhihu: { enabled: true },
    tavily: { enabled: true },
    ...overrides,
  });
}

function fakeSearch(result, calls = [], name = 'probe', { fail = false } = {}) {
  return {
    id: name,
    available: () => true,
    ready: async () => true,
    async search() {
      calls.push(name);
      if (fail) throw new Error(`${name} failed`);
      return typeof result === 'function' ? result() : result;
    },
  };
}

function makeEngine({ settings, providers, embeddings, fetcher, debug }) {
  return new QualityEngine({
    settings,
    providers,
    runner: new ProviderRunner({ settings, providers, debug }),
    embeddings,
    fetcher,
  });
}

function recordingSink() {
  const trails = [];
  return { trails, debug: (message, fields) => trails.push({ message, fields }) };
}

function sourceAt(url, extra = {}) {
  return { url, title: url, ...extra };
}

const SOURCE_DIR = new URL('../src/', import.meta.url);

async function readSources() {
  const files = new Map();
  const walk = async (dir, prefix) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await walk(new URL(`${entry.name}/`, dir), `${rel}/`);
      else if (entry.name.endsWith('.ts')) files.set(rel, await readFile(new URL(entry.name, dir), 'utf8'));
    }
  };
  await walk(SOURCE_DIR, '');
  return files;
}

async function a23ExtraEntrypointsDeclared() {
  for (const entry of PROVIDER_CATALOG) {
    const instance = rawProvider(entry.id);
    const declared = entry.capabilities.includes('domainSearch');
    const implemented = typeof instance.searchWithDomains === 'function';
    equal(
      implemented,
      declared,
      `${entry.id} declares domainSearch=${declared} but searchWithDomains ${implemented ? 'exists' : 'is missing'}`,
    );
  }
  const extras = { searchAdvanced: 'tavily', extractMany: 'tavily' };
  for (const [method, owner] of Object.entries(extras)) {
    for (const entry of PROVIDER_CATALOG) {
      const instance = rawProvider(entry.id);
      const present = typeof instance[method] === 'function';
      equal(present, entry.id === owner, `${entry.id} ${present ? 'exposes' : 'hides'} ${method} while only ${owner} may store it`);
    }
  }
  const sources = await readSources();
  for (const [name, text] of sources) {
    for (const method of ['searchWithDomains', 'searchAdvanced', 'extractMany']) {
      if (!new RegExp(`\\.${method}\\s*\\(`, 'u').test(text)) continue;
      ok(
        new RegExp(`typeof\\s+[\\w.]+\\.${method}\\s*!==\\s*'function'`, 'u').test(text),
        `${name} calls ${method} without first probing that the provider implements it`,
      );
    }
  }
}

const FAILURE_SHAPES = {
  quota: () => Object.assign(new Error('quota exhausted'), { status: 429 }),
  auth: () => Object.assign(new Error('unauthorized'), { status: 401 }),
  'bot-wall': () => Object.assign(new Error('blocked'), { code: 'WEB_BLOCKED_URL' }),
  transient: () => Object.assign(new Error('timed out'), { code: 'WEB_FETCH_TIMEOUT' }),
  'invalid-response': () => Object.assign(new Error('bad body'), { code: 'WEB_INVALID_RESPONSE' }),
  unknown: () => new Error('network down'),
  terminal: () => webError('search aborted', 'WEB_ABORTED'),
};

async function runWhitelistCell(failureClass, whitelist, { threshold = 99, runs = 1 } = {}) {
  const calls = [];
  const error = FAILURE_SHAPES[failureClass]();
  const providers = {
    bad: {
      id: 'bad',
      available: () => true,
      ready: async () => true,
      async search() {
        calls.push('bad');
        throw error;
      },
    },
    good: fakeSearch({ sources: [sourceAt('https://good.example/')], truncated: false }, calls, 'good'),
  };
  const settings = routerSettings({
    chineseSearchOrder: ['bad', 'good'],
    defaultSearchOrder: ['bad', 'good'],
    breakerFailureThreshold: threshold,
    breakerCooldownMs: 60_000,
    fallbackFailureClasses: whitelist,
    bad: { enabled: true },
    good: { enabled: true },
  });
  const runner = new ProviderRunner({ settings: () => settings, providers });
  let thrown;
  for (let run = 0; run < runs; run += 1) {
    try {
      await runner.run({ capability: 'search', order: ['bad', 'good'], request: { query: 'quiet harbor' } });
    } catch (caught) {
      thrown = caught;
    }
  }
  return { calls, thrown, error };
}

async function a13FallbackWhitelistTruthTable() {
  const classes = [...FAILURE_CLASSES, 'terminal'];
  for (const failureClass of classes) {
    const all = [...FAILURE_CLASSES];
    const full = await runWhitelistCell(failureClass, all);
    const without = await runWhitelistCell(
      failureClass,
      all.filter((entry) => entry !== failureClass),
    );
    const empty = await runWhitelistCell(failureClass, []);
    const allowedByDefault = failureClass !== 'terminal';
    if (allowedByDefault) {
      same(full.calls, ['bad', 'good'], `a ${failureClass} failure did not fall back under the default whitelist`);
      same(without.calls, ['bad'], `a ${failureClass} failure fell back while its class was outside the whitelist`);
      equal(without.thrown, without.error, `a non-whitelisted ${failureClass} failure was not rethrown unchanged`);
    } else {
      same(full.calls, ['bad'], 'a terminal error fell back even under the full whitelist');
    }
    same(empty.calls, ['bad'], `an empty whitelist let a ${failureClass} failure fall back`);
    equal(empty.thrown, empty.error, `an empty whitelist replaced the ${failureClass} error`);
  }
}

async function c30EmptyWhitelistAbortsEverything() {
  const undefinedWhitelist = await runWhitelistCell('unknown', undefined);
  same(undefinedWhitelist.calls, ['bad', 'good'], 'an absent whitelist did not default to every failure class');
  const nullWhitelist = await runWhitelistCell('unknown', null);
  same(nullWhitelist.calls, ['bad', 'good'], 'a null whitelist did not default to every failure class');
  const emptyWhitelist = await runWhitelistCell('quota', []);
  same(emptyWhitelist.calls, ['bad'], 'an empty whitelist is not "abort on any failure"');
  const single = await runWhitelistCell('quota', ['quota']);
  same(single.calls, ['bad', 'good'], 'a one-class whitelist did not admit its own class');
  const other = await runWhitelistCell('auth', ['quota']);
  same(other.calls, ['bad'], 'a whitelist admitted a class it does not list');
}

async function c33DisallowedClassSkipsBreakerAndChain() {
  const allowed = await runWhitelistCell('invalid-response', [...FAILURE_CLASSES.filter((entry) => entry !== 'invalid-response')], {
    threshold: 1,
    runs: 3,
  });
  same(allowed.calls, ['bad', 'bad', 'bad'], 'a disallowed failure class fed the breaker and blocked the provider');
  equal(allowed.thrown, allowed.error, 'a disallowed failure class did not stop the chain with its own error');
  const included = await runWhitelistCell('invalid-response', ['invalid-response'], { threshold: 1, runs: 2 });
  same(included.calls, ['bad', 'good', 'good'], 'an allowed failure class did not trip the breaker at the configured threshold');
}

async function a22CatalogDeclaresFiveFields() {
  const groups = ['search', 'fetch', 'domainSearch'];
  for (const entry of PROVIDER_CATALOG) {
    for (const field of ['id', 'capabilities', 'tier', 'operators', 'settingsKey']) {
      ok(entry[field] !== undefined, `${entry.id} declares no ${field}`);
    }
    ok(typeof entry.id === 'string' && entry.id.length > 0, 'a catalog entry has an empty id');
    ok(Array.isArray(entry.capabilities) && entry.capabilities.length > 0, `${entry.id} declares no capability`);
    for (const capability of entry.capabilities) {
      ok(groups.includes(capability), `${entry.id} declares an unknown capability ${capability}`);
    }
    ok(typeof entry.settingsKey === 'string' && entry.settingsKey.length > 0, `${entry.id} declares no settingsKey`);
  }
  const supplements = PROVIDER_CATALOG.filter((entry) => entry.newsSupplement === true).map((entry) => entry.id);
  same(supplements, ['tavily'], 'the news-freshness seam holder moved or multiplied');
  const boosts = PROVIDER_CATALOG.filter((entry) => entry.newsBoost !== undefined).map((entry) => entry.id);
  same(boosts, ['aihot'], 'the news-boost seam holder moved or multiplied');
  equal(PROVIDER_CATALOG.find((entry) => entry.id === 'aihot').newsBoost, 0.5, 'the AIHOT news boost is not 0.5');
  const settings = resolveSettings();
  for (const entry of PROVIDER_CATALOG) {
    equal(settingsKeyForProvider(entry.id), entry.settingsKey, `${entry.id} resolves through another settings section`);
    const section = providerSettings(settings, entry.id);
    ok(section !== null && typeof section === 'object', `${entry.id} resolves to no settings section`);
    equal(typeof section.enabled, 'boolean', `${entry.id} settings section carries no enabled flag`);
  }
  equal(providerSettings(settings, 'zhihu-site'), settings.zhihu, 'zhihu-site no longer shares the zhihu settings section');
}

async function c97TierAndOperatorsDeclared() {
  const tiers = PROVIDER_CATALOG.map((entry) => entry.tier);
  for (const [index, tier] of tiers.entries())
    ok(['free', 'keyless', 'paid'].includes(tier), `${PROVIDER_IDS[index]} declares tier ${tier}`);
  const paid = PROVIDER_CATALOG.filter((entry) => entry.tier === 'paid').map((entry) => entry.id);
  same(paid.slice().sort(), ['crawl4ai', 'firecrawl', 'tavily'], 'the paid tier set drifted');
  const keyless = PROVIDER_CATALOG.filter((entry) => entry.tier === 'keyless').map((entry) => entry.id);
  same(keyless, ['bing'], 'the keyless tier set drifted');
  const vocabulary = ['site', 'lang', 'date', 'language', 'news'];
  for (const entry of PROVIDER_CATALOG) {
    ok(Array.isArray(entry.operators), `${entry.id} declares no operator array`);
    for (const operator of entry.operators) ok(vocabulary.includes(operator), `${entry.id} declares the unknown operator ${operator}`);
  }
  for (const id of ['keenable', 'exa']) {
    same(providerEntry(id).operators, ['site', 'date'], `${id} operator declaration changed`);
  }
  equal(providersWithCapability('search').length, 14, 'the search-capable provider count drifted');
  same(
    providersWithCapability('fetch'),
    ['anysearch', 'keenable', 'tavily', 'firecrawl', 'crawl4ai', 'exa', 'github', 'bilibili', 'http'],
    'the fetch-capable list drifted',
  );
  same(
    PROVIDER_CATALOG.filter((entry) => entry.capabilities.includes('domainSearch')).map((entry) => entry.id),
    ['tavily'],
    'the domain-search capability moved',
  );
}

async function c98FallbackListsAreLiteral() {
  const text = await readFile(new URL('../src/catalog.ts', import.meta.url), 'utf8');
  for (const [name, expected] of [
    ['PAID_SEARCH_FALLBACK', ['tavily', 'crawl4ai', 'firecrawl']],
    ['PAID_FETCH_FALLBACK', ['tavily', 'crawl4ai', 'firecrawl']],
    ['KEYLESS_SEARCH_FALLBACK', ['bing']],
  ]) {
    const match = new RegExp(`const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]\\)`, 'u').exec(text);
    ok(match !== null, `${name} is no longer an explicit frozen literal, so it may be derived from the catalog order`);
    const ids = match[1]
      .split(',')
      .map((item) => item.trim().replace(/^'|'$/gu, ''))
      .filter((item) => item.length > 0);
    same(ids, expected, `${name} does not list its ids as literals in the declared order`);
  }
  same(paidSearchFallback(), ['tavily', 'crawl4ai', 'firecrawl'], 'paidSearchFallback drifted from its declaration');
  same(paidFetchFallback(), ['tavily', 'crawl4ai', 'firecrawl'], 'paidFetchFallback drifted from its declaration');
  same(keylessSearchFallback(), ['bing'], 'keylessSearchFallback drifted from its declaration');
}

async function d5FallbackIdsResolve() {
  for (const list of [paidSearchFallback(), keylessSearchFallback()]) {
    for (const id of list) {
      const entry = providerEntry(id);
      ok(entry !== undefined, `${id} appears in a fallback list but the catalog does not resolve it`);
      equal(entry.id, id, `the catalog resolves ${id} to another provider`);
    }
  }
  const text = await readFile(new URL('../src/catalog.ts', import.meta.url), 'utf8');
  const accessor = /export function paidSearchFallback\(\)[^{]*\{[\s\S]*?\n\}/u.exec(text);
  ok(accessor !== null, 'the paid fallback accessor moved; this check no longer reads the right code');
  ok(
    !/providerEntry\(id\)\?\.id/u.test(accessor[0]),
    'the paid fallback accessor swallows an unknown id with optional chaining instead of failing loudly',
  );
  ok(
    /const (\w+) = providerEntry\(id\);[\s\S]*?if \(\1 === undefined\) throw new TypeError\([\s\S]*?\);\s*return \1\.id;/u.test(
      accessor[0],
    ),
    'the paid fallback accessor no longer fails loudly on an unknown id',
  );
  const settings = resolveSettings();
  for (const id of [...paidSearchFallback(), ...keylessSearchFallback()]) {
    ok(providerSettings(settings, id) !== undefined, `${id} is in a fallback list but resolves to no settings section`);
  }
}

const DISCUSSION_PAGE = `<html><body><h2 id="discussions-list">Discussions</h2><ul aria-labelledby="discussions-list">
<li class="Box-row"><h3><a href="/o/r/discussions/7" class="markdown-title discussion-Link--secondary">How to register a tool</a></h3>
<relative-time datetime="2026-11-29T14:41:50Z">Nov 29, 2026</relative-time></li>
</ul></body></html>`;

async function c130GithubDiscussionEndpoints() {
  const table = [
    ['site:github.com/vercel/next.js/discussions app router', { owner: 'vercel', repo: 'next.js', q: 'app router' }],
    ['site:github.com/vercel/next.js Discussion app router', { owner: 'vercel', repo: 'next.js', q: 'app router' }],
    ['site:github.com/vercel/next.js app router', undefined],
    ['site:github.com discussion app router', undefined],
    ['site:github.com/o/r my discussion-forum package', { owner: 'o', repo: 'r', q: 'my discussion-forum package' }],
  ];
  for (const [query, expected] of table) {
    same(parseGithubDiscussionsQuery(query), expected, `the discussion decision for ${query}`);
  }

  const tokenRun = await withRecordingFetch(
    (calls) =>
      new GithubProvider({ settings: () => resolveSettings(), resolveKey: fakeResolveKey('ghp_fake') })
        .search({
          query: 'site:github.com/o/r/discussions register tool',
          maxResults: 5,
        })
        .then(() => calls),
    {
      responder: () =>
        new Response(JSON.stringify({ data: { search: { nodes: [] } } }), { status: 200, headers: { 'content-type': 'application/json' } }),
    },
  );
  const tokenCall = tokenRun.calls[0];
  equal(
    `${new URL(tokenCall.url).origin}${new URL(tokenCall.url).pathname}`,
    'https://api.github.com/graphql',
    'a token holder did not go to GraphQL',
  );
  equal(tokenCall.method, 'POST', 'the GraphQL discussion search stopped being a POST');
  equal(tokenCall.headers.authorization, 'Bearer ghp_fake', 'the GraphQL request lost its bearer token');
  ok(/type:\s*DISCUSSION/u.test(tokenCall.body.query), 'the GraphQL query no longer asks for the DISCUSSION type');
  ok(/repo:o\/r register tool/u.test(tokenCall.body.variables.q), 'the GraphQL search term lost the repo qualifier');

  const anonymousRun = await withRecordingFetch(
    (calls) =>
      new GithubProvider({ settings: () => resolveSettings(), resolveKey: async () => undefined })
        .search({
          query: 'site:github.com/o/r/discussions app router',
          maxResults: 5,
        })
        .then(() => calls),
    { responder: () => new Response(DISCUSSION_PAGE, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }) },
  );
  const pageCall = anonymousRun.calls[0];
  equal(new URL(pageCall.url).origin, 'https://github.com', 'the anonymous discussion path did not read the public page');
  equal(new URL(pageCall.url).pathname, '/o/r/discussions', 'the anonymous discussion path landed on the wrong page');
  equal(new URL(pageCall.url).searchParams.get('discussions_q'), 'app router', 'the anonymous page lost the search term');
  equal('authorization' in pageCall.headers, false, 'the API token rode on a scraped page request');

  const mappedRun = await withRecordingFetch(
    () =>
      new GithubProvider({ settings: () => resolveSettings(), resolveKey: async () => undefined }).search({
        query: 'site:github.com/o/r/discussions app router',
        maxResults: 5,
      }),
    { responder: () => new Response(DISCUSSION_PAGE, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }) },
  );
  same(
    mappedRun.value.sources.map((source) => source.url),
    ['https://github.com/o/r/discussions/7'],
    'the discussion page mapping lost the row',
  );
  equal(mappedRun.value.sources[0].publishedAt, '2026-11-29T14:41:50Z', 'the discussion row time is not the asked time');
}

async function d26bBilibiliFetchTargetShapes() {
  const table = [
    ['https://www.bilibili.com/video/BV1xx411c7mD', { bvid: 'BV1xx411c7mD' }],
    ['https://bilibili.com/video/BV1xx411c7mD/', { bvid: 'BV1xx411c7mD' }],
    ['https://www.bilibili.com/video/BV1xx411c7mD?p=2', { bvid: 'BV1xx411c7mD', page: 2 }],
    ['https://www.bilibili.com/video/BV1xx411c7mD?p=x', { bvid: 'BV1xx411c7mD' }],
    ['https://www.bilibili.com/video/BV1xx411c7mD?p=0', { bvid: 'BV1xx411c7mD' }],
    ['http://www.bilibili.com/video/BV1xx411c7mD', undefined],
    ['https://m.bilibili.com/video/BV1xx411c7mD', undefined],
    ['https://www.bilibili.com/video/av170001', undefined],
    ['https://www.bilibili.com/video/BV1xx411c7m', undefined],
    ['https://www.bilibili.com/bangumi/play/ep1', undefined],
    ['https://www.bilibili.com/video', undefined],
    ['https://example.com/video/BV1xx411c7mD', undefined],
    ['not a url', undefined],
  ];
  for (const [url, expected] of table) {
    same(bilibiliFetchTarget(url), expected, `bilibiliFetchTarget(${url})`);
  }
}

async function d26GithubFetchTargetShapes() {
  const table = [
    ['https://github.com/o/r', { kind: 'readme', owner: 'o', repo: 'r' }],
    ['https://www.github.com/o/r/', { kind: 'readme', owner: 'o', repo: 'r' }],
    ['https://github.com/o/r/issues/123', { kind: 'issue', owner: 'o', repo: 'r', number: 123 }],
    ['https://github.com/o/r/pull/9', { kind: 'pull', owner: 'o', repo: 'r', number: 9 }],
    ['https://github.com/o/r/releases', { kind: 'releases', owner: 'o', repo: 'r' }],
    ['https://github.com/o/r/releases/', { kind: 'releases', owner: 'o', repo: 'r' }],
    ['https://github.com/o/r/releases/latest', { kind: 'release-latest', owner: 'o', repo: 'r' }],
    ['https://github.com/o/r/releases/tag/v1.0.0', { kind: 'release-tag', owner: 'o', repo: 'r', tag: 'v1.0.0' }],
    ['https://github.com/o/r/releases/tag/release%2F1.0', { kind: 'release-tag', owner: 'o', repo: 'r', tag: 'release/1.0' }],
    ['https://github.com/o/r/releases/tag/', undefined],
    ['https://github.com/o/r/releases/download/v1.0.0/x.zip', undefined],
    ['https://github.com/o/r/releases/unknown', undefined],
    ['https://github.com/o/r/blob/main/x.js', undefined],
    ['https://github.com/o/r/tree/main/src', undefined],
    ['https://raw.githubusercontent.com/o/r/main/x.js', undefined],
    ['https://github.com/o/r/issues/not-a-number', undefined],
    ['https://example.com/o/r', undefined],
    ['not a url', undefined],
  ];
  for (const [url, expected] of table) {
    same(githubFetchTarget(url), expected, `githubFetchTarget(${url})`);
  }
}

async function c23WeakSearchBudget() {
  const calls = [];
  const router = new AutoSearchProvider({
    settings: () =>
      routerSettings({
        defaultSearchOrder: ['keenable', 'anysearch', 'exa'],
        keenable: { enabled: true },
        anysearch: { enabled: true },
        exa: { enabled: true },
      }),
    providers: {
      keenable: fakeSearch({ sources: [], truncated: false }, calls, 'keenable'),
      anysearch: fakeSearch({ sources: [], truncated: false }, calls, 'anysearch'),
      exa: fakeSearch({ sources: [sourceAt('https://exa.example/')], truncated: false }, calls, 'exa'),
    },
  });
  const result = await router.search({ query: 'quiet harbor' });
  same(calls, ['keenable', 'anysearch'], 'the weak-result budget is not exactly one extra free provider');
  equal(result.sources.length, 0, 'the all-weak chain did not return the weak result it kept');
  const single = [];
  const direct = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable'], keenable: { enabled: true } }),
    providers: { keenable: fakeSearch({ sources: [], truncated: false }, single, 'keenable') },
  });
  const outcome = await direct.search({ query: 'quiet harbor' });
  same(single, ['keenable'], 'a zero-source result was treated as an error instead of a weak answer');
  ok(outcome.sources.length === 0, 'a zero-source search did not return its empty answer');
}

async function c24WeakFetchShapes() {
  const bodyProvider = (name, calls, body) => ({
    id: name,
    available: () => true,
    ready: async () => true,
    async fetch() {
      calls.push(name);
      return { url: `https://${name}.example/`, statusCode: 200, body, truncated: false };
    },
  });
  const empty = [];
  const emptyRouter = new AutoFetchProvider({
    settings: () =>
      routerSettings({
        fetchOrder: ['http', 'anysearch', 'tavily'],
        http: { enabled: true },
        anysearch: { enabled: true },
        tavily: { enabled: true },
      }),
    providers: {
      http: bodyProvider('http', empty, { kind: 'text', content: '' }),
      anysearch: bodyProvider('anysearch', empty, { kind: 'text', content: 'anysearch body' }),
      tavily: bodyProvider('tavily', empty, { kind: 'text', content: 'tavily body' }),
    },
  });
  const fetched = await emptyRouter.fetch({ url: 'https://example.com/' });
  same(empty, ['http', 'anysearch'], 'an empty body did not spend exactly one extra free attempt');
  equal(fetched.body.content, 'anysearch body', 'the empty-body chain returned the weak page instead of the strong one');

  const shell = [];
  const shellRouter = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http', 'anysearch'], http: { enabled: true }, anysearch: { enabled: true } }),
    providers: {
      http: bodyProvider('http', shell, { kind: 'html', content: '<div id="root"></div>' }),
      anysearch: bodyProvider('anysearch', shell, { kind: 'text', content: 'real body' }),
    },
  });
  const shellResult = await shellRouter.fetch({ url: 'https://example.com/' });
  same(shell, ['http', 'anysearch'], 'a blank HTML shell was not read as a weak result');
  equal(shellResult.body.content, 'real body', 'the blank-shell chain kept the shell instead of the real body');
}

async function c25WeakNeverEscalatesToPaid() {
  const calls = [];
  const router = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'tavily'], keenable: { enabled: true }, tavily: { enabled: true } }),
    providers: {
      keenable: fakeSearch({ sources: [], truncated: false }, calls, 'keenable'),
      tavily: fakeSearch({ sources: [sourceAt('https://tavily.example/')], truncated: false }, calls, 'tavily'),
    },
  });
  const result = await router.search({ query: 'quiet harbor' });
  same(calls, ['keenable'], 'a weak result escalated into the paid tail');
  equal(result.sources.length, 0, 'the weak result was replaced instead of returned');

  const errorCalls = [];
  const overError = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'tavily'], keenable: { enabled: true }, tavily: { enabled: true } }),
    providers: {
      keenable: fakeSearch(undefined, errorCalls, 'keenable', { fail: true }),
      tavily: fakeSearch({ sources: [sourceAt('https://tavily.example/')], truncated: false }, errorCalls, 'tavily'),
    },
  });
  const paid = await overError.search({ query: 'quiet harbor' });
  same(errorCalls, ['keenable', 'tavily'], 'a paid provider was skipped after a free provider failed with an error');
  equal(paid.sources[0].url, 'https://tavily.example/', 'the paid tail no longer answers after free providers error');

  const fetchCalls = [];
  const fetchRouter = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http', 'tavily'], http: { enabled: true }, tavily: { enabled: true } }),
    providers: {
      http: {
        id: 'http',
        available: () => true,
        ready: async () => true,
        async fetch() {
          fetchCalls.push('http');
          return { url: 'https://http.example/', statusCode: 200, body: { kind: 'text', content: '' }, truncated: false };
        },
      },
      tavily: {
        id: 'tavily',
        available: () => true,
        ready: async () => true,
        async fetch() {
          fetchCalls.push('tavily');
          return { url: 'https://tavily.example/', statusCode: 200, body: { kind: 'text', content: 'tavily body' }, truncated: false };
        },
      },
    },
  });
  await fetchRouter.fetch({ url: 'https://example.com/' });
  same(fetchCalls, ['http'], 'a weak fetch escalated into the paid tail');
}

const TRAIL_KEYS = ['answered', 'capability', 'tried'];

async function c28TrailShapeSnapshot() {
  const successCalls = [];
  const successSink = recordingSink();
  const successRouter = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable'], keenable: { enabled: true } }),
    providers: { keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, successCalls, 'keenable') },
    debug: successSink.debug,
  });
  await successRouter.search({ query: 'quiet harbor' });
  equal(successSink.trails.length, 1, 'a successful search recorded no trail');
  same(Object.keys(successSink.trails[0].fields).sort(), TRAIL_KEYS, 'the trail fields changed shape');

  const terminalSink = recordingSink();
  const terminalRouter = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'http'], keenable: { enabled: true }, http: { enabled: true } }),
    providers: {
      keenable: {
        id: 'keenable',
        available: () => true,
        ready: async () => true,
        async search() {
          throw webError('blocked', 'WEB_PRIVATE_URL');
        },
      },
      http: fakeSearch({ sources: [sourceAt('https://http.example/')], truncated: false }, [], 'http'),
    },
    debug: terminalSink.debug,
  });
  let terminalError;
  try {
    await terminalRouter.search({ query: 'quiet harbor' });
  } catch (error) {
    terminalError = error;
  }
  equal(terminalError?.code, 'WEB_PRIVATE_URL', 'the terminal error did not escape the search');
  equal(terminalSink.trails.length, 1, 'a terminal failure recorded no trail');
  same(Object.keys(terminalSink.trails[0].fields).sort(), TRAIL_KEYS, 'the terminal trail fields changed shape');
  same(terminalSink.trails[0].fields.tried, ['keenable'], 'the terminal trail did not name the backend that failed');
  same(terminalSink.trails[0].fields.answered, [], 'the terminal trail named an answerer');

  const failedSink = recordingSink();
  const failedRouter = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'http'], keenable: { enabled: true }, http: { enabled: true } }),
    providers: {
      keenable: fakeSearch(undefined, [], 'keenable', { fail: true }),
      http: fakeSearch(undefined, [], 'http', { fail: true }),
    },
    debug: failedSink.debug,
  });
  await failedRouter.search({ query: 'quiet harbor' }).catch(() => {});
  equal(failedSink.trails.length, 1, 'an exhausted chain recorded no trail');
  same(Object.keys(failedSink.trails[0].fields).sort(), TRAIL_KEYS, 'the exhausted trail fields changed shape');
  same(failedSink.trails[0].fields.tried, ['keenable', 'http'], 'the exhausted trail lost a tried backend');
  same(failedSink.trails[0].fields.answered, [], 'the exhausted trail named an answerer');
}

async function c34InternalDeadlineDegrades() {
  const controller = new AbortController();
  const engine = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://example.com/a')], truncated: false }, [], 'keenable'),
      anysearch: {
        id: 'anysearch',
        available: () => true,
        ready: async () => true,
        async search() {
          controller.abort(new DOMException('search budget expired', 'TimeoutError'));
          throw webError('fan-out aborted', 'WEB_ABORTED');
        },
      },
    },
  });
  const outcome = await engine.search({ query: 'fan-out budget query' }, controller.signal);
  ok(outcome !== undefined, 'an internal deadline discarded the settled sources');
  same(
    outcome.sources.map((source) => source.url),
    ['https://example.com/a'],
    'the internal deadline lost the surviving source',
  );

  const enrichController = new AbortController();
  const ordered = makeEngine({
    settings: () => qualitySettings({ enrichEnabled: true, enrichTopN: 2 }),
    providers: {
      keenable: fakeSearch(
        { sources: [sourceAt('https://example.com/plain'), sourceAt('https://developer.mozilla.org/docs')], truncated: false },
        [],
        'keenable',
      ),
    },
    fetcher: {
      async fetch() {
        enrichController.abort(new DOMException('search budget expired', 'TimeoutError'));
        throw webError('enrich aborted', 'WEB_ABORTED');
      },
    },
  });
  const sorted = await ordered.search({ query: 'quiet harbor', maxResults: 10 }, enrichController.signal);
  same(
    sorted.sources.map((source) => source.url),
    ['https://developer.mozilla.org/docs', 'https://example.com/plain'],
    'the internal deadline skipped the merge-then-sort order',
  );
}

async function c37CallerCancellationAtEveryStage() {
  const stages = [
    {
      name: 'fan-out',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings(),
          providers: {
            keenable: fakeSearch({ sources: [sourceAt('https://k1.example/')], truncated: false }, [], 'keenable'),
            anysearch: {
              id: 'anysearch',
              available: () => true,
              ready: async () => true,
              async search() {
                controller.abort(new DOMException('caller cancelled', 'AbortError'));
                throw webError('fan-out aborted', 'WEB_ABORTED');
              },
            },
          },
        }),
      request: { query: 'cancel fan-out query' },
    },
    {
      name: 'embeddings',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings(),
          providers: {
            keenable: fakeSearch(
              { sources: [sourceAt('https://k1.example/'), sourceAt('https://k2.example/')], truncated: false },
              [],
              'keenable',
            ),
          },
          embeddings: {
            async dedupe() {
              controller.abort(new DOMException('caller cancelled', 'AbortError'));
              throw webError('embeddings aborted', 'WEB_ABORTED');
            },
          },
        }),
      request: { query: 'dedupe cancel query' },
    },
    {
      name: 'official-docs',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings({ officialDocsEnabled: true }),
          providers: {
            keenable: fakeSearch({ sources: [sourceAt('https://stackoverflow.com/questions/1')], truncated: false }, [], 'keenable'),
            tavily: {
              id: 'tavily',
              available: () => true,
              ready: async () => true,
              async searchWithDomains() {
                controller.abort(new DOMException('caller cancelled', 'AbortError'));
                throw webError('official docs aborted', 'WEB_ABORTED');
              },
            },
          },
        }),
      request: { query: 'node.js fs promises', maxResults: 10 },
    },
    {
      name: 'news-freshness',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings({ newsFreshnessEnabled: true }),
          providers: {
            keenable: fakeSearch(
              { sources: [sourceAt('https://www.sohu.com/a/free', { publishedAt: '2020-01-01T00:00:00Z' })], truncated: false },
              [],
              'keenable',
            ),
            tavily: {
              id: 'tavily',
              available: () => true,
              ready: async () => true,
              async search() {
                controller.abort(new DOMException('caller cancelled', 'AbortError'));
                throw webError('news supplement aborted', 'WEB_ABORTED');
              },
            },
          },
        }),
      request: { query: '2026年11月 行业新闻', maxResults: 10 },
    },
    {
      name: 'enrichment',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings({ enrichEnabled: true, enrichTopN: 1 }),
          providers: { keenable: fakeSearch({ sources: [sourceAt('https://example.com/a')], truncated: false }, [], 'keenable') },
          fetcher: {
            async fetch() {
              controller.abort(new DOMException('caller cancelled', 'AbortError'));
              throw webError('enrich aborted', 'WEB_ABORTED');
            },
          },
        }),
      request: { query: 'quiet harbor', maxResults: 10 },
    },
  ];
  for (const stage of stages) {
    const controller = new AbortController();
    const engine = stage.engine(controller);
    let thrown;
    try {
      await engine.search(stage.request, controller.signal);
    } catch (error) {
      thrown = error;
    }
    equal(thrown?.code, 'WEB_ABORTED', `caller cancellation was swallowed at the ${stage.name} stage`);
  }
}

async function c35FastHeadBudget() {
  const calls = [];
  const seenSecond = [];
  const router = new AutoSearchProvider({
    settings: () =>
      routerSettings({ requestTimeoutMs: 120, defaultSearchOrder: ['slow', 'fast'], slow: { enabled: true }, fast: { enabled: true } }),
    providers: {
      slow: {
        id: 'slow',
        available: () => true,
        ready: async () => true,
        search: () =>
          new Promise((resolve) => setTimeout(() => resolve({ sources: [sourceAt('https://slow.example/')], truncated: false }), 300)),
      },
      fast: {
        id: 'fast',
        available: () => true,
        ready: async () => true,
        async search(request) {
          seenSecond.push(request.fastHead);
          calls.push('fast');
          return { sources: [sourceAt('https://fast.example/')], truncated: false };
        },
      },
    },
  });
  const started = Date.now();
  const result = await router.search({ query: 'quiet harbor' });
  const elapsed = Date.now() - started;
  equal(result.sources[0].url, 'https://fast.example/', 'the fast chain did not fall through to the next provider');
  ok(elapsed < 120, `the head provider was allowed to run ${elapsed} ms, so it did not get the halved budget`);
  equal(seenSecond.length, 1, 'the provider after the head was not called');
  same(seenSecond[0], { name: 'slow', timeoutMs: 60 }, 'the fallback provider did not receive the head budget under the head name');
  ok(seenSecond[0].name !== 'fast', 'the second provider received a head budget of its own instead of the full per-provider timeout');
}

async function c35bFloorProviderKeepsCallerSignal() {
  const caller = new AbortController();
  const received = [];
  const router = new AutoSearchProvider({
    settings: () =>
      routerSettings({
        searchMode: 'fast',
        requestTimeoutMs: 0,
        defaultSearchOrder: ['head', 'floor'],
        head: { enabled: true },
        floor: { enabled: true },
      }),
    providers: {
      head: fakeSearch(undefined, [], 'head', { fail: true }),
      floor: {
        id: 'floor',
        available: () => true,
        ready: async () => true,
        async search(request, signal) {
          received.push(signal);
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (signal?.aborted === true) throw webError('the internal deadline poisoned the floor provider', 'WEB_ABORTED');
          return { sources: [sourceAt('https://floor.example/')], truncated: false };
        },
      },
    },
  });
  const result = await router.search({ query: 'quiet harbor' }, caller.signal);
  equal(result.sources[0].url, 'https://floor.example/', 'the floor provider did not answer after the head failed');
  equal(received.length, 1, 'the floor provider was called more or less than once');
  ok(received[0] === caller.signal, 'the fast fallback received a derived signal instead of the caller signal (#195)');
  equal(received[0]?.aborted, false, 'the internal deadline aborted the caller signal handed to the floor provider (#195)');
}

async function c36DeadlineConstantsAndDateBounds() {
  equal(
    HOST_TOOL_DEADLINE_MS,
    30_000,
    'the host tool deadline must stay at the default 30 s: a result that outlives it is replaced by a timeout message, and the plugin cannot read the host config, so the cap uses the lower default even when the standard preset raises searchTimeoutMs',
  );
  equal(
    internalDeadlineMs({}),
    23_000,
    'the default search budget must be 30 s minus a 7 s return margin kept for host dispatch, card rendering and session teardown after the search returns',
  );
  equal(internalDeadlineMs({ requestTimeoutMs: 30_000 }), 23_000, 'the search budget is not capped at 23 s');
  equal(internalDeadlineMs({ requestTimeoutMs: 2_000 }), 6_000, 'the search budget is not three request timeouts');
  equal(
    internalDeadlineMs({ requestTimeoutMs: 1 }),
    3,
    'a tiny requestTimeoutMs must have no lower bound on purpose: it degrades at once, which is what asking for that timeout means',
  );
  equal(
    fetchDeadlineMs({}),
    25_000,
    'the default fetch budget must be 30 s minus a 5 s margin: smaller than the search margin because a fetch only projects the page it already downloaded, not rank and dedupe a result set',
  );
  equal(fetchDeadlineMs({ requestTimeoutMs: 2_000 }), 6_000, 'the fetch budget is not three request timeouts');
  ok(internalDeadlineMs({ requestTimeoutMs: 60_000 }) < HOST_TOOL_DEADLINE_MS, 'a search may outlive the host tool deadline');

  for (const query of ['after:2026-11-01 node 新闻', 'before:2026-11-01 node 新闻']) {
    const calls = [];
    const router = new AutoSearchProvider({
      settings: () =>
        qualitySettings({
          officialDocsEnabled: true,
          newsFreshnessEnabled: true,
          qualityExcludedProviders: ['tavily'],
          searchCacheMaxEntries: 0,
        }),
      providers: {
        anysearch: fakeSearch({ sources: [sourceAt('https://a.example/', { title: 'A' })], truncated: false }, calls, 'anysearch'),
        tavily: {
          id: 'tavily',
          available: () => true,
          ready: async () => true,
          async search() {
            calls.push('tavily:search');
            return { sources: [], truncated: false };
          },
          async searchWithDomains() {
            calls.push('tavily:domains');
            return { sources: [], truncated: false };
          },
        },
      },
    });
    await router.search({ query });
    same(calls, ['anysearch'], `a dated query (${query}) still ran the supplements`);
  }
}

async function d15RemainingMsFloor() {
  const now = Date.now();
  equal(remainingMs(now - 60_000), 1, 'a spent budget returned 0 or a negative number');
  equal(remainingMs(now - 1), 1, 'a budget one millisecond past due did not floor at 1');
  ok(remainingMs(now + 5_000) > 4_000, 'a live budget is not reported in milliseconds');
}

async function c41AihotTailStrip() {
  const tail = [
    ['DeepSeek Harness 最新版本', 'DeepSeek Harness'],
    ['AI 发布了什么', 'AI'],
    ['模型更新了没', '模型'],
    ['deepseek 新版本', 'deepseek'],
    ['AI 新品上市', 'AI'],
  ];
  for (const [query, expected] of tail) equal(normalizeAihotQuery(query), expected, `the news tail of ${query} was not stripped`);
  const middle = ['版本控制工具', 'node 版本管理', 'Windows 更新 卡住', 'npm publish', '发布订阅'];
  for (const query of middle) equal(normalizeAihotQuery(query), query, `${query} lost a news word that carries its meaning`);
  equal(normalizeAihotQuery('2026年11月 AI 行业新闻'), 'AI', 'dates and generic news words survived normalization');
  equal(normalizeAihotQuery('AI industry news November 2026'), 'AI', 'English dates and news words survived normalization');
}

const ZHIHU_SETTINGS = () => ({
  ...resolveSettings(),
  zhihu: { ...resolveSettings().zhihu, baseURL: 'https://zhihu.gate.invalid', searchMode: 'global' },
});

async function c42ZhihuHostRouting() {
  const zhihuHosts = ['zhihu.com', 'www.zhihu.com', 'zhihu.com/', 'zhihu.com/path', 'ZHIHU.COM', 'zhuanlan.zhihu.com'];
  for (const host of zhihuHosts) ok(isZhihuHost(host) === true, `${host} is no longer read as a Zhihu host`);
  for (const host of ['notzhihu.com', 'zhihu.com.evil.com', 'zhihu.co', 'example.com', '', undefined]) {
    ok(isZhihuHost(host) === false, `${host} is wrongly read as a Zhihu host`);
  }
  const siteQueries = ['www.zhihu.com', 'ZHIHU.COM', 'zhuanlan.zhihu.com', 'm.zhihu.com'];
  for (const host of siteQueries) {
    const settings = ZHIHU_SETTINGS();
    const before = JSON.stringify(settings.zhihu);
    const run = await withRecordingFetch(
      async (calls) => {
        const provider = new ZhihuProvider({ settings: () => settings, resolveKey: fakeResolveKey() });
        await provider.search({ query: `site:${host} 怎么评价 DeepSeek`, maxResults: 4 });
        return calls;
      },
      {
        responder: () =>
          new Response(JSON.stringify({ Code: 0, Message: 'success', Data: { Items: [] } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      },
    );
    const paths = run.calls.map((call) => new URL(call.url).pathname);
    same(paths, ['/api/v1/content/zhihu_search'], `site:${host} did not switch this request to Zhihu site search`);
    equal(new URL(run.calls[0].url).searchParams.get('Filter'), null, `site:${host} still sent a host filter to site search`);
    equal(new URL(run.calls[0].url).searchParams.get('Query'), '怎么评价 DeepSeek', `site:${host} left the operator in the query text`);
    equal(JSON.stringify(settings.zhihu), before, 'the search mutated the user settings instead of routing this request only');
  }
  for (const [host, expected] of [
    ['github.com', 'host=="github.com"'],
    ['zhihu.com.evil.com', 'host=="zhihu.com.evil.com"'],
    ['notzhihu.com', 'host=="notzhihu.com"'],
  ]) {
    const settings = ZHIHU_SETTINGS();
    const run = await withRecordingFetch(
      async (calls) => {
        const provider = new ZhihuProvider({ settings: () => settings, resolveKey: fakeResolveKey() });
        await provider.search({ query: `site:${host} node timeout`, maxResults: 4 });
        return calls;
      },
      {
        responder: () =>
          new Response(JSON.stringify({ Code: 0, Message: 'success', Data: { Items: [] } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      },
    );
    const global = run.calls.find((call) => new URL(call.url).pathname.endsWith('/global_search'));
    ok(global !== undefined, `site:${host} left global search, so the suffix match is too loose`);
    equal(new URL(global.url).searchParams.get('Filter'), expected, `site:${host} built the wrong host filter`);
    equal(new URL(global.url).searchParams.get('Query'), 'node timeout', `site:${host} left the operators in the query text`);
  }
  const dated = await withRecordingFetch(
    async (calls) => {
      const provider = new ZhihuProvider({ settings: ZHIHU_SETTINGS, resolveKey: fakeResolveKey() });
      const result = await provider.search({ query: 'site:zhihu.com after:2026-01-01 怎么评价 DeepSeek', maxResults: 4 });
      return { calls, result };
    },
    {
      responder: () =>
        new Response(JSON.stringify({ Code: 0, Message: 'success', Data: { Items: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    },
  );
  same(
    dated.value.calls.map((call) => new URL(call.url).pathname),
    ['/api/v1/content/zhihu_search'],
    'a dated Zhihu site query left site search',
  );
  equal(
    new URL(dated.value.calls[0].url).searchParams.get('Query'),
    '怎么评价 DeepSeek',
    'a dated Zhihu site query kept the operators in the text',
  );
  ok(
    /after:|before:.*not applied|date/iu.test(dated.value.result.content ?? ''),
    'the dropped date operator was not reported on the result',
  );
}

async function c43KeenableExaOperators() {
  const keenableSettings = () => ({
    ...resolveSettings(),
    keenable: { ...resolveSettings().keenable, baseURL: 'https://keenable.gate.invalid' },
  });
  const exaSettings = () => ({ ...resolveSettings(), exa: { ...resolveSettings().exa, baseURL: 'https://exa.gate.invalid' } });
  const lookalike = JSON.stringify({
    results: [
      { title: 'root', url: 'https://github.com/a' },
      { title: 'io', url: 'https://github.io/a' },
      { title: 'lookalike', url: 'https://github.com.evil.example/a' },
      { title: 'prefix', url: 'https://mygithub.com/a' },
    ],
  });
  for (const [name, build] of [
    ['Keenable', (settings) => new KeenableProvider({ settings, resolveKey: fakeResolveKey() })],
    ['Exa', (settings) => new ExaProvider({ settings, resolveKey: fakeResolveKey() })],
  ]) {
    const settings = name === 'Keenable' ? keenableSettings : exaSettings;
    const run = await withRecordingFetch(
      async (calls) => {
        const provider = build(settings);
        const result = await provider.search({ query: 'site:github.com after:2026-01-01 before:2026 deepseek', maxResults: 3 });
        return { calls, result };
      },
      { responder: () => new Response(lookalike, { status: 200, headers: { 'content-type': 'application/json' } }) },
    );
    const body = run.value.calls[0].body;
    equal(body.query, 'deepseek', `${name} left an operator it translated in the query text`);
    same(
      run.value.result.sources.map((source) => source.url),
      ['https://github.com/a'],
      `${name} kept a lookalike host, so the site filter is not a domain-suffix match`,
    );
    ok(
      body.site === 'github.com' || JSON.stringify(body.includeDomains) === '["github.com"]',
      `${name} did not translate site: into a request parameter`,
    );
  }
}

async function c44OperatorStrippingAtEveryConstructionPoint() {
  const settings = () => resolveSettings();
  const probe = 'deepseek site:example.com lang:zh after:2026-01-01 before:2026-06-30';
  const points = [
    {
      name: 'anysearch.search',
      run: () => new AnySearchProvider({ settings, resolveKey: fakeResolveKey() }).search({ query: probe, maxResults: 5 }),
      payload: (call) => call.body.query,
      translated: [],
    },
    {
      name: 'keenable.search',
      run: () => new KeenableProvider({ settings, resolveKey: fakeResolveKey() }).search({ query: probe, maxResults: 5 }),
      payload: (call) => call.body.query,
      translated: ['site', 'date'],
    },
    {
      name: 'tavily.search',
      run: () => new TavilyProvider({ settings, resolveKey: fakeResolveKey() }).search({ query: probe, maxResults: 5 }),
      payload: (call) => call.body.query,
      translated: ['site', 'lang', 'date'],
    },
    {
      name: 'tavily.searchWithDomains',
      run: () =>
        new TavilyProvider({ settings, resolveKey: fakeResolveKey() }).searchWithDomains(
          { query: 'deepseek site:github.com', maxResults: 3 },
          ['github.com'],
        ),
      payload: (call) => call.body.query,
      translated: ['site'],
    },
    {
      name: 'firecrawl.search',
      run: () => new FirecrawlProvider({ settings, resolveKey: fakeResolveKey() }).search({ query: probe, maxResults: 5 }),
      payload: (call) => call.body.query,
      translated: ['site', 'lang', 'date'],
    },
    {
      name: 'exa.search',
      run: () => new ExaProvider({ settings, resolveKey: fakeResolveKey() }).search({ query: probe, maxResults: 5 }),
      payload: (call) => call.body.query,
      translated: ['site', 'date'],
    },
    {
      name: 'zhihu.search(global)',
      run: () =>
        new ZhihuProvider({ settings: ZHIHU_SETTINGS, resolveKey: fakeResolveKey() }).search({
          query: 'site:github.com after:2026-01-01 node timeout',
          maxResults: 4,
        }),
      payload: (call) => new URL(call.url).searchParams.get('Query'),
      translated: ['site', 'date'],
    },
    {
      name: 'zhihu-site.search',
      run: () =>
        new ZhihuSiteProvider({ settings: ZHIHU_SETTINGS, resolveKey: fakeResolveKey() }).search({
          query: 'site:zhihu.com 怎么评价 DeepSeek',
          maxResults: 4,
        }),
      payload: (call) => new URL(call.url).searchParams.get('Query'),
      translated: ['site'],
    },
    {
      name: 'github.search',
      run: () =>
        new GithubProvider({ settings, resolveKey: fakeResolveKey() }).search({
          query: 'site:github.com/qikairo7/dsh-reach',
          maxResults: 5,
        }),
      payload: (call) => new URL(call.url).searchParams.get('q') ?? call.body?.variables?.q ?? '',
      translated: ['site'],
    },
  ];
  for (const point of points) {
    const run = await withRecordingFetch(
      async (calls) => {
        await point.run();
        return calls;
      },
      { responder: () => new Response(JSON_BODY, { status: 200, headers: { 'content-type': 'application/json' } }) },
    );
    ok(run.calls.length > 0, `${point.name} sent no request`);
    const reading = point.payload(run.calls[0]);
    ok(typeof reading === 'string', `${point.name} sent no query field this gate can read`);
    for (const operator of point.translated) {
      ok(!new RegExp(`(?:^|\\s)${operator}:`, 'u').test(reading), `${point.name} left ${operator}: in the query it sent`);
    }
  }
  same(
    queryWithoutOperators('deepseek harness', { site: undefined, after: undefined }),
    'deepseek harness',
    'a query can change without operators',
  );
  same(
    queryWithoutOperators('deepseek site:github.com harness', { site: 'github.com' }),
    'deepseek harness',
    'site: no longer leaves the query text',
  );
  same(
    queryWithoutOperators('deepseek site:github.com after:2026-01-01 before:2026-06-30', {
      site: 'github.com',
      after: '2026-01-01',
      before: '2026-06-30',
    }),
    'deepseek',
    'the date operators no longer leave the query text',
  );
  same(
    queryWithoutOperators('site:github.com', { site: 'github.com' }),
    'site:github.com',
    'a query that is only operators lost its fallback',
  );
  equal(
    operatorNote('AnySearch', { site: 'example.com' }, ['lang']),
    'Note: AnySearch search takes no site: filter, so site: was not applied to this request.',
    'the operator note no longer names the dropped operator',
  );
  equal(
    operatorNote('AnySearch', { site: 'example.com', after: '2026-01-01', before: '2026-06-30' }, ['lang']),
    'Note: AnySearch search takes no site:, after: and before: filter, so site:, after: and before: were not applied to this request.',
    'the operator note no longer lists every dropped operator',
  );
  equal(
    operatorNote('Tavily', { site: 'example.com', lang: 'zh', after: '2026-01-01' }, ['site', 'lang', 'date']),
    undefined,
    'a fully applied request still carries a note',
  );
}

const PROBES = {
  site: 'DeepSeek site:example.com',
  date: 'DeepSeek after:2026-01-01',
  lang: 'DeepSeek lang:ja',
  language: 'DeepSeek 搜索引擎',
  news: 'DeepSeek 最新 发布 新闻',
};

const OPERATOR_WIRE = {
  anysearch: { language: { probe: PROBES.language, field: 'language', value: 'zh' } },
  keenable: {
    site: { probe: PROBES.site, field: 'site', value: 'example.com' },
    date: { probe: PROBES.date, field: 'published_after', value: '2026-01-01' },
  },
  tavily: {
    site: { probe: PROBES.site, field: 'include_domains', value: 'example.com' },
    lang: { probe: PROBES.lang, field: 'language', value: 'ja' },
    date: { probe: PROBES.date, field: 'start_date', value: '2026-01-01' },
    language: { probe: PROBES.language, field: 'language', value: 'zh' },
    news: { probe: PROBES.news, field: 'topic', value: 'news' },
  },
  firecrawl: {
    site: { probe: PROBES.site, field: 'includeDomains', value: 'example.com' },
    date: { probe: PROBES.date, field: 'tbs', value: '01/01/2026' },
    news: { probe: PROBES.news, field: 'sources', value: 'news' },
  },
  exa: {
    site: { probe: PROBES.site, field: 'includeDomains', value: 'example.com' },
    date: { probe: PROBES.date, field: 'startPublishedDate', value: '2026-01-01T00:00:00.000Z' },
  },
  zhihu: {
    site: { probe: PROBES.site, field: 'Filter', value: 'host=="example.com"' },
    date: { probe: PROBES.date, field: 'Filter', value: 'publish_time>=1767225600' },
    news: { probe: PROBES.news, field: 'SearchDB', value: 'realtime' },
  },
  github: {
    site: { probe: 'DeepSeek site:github.com/qikairo7/dsh-reach', field: 'q', value: 'repo:qikairo7/dsh-reach' },
    date: { probe: PROBES.date, field: 'q', value: 'created:>=2026-01-01' },
  },
  x: { site: { probe: 'DeepSeek site:x.com', field: 'routing', value: 'site:x.com' } },
  bilibili: { site: { probe: 'DeepSeek site:bilibili.com', field: 'routing', value: 'site:bilibili.com' } },
  xhs: { site: { probe: 'DeepSeek site:xiaohongshu.com', field: 'routing', value: 'site:xiaohongshu.com' } },
};

async function c46DeclaredOperatorReachesRequest() {
  for (const kind of ['site', 'date', 'lang', 'language', 'news']) {
    const declaring = PROVIDER_CATALOG.filter((entry) => entry.operators.includes(kind));
    ok(declaring.length > 0, `no provider declares the ${kind} operator, so the map is stale`);
    for (const entry of declaring) {
      const row = OPERATOR_WIRE[entry.id]?.[kind];
      ok(row !== undefined, `${entry.id} declares ${kind} but the wire map has no row for it`);
      if (row.field === 'routing') {
        const routes = entry.id === 'bilibili' ? wantsBilibili(row.probe) : entry.id === 'xhs' ? wantsXhs(row.probe) : wantsX(row.probe);
        equal(routes, true, `${entry.id} declares ${kind} and must act on ${row.probe}`);
        continue;
      }
      const run = await withRecordingFetch(
        async (calls) => {
          await rawProvider(entry.id).search({ query: row.probe, maxResults: 5 });
          return calls;
        },
        { responder: () => new Response(JSON_BODY, { status: 200, headers: { 'content-type': 'application/json' } }) },
      );
      ok(run.calls.length > 0, `${entry.id} sent no request for ${row.probe}`);
      const call = run.calls[0];
      const reading =
        call.body !== undefined && call.body[row.field] !== undefined
          ? JSON.stringify(call.body[row.field])
          : (new URL(call.url).searchParams.get(row.field) ?? '');
      ok(reading.includes(row.value), `${entry.id} does not send ${kind} as ${row.field}=${row.value} (read ${reading})`);
    }
  }
}

async function c45SingleDateBoundaryImplementation() {
  const sources = await readSources();
  const dated = [...sources].filter(([, text]) => /\b12-31\b|\b01-01\b/u.test(text)).map(([name]) => name);
  same(dated, ['providers/shared.ts'], 'a second date-boundary implementation expanded a bare year somewhere else');
  const shared = sources.get('providers/shared.ts');
  ok(/export function dateBoundary\(/u.test(shared), 'the one dateBoundary implementation is gone');
  const formats = [...sources].filter(([, text]) => /dateBoundary\(/u.test(text)).map(([name]) => name);
  ok(formats.length > 1, 'no adapter formats a parsed boundary, so date operators never reach a request');
  for (const name of formats) {
    if (name === 'providers/shared.ts') continue;
    ok(!/function dateBoundary/u.test(sources.get(name)), `${name} declares a second dateBoundary`);
  }
  equal(dateBoundary('2026'), '2026-01-01', 'a bare year no longer bounds at its first day');
  equal(dateBoundary('2026', { endOfPeriod: true }), '2026-12-31', 'a bare year no longer bounds at its last day');
  equal(dateBoundary('2026-02-28'), '2026-02-28', 'a full date was rewritten');
  equal(dateBoundary(undefined), undefined, 'an absent value produced a boundary');
  equal(dateBoundary(20260101), undefined, 'a number produced a boundary');
}

async function c47XStaysOutsideRouting() {
  for (const table of [SEARCH_ROLES.zh, SEARCH_ROLES.en]) {
    for (const row of Object.values(table)) {
      ok(!row.quality.includes('x'), 'X joined a quality role row');
      if (row.fast !== null) ok(!row.fast.includes('x'), 'X joined a fast role row');
    }
  }
  for (const [key, order] of Object.entries(DEFAULT_SEARCH_ORDERS)) ok(!order.includes('x'), `X joined ${key}`);
  equal(DEFAULT_SETTINGS.xTools.enabled, false, 'the X backend is no longer off by default');
  for (const query of ['site:x.com AI', 'site:X.COM AI', 'site:www.x.com AI', 'site:mobile.x.com AI']) {
    equal(wantsX(query), true, `${query} no longer routes to X`);
  }
  for (const query of [
    'AI',
    'site:x.com.evil.com AI',
    'site:notx.com AI',
    'site:twitter.com AI',
    'site:github.com AI',
    'site:x.com.cn AI',
  ]) {
    equal(wantsX(query), false, `${query} wrongly routes to X`);
  }
  equal(
    wantsX('site:twitter.com AI'),
    false,
    'site:twitter.com must not route to X: the X provider passes the query text to the web endpoint unchanged, nobody has measured that endpoint with the operator, and this layer does not strip operators',
  );
  equal(
    parseQuerySyntax('site:x.com.evil.com AI').site,
    'x.com.evil.com',
    'the site value of a lookalike host is no longer read as a host',
  );

  const makeRouter = (xEnabled, mode) => {
    const trails = recordingSink();
    return {
      trails,
      router: new AutoSearchProvider({
        settings: () =>
          routerSettings({
            searchMode: mode,
            intentRouting: true,
            defaultSearchOrder: ['keenable', 'anysearch'],
            chineseSearchOrder: ['keenable', 'anysearch'],
            keenable: { enabled: true },
            anysearch: { enabled: true },
            xTools: { enabled: xEnabled, cookieRef: 'GATE_FAKE_X_COOKIE' },
          }),
        providers: {
          keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, [], 'keenable'),
          anysearch: fakeSearch({ sources: [sourceAt('https://anysearch.example/')], truncated: false }, [], 'anysearch'),
          x: fakeSearch({ sources: [sourceAt('https://x.example/')], truncated: false }, [], 'x'),
        },
        debug: trails.debug,
      }),
    };
  };
  const tried = (sink) => sink.trails.find((trail) => trail.fields?.capability === 'search')?.fields.tried ?? [];
  {
    const { router, trails } = makeRouter(true, 'quality');
    await router.search({ query: 'site:x.com AI' });
    same(tried(trails), ['x', 'keenable', 'anysearch'], 'an enabled X backend did not lead the quality fan-out');
  }
  {
    const { router, trails } = makeRouter(false, 'quality');
    await router.search({ query: 'site:x.com AI' });
    equal(tried(trails).includes('x'), false, 'the default-off X backend joined the fan-out');
  }
  {
    const { router, trails } = makeRouter(true, 'quality');
    await router.search({ query: 'site:x.com.evil.com AI' });
    equal(tried(trails).includes('x'), false, 'a lookalike host routed to X');
  }
  {
    const { router, trails } = makeRouter(true, 'quality');
    await router.search({ query: 'AI' });
    equal(tried(trails).includes('x'), false, 'a query without the operator reached X');
  }
  {
    const { router, trails } = makeRouter(true, 'fast');
    await router.search({ query: 'site:x.com AI' });
    same(tried(trails), ['x'], 'fast mode did not put X at the head of a site:x.com query');
  }
  equal(DEFAULT_SETTINGS.bilibiliTools.enabled, false, 'the Bilibili backend is no longer off by default');
  for (const query of ['site:bilibili.com AI', 'site:BILIBILI.COM AI', 'site:www.bilibili.com AI', 'site:m.bilibili.com AI']) {
    equal(wantsBilibili(query), true, `${query} no longer routes to Bilibili`);
  }
  for (const query of ['AI', 'site:bilibili.com.evil.com AI', 'site:notbilibili.com AI', 'site:x.com AI', 'site:bilibili.com.cn AI']) {
    equal(wantsBilibili(query), false, `${query} wrongly routes to Bilibili`);
  }
  const makeBiliRouter = (biliEnabled) => {
    const trails = recordingSink();
    return {
      trails,
      router: new AutoSearchProvider({
        settings: () =>
          routerSettings({
            searchMode: 'fast',
            intentRouting: true,
            defaultSearchOrder: ['keenable'],
            chineseSearchOrder: ['keenable'],
            keenable: { enabled: true },
            bilibiliTools: { enabled: biliEnabled, cookieRef: 'GATE_FAKE_BILI_COOKIE' },
          }),
        providers: {
          keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, [], 'keenable'),
          bilibili: fakeSearch({ sources: [sourceAt('https://bilibili.example/')], truncated: false }, [], 'bilibili'),
        },
        debug: trails.debug,
      }),
    };
  };
  {
    const { router, trails } = makeBiliRouter(true);
    await router.search({ query: 'site:bilibili.com AI' });
    same(tried(trails), ['bilibili'], 'fast mode did not put Bilibili at the head of a site:bilibili.com query');
  }
  {
    const { router, trails } = makeBiliRouter(false);
    await router.search({ query: 'site:bilibili.com AI' });
    equal(tried(trails).includes('bilibili'), false, 'the default-off Bilibili backend joined the fan-out');
  }
  equal(DEFAULT_SETTINGS.xhsTools.enabled, false, 'the Xiaohongshu backend is no longer off by default');
  for (const query of ['site:xiaohongshu.com AI', 'site:XIAOHONGSHU.COM AI', 'site:www.xiaohongshu.com AI']) {
    equal(wantsXhs(query), true, `${query} no longer routes to Xiaohongshu`);
  }
  for (const query of ['AI', 'site:xiaohongshu.com.evil.com AI', 'site:notxiaohongshu.com AI', 'site:x.com AI']) {
    equal(wantsXhs(query), false, `${query} wrongly routes to Xiaohongshu`);
  }
  const makeXhsRouter = (xhsEnabled) => {
    const trails = recordingSink();
    return {
      trails,
      router: new AutoSearchProvider({
        settings: () =>
          routerSettings({
            searchMode: 'fast',
            intentRouting: true,
            defaultSearchOrder: ['keenable'],
            chineseSearchOrder: ['keenable'],
            keenable: { enabled: true },
            xhsTools: { enabled: xhsEnabled, cookieRef: 'GATE_FAKE_XHS_COOKIE' },
          }),
        providers: {
          keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, [], 'keenable'),
          xhs: fakeSearch({ sources: [sourceAt('https://xhs.example/')], truncated: false }, [], 'xhs'),
        },
        debug: trails.debug,
      }),
    };
  };
  {
    const { router, trails } = makeXhsRouter(true);
    await router.search({ query: 'site:xiaohongshu.com AI' });
    same(tried(trails), ['xhs'], 'fast mode did not put Xiaohongshu at the head of a site:xiaohongshu.com query');
  }
  {
    const { router, trails } = makeXhsRouter(false);
    await router.search({ query: 'site:xiaohongshu.com AI' });
    equal(tried(trails).includes('xhs'), false, 'the default-off Xiaohongshu backend joined the fan-out');
  }
}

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

async function c48OfficialDocsFourConditions() {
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

async function c49NewsFreshnessFiveGates() {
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

async function c50SupplementFailuresDegrade() {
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

async function c51FirecrawlDateShapes() {
  const dropped = ['3 months ago', '2026-11-30junk', '2026-13-45', '', 'yesterday'];
  for (const date of dropped) {
    const result = mapFirecrawlSearch({ success: true, data: { news: [{ title: 'N', url: 'https://n.example/1', snippet: 's', date }] } });
    equal(result.sources[0].publishedAt, undefined, `the relative or malformed date ${JSON.stringify(date)} became publishedAt`);
  }
  for (const date of ['2026-11-30', '2026-11-30T08:00:00.000Z']) {
    const result = mapFirecrawlSearch({ success: true, data: { news: [{ title: 'N', url: 'https://n.example/2', snippet: 's', date }] } });
    equal(result.sources[0].publishedAt, date, `the complete ISO date ${date} was dropped`);
  }
  const mapped = mapFirecrawlSearch({
    success: true,
    data: { web: [{ title: 'F', url: 'https://f.example/', description: 'description' }] },
  });
  equal(mapped.sources[0].snippet, 'description', 'a web result lost its description');
  let threw;
  try {
    mapFirecrawlSearch({ success: false, error: 'bad request' });
  } catch (error) {
    threw = error;
  }
  ok(threw !== undefined && /bad request/u.test(threw.message), 'a failed Firecrawl envelope no longer throws its message');
}

async function c52ResearchDepthDerivation() {
  const table = [
    ['2026年11月 AI 行业新闻', 5, 5],
    ['DeepSeek Harness 最新版本', 5, 5],
    ['BGE 向量模型怎么用', 5, 10],
    ['react useEffect 报错', 5, 10],
    ['how to configure nginx', 5, 10],
    ['quiet harbor', 5, 5],
    ['怎么做红烧肉', 5, 5],
    ['为什么天空是蓝色的', 5, 5],
    ['react 教程', 5, 10],
  ];
  for (const [query, base, expected] of table) equal(researchDepth(query, base), expected, `researchDepth(${query})`);
  equal(
    researchDepth('怎么做红烧肉', 5),
    5,
    'a life how-to a snippet already answers must keep the configured budget, not buy a doubled read',
  );
  equal(
    researchDepth('为什么天空是蓝色的', 5),
    5,
    'a life why-question a snippet already answers must keep the configured budget, not buy a doubled read',
  );
  equal(researchDepth('quiet harbor', 0), 0, 'a zero budget became a positive one');
  equal(researchDepth(undefined, 5), 5, 'a missing query changed the budget');
}

async function c55SiteRecheckAndSupplementTrail() {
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

async function c82RoleTablesStayFree() {
  const searchProviders = providersWithCapability('search');
  for (const table of [SEARCH_ROLES.zh, SEARCH_ROLES.en]) {
    for (const row of Object.values(table)) {
      for (const id of row.quality) {
        equal(providerEntry(id)?.tier, 'free', `${id} sits in a quality role row with tier ${providerEntry(id)?.tier}`);
        ok(searchProviders.includes(id), `${id} sits in a quality role row but cannot search`);
      }
      if (row.fast === null) continue;
      for (const id of row.fast) {
        equal(providerEntry(id)?.tier, 'free', `${id} sits in a fast role row with tier ${providerEntry(id)?.tier}`);
        ok(searchProviders.includes(id), `${id} sits in a fast role row but cannot search`);
      }
    }
  }
}

async function c83ChineseRowsKeepZhihu() {
  ok(SEARCH_ROLES.zh.general.quality.includes('zhihu'), 'the Chinese general row lost Zhihu');
  for (const intent of Object.keys(SEARCH_ROLES.en)) {
    ok(!SEARCH_ROLES.en[intent].quality.includes('zhihu'), `the English ${intent} row gained Zhihu`);
    if (SEARCH_ROLES.en[intent].fast !== null)
      ok(!SEARCH_ROLES.en[intent].fast.includes('zhihu'), `the English ${intent} fast row gained Zhihu`);
  }
  equal(SEARCH_ROLES.zh['ai-news'].quality[0], 'aihot', 'the Chinese AI-news row no longer leads with AIHOT');
  equal(SEARCH_ROLES.en['ai-news'].quality[0], 'aihot', 'the English AI-news row no longer leads with AIHOT');
  equal(
    searchRole('zh', 'chinese-community'),
    SEARCH_ROLES.zh.general,
    'an unmapped Chinese intent no longer falls back to the general row',
  );
  equal(
    searchRole('en', 'chinese-community'),
    SEARCH_ROLES.en.general,
    'an unmapped English intent no longer falls back to the general row',
  );
}

async function c84DefaultOrdersEndWithPaidTail() {
  const tails = {
    chineseSearchOrder: paidSearchFallback(),
    defaultSearchOrder: paidSearchFallback(),
    fetchOrder: paidFetchFallback(),
    cleanFetchOrder: paidFetchFallback(),
  };
  const fetchProviders = providersWithCapability('fetch');
  for (const [key, order] of Object.entries(DEFAULT_SEARCH_ORDERS)) {
    const tail = tails[key];
    same(Object.keys(tails), Object.keys(DEFAULT_SEARCH_ORDERS), `${key} has no declared paid tail`);
    same(order.slice(-tail.length), tail, `${key} does not end with its catalog paid tail`);
    for (const id of order.slice(0, -tail.length)) {
      ok(['free', 'keyless'].includes(providerEntry(id)?.tier), `${key} puts ${id} (tier ${providerEntry(id)?.tier}) before the paid tail`);
    }
  }
  for (const id of DEFAULT_SEARCH_ORDERS.fetchOrder) ok(fetchProviders.includes(id), `${id} in fetchOrder cannot fetch`);
  for (const id of DEFAULT_SEARCH_ORDERS.cleanFetchOrder) ok(fetchProviders.includes(id), `${id} in cleanFetchOrder cannot fetch`);
}

async function c85BingSitsAfterExa() {
  for (const [key, order] of [
    ['chineseSearchOrder', DEFAULT_SEARCH_ORDERS.chineseSearchOrder],
    ['defaultSearchOrder', DEFAULT_SEARCH_ORDERS.defaultSearchOrder],
  ]) {
    ok(order.indexOf('exa') < order.indexOf('bing'), `${key} no longer places exa before bing`);
    ok(order.indexOf('bing') < order.indexOf('tavily'), `${key} no longer places the keyless floor before the paid tail`);
    equal(order.includes('bing', order.indexOf('tavily')), false, `${key} places bing inside the paid tail`);
  }
}

async function c86OrdersDeriveFromRoleTable() {
  for (const [key, value] of Object.entries(DEFAULT_SEARCH_ORDERS)) {
    equal(DEFAULT_SETTINGS[key], value, `${key} is hand-written instead of deriving from the role table`);
  }
  same(
    DEFAULT_SEARCH_ORDERS.chineseSearchOrder.slice(0, 3),
    [...SEARCH_ROLES.zh.general.quality, 'exa'].slice(0, 3),
    'the Chinese order no longer starts from the Chinese role row',
  );
  same(
    DEFAULT_SEARCH_ORDERS.defaultSearchOrder.slice(0, 3),
    [...SEARCH_ROLES.en.general.quality, 'exa'].slice(0, 3),
    'the English order no longer starts from the English role row',
  );
}

async function c87SixCellOrderTable() {
  const called = [];
  const make = (settings) =>
    new AutoSearchProvider({
      settings: () => settings,
      providers: {
        keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, called, 'keenable'),
        anysearch: fakeSearch({ sources: [sourceAt('https://anysearch.example/')], truncated: false }, called, 'anysearch'),
        zhihu: fakeSearch({ sources: [sourceAt('https://zhihu.example/')], truncated: false }, called, 'zhihu'),
        exa: fakeSearch({ sources: [sourceAt('https://exa.example/')], truncated: false }, called, 'exa'),
        github: fakeSearch({ sources: [sourceAt('https://github.example/')], truncated: false }, called, 'github'),
        http: {
          id: 'http',
          available: () => true,
          ready: async () => true,
          async fetch() {
            called.push('http');
            return { url: 'https://http.example/', statusCode: 200, body: { kind: 'text', content: '' }, truncated: false };
          },
        },
      },
    });
  const providerSettingsFor = {
    keenable: { enabled: true },
    anysearch: { enabled: true },
    zhihu: { enabled: true },
    exa: { enabled: true },
    github: { enabled: true },
    http: { enabled: true },
  };
  const cell = async (label, settings, query, expectedFirst) => {
    called.length = 0;
    await make({ ...settings, ...providerSettingsFor }).search({ query });
    same(called.slice(0, 1), [expectedFirst], `the ${label} cell routed to the wrong provider chain`);
  };
  const settingsOrders = ['keenable', 'anysearch'];
  const flippedSearches = ['anysearch', 'zhihu'];
  await cell(
    'fast / intentRouting off / Chinese',
    routerSettings({ searchMode: 'fast', intentRouting: false, chineseSearchOrder: settingsOrders, defaultSearchOrder: flippedSearches }),
    'DeepSeek 插件开发',
    'keenable',
  );
  await cell(
    'fast / intentRouting off / English',
    routerSettings({ searchMode: 'fast', intentRouting: false, chineseSearchOrder: settingsOrders, defaultSearchOrder: flippedSearches }),
    'quiet harbor',
    'anysearch',
  );
  await cell(
    'fast / intentRouting on / general intent',
    routerSettings({ searchMode: 'fast', intentRouting: true, chineseSearchOrder: settingsOrders, defaultSearchOrder: settingsOrders }),
    'quiet harbor',
    'keenable',
  );
  await cell(
    'fast / intentRouting on / technical intent',
    routerSettings({ searchMode: 'fast', intentRouting: true, chineseSearchOrder: ['http'], defaultSearchOrder: ['http'] }),
    'react useEffect 闭包陷阱',
    'keenable',
  );
  for (const intentRouting of [true, false]) {
    called.length = 0;
    await make({
      ...qualitySettings(),
      intentRouting,
      chineseSearchOrder: ['http'],
      defaultSearchOrder: ['http'],
      ...providerSettingsFor,
    }).search({ query: 'quiet harbor' });
    equal(called.includes('http'), false, `quality mode read the settings chain with intentRouting=${intentRouting}`);
    ok(called.length > 0, `quality mode called nothing with intentRouting=${intentRouting}`);
  }
  called.length = 0;
  await make({
    ...routerSettings({ searchMode: 'fast', intentRouting: true, chineseSearchOrder: ['http'], defaultSearchOrder: ['http'] }),
    ...providerSettingsFor,
  }).search({ query: '2026年11月 AI 行业新闻' });
  equal(called.includes('http'), false, 'an intent-routed fast chain still read the settings order');
  same(called.slice(0, 1), ['zhihu'], 'the AI-news fast chain did not follow the role row after the AIHOT slot was unregistered');
}

async function c88CatalogOrderIsRegistrationOrder() {
  const providers = createProviders({ settings: () => resolveSettings(), resolveKey: fakeResolveKey() });
  same(Object.keys(providers), PROVIDER_IDS, 'the registered provider order drifted from the catalog order');
  for (const id of PROVIDER_IDS) ok(providers[id] !== undefined, `${id} is in the catalog but never registered`);
}

async function c90RoutingIsPure() {
  const variants = [
    resolveSettings(),
    { ...resolveSettings(), chineseSearchOrder: ['tavily', 'exa'], defaultSearchOrder: ['exa', 'tavily'] },
    { ...resolveSettings(), intentRouting: false },
  ];
  const queries = ['DeepSeek 插件开发', '怎么评价 DeepSeek', '2026年11月 AI 最新新闻', 'Node.js fetch timeout', 'USD CNY exchange rate'];
  const outputs = (query, settings) => {
    const intent = classifyIntent(query);
    return { intent, fastOrder: fastOrder(query, settings, intent), qualityPair: qualityPair(query, intent) };
  };
  const baseline = variants.map((settings) => {
    const pristine = JSON.stringify(settings);
    const snapshot = queries.map((query) => outputs(query, settings));
    equal(JSON.stringify(settings), pristine, 'routing mutated the settings it was handed');
    return JSON.parse(JSON.stringify(snapshot));
  });
  const originalNow = Date.now;
  const originalRandom = Math.random;
  let tick = 0;
  Date.now = () => 1_800_000_000_000 + (tick += 1) * 79_193;
  Math.random = () => 0.123_456_789;
  try {
    variants.forEach((settings, variantIndex) => {
      queries.forEach((query, queryIndex) => {
        same(
          outputs(query, settings),
          baseline[variantIndex][queryIndex],
          `routing output for ${query} depends on the clock or randomness`,
        );
      });
    });
  } finally {
    Date.now = originalNow;
    Math.random = originalRandom;
  }
  for (const settings of variants) {
    for (const query of queries) {
      same(outputs(query, settings), outputs(query, settings), `routing output for ${query} is not stable across calls`);
    }
  }
}

async function c91TechnicalVocabulary() {
  const positives = [
    'react',
    'vue',
    'css grid',
    'sql 索引',
    'docker compose',
    'k8s 部署',
    'nginx 配置',
    'git rebase',
    'regex 语法',
    'useMemo 依赖',
  ];
  for (const query of positives) ok(isTechnicalQuery(query) === true, `${query} is no longer technical`);
  for (const query of ['digital marketing tips', 'a success story', 'recommend a restaurant', 'legitimate business', '这个数字怎么读']) {
    ok(isTechnicalQuery(query) === false, `${query} is wrongly technical, so a short word lost its word boundary`);
  }
  equal(classifyIntent('react useEffect 闭包陷阱'), 'technical', 'a front-end query no longer classifies as technical');
  equal(classifyIntent('docker compose 网络'), 'technical', 'an ops query no longer classifies as technical');
  for (const query of ['这个数字怎么读', 'recommend a restaurant', '今天天气怎么样']) {
    ok(classifyIntent(query) !== 'technical', `${query} wrongly classifies as technical`);
  }
  ok(wantsGithub('facebook/react') === true, 'a repo slug no longer routes to GitHub');
  ok(wantsGithub('input/output format') === false, 'a generic slash pair wrongly routes to GitHub');
  ok(wantsGithub('node.js/utf-8') === false, 'a file path wrongly routes to GitHub');
  ok(isTechnicalQuery('user manual') === false, 'a lowercase use-prefixed word triggered the hook branch');
  ok(looksLikeErrorText('ERR_MODULE_NOT_FOUND') === true, 'a Node ERR_ error code no longer reads as an error');
  ok(wantsGithub('utf-8') === false, 'a standard spec id wrongly routes to GitHub');
  ok(wantsGithub('dsh-reach') === true, 'a bare package name no longer routes to GitHub');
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

async function d28NewsYearTableRebuilds() {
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

async function d12CapabilitySwitchUsesNotFalse() {
  const providers = {
    alpha: { search: async () => ({ sources: [] }), available: () => true, ready: async () => true },
    beta: { search: async () => ({ sources: [] }), available: () => true, ready: async () => true },
    gamma: { search: async () => ({ sources: [] }), available: () => true, ready: async () => true },
    delta: { fetch: async () => ({ body: { kind: 'text', content: '' } }), available: () => true, ready: async () => true },
  };
  const runner = new ProviderRunner({
    providers,
    settings: () => ({
      alpha: { enabled: true, searchEnabled: false, fetchEnabled: true },
      beta: { enabled: true, searchEnabled: true, fetchEnabled: false },
      gamma: { enabled: 'false' },
      delta: { enabled: true },
    }),
  });
  same(runner.candidates('search', ['alpha', 'beta']), ['beta'], 'a false searchEnabled did not remove the provider');
  same(runner.candidates('search', ['beta', 'gamma']), ['beta', 'gamma'], 'a non-boolean enabled value removed the provider');
  same(runner.candidates('fetch', ['alpha', 'beta', 'delta']), ['delta'], 'the fetch capability switch is not honoured');
  same(runner.candidates('search', ['gamma']), ['gamma'], 'a string "false" enabled value was read as off instead of "not false"');
  same(runner.candidates('search', ['missing', 'beta']), ['beta'], 'an unregistered name was returned as a candidate');
}

async function d18AuthorityScoreTable() {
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

async function d19TruncatedFromCandidateCount() {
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

async function d23EnrichmentThresholds() {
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

async function d24NewsNumbers() {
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

const CHECKS = [
  ['A23', a23ExtraEntrypointsDeclared],
  ['A13', a13FallbackWhitelistTruthTable],
  ['A22', a22CatalogDeclaresFiveFields],
  ['C130', c130GithubDiscussionEndpoints],
  ['C23', c23WeakSearchBudget],
  ['C24', c24WeakFetchShapes],
  ['C25', c25WeakNeverEscalatesToPaid],
  ['C28', c28TrailShapeSnapshot],
  ['C30', c30EmptyWhitelistAbortsEverything],
  ['C33', c33DisallowedClassSkipsBreakerAndChain],
  ['C34', c34InternalDeadlineDegrades],
  ['C35', c35FastHeadBudget],
  ['C35B', c35bFloorProviderKeepsCallerSignal],
  ['C36', c36DeadlineConstantsAndDateBounds],
  ['C37', c37CallerCancellationAtEveryStage],
  ['C41', c41AihotTailStrip],
  ['C42', c42ZhihuHostRouting],
  ['C43', c43KeenableExaOperators],
  ['C44', c44OperatorStrippingAtEveryConstructionPoint],
  ['C45', c45SingleDateBoundaryImplementation],
  ['C46', c46DeclaredOperatorReachesRequest],
  ['C47', c47XStaysOutsideRouting],
  ['C48', c48OfficialDocsFourConditions],
  ['C49', c49NewsFreshnessFiveGates],
  ['C50', c50SupplementFailuresDegrade],
  ['C51', c51FirecrawlDateShapes],
  ['C52', c52ResearchDepthDerivation],
  ['C55', c55SiteRecheckAndSupplementTrail],
  ['C82', c82RoleTablesStayFree],
  ['C83', c83ChineseRowsKeepZhihu],
  ['C84', c84DefaultOrdersEndWithPaidTail],
  ['C85', c85BingSitsAfterExa],
  ['C86', c86OrdersDeriveFromRoleTable],
  ['C87', c87SixCellOrderTable],
  ['C88', c88CatalogOrderIsRegistrationOrder],
  ['C90', c90RoutingIsPure],
  ['C91', c91TechnicalVocabulary],
  ['C97', c97TierAndOperatorsDeclared],
  ['C98', c98FallbackListsAreLiteral],
  ['D5', d5FallbackIdsResolve],
  ['D12', d12CapabilitySwitchUsesNotFalse],
  ['D15', d15RemainingMsFloor],
  ['D18', d18AuthorityScoreTable],
  ['D19', d19TruncatedFromCandidateCount],
  ['D23', d23EnrichmentThresholds],
  ['D24', d24NewsNumbers],
  ['D26', d26GithubFetchTargetShapes],
  ['D26B', d26bBilibiliFetchTargetShapes],
  ['D28', d28NewsYearTableRebuilds],
];

let passed = 0;
let failed = 0;
let skipped = 0;
for (const [id, run] of CHECKS) {
  try {
    await run();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    if (error instanceof Skipped) {
      skipped += 1;
      console.log(`${id} SKIP: ${error.message}`);
      continue;
    }
    failed += 1;
    console.log(`${id} FAIL: ${error.message}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
