import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PROVIDER_IDS } from '../../src/catalog.ts';
import { resolveSettings } from '../../src/settings.ts';
import { ANYSEARCH_HTTP_TIMEOUT_MS } from '../../src/providers/anysearchClient.ts';
import { GithubProvider } from '../../src/providers/github.ts';
import { providerOperation, USER_AGENT } from '../../src/providers/shared.ts';
import { chromeMajorVersion, secChUaFor } from '../../src/tools/ch-ua.ts';
import { buildGraphqlHeaders, BROWSER as X_BROWSER, fetchHeaders, PROFILE } from '../../src/tools/x/profile.ts';
import { buildHeaders as buildBiliHeaders, BROWSER as BILI_BROWSER, PROFILE as BILI_PROFILE } from '../../src/tools/bili/profile.ts';
import { XHS_BROWSER } from '../../src/tools/xhs/http.ts';
import { XHS_USER_AGENT } from '../../src/tools/xhs/state.ts';
import { json } from './respond.mjs';
import { ROOT, ANYSEARCH_CLIENT_ID, CASES } from './fixtures.mjs';
import { createTransport, noKeyResolver, runCase, rejected, collectSources } from './lib.mjs';

const major = (text) => Number(/(?:chrome_|Chrome\/)(\d+)/u.exec(text)?.[1] ?? 0);

export async function d22UserAgentSingleSource() {
  const pkg = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8'));
  const expected = `dsh-reach/${pkg.version}`;
  if (USER_AGENT !== expected) throw new Error(`USER_AGENT is ${USER_AGENT}, expected ${expected}`);
  const sources = await collectSources(resolve(ROOT, 'src'));
  for (const source of sources) {
    if (source.rel === 'src/providers/shared.ts') continue;
    if (/(?<!\/)dsh-reach\//u.test(source.text)) {
      throw new Error(`${source.rel} builds its own product user agent instead of importing USER_AGENT`);
    }
  }
  const allowed = new Set([USER_AGENT, ANYSEARCH_CLIENT_ID, PROFILE.ua, BILI_PROFILE.ua, XHS_USER_AGENT]);
  for (const id of PROVIDER_IDS) {
    const method = CASES[id].responds.search === undefined ? 'fetch' : 'search';
    const { calls } = await runCase(id, method);
    const agent = calls[0]?.headers?.['user-agent'];
    if (agent === undefined) continue;
    if (!allowed.has(agent)) throw new Error(`${id} sends its own user agent ${agent}, which no shared constant defines`);
  }
  if (ANYSEARCH_HTTP_TIMEOUT_MS !== 55_000) throw new Error('the AnySearch client deadline must stay at the official 55 s');
  if (!(ANYSEARCH_HTTP_TIMEOUT_MS < 60_000)) throw new Error('the AnySearch client deadline must stay below the 60 s tool budget');
  return `version ${pkg.version}, ${allowed.size} declared sources`;
}

export async function c485XRequestHeadersRideGeneratedBrands() {
  const sent = Object.fromEntries(fetchHeaders('https://x.com/i/api/graphql/x/SearchTimeline'));
  if (major(X_BROWSER) !== major(PROFILE.ua)) throw new Error('the X transport browser major must equal the UA major');
  const expected = secChUaFor(chromeMajorVersion(sent['user-agent']));
  if (sent['sec-ch-ua'] !== expected) {
    throw new Error(
      `X request headers must carry the brand list generated from the UA major version: expected ${expected}, got ${sent['sec-ch-ua']}`,
    );
  }
  return `X rides ${sent['sec-ch-ua']}`;
}

export async function c486XGraphqlHeadersRideGeneratedBrands() {
  const sent = Object.fromEntries(
    buildGraphqlHeaders(
      'https://x.com/i/api/graphql/x/SearchTimeline',
      { ct0: 'token', lang: 'zh-CN', loggedIn: true },
      { referer: 'https://x.com/home' },
    ),
  );
  if (sent['user-agent'] !== PROFILE.ua) throw new Error('X graphql headers must ride the profile user agent');
  const expected = secChUaFor(chromeMajorVersion(sent['user-agent']));
  if (sent['sec-ch-ua'] !== expected) {
    throw new Error(
      `X graphql headers must carry the brand list generated from the UA major version: expected ${expected}, got ${sent['sec-ch-ua']}`,
    );
  }
  return `X graphql rides ${sent['sec-ch-ua']}`;
}

