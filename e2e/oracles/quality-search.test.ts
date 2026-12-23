import type { WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { describe, expect, it } from 'vitest';
import { searchCases, type SearchCase } from '../quality/search-cases.ts';
import { scoreSearch } from '../quality/search-score.ts';

const sample = (overrides: Partial<SearchCase>): SearchCase => ({
  id: 'fixture',
  category: 'fixture',
  query: 'fixture query',
  language: 'en',
  domains: ['example.org'],
  terms: ['alpha'],
  ...overrides,
});

const result = (sources: readonly WebSearchSource[]): WebSearchResult => ({ sources, truncated: false });

const source = (url: string, title = '', snippet = '', extra: Partial<WebSearchSource> = {}): WebSearchSource => ({
  url,
  title,
  snippet,
  ...extra,
});

describe('scoreSearch', () => {
  it('uses the pinned Node release and accepts current publisher terminology', () => {
    const cases = [
      [
        'version-node-require-esm',
        'https://nodejs.org/docs/latest-v22.x/api/modules.html',
        'v22.12.0: require(esm) is no longer behind a CLI flag',
        'v22.0.0 experimental-require-module',
      ],
      ['lowq-heartbleed', 'https://openssl-library.org/news/secadv/20140407.txt', 'TLS heartbeat read overrun', 'Heartbleed merchandise'],
      [
        'lowq-python-download',
        'https://www.python.org/downloads/release/python-3150/',
        'Sigstore verification',
        'GPG support for historical releases',
      ],
    ] as const;
    for (const [id, url, correct, unrelated] of cases) {
      const item = searchCases.find((entry) => entry.id === id);
      if (!item) throw new Error('missing case ' + id);
      expect(scoreSearch(item, result([source(url, correct)])).top3Useful, id).toBe(true);
      expect(scoreSearch(item, result([source(url, unrelated)])).top3Useful, id).toBe(false);
    }
  });

  it('returns an empty score for a missing or empty result', () => {
    const empty = {
      top1Official: false,
      top3Useful: false,
      results: 0,
      relevant: 0,
      duplicates: 0,
      noise: 0,
      offSite: 0,
      dated: 0,
      outOfDate: 0,
      unknownDate: 0,
      characters: 0,
      evidenceIndex: null,
    };
    expect(scoreSearch(sample({}), undefined)).toEqual(empty);
    expect(scoreSearch(sample({}), result([]))).toEqual(empty);
  });

  it('matches official domains on host boundaries and normalizes www', () => {
    const target = sample({ domains: ['nodejs.org'], terms: ['node:test'] });
    const scored = scoreSearch(
      target,
      result([
        source('https://nodejs.org/api/test.html', 'Node.js test runner', 'node:test mock timers'),
        source('https://www.nodejs.org/docs/latest/api/test.html', 'Test runner', 'node:test coverage'),
        source('https://docs.nodejs.org/guide', 'Docs', 'node:test'),
        source('https://notnodejs.org/api/test.html', 'node:test', 'node:test'),
        source('https://nodejs.org.evil.example/test', 'node:test', 'node:test'),
        source('https://mozilla.org/nodejs.org', 'node:test', 'node:test'),
      ]),
    );
    expect(scored.results).toBe(6);
    expect(scored.relevant).toBe(3);
    expect(scored.offSite).toBe(3);
    expect(scored.top1Official).toBe(true);
    expect(scored.top3Useful).toBe(true);
    expect(scored.evidenceIndex).toBe(0);
    const bare = scoreSearch(
      sample({ domains: ['www.rfc-editor.org'], terms: ['RFC 9114'] }),
      result([source('https://rfc-editor.org/rfc/rfc9114', 'RFC 9114', 'HTTP/3')]),
    );
    expect(bare.top1Official).toBe(true);
    expect(bare.relevant).toBe(1);
    expect(bare.offSite).toBe(0);
  });

  it('classifies invalid urls, lightweight error pages, spam and empty text as noise', () => {
    const target = sample({ terms: ['alpha'] });
    const scored = scoreSearch(
      target,
      result([
        source('javascript:alert(1)', 'alpha'),
        source('ftp://example.org/file', 'alpha'),
        source('not a url', 'alpha'),
        source('https://example.org/missing', '404 Not Found'),
        source('https://example.org/gate', 'Just a moment...', 'Checking your browser before accessing'),
        source('https://example.org/spam', 'alpha', '免费领取 加微信'),
        source('https://spam.example.net/casino', 'alpha casino', 'bet now'),
        source('https://example.org/empty', '', ''),
      ]),
    );
    expect(scored.results).toBe(8);
    expect(scored.noise).toBe(8);
    expect(scored.offSite).toBe(1);
    expect(scored.relevant).toBe(0);
    expect(scored.top1Official).toBe(false);
    expect(scored.top3Useful).toBe(false);
    expect(scored.evidenceIndex).toBeNull();
  });

  it('keeps genuine docs that discuss error wording as useful', () => {
    const mysql = searchCases.find((item) => item.id === 'trouble-mysql-1045');
    if (mysql === undefined) throw new Error('missing trouble-mysql-1045');
    const mysqlText =
      'ERROR 1045 (28000): Access denied for user root at localhost. This section explains how the authentication plugin negotiates credentials and why access can be denied when the plugin does not match the account.';
    const mysqlScore = scoreSearch(
      mysql,
      result([source('https://dev.mysql.com/doc/refman/8.0/en/connection-access.html', 'MySQL Reference Manual', mysqlText)]),
    );
    expect(mysqlScore.noise).toBe(0);
    expect(mysqlScore.relevant).toBe(1);
    expect(mysqlScore.top1Official).toBe(true);
    expect(mysqlScore.top3Useful).toBe(true);
    const nginx = searchCases.find((item) => item.id === 'trouble-nginx-502');
    if (nginx === undefined) throw new Error('missing trouble-nginx-502');
    const nginxText =
      '502 Bad Gateway occurs when the upstream prematurely closed the connection. Configure proxy_read_timeout and inspect the upstream server logs to find why it closed the connection.';
    const nginxScore = scoreSearch(
      nginx,
      result([source('https://nginx.org/en/docs/http/ngx_http_proxy_module.html', 'Module ngx_http_proxy_module', nginxText)]),
    );
    expect(nginxScore.noise).toBe(0);
    expect(nginxScore.relevant).toBe(1);
    expect(nginxScore.top1Official).toBe(true);
    expect(nginxScore.top3Useful).toBe(true);
    const longPage = scoreSearch(nginx, result([source('https://nginx.org/en/docs/http/errors.html', '502 Bad Gateway', nginxText)]));
    expect(longPage.noise).toBe(0);
    expect(longPage.relevant).toBe(1);
  });

  it('classifies short error pages as noise even when the title is not empty', () => {
    const target = sample({ terms: ['alpha'] });
    const scored = scoreSearch(
      target,
      result([
        source('https://example.org/a', '404 Error - Page not found', 'alpha details'),
        source('https://example.org/b', '404 Error - Page not found | example.com', 'alpha details'),
        source('https://example.org/c', 'Error 404 - Page not found - example.com', 'alpha details'),
        source('https://example.org/d', 'Error 404: Page not found', 'alpha details'),
        source('https://example.org/e', 'Example', 'alpha details 404 Not Found'),
        source('https://example.org/f', 'Access Denied', 'alpha details'),
        source('https://example.org/g', '502 Bad Gateway', 'alpha details'),
        source('https://example.org/h', '', 'alpha details Error: 404 Not Found'),
      ]),
    );
    expect(scored.results).toBe(8);
    expect(scored.noise).toBe(8);
    expect(scored.relevant).toBe(0);
    expect(scored.top1Official).toBe(false);
    expect(scored.top3Useful).toBe(false);
    expect(scored.evidenceIndex).toBeNull();
  });

  it('classifies short generic 4xx and 502 error snippets as noise', () => {
    const target = sample({
      terms: ['400 Bad Request', '401 Unauthorized', '405 Method Not Allowed', '502 Bad Gateway'],
    });
    const scored = scoreSearch(
      target,
      result([
        source('https://example.org/a', 'Example', '400 Bad Request details'),
        source('https://example.org/b', 'Example', '401 Unauthorized details'),
        source('https://example.org/c', 'Example', '405 Method Not Allowed details'),
        source('https://example.org/d', 'Example', '502 Bad Gateway details'),
        source('https://example.org/e', 'Example', '502 Bad Gateway'),
      ]),
    );
    expect(scored.results).toBe(5);
    expect(scored.noise).toBe(5);
    expect(scored.relevant).toBe(0);
    expect(scored.top1Official).toBe(false);
    expect(scored.top3Useful).toBe(false);
    expect(scored.evidenceIndex).toBeNull();
  });

  it('keeps genuine docs that mention ambiguous error terms or document status pages', () => {
    const mysql = sample({ domains: ['dev.mysql.com'], terms: ['Access denied', 'authentication plugin'] });
    const mysqlScore = scoreSearch(
      mysql,
      result([
        source(
          'https://dev.mysql.com/doc/refman/8.0/en/connection-access.html',
          'MySQL Reference Manual',
          'ERROR 1045 (28000): Access denied for user root at localhost authentication plugin mismatch',
        ),
      ]),
    );
    expect(mysqlScore.noise).toBe(0);
    expect(mysqlScore.relevant).toBe(1);
    const nginx = sample({ domains: ['nginx.org'], terms: ['502 Bad Gateway', 'upstream prematurely closed'] });
    const nginxScore = scoreSearch(
      nginx,
      result([
        source(
          'https://nginx.org/en/docs/http/ngx_http_proxy_module.html',
          'Module ngx_http_proxy_module',
          '502 Bad Gateway upstream prematurely closed connection',
        ),
      ]),
    );
    expect(nginxScore.noise).toBe(0);
    expect(nginxScore.relevant).toBe(1);
    const statusDoc = scoreSearch(
      sample({ domains: ['developer.mozilla.org'], terms: ['alpha'] }),
      result([
        source(
          'https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/404',
          '404 Not Found - HTTP | MDN',
          'alpha details about the HTTP status code and its semantics in browsers',
        ),
      ]),
    );
    expect(statusDoc.noise).toBe(0);
    expect(statusDoc.relevant).toBe(1);
    expect(statusDoc.top3Useful).toBe(true);
  });

  it('matches English terms on word boundaries and supports punctuation-heavy terms', () => {
    const target = sample({ terms: ['satisfies', 'TypeScript 4.9', 'node:test', '--onto', '304 Not Modified'] });
    const scored = scoreSearch(
      target,
      result([
        source('https://example.org/a', 'TypeScript 4.9 introduces satisfies', ''),
        source('https://example.org/b', 'Dissatisfies and satisfiesX', 'mynode:test'),
        source('https://example.org/c', 'git rebase --onto main', ''),
        source('https://example.org/d', 'HTTP 304 Not Modified response', ''),
        source('https://example.org/e', 'HTTP 1304 Not Modified', ''),
        source('https://example.org/f', 'node:test runner', ''),
      ]),
    );
    expect(scored.relevant).toBe(4);
    expect(scored.evidenceIndex).toBe(0);
    const spaced = scoreSearch(
      sample({ terms: ['mock timers'] }),
      result([source('https://example.org/g', 'Node test', 'mock\n\t  timers')]),
    );
    expect(spaced.relevant).toBe(1);
    const urlOnly = scoreSearch(
      sample({ terms: ['satisfies'] }),
      result([source('https://example.org/satisfies', 'Unrelated page', 'Nothing here')]),
    );
    expect(urlOnly.relevant).toBe(0);
  });

  it('matches Chinese terms as substrings in title and snippet', () => {
    const target = sample({ language: 'zh', domains: ['nodejs.org'], terms: ['事件循环', '非阻塞'] });
    const scored = scoreSearch(
      target,
      result([
        source('https://nodejs.org/zh-cn/docs/guides/event-loop-timers-and-nexttick', 'Node.js 中文文档', '事件循环与非阻塞 I/O'),
        source('https://nodejs.org/zh-cn/docs/a', '事件循环', ''),
        source('https://nodejs.org/en/docs/b', 'Event loop', 'non-blocking I/O'),
        source('https://nodejs.org/zh-cn/docs/c', '其他文档', '非阻塞队列'),
      ]),
    );
    expect(scored.relevant).toBe(3);
    expect(scored.evidenceIndex).toBe(0);
    expect(scored.top1Official).toBe(true);
    expect(scored.top3Useful).toBe(true);
  });

  it('deduplicates tracking parameters, fragments, www, trailing slashes and parameter order', () => {
    const target = sample({ domains: ['nodejs.org'], terms: ['node:test'] });
    const scored = scoreSearch(
      target,
      result([
        source('https://nodejs.org/api/test.html?utm_source=newsletter&utm_medium=email', 'node:test', 'mock timers'),
        source('https://www.nodejs.org/api/test.html?fbclid=abc#coverage', 'node:test', 'mock timers'),
        source('https://nodejs.org/api/test.html/?gclid=xyz', 'node:test', 'mock timers'),
        source('https://nodejs.org/api/test.html?b=2&a=1', 'node:test', 'mock timers'),
        source('https://nodejs.org/api/test.html?a=1&b=2', 'node:test', 'mock timers'),
      ]),
    );
    expect(scored.results).toBe(5);
    expect(scored.duplicates).toBe(3);
    expect(scored.relevant).toBe(2);
    expect(scored.evidenceIndex).toBe(0);
    expect(scored.top3Useful).toBe(true);
  });

  it('requires a useful candidate in the first three results and rejects duplicate spam', () => {
    const target = sample({ terms: ['alpha'] });
    const third = scoreSearch(
      target,
      result([
        source('https://other.example/a', 'alpha'),
        source('https://example.org/no-match', 'beta'),
        source('https://example.org/match', 'alpha'),
      ]),
    );
    expect(third.top3Useful).toBe(true);
    expect(third.evidenceIndex).toBe(2);
    expect(third.relevant).toBe(1);
    const fourth = scoreSearch(
      target,
      result([
        source('https://other.example/a', 'alpha'),
        source('https://other.example/b', 'alpha'),
        source('https://other.example/c', 'alpha'),
        source('https://example.org/match', 'alpha'),
      ]),
    );
    expect(fourth.top3Useful).toBe(false);
    expect(fourth.evidenceIndex).toBe(3);
    expect(fourth.relevant).toBe(1);
    const spam = scoreSearch(
      target,
      result([
        source('https://spam.example/deal?utm_source=1', 'alpha', 'casino bonus'),
        source('https://spam.example/deal?utm_source=2', 'alpha', 'casino bonus'),
        source('https://spam.example/deal?fbclid=3', 'alpha', 'casino bonus'),
      ]),
    );
    expect(spam.top3Useful).toBe(false);
    expect(spam.relevant).toBe(0);
    expect(spam.duplicates).toBe(2);
    expect(spam.noise).toBe(1);
    expect(spam.offSite).toBe(1);
    expect(spam.evidenceIndex).toBeNull();
    const repeated = scoreSearch(
      target,
      result([
        source('https://example.org/no-match?utm_source=1', 'beta'),
        source('https://example.org/no-match?utm_source=2', 'beta'),
        source('https://example.org/no-match?utm_source=3', 'beta'),
        source('https://example.org/match', 'alpha'),
      ]),
    );
    expect(repeated.top3Useful).toBe(false);
    expect(repeated.evidenceIndex).toBe(3);
    expect(repeated.duplicates).toBe(2);
    expect(repeated.relevant).toBe(1);
  });

  it('keeps top1Official about the first official source rather than keyword hits', () => {
    const target = sample({ terms: ['alpha'] });
    const officialNoKeyword = scoreSearch(target, result([source('https://example.org/home', 'Example home', 'Welcome')]));
    expect(officialNoKeyword.top1Official).toBe(true);
    expect(officialNoKeyword.top3Useful).toBe(false);
    expect(officialNoKeyword.relevant).toBe(0);
    expect(officialNoKeyword.evidenceIndex).toBeNull();
    const offSiteMatch = scoreSearch(target, result([source('https://other.example/a', 'alpha', 'alpha')]));
    expect(offSiteMatch.top1Official).toBe(false);
    expect(offSiteMatch.offSite).toBe(1);
    expect(offSiteMatch.relevant).toBe(0);
    const officialNoise = scoreSearch(target, result([source('https://example.org/missing', '404 Not Found', 'alpha')]));
    expect(officialNoise.top1Official).toBe(false);
    expect(officialNoise.noise).toBe(1);
    expect(officialNoise.relevant).toBe(0);
    const invalid = scoreSearch(target, result([source('javascript:alert(1)', 'alpha')]));
    expect(invalid.top1Official).toBe(false);
    expect(invalid.noise).toBe(1);
    const match = scoreSearch(target, result([source('https://example.org/a', 'alpha', 'details')]));
    expect(match.top1Official).toBe(true);
    expect(match.top3Useful).toBe(true);
    expect(match.relevant).toBe(1);
    expect(match.evidenceIndex).toBe(0);
  });

  it('enforces date constraints while recording unknown dates separately', () => {
    const target = sample({
      domains: ['logging.apache.org', 'nvd.nist.gov'],
      terms: ['CVE-2021-44228', 'Log4Shell'],
      from: '2021-12-01',
      to: '2021-12-31',
    });
    const scored = scoreSearch(
      target,
      result([
        source('https://nvd.nist.gov/vuln/detail/CVE-2021-44228', 'CVE-2021-44228 Log4Shell', 'critical', {
          publishedAt: '2021-12-10T12:00:00Z',
        }),
        source('https://logging.apache.org/log4j/2.x/security.html', 'Log4Shell advisory', 'CVE-2021-44228', {
          publishedAt: '2021-12-15',
        }),
        source('https://nvd.nist.gov/vuln/detail/CVE-2021-44228-old', 'CVE-2021-44228 Log4Shell', 'stale', {
          publishedAt: '2022-01-05',
        }),
        source('https://logging.apache.org/log4j/2.x/undated.html', 'Log4Shell', 'CVE-2021-44228'),
        source('https://nvd.nist.gov/vuln/detail/CVE-2021-44228-bad', 'CVE-2021-44228', 'bad date', { publishedAt: 'not a date' }),
      ]),
    );
    expect(scored.results).toBe(5);
    expect(scored.dated).toBe(3);
    expect(scored.outOfDate).toBe(1);
    expect(scored.unknownDate).toBe(2);
    expect(scored.relevant).toBe(2);
    expect(scored.evidenceIndex).toBe(0);
    expect(scored.top1Official).toBe(true);
    expect(scored.top3Useful).toBe(true);
    const boundary = scoreSearch(
      sample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }),
      result([
        source('https://example.org/a', 'alpha', '', { publishedAt: '2021-12-01T00:00:00Z' }),
        source('https://example.org/b', 'alpha', '', { publishedAt: '2021-12-31T23:59:59Z' }),
        source('https://example.org/c', 'alpha', '', { publishedAt: '2021-11-30T23:59:59Z' }),
        source('https://example.org/d', 'alpha', '', { publishedAt: '2022-01-01T00:00:00Z' }),
      ]),
    );
    expect(boundary.dated).toBe(4);
    expect(boundary.outOfDate).toBe(2);
    expect(boundary.relevant).toBe(2);
    expect(boundary.evidenceIndex).toBe(0);
    const undatedOnly = scoreSearch(
      sample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }),
      result([source('https://example.org/a', 'alpha', 'details')]),
    );
    expect(undatedOnly.unknownDate).toBe(1);
    expect(undatedOnly.dated).toBe(0);
    expect(undatedOnly.outOfDate).toBe(0);
    expect(undatedOnly.top1Official).toBe(true);
    expect(undatedOnly.top3Useful).toBe(false);
    expect(undatedOnly.relevant).toBe(0);
    expect(undatedOnly.evidenceIndex).toBeNull();
  });

  it('does not compute out-of-date when the sample has no date constraint', () => {
    const target = sample({ terms: ['alpha'] });
    const scored = scoreSearch(
      target,
      result([
        source('https://example.org/old', 'alpha', 'details', { publishedAt: '1999-01-01' }),
        source('https://example.org/undated', 'alpha', 'details'),
      ]),
    );
    expect(scored.outOfDate).toBe(0);
    expect(scored.dated).toBe(1);
    expect(scored.unknownDate).toBe(1);
    expect(scored.relevant).toBe(2);
    expect(scored.top3Useful).toBe(true);
    expect(scored.evidenceIndex).toBe(0);
  });

  it('treats year-month precision as unknown unless the range decides the month', () => {
    const base = sample({ terms: ['alpha'] });
    const monthSource = (publishedAt: string) => result([source('https://example.org/a', 'alpha', 'details', { publishedAt })]);
    const partial = scoreSearch(sample({ terms: ['alpha'], from: '2021-12-15', to: '2021-12-31' }), monthSource('2021-12'));
    expect(partial.dated).toBe(0);
    expect(partial.unknownDate).toBe(1);
    expect(partial.outOfDate).toBe(0);
    expect(partial.relevant).toBe(0);
    expect(partial.top3Useful).toBe(false);
    expect(partial.evidenceIndex).toBeNull();
    const full = scoreSearch(sample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }), monthSource('2021-12'));
    expect(full.dated).toBe(1);
    expect(full.unknownDate).toBe(0);
    expect(full.outOfDate).toBe(0);
    expect(full.relevant).toBe(1);
    expect(full.evidenceIndex).toBe(0);
    const excluded = scoreSearch(sample({ terms: ['alpha'], from: '2022-01-01', to: '2022-12-31' }), monthSource('2021-12'));
    expect(excluded.dated).toBe(1);
    expect(excluded.outOfDate).toBe(1);
    expect(excluded.unknownDate).toBe(0);
    expect(excluded.relevant).toBe(0);
    const before = scoreSearch(sample({ terms: ['alpha'], from: '2021-12-15', to: '2021-12-31' }), monthSource('2021-11'));
    expect(before.outOfDate).toBe(1);
    expect(before.dated).toBe(1);
    expect(before.relevant).toBe(0);
    const after = scoreSearch(sample({ terms: ['alpha'], from: '2021-12-15', to: '2021-12-31' }), monthSource('2022-01'));
    expect(after.outOfDate).toBe(1);
    expect(after.dated).toBe(1);
    expect(after.relevant).toBe(0);
    const openStart = scoreSearch(sample({ terms: ['alpha'], from: '2021-12-15' }), monthSource('2021-12'));
    expect(openStart.unknownDate).toBe(1);
    expect(openStart.dated).toBe(0);
    expect(openStart.relevant).toBe(0);
    const coveredStart = scoreSearch(sample({ terms: ['alpha'], from: '2021-12-01' }), monthSource('2021-12'));
    expect(coveredStart.dated).toBe(1);
    expect(coveredStart.unknownDate).toBe(0);
    expect(coveredStart.relevant).toBe(1);
    const openEnd = scoreSearch(sample({ terms: ['alpha'], to: '2021-12-15' }), monthSource('2021-12'));
    expect(openEnd.unknownDate).toBe(1);
    expect(openEnd.relevant).toBe(0);
    const coveredEnd = scoreSearch(sample({ terms: ['alpha'], to: '2021-12-31' }), monthSource('2021-12'));
    expect(coveredEnd.dated).toBe(1);
    expect(coveredEnd.relevant).toBe(1);
    const unconstrained = scoreSearch(base, monthSource('2021-12'));
    expect(unconstrained.dated).toBe(1);
    expect(unconstrained.unknownDate).toBe(0);
    expect(unconstrained.outOfDate).toBe(0);
    expect(unconstrained.relevant).toBe(1);
  });

  it('parses alternate month formats and keeps leap-year month boundaries', () => {
    const full = sample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' });
    expect(scoreSearch(full, result([source('https://example.org/a', 'alpha', 'details', { publishedAt: '2021年12月' })])).relevant).toBe(
      1,
    );
    expect(scoreSearch(full, result([source('https://example.org/a', 'alpha', 'details', { publishedAt: '2021/12' })])).relevant).toBe(1);
    const augustFull = sample({ terms: ['alpha'], from: '2018-08-01', to: '2018-08-31' });
    expect(
      scoreSearch(augustFull, result([source('https://example.org/a', 'alpha', 'details', { publishedAt: 'August 2018' })])).relevant,
    ).toBe(1);
    const augustPartial = scoreSearch(
      sample({ terms: ['alpha'], from: '2018-08-15', to: '2018-08-31' }),
      result([source('https://example.org/a', 'alpha', 'details', { publishedAt: 'August 2018' })]),
    );
    expect(augustPartial.unknownDate).toBe(1);
    expect(augustPartial.dated).toBe(0);
    expect(augustPartial.relevant).toBe(0);
    const dayOnly = sample({ terms: ['alpha'], from: '2021-12-15', to: '2021-12-15' });
    for (const publishedAt of ['December 15, 2021', '15 Dec 2021', 'Wed, 15 Dec 2021 10:00:00 GMT']) {
      const dayScore = scoreSearch(dayOnly, result([source('https://example.org/a', 'alpha', 'details', { publishedAt })]));
      expect(dayScore.dated, publishedAt).toBe(1);
      expect(dayScore.outOfDate, publishedAt).toBe(0);
      expect(dayScore.relevant, publishedAt).toBe(1);
    }
    const invalid = scoreSearch(full, result([source('https://example.org/a', 'alpha', 'details', { publishedAt: '2021-13' })]));
    expect(invalid.unknownDate).toBe(1);
    expect(invalid.dated).toBe(0);
    expect(invalid.relevant).toBe(0);
    const leapFull = sample({ terms: ['alpha'], from: '2024-02-01', to: '2024-02-29' });
    expect(scoreSearch(leapFull, result([source('https://example.org/a', 'alpha', 'details', { publishedAt: '2024-02' })])).relevant).toBe(
      1,
    );
    const leapShort = sample({ terms: ['alpha'], from: '2024-02-01', to: '2024-02-28' });
    const leapScore = scoreSearch(leapShort, result([source('https://example.org/a', 'alpha', 'details', { publishedAt: '2024-02' })]));
    expect(leapScore.unknownDate).toBe(1);
    expect(leapScore.dated).toBe(0);
    expect(leapScore.relevant).toBe(0);
  });

  it('reads extra date fields through in guards', () => {
    const target = sample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' });
    const raw = [
      { url: 'https://example.org/a', title: 'alpha', published_at: '2021-12-15' },
      { url: 'https://example.org/b', title: 'alpha', published_date: '2022-01-01' },
      { url: 'https://example.org/c', title: 'alpha', publishedDate: '2021-12-20' },
      { url: 'https://example.org/d', title: 'alpha', date: '2021年12月25日' },
      { url: 'https://example.org/e', title: 'alpha', publishedAt: '', published_at: '2021-12-05' },
    ];
    const sources: readonly WebSearchSource[] = raw;
    const scored = scoreSearch(target, { sources, truncated: false });
    expect(scored.dated).toBe(5);
    expect(scored.outOfDate).toBe(1);
    expect(scored.unknownDate).toBe(0);
    expect(scored.relevant).toBe(4);
    expect(scored.evidenceIndex).toBe(0);
  });

  it('reads title, snippet, summary and extra description for keywords and characters', () => {
    const target = sample({ terms: ['alpha'] });
    const raw = [
      { url: 'https://example.org/a', title: '  Alpha\n  guide ', snippet: 'short\ttext', summary: 'short text' },
      { url: 'https://example.org/b', title: 'Other', snippet: '', summary: 'alpha details' },
      { url: 'https://example.org/c', title: 'Other', description: 'alpha description' },
      { url: 'https://example.org/d', title: 'unrelated', snippet: 'other words' },
      { url: 'https://example.org/a?utm_source=x', title: 'Alpha guide', snippet: 'short text' },
    ];
    const sources: readonly WebSearchSource[] = raw;
    const scored = scoreSearch(target, { sources, truncated: false });
    expect(scored.results).toBe(5);
    expect(scored.duplicates).toBe(1);
    expect(scored.relevant).toBe(3);
    expect(scored.evidenceIndex).toBe(0);
    expect(scored.characters).toBe(85);
  });

  it('enforces the site constraint inside expected official domains', () => {
    const target = sample({ domains: ['github.com', 'docs.github.com'], site: 'docs.github.com', terms: ['ready_for_review'] });
    const scored = scoreSearch(
      target,
      result([
        source('https://docs.github.com/en/rest/pulls/pulls', 'Pull requests', 'ready_for_review'),
        source('https://github.com/owner/repo/pull/1', 'Pull request', 'ready_for_review'),
        source('https://docs.github.com.evil.example/pulls', 'Pull request', 'ready_for_review'),
      ]),
    );
    expect(scored.relevant).toBe(1);
    expect(scored.offSite).toBe(2);
    expect(scored.evidenceIndex).toBe(0);
    expect(scored.top1Official).toBe(true);
  });

  it('scores every real search case with an ideal official result', () => {
    expect(searchCases.length).toBeGreaterThan(0);
    expect(new Set(searchCases.map((item) => item.id)).size).toBe(searchCases.length);
    for (const item of searchCases) {
      expect(item.domains.length).toBeGreaterThan(0);
      expect(item.terms.length).toBeGreaterThan(0);
      const domain = item.domains[0];
      const term = item.terms[0];
      const constrained = item.from !== undefined || item.to !== undefined;
      const raw = {
        url: `https://${domain}/reference`,
        title: `Official ${term} documentation`,
        snippet: `Official reference for ${item.query}`,
        ...(constrained ? { publishedAt: item.from ?? item.to } : {}),
      };
      const sources: readonly WebSearchSource[] = [raw];
      const scored = scoreSearch(item, { sources, truncated: false });
      expect(scored.top1Official).toBe(true);
      expect(scored.top3Useful).toBe(true);
      expect(scored.results).toBe(1);
      expect(scored.relevant).toBe(1);
      expect(scored.duplicates).toBe(0);
      expect(scored.noise).toBe(0);
      expect(scored.offSite).toBe(0);
      expect(scored.evidenceIndex).toBe(0);
      expect(scored.outOfDate).toBe(0);
      expect(scored.dated).toBe(constrained ? 1 : 0);
      expect(scored.unknownDate).toBe(constrained ? 0 : 1);
    }
  });

  it('covers non-English keywords from the real question bank', () => {
    const chinese = searchCases.filter((item) => item.terms.some((term) => /[\u3400-\u9fff]/u.test(term)));
    expect(chinese.length).toBeGreaterThan(0);
    for (const item of chinese) {
      const term = item.terms.find((candidate) => /[\u3400-\u9fff]/u.test(candidate));
      if (term === undefined) continue;
      const domain = item.domains[0];
      const constrained = item.from !== undefined || item.to !== undefined;
      const raw = {
        url: `https://${domain}/zh`,
        title: '中文官方页面',
        snippet: `内容包含${term}，可供核对`,
        ...(constrained ? { publishedAt: item.from ?? item.to } : {}),
      };
      const sources: readonly WebSearchSource[] = [raw];
      const scored = scoreSearch(item, { sources, truncated: false });
      expect(scored.relevant).toBe(1);
      expect(scored.evidenceIndex).toBe(0);
      expect(scored.top3Useful).toBe(true);
    }
  });

  it('counts keyword hits without claiming semantic confirmation', () => {
    const target = sample({ domains: ['typescriptlang.org'], terms: ['satisfies', 'TypeScript 4.9'] });
    const scored = scoreSearch(
      target,
      result([
        source(
          'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html',
          'TypeScript 4.9 release notes',
          'TypeScript 4.9 does not support satisfies in this legacy example.',
        ),
      ]),
    );
    expect(scored.relevant).toBe(1);
    expect(scored.top3Useful).toBe(true);
    expect(scored.evidenceIndex).toBe(0);
  });
});
