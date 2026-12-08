import { ok, same, equal, withRecordingFetch } from '../gates-lib.mjs';
import { bilibiliFetchTarget, githubFetchTarget } from '../../src/host.ts';
import { GithubProvider, parseGithubDiscussionsQuery } from '../../src/providers/github.ts';
import { resolveSettings } from '../../src/settings.ts';
import { fakeResolveKey } from './lib.mjs';

const DISCUSSION_PAGE = `<html><body><h2 id="discussions-list">Discussions</h2><ul aria-labelledby="discussions-list">
<li class="Box-row"><h3><a href="/o/r/discussions/7" class="markdown-title discussion-Link--secondary">How to register a tool</a></h3>
<relative-time datetime="2026-11-29T14:41:50Z">Nov 29, 2026</relative-time></li>
</ul></body></html>`;

export async function c130GithubDiscussionEndpoints() {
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

export async function d26bBilibiliFetchTargetShapes() {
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

export async function d26GithubFetchTargetShapes() {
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