export async function c487BilibiliRequestHeadersRideGeneratedBrands() {
  const sent = Object.fromEntries(buildBiliHeaders());
  if (major(BILI_BROWSER) !== major(BILI_PROFILE.ua)) throw new Error('the Bilibili transport browser major must equal the UA major');
  const expected = secChUaFor(chromeMajorVersion(sent['user-agent']));
  if (sent['sec-ch-ua'] !== expected) {
    throw new Error(
      `Bilibili request headers must carry the brand list generated from the UA major version: expected ${expected}, got ${sent['sec-ch-ua']}`,
    );
  }
  return `Bilibili rides ${sent['sec-ch-ua']}`;
}

export async function c488XiaohongshuUaStaysAlignedWithItsTransportBrowser() {
  if (major(XHS_BROWSER) !== major(XHS_USER_AGENT)) throw new Error('the Xiaohongshu transport browser major must equal the UA major');
  return 'Xiaohongshu UA stays aligned with its transport browser';
}

export async function c489GeneratedBrandListStaysPinned() {
  const pinned = [
    [120, '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"'],
    [131, '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"'],
    [146, '"Chromium";v="146", "Not-A.Brand";v="24", "Google Chrome";v="146"'],
    [149, '"Google Chrome";v="149", "Chromium";v="149", "Not)A;Brand";v="24"'],
    [158, '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"'],
  ];
  for (const [seed, expected] of pinned) {
    const actual = secChUaFor(seed);
    if (actual !== expected) {
      throw new Error(`the generated brand list for Chrome ${seed} must stay pinned: expected ${expected}, got ${actual}`);
    }
  }
  return `${pinned.length} pinned outputs, Chrome 158 verified on a real installation`;
}

export async function d30ObserveBeforeMap() {
  const order = [];
  const transport = createTransport(() => json({ ok: true }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = transport.impl;
  try {
    const result = await providerOperation({
      settings: { requestTimeoutMs: 1_000 },
      provider: 'Probe',
      operation: 'probe',
      url: 'https://probe.example/',
      request: { method: 'GET' },
      observe: () => order.push('observe'),
      map: () => {
        order.push('map');
        return 'mapped';
      },
    });
    if (result !== 'mapped') throw new Error('providerOperation did not return the mapped value');
  } finally {
    globalThis.fetch = originalFetch;
  }
  if (order.join(',') !== 'observe,map')
    throw new Error(`providerOperation ran ${order.join(',') || '(nothing)'}; observe must run before map`);
  return 'observe then map';
}

export async function d32GithubTypeOperatorsAndReleases() {
  const equal = (actual, expected, label) => {
    if (actual !== expected) throw new Error(`${label}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
  };
  const search = async (query, options = {}) => {
    const run = await runCase('github', 'search', { request: { query, maxResults: 5 }, ...options });
    return { call: run.calls[0], result: run.result };
  };
  const fetch = async (url) => {
    const run = await runCase('github', 'fetch', { request: { url } });
    return { call: run.calls[0], result: run.result };
  };

  const commits = await search('type:commits fix', { resolveKey: noKeyResolver });
  equal(new URL(commits.call.url).pathname, '/search/commits', 'type:commits endpoint');
  equal(new URL(commits.call.url).searchParams.get('q'), 'fix', 'type:commits stripped from q');
  const commit = commits.result.sources[0];
  equal(commit.url, 'https://github.com/acme/widget/commit/bb4cc8d3b2e14b3af5df699876dd4ff3acd00b7f', 'commit url');
  equal(commit.title, 'fix: guard empty query', 'commit title is the message head');
  if (!commit.snippet.startsWith('Skip the request when q is blank.')) {
    throw new Error(`commit snippet lost the message body: ${commit.snippet}`);
  }
  equal(commit.publishedAt, '2026-11-30T10:00:00Z', 'commit publishedAt is commit.author.date');

  const users = await search('type:users torvalds');
  equal(new URL(users.call.url).pathname, '/search/users', 'type:users endpoint');
  equal(new URL(users.call.url).searchParams.get('q'), 'torvalds', 'type:users stripped from q');
  equal('authorization' in users.call.headers, false, 'a token rode on /search/users');
  equal(users.result.sources[0].title, 'octocat', 'user title is login');
  equal(users.result.sources[0].snippet, '类型 User', 'user snippet names the account type');

  const topics = await search('type:topics rust');
  equal(new URL(topics.call.url).pathname, '/search/topics', 'type:topics endpoint');
  equal(new URL(topics.call.url).searchParams.get('q'), 'rust', 'type:topics stripped from q');
  equal(topics.result.sources[0].url, 'https://github.com/topics/rust', 'topic url is built from its name');
  equal(topics.result.sources[0].title, 'rust', 'topic title is the name');
  equal(topics.result.sources[0].snippet, '精选 · Rust is a systems programming language.', 'topic snippet is the description');

  const unknown = await search('fix type:unknown');
  equal(new URL(unknown.call.url).pathname, '/search/repositories', 'an unknown type: value keeps repository search');
  equal(new URL(unknown.call.url).searchParams.get('q'), 'fix type:unknown', 'an unknown type: value stays a query word');

  const mixed = await search('is:pr type:commits fix');
  equal(new URL(mixed.call.url).pathname, '/search/commits', 'the explicit type: operator wins over is:pr');
  equal(new URL(mixed.call.url).searchParams.get('q'), 'is:pr fix', 'the native is:pr qualifier stays in q');

  const releases = await fetch('https://github.com/acme/widget/releases');
  const releasesUrl = new URL(releases.call.url);
  equal(releasesUrl.pathname, '/repos/acme/widget/releases', 'release list endpoint');
  equal(releasesUrl.searchParams.get('per_page'), '10', 'release list asks for the first ten');
  const listContent = releases.result.body.content;
  for (const fragment of ['v1.2.0', '2026-11-01T08:00:00Z', 'Second release body', 'v1.1.0', 'First release body']) {
    if (!listContent.includes(fragment)) throw new Error(`release list content lost ${fragment}`);
  }
  if (listContent.includes('Latest release body')) throw new Error('release list content leaked the single-release fixture');

  const latest = await fetch('https://github.com/acme/widget/releases/latest');
  equal(new URL(latest.call.url).pathname, '/repos/acme/widget/releases/latest', 'latest release endpoint');
  if (!latest.result.body.content.includes('v1.3.0')) throw new Error('latest release content lost its tag');
  if (!latest.result.body.content.includes('Latest release body')) throw new Error('latest release content lost its body');

  const tagged = await fetch('https://github.com/acme/widget/releases/tag/v1.0.0');
  equal(new URL(tagged.call.url).pathname, '/repos/acme/widget/releases/tags/v1.0.0', 'tagged release endpoint');
  if (!tagged.result.body.content.includes('v1.0.0')) throw new Error('tagged release content lost its tag');
  if (!tagged.result.body.content.includes('Tagged release body')) throw new Error('tagged release content lost its body');

  const asset = await rejected(() => fetch('https://github.com/acme/widget/releases/download/v1.0.0/x.zip'));
  equal(asset?.code, 'WEB_INVALID_URL', 'a release asset URL stays off the releases API');

  const translated = await search('deepseek lang:zh site:github.com/acme/widget');
  equal(new URL(translated.call.url).pathname, '/search/repositories', 'the site: repository path did not stay on repository search');
  const translatedQuery = new URL(translated.call.url).searchParams.get('q');
  if (!translatedQuery.includes('repo:acme/widget'))
    throw new Error(`site:github.com/<owner>/<repo> did not become repo:: ${translatedQuery}`);
  if (translatedQuery.includes('lang:')) throw new Error(`lang: leaked into the GitHub query: ${translatedQuery}`);

  const empty = await rejected(() => search('lang:zh'));
  equal(empty?.code, 'WEB_PROVIDER_ERROR', 'an operator-only query did not fail instead of searching a literal');

  equal(
    new GithubProvider({ settings: () => resolveSettings(), resolveKey: noKeyResolver }).probeUrl,
    'https://github.com/octocat/Hello-World',
    'the fetch probe no longer hits a fetcheable GitHub page',
  );
  return '3 search operators, 1 unknown value, 1 mixed query, 3 release shapes, 1 asset URL';
}
