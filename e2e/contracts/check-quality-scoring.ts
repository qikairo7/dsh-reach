import type { WebFetchResult, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { createInvariantRegistry, equal, ok, runChecks, same } from '../../scripts/gates-lib.ts';
import { fetchCases, scoreFetch, type FetchTarget } from '../quality/fetch-cases.ts';
import { searchCases, type SearchCase } from '../quality/search-cases.ts';
import { scoreSearch } from '../quality/search-score.ts';

const SENSITIVE_QUERY_KEY =
  /^(?:token|access[_-]?token|refresh[_-]?token|auth|authorization|api[_-]?key|apikey|key|secret|password|passwd|sig|signature|credential|session|ticket|x-amz-(?:credential|signature|security-token)|x-goog-(?:credential|signature))$/iu;

function isNonPublicSampleHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/\.$/u, '')
    .replace(/^\[|\]$/gu, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host.includes(':')) {
    const first = Number.parseInt(host.split(':')[0] || '0', 16);
    if (!Number.isInteger(first)) return false;
    if (host.startsWith('::ffff:')) {
      const mapped = host.slice(7);
      if (mapped.includes('.')) return isNonPublicSampleHost(mapped);
      const parts = mapped.split(':').map((part) => Number.parseInt(part || '0', 16));
      if (parts.length === 2 && parts.every((part) => Number.isInteger(part))) {
        const high = parts[0] ?? 0;
        const low = parts[1] ?? 0;
        return isNonPublicSampleHost(`${(high >>> 8) & 255}.${high & 255}.${(low >>> 8) & 255}.${low & 255}`);
      }
      return true;
    }
    return first === 0 || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
  }
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const first = parts[0] ?? 0;
  const second = parts[1] ?? 0;
  const third = parts[2] ?? 0;
  return (
    first === 0 ||
    first === 10 ||
    (first === 100 && second >= 64 && second <= 127) ||
    first === 127 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 0 && third === 0) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224
  );
}

function hasSensitiveQuery(parsed: URL): boolean {
  for (const [key, value] of parsed.searchParams) {
    if (SENSITIVE_QUERY_KEY.test(key)) return true;
    if (/^(?:eyJ|sk_(?:live|test)_|gh[pousr]_|AKIA)/u.test(value)) return true;
    if (/^(?:bearer|basic)\s+/iu.test(value)) return true;
  }
  return false;
}

const sample = (overrides: Partial<FetchTarget>): FetchTarget => ({
  id: 'fixture',
  category: 'fixture',
  url: 'https://example.com/page',
  terms: [],
  ...overrides,
});

const htmlResult = (content: string, statusCode = 200, truncated = false): WebFetchResult => ({
  url: 'https://example.com/page',
  statusCode,
  body: { kind: 'html', content },
  truncated,
});

const textResult = (content: string, statusCode = 200, truncated = false): WebFetchResult => ({
  url: 'https://example.com/page',
  statusCode,
  body: { kind: 'text', content },
  truncated,
});

const searchSample = (overrides: Partial<SearchCase>): SearchCase => ({
  id: 'fixture',
  category: 'fixture',
  query: 'fixture query',
  language: 'en',
  domains: ['example.org'],
  terms: ['alpha'],
  ...overrides,
});

const searchResult = (sources: readonly WebSearchSource[]): WebSearchResult => ({ sources, truncated: false });
const source = (url: string, title = '', snippet = '', extra: Partial<WebSearchSource> = {}): WebSearchSource => ({
  url,
  title,
  snippet,
  ...extra,
});

const { invariant, asEntries } = createInvariantRegistry();

invariant('quality:fetch-sample-safety', () => {
  ok(fetchCases.length >= 18 && fetchCases.length <= 26, 'fetch sample count must stay in [18, 26]');
  ok(new Set(fetchCases.map((item) => item.id)).size === fetchCases.length, 'fetch sample ids must be unique');
  const expectedValues: ReadonlySet<string> = new Set(['article', 'blocked', 'shell', 'unsupported', 'direct-only']);
  const featureValues: ReadonlySet<string> = new Set(['table', 'code', 'heading', 'mixed', 'long']);
  for (const item of fetchCases) {
    ok(item.id.length > 0 && item.category.length > 0, 'sample id and category must be non-empty');
    ok(expectedValues.has(item.expected), `unexpected expected kind ${item.expected}`);
    const parsed = new URL(item.url);
    for (const feature of item.features ?? []) ok(featureValues.has(feature), `unexpected feature ${feature}`);
    if (item.expected === 'article') ok(item.terms.length > 0, `${item.id} article must declare terms`);
    if (item.live) {
      ok(parsed.protocol === 'https:', `${item.id} live URL must be https`);
      ok(parsed.hash === '' && parsed.username === '' && parsed.password === '', `${item.id} live URL must have no fragment or userinfo`);
      ok(!hasSensitiveQuery(parsed), `${item.id} live URL must not carry sensitive query`);
      ok(!isNonPublicSampleHost(parsed.hostname), `${item.id} live URL must use public host`);
      ok(item.expected === 'article' || item.expected === 'unsupported', `${item.id} live expected must be article or unsupported`);
    }
    const offlineOnly =
      hasSensitiveQuery(parsed) ||
      parsed.hash.length > 0 ||
      isNonPublicSampleHost(parsed.hostname) ||
      item.expected === 'shell' ||
      item.expected === 'blocked';
    if (offlineOnly) equal(item.live, false, `${item.id} sensitive/shell/blocked sample must be offline`);
  }
  const live = fetchCases.filter((item) => item.live);
  ok(live.length > 0, 'there must be live samples');
  ok(
    fetchCases.some((item) => item.expected === 'direct-only' && hasSensitiveQuery(new URL(item.url))),
    'direct-only must include sensitive query samples',
  );
  ok(
    fetchCases.some((item) => item.expected === 'shell' && !item.live),
    'must include offline shell sample',
  );
  ok(
    fetchCases.some((item) => item.category === 'login-wall' && !item.live),
    'must include offline login-wall sample',
  );
  ok(
    fetchCases.some((item) => item.category === 'captcha' && !item.live),
    'must include offline captcha sample',
  );
  ok(
    fetchCases.some((item) => new URL(item.url).hash.length > 0 && !item.live),
    'must include offline fragment sample',
  );
  const categories: ReadonlySet<string> = new Set(fetchCases.map((item) => item.category));
  for (const required of ['official-docs', 'official-docs-zh', 'github', 'dynamic', 'news', 'pdf']) {
    ok(categories.has(required), `missing fetch category ${required}`);
  }
  const features: ReadonlySet<string> = new Set(fetchCases.flatMap((item) => item.features ?? []));
  for (const required of ['table', 'code', 'heading', 'mixed', 'long']) ok(features.has(required), `missing feature ${required}`);
  ok(
    fetchCases.some((item) => item.url.endsWith('.pdf')),
    'must include pdf sample',
  );
  ok(
    fetchCases.some((item) => new URL(item.url).hostname === 'github.com'),
    'must include github host sample',
  );
  ok(
    fetchCases.some((item) => item.terms.some((term) => /[\u3400-\u9fff]/u.test(term))),
    'must include Chinese terms',
  );
  ok(
    fetchCases.some((item) => item.terms.some((term) => /[A-Za-z]/u.test(term))),
    'must include English terms',
  );
});

invariant('quality:non-public-host-boundaries', () => {
  const privateHosts = [
    'localhost.',
    'printer.local',
    'Printer.Local.',
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '169.254.1.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '198.18.0.1',
    '198.19.255.254',
    '224.0.0.1',
    '::1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
  ];
  for (const host of privateHosts) equal(isNonPublicSampleHost(host), true, `${host} must be non-public`);
  const publicHosts = ['8.8.8.8', '93.184.216.34', '100.63.255.255', '100.128.0.1', '198.17.255.255', '198.20.0.1', '2606:4700::1111'];
  for (const host of publicHosts) equal(isNonPublicSampleHost(host), false, `${host} must be public`);
});

invariant('quality:score-fetch-terms-and-hidden-dom', () => {
  const missing = scoreFetch(sample({ terms: ['sign in'] }), undefined);
  same(
    missing,
    {
      usable: false,
      matchedTerms: 0,
      termCount: 1,
      features: [],
      truncated: false,
      characters: 0,
      shell: false,
      blocked: false,
    },
    'missing fetch result must be unobserved, not blocked',
  );
  const target = sample({ terms: ['state'] });
  equal(
    scoreFetch(target, textResult('This statement has nothing to do with React.')).matchedTerms,
    0,
    'ASCII term must not match inside word',
  );
  equal(scoreFetch(target, textResult('The useState hook manages local values.')).matchedTerms, 0, 'camelCase must not match state');
  equal(scoreFetch(target, textResult('React state updates trigger a render.')).matchedTerms, 1, 'standalone state must match');
  equal(
    scoreFetch(target, textResult('The useState hook manages local state.')).matchedTerms,
    1,
    'mixed text must match standalone state once',
  );
  equal(
    scoreFetch(sample({ terms: ['滚动更新'] }), textResult('Deployment 支持滚动更新与回滚。')).matchedTerms,
    1,
    'Chinese term matches as substring',
  );

  const hiddenTarget = sample({ terms: ['Promise.allSettled', 'fulfilled'] });
  for (const html of [
    '<html><body><template>Promise.allSettled fulfilled</template></body></html>',
    '<html><body><p hidden>Promise.allSettled fulfilled</p></body></html>',
    '<html><body><div aria-hidden="true">Promise.allSettled fulfilled</div></body></html>',
    '<html><body><p style="display: none">Promise.allSettled fulfilled</p></body></html>',
    '<html><body><div hidden><div>Promise.allSettled</div>fulfilled</div><p>visible text</p></body></html>',
  ]) {
    const scored = scoreFetch(hiddenTarget, htmlResult(html));
    equal(scored.matchedTerms, 0, `hidden subtree must be ignored: ${html}`);
    equal(scored.usable, false, `hidden subtree must not be usable: ${html}`);
  }
  const partial = scoreFetch(
    hiddenTarget,
    htmlResult('<html><body><p>Promise.allSettled resolves as <span hidden>secret</span>fulfilled.</p></body></html>'),
  );
  equal(partial.matchedTerms, 2, 'visible text around hidden span must still match both terms');
  const hiddenFeatures = scoreFetch(
    sample({ terms: ['Promise.allSettled', 'fulfilled'], features: ['table', 'code', 'heading'] }),
    htmlResult(
      '<html><body><template><h1>Title</h1><table><tr><td>x</td></tr></table><pre><code>Promise.allSettled fulfilled</code></pre></template><p>visible text only</p></body></html>',
    ),
  );
  same(hiddenFeatures.features, [], 'hidden features must not be counted');
  const scriptHtml =
    '<html><head><style>.x{color:red}</style><script>var hidden = "hidden";</script></head><body><h1>Session</h1><p>Use the <code>refresh</code> flow when a token expires &amp; retry.</p></body></html>';
  const scriptScore = scoreFetch(sample({ terms: ['hidden', 'refresh', 'expires & retry'] }), htmlResult(scriptHtml));
  equal(scriptScore.matchedTerms, 2, 'script/style text ignored and entity decoded');
  ok(scriptScore.usable && scriptScore.characters < scriptHtml.length, 'visible HTML text must be usable');
});

invariant('quality:score-fetch-gates-shells-and-features', () => {
  const shellTarget = sample({ terms: ['Dashboard'] });
  for (const html of [
    '<html><body><div id="root"></div><script src="/app.js"></script></body></html>',
    '<html><body><p>Loading...</p><div id="app"></div></body></html>',
    '<html><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div></body></html>',
  ]) {
    const scored = scoreFetch(shellTarget, htmlResult(html));
    equal(scored.shell, true, `expected shell: ${html}`);
    equal(scored.usable, false, 'shell is not usable');
    equal(scored.blocked, false, 'shell is not blocked');
  }
  const blockedTarget = sample({ terms: ['Account'] });
  const gateHtml = [
    '<html><body><h1>Sign in to continue</h1><form><input name="user"><input type="password" name="password"></form></body></html>',
  ];
  const login = scoreFetch(blockedTarget, htmlResult(gateHtml[0] ?? ''));
  equal(login.blocked, true, 'login wall blocked');
  equal(login.usable, false, 'login wall not usable');
  for (const body of ['Please verify you are human before continuing.', '请先登录后查看完整内容', '请完成安全验证后继续访问']) {
    equal(scoreFetch(blockedTarget, textResult(body)).blocked, true, `gate text blocked: ${body}`);
  }
  for (const statusCode of [401, 403, 407, 429, 451]) {
    equal(scoreFetch(blockedTarget, textResult('denied', statusCode)).blocked, true, `status ${statusCode} blocked`);
  }
  const challenge = scoreFetch(
    blockedTarget,
    htmlResult('<html><body><p>Checking your browser. Enable JavaScript and cookies to continue.</p></body></html>'),
  );
  equal(challenge.blocked, true, 'browser challenge blocked');
  equal(challenge.shell, false, 'browser challenge is not shell');
  const notFound = scoreFetch(sample({ terms: ['page'] }), textResult('Page not found', 404));
  equal(notFound.blocked, false, 'plain 404 is not blocked');
  equal(notFound.usable, false, 'plain 404 is not usable');
  equal(
    scoreFetch(
      sample({ terms: ['article'] }),
      htmlResult('<html><body><div hidden>Sign in to continue</div><p>This article explains visible content in detail.</p></body></html>'),
    ).blocked,
    false,
    'hidden gate phrase must not block',
  );
  equal(
    scoreFetch(
      sample({}),
      htmlResult('<html><body><p>This page explains how a login form works in detail.</p><input type="password" hidden></body></html>'),
    ).blocked,
    false,
    'hidden password input must not block',
  );
  const longArticle = scoreFetch(
    sample({ terms: ['CAPTCHA', 'login walls'] }),
    textResult(
      'Understanding CAPTCHA and login walls. A sign in to continue prompt or a login required error is a common access gate, and captcha challenges ask you to verify you are human. This guide explains how to enable JavaScript and cookies when a site returns a loading shell, and why access denied pages appear. Paragraph content about fetching and scoring. '.repeat(
        12,
      ),
    ),
  );
  equal(longArticle.blocked, false, 'long genuine article discussing gates is not blocked');
  equal(longArticle.usable, true, 'long genuine article is usable');
  equal(longArticle.matchedTerms, 2, 'long article matches both terms');
  const moderateArticle = scoreFetch(
    sample({ terms: ['CAPTCHA'] }),
    textResult(
      'What is a CAPTCHA? A CAPTCHA is a challenge that asks visitors to prove they are human. ' +
        'Sites often show a login required message or a captcha widget before allowing access. ' +
        'This article explains the history of CAPTCHA systems, how accessibility audits evaluate them, and how developers test login flows without locking out real users. ' +
        'It also covers documentation practices for error pages. ' +
        'Additional detail about testing gates. '.repeat(8),
    ),
  );
  ok(moderateArticle.characters > 400 && moderateArticle.characters < 1200, 'moderate article stays below blocking threshold');
  equal(moderateArticle.blocked, false, 'moderate article quoting gate wording is not blocked');
  equal(moderateArticle.shell, false, 'moderate article is not shell');
  equal(moderateArticle.usable, true, 'moderate article is usable');
  const docQuotingGates = scoreFetch(
    sample({ terms: ['access gates', 'captcha'], features: ['code', 'heading'] }),
    htmlResult(
      '<html><body><h1>Handling access gates</h1>' +
        '<p>Some sites respond with a CAPTCHA or a login required error. A page may ask you to verify you are human or show a sign in to continue prompt.</p>' +
        '<pre><code>if (page.includes("captcha")) stop();</code></pre>' +
        '<p>' +
        'Detailed explanation of fetch behavior and error reporting. '.repeat(30) +
        '</p></body></html>',
    ),
  );
  ok(docQuotingGates.characters > 1200, 'documentation page is long enough');
  equal(docQuotingGates.blocked, false, 'documentation quoting gate phrases is not blocked');
  equal(docQuotingGates.shell, false, 'documentation quoting gate phrases is not shell');
  equal(docQuotingGates.usable, true, 'documentation quoting gate phrases is usable');
  same(docQuotingGates.features, ['code', 'heading'], 'documentation features detected');

  const featureTarget = sample({ features: ['table', 'code', 'heading', 'mixed', 'long'] });
  const html =
    '<html><body><h2>Title</h2><table><tr><td>cell</td></tr></table><pre><code>const x = 1;</code></pre><p>中文 mixed with English</p></body></html>';
  same(scoreFetch(featureTarget, htmlResult(html)).features, ['table', 'code', 'heading', 'mixed'], 'html features detected');
  same(
    scoreFetch(
      sample({ features: ['table', 'code', 'heading'] }),
      textResult('# Guide\n\n| name | value |\n| --- | --- |\n| a | b |\n\n```ts\nconst x = 1;\n```\n'),
    ).features,
    ['table', 'code', 'heading'],
    'markdown features detected',
  );
  const prose = 'Opening { bracket\nFAQ\nleft | centre | right\nHTTP\ncat | dog | bird\nclosing remarks';
  same(
    scoreFetch(sample({ features: ['table', 'code', 'heading'] }), textResult(prose)).features,
    [],
    'plain pipes/prose are not table or code',
  );
  same(
    scoreFetch(sample({ features: ['table', 'code', 'heading'] }), textResult('name | value\n:--- | ---:\na | b')).features,
    ['table'],
    'colon delimiter is a table',
  );
  same(
    scoreFetch(sample({ features: ['table', 'code', 'heading'] }), textResult('INTRODUCTION TO HTTP\n\nconst ready = true;')).features,
    ['code', 'heading'],
    'heading and code recognized',
  );
  const truncated = scoreFetch(sample({ features: ['long'] }), textResult('short but cut', 200, true));
  equal(truncated.truncated, true, 'truncated flag preserved');
  same(truncated.features, ['long'], 'truncated page counts long feature');
});

invariant('quality:score-search-official-domain-and-keywords', () => {
  const emptyExpected = {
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
  same(scoreSearch(searchSample({}), undefined), emptyExpected, 'missing search result is empty');
  same(scoreSearch(searchSample({}), searchResult([])), emptyExpected, 'empty search result is empty');

  const boundary = scoreSearch(
    searchSample({ domains: ['nodejs.org'], terms: ['node:test'] }),
    searchResult([
      source('https://nodejs.org/api/test.html', 'Node.js test runner', 'node:test mock timers'),
      source('https://www.nodejs.org/docs/latest/api/test.html', 'Test runner', 'node:test coverage'),
      source('https://docs.nodejs.org/guide', 'Docs', 'node:test'),
      source('https://notnodejs.org/api/test.html', 'node:test', 'node:test'),
      source('https://nodejs.org.evil.example/test', 'node:test', 'node:test'),
      source('https://mozilla.org/nodejs.org', 'node:test', 'node:test'),
    ]),
  );
  equal(boundary.results, 6, 'all six candidates counted');
  equal(boundary.relevant, 3, 'only host-boundary official domains are relevant');
  equal(boundary.offSite, 3, 'lookalike domains are off-site');
  equal(boundary.top1Official, true, 'top1 official');
  equal(boundary.top3Useful, true, 'top3 useful');
  equal(boundary.evidenceIndex, 0, 'evidence at index 0');
  const bareWww = scoreSearch(
    searchSample({ domains: ['www.rfc-editor.org'], terms: ['RFC 9114'] }),
    searchResult([source('https://rfc-editor.org/rfc/rfc9114', 'RFC 9114', 'HTTP/3')]),
  );
  equal(bareWww.top1Official, true, 'www-prefixed domain constraint matches bare host');

  const noisy = scoreSearch(
    searchSample({ terms: ['alpha'] }),
    searchResult([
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
  equal(noisy.noise, 8, 'invalid urls, error pages and spam are noise');
  equal(noisy.relevant, 0, 'noise is not relevant');
  equal(noisy.evidenceIndex, null, 'noise has no evidence index');

  const shortErrors = scoreSearch(
    searchSample({ terms: ['alpha'] }),
    searchResult([
      source('https://example.org/a', '404 Error - Page not found', 'alpha details'),
      source('https://example.org/b', '404 Error - Page not found | example.com', 'alpha details'),
      source('https://example.org/c', 'Example', 'alpha details 404 Not Found'),
      source('https://example.org/d', 'Access Denied', 'alpha details'),
      source('https://example.org/e', '502 Bad Gateway', 'alpha details'),
    ]),
  );
  equal(shortErrors.noise, 5, 'short error snippets are noise even with matching keywords');

  const docs = scoreSearch(
    searchSample({ domains: ['dev.mysql.com'], terms: ['Access denied', 'authentication plugin'] }),
    searchResult([
      source(
        'https://dev.mysql.com/doc/refman/8.0/en/connection-access.html',
        'MySQL Reference Manual',
        'ERROR 1045 (28000): Access denied for user root at localhost authentication plugin mismatch',
      ),
    ]),
  );
  equal(docs.noise, 0, 'genuine manual discussing error terms is not noise');
  equal(docs.relevant, 1, 'genuine manual is relevant');
  const statusDoc = scoreSearch(
    searchSample({ domains: ['developer.mozilla.org'], terms: ['alpha'] }),
    searchResult([
      source(
        'https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/404',
        '404 Not Found - HTTP | MDN',
        'alpha details about the HTTP status code',
      ),
    ]),
  );
  equal(statusDoc.noise, 0, 'status documentation page is not a short error page');
  equal(statusDoc.top3Useful, true, 'status documentation is useful');

  const punctuation = scoreSearch(
    searchSample({ terms: ['satisfies', 'TypeScript 4.9', 'node:test', '--onto', '304 Not Modified'] }),
    searchResult([
      source('https://example.org/a', 'TypeScript 4.9 introduces satisfies', ''),
      source('https://example.org/b', 'Dissatisfies and satisfiesX', 'mynode:test'),
      source('https://example.org/c', 'git rebase --onto main', ''),
      source('https://example.org/d', 'HTTP 304 Not Modified response', ''),
      source('https://example.org/e', 'HTTP 1304 Not Modified', ''),
      source('https://example.org/f', 'node:test runner', ''),
    ]),
  );
  equal(punctuation.relevant, 4, 'English terms respect word boundaries including punctuation terms');
  equal(
    scoreSearch(
      searchSample({ terms: ['satisfies'] }),
      searchResult([source('https://example.org/satisfies', 'Unrelated page', 'Nothing here')]),
    ).relevant,
    0,
    'URL text alone does not count as keyword hit',
  );
  equal(
    scoreSearch(searchSample({ terms: ['mock timers'] }), searchResult([source('https://example.org/g', 'Node test', 'mock\n\t  timers')]))
      .relevant,
    1,
    'whitespace in snippets normalizes for keyword match',
  );

  const zh = scoreSearch(
    searchSample({ language: 'zh', domains: ['nodejs.org'], terms: ['事件循环', '非阻塞'] }),
    searchResult([
      source('https://nodejs.org/zh-cn/docs/guides/event-loop', 'Node.js 中文文档', '事件循环与非阻塞 I/O'),
      source('https://nodejs.org/zh-cn/docs/a', '事件循环', ''),
      source('https://nodejs.org/en/docs/b', 'Event loop', 'non-blocking I/O'),
      source('https://nodejs.org/zh-cn/docs/c', '其他文档', '非阻塞队列'),
    ]),
  );
  equal(zh.relevant, 3, 'Chinese terms match title and snippet, English page does not count for Chinese terms');
  equal(zh.top1Official, true, 'Chinese official top1');
  equal(zh.top3Useful, true, 'Chinese official top3 useful');
});

invariant('quality:score-search-dedup-site-and-evidence', () => {
  const dedup = scoreSearch(
    searchSample({ domains: ['nodejs.org'], terms: ['node:test'] }),
    searchResult([
      source('https://nodejs.org/api/test.html?utm_source=newsletter&utm_medium=email', 'node:test', 'mock timers'),
      source('https://www.nodejs.org/api/test.html?fbclid=abc#coverage', 'node:test', 'mock timers'),
      source('https://nodejs.org/api/test.html/?gclid=xyz', 'node:test', 'mock timers'),
      source('https://nodejs.org/api/test.html?b=2&a=1', 'node:test', 'mock timers'),
      source('https://nodejs.org/api/test.html?a=1&b=2', 'node:test', 'mock timers'),
    ]),
  );
  equal(dedup.results, 5, 'dedup still counts raw results');
  equal(dedup.duplicates, 3, 'tracking params, fragment, www, slash and param order duplicates removed');
  equal(dedup.relevant, 2, 'two distinct URLs remain relevant');

  const fourth = scoreSearch(
    searchSample({ terms: ['alpha'] }),
    searchResult([
      source('https://other.example/a', 'alpha'),
      source('https://other.example/b', 'alpha'),
      source('https://other.example/c', 'alpha'),
      source('https://example.org/match', 'alpha'),
    ]),
  );
  equal(fourth.top3Useful, false, 'fourth result is outside top3');
  equal(fourth.evidenceIndex, 3, 'evidence index still records fourth result');
  const spam = scoreSearch(
    searchSample({ terms: ['alpha'] }),
    searchResult([
      source('https://spam.example/deal?utm_source=1', 'alpha', 'casino bonus'),
      source('https://spam.example/deal?utm_source=2', 'alpha', 'casino bonus'),
      source('https://spam.example/deal?fbclid=3', 'alpha', 'casino bonus'),
    ]),
  );
  equal(spam.top3Useful, false, 'duplicate spam in top3 is not useful');
  equal(spam.duplicates, 2, 'duplicate tracking URLs counted');
  equal(spam.noise, 1, 'first spam counted as noise');
  equal(spam.evidenceIndex, null, 'spam has no evidence index');

  const officialHome = scoreSearch(
    searchSample({ terms: ['alpha'] }),
    searchResult([source('https://example.org/home', 'Example home', 'Welcome')]),
  );
  equal(officialHome.top1Official, true, 'top1Official only requires official host');
  equal(officialHome.top3Useful, false, 'official host without keywords is not top3Useful');
  const site = scoreSearch(
    searchSample({ domains: ['github.com', 'docs.github.com'], site: 'docs.github.com', terms: ['ready_for_review'] }),
    searchResult([
      source('https://docs.github.com/en/rest/pulls/pulls', 'Pull requests', 'ready_for_review'),
      source('https://github.com/owner/repo/pull/1', 'Pull request', 'ready_for_review'),
      source('https://docs.github.com.evil.example/pulls', 'Pull request', 'ready_for_review'),
    ]),
  );
  equal(site.relevant, 1, 'site constraint enforced inside official domains');
  equal(site.offSite, 2, 'non-site and lookalike domains counted off-site');
});

invariant('quality:score-search-date-semantics', () => {
  const dated = scoreSearch(
    searchSample({
      domains: ['logging.apache.org', 'nvd.nist.gov'],
      terms: ['CVE-2021-44228', 'Log4Shell'],
      from: '2021-12-01',
      to: '2021-12-31',
    }),
    searchResult([
      source('https://nvd.nist.gov/vuln/detail/CVE-2021-44228', 'CVE-2021-44228 Log4Shell', 'critical', {
        publishedAt: '2021-12-10T12:00:00Z',
      }),
      source('https://logging.apache.org/log4j/2.x/security.html', 'Log4Shell advisory', 'CVE-2021-44228', { publishedAt: '2021-12-15' }),
      source('https://nvd.nist.gov/vuln/detail/CVE-2021-44228-old', 'CVE-2021-44228 Log4Shell', 'stale', { publishedAt: '2022-01-05' }),
      source('https://logging.apache.org/log4j/2.x/undated.html', 'Log4Shell', 'CVE-2021-44228'),
      source('https://nvd.nist.gov/vuln/detail/CVE-2021-44228-bad', 'CVE-2021-44228', 'bad date', { publishedAt: 'not a date' }),
    ]),
  );
  equal(dated.results, 5, 'five candidates counted');
  equal(dated.dated, 3, 'three parseable dates');
  equal(dated.outOfDate, 1, 'one out of date');
  equal(dated.unknownDate, 2, 'missing and invalid dates are unknown');
  equal(dated.relevant, 2, 'only in-range dated candidates are relevant');

  const boundary = scoreSearch(
    searchSample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }),
    searchResult([
      source('https://example.org/a', 'alpha', '', { publishedAt: '2021-12-01T00:00:00Z' }),
      source('https://example.org/b', 'alpha', '', { publishedAt: '2021-12-31T23:59:59Z' }),
      source('https://example.org/c', 'alpha', '', { publishedAt: '2021-11-30T23:59:59Z' }),
      source('https://example.org/d', 'alpha', '', { publishedAt: '2022-01-01T00:00:00Z' }),
    ]),
  );
  equal(boundary.outOfDate, 2, 'inclusive date boundaries');
  equal(boundary.relevant, 2, 'only two in-range candidates relevant');

  const unconstrained = scoreSearch(
    searchSample({ terms: ['alpha'] }),
    searchResult([
      source('https://example.org/old', 'alpha', 'details', { publishedAt: '1999-01-01' }),
      source('https://example.org/undated', 'alpha', 'details'),
    ]),
  );
  equal(unconstrained.outOfDate, 0, 'no out-of-date without date constraint');
  equal(unconstrained.relevant, 2, 'undated and old candidates both relevant without constraint');

  const month = (publishedAt: string) => searchResult([source('https://example.org/a', 'alpha', 'details', { publishedAt })]);
  const partialMonth = scoreSearch(searchSample({ terms: ['alpha'], from: '2021-12-15', to: '2021-12-31' }), month('2021-12'));
  equal(partialMonth.unknownDate, 1, 'month precision overlapping partial range is unknown');
  equal(partialMonth.relevant, 0, 'unknown month precision cannot confirm date range');
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }), month('2021-12')).dated,
    1,
    'full-month range resolves month',
  );
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2022-01-01', to: '2022-12-31' }), month('2021-12')).outOfDate,
    1,
    'non-overlapping month is out of date',
  );
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2021-12-15' }), month('2021-12')).unknownDate,
    1,
    'open start cannot resolve month containing boundary',
  );
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2021-12-01' }), month('2021-12')).dated,
    1,
    'start at month start resolves month',
  );
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], to: '2021-12-15' }), month('2021-12')).unknownDate,
    1,
    'open end cannot resolve month containing boundary',
  );
  equal(scoreSearch(searchSample({ terms: ['alpha'], to: '2021-12-31' }), month('2021-12')).dated, 1, 'end at month end resolves month');
  equal(scoreSearch(searchSample({ terms: ['alpha'] }), month('2021-12')).relevant, 1, 'unconstrained month matches');

  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }), month('2021年12月')).relevant,
    1,
    'Chinese year-month format',
  );
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }), month('2021/12')).relevant,
    1,
    'slash year-month format',
  );
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2018-08-01', to: '2018-08-31' }), month('August 2018')).relevant,
    1,
    'English month name',
  );
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2018-08-15', to: '2018-08-31' }), month('August 2018')).unknownDate,
    1,
    'English partial month unknown',
  );
  for (const publishedAt of ['December 15, 2021', '15 Dec 2021', 'Wed, 15 Dec 2021 10:00:00 GMT']) {
    equal(
      scoreSearch(searchSample({ terms: ['alpha'], from: '2021-12-15', to: '2021-12-15' }), month(publishedAt)).relevant,
      1,
      `alternate day date ${publishedAt}`,
    );
  }
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }), month('2021-13')).unknownDate,
    1,
    'month 13 invalid',
  );
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2024-02-01', to: '2024-02-29' }), month('2024-02')).relevant,
    1,
    'leap year February full',
  );
  equal(
    scoreSearch(searchSample({ terms: ['alpha'], from: '2024-02-01', to: '2024-02-28' }), month('2024-02')).unknownDate,
    1,
    'non-leap range leaves leap-day month partial',
  );

  type ExtendedSource = WebSearchSource & {
    readonly published_at?: string;
    readonly published_date?: string;
    readonly publishedDate?: string;
    readonly date?: string;
    readonly description?: string;
  };
  const rawSources: readonly ExtendedSource[] = [
    { url: 'https://example.org/a', title: 'alpha', published_at: '2021-12-15' },
    { url: 'https://example.org/b', title: 'alpha', published_date: '2022-01-01' },
    { url: 'https://example.org/c', title: 'alpha', publishedDate: '2021-12-20' },
    { url: 'https://example.org/d', title: 'alpha', date: '2021年12月25日' },
    { url: 'https://example.org/e', title: 'alpha', publishedAt: '', published_at: '2021-12-05' },
  ];
  const extraDates = scoreSearch(searchSample({ terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }), searchResult(rawSources));
  equal(extraDates.dated, 5, 'alternate date fields recognized');
  equal(extraDates.outOfDate, 1, 'one alternate date out of range');
  equal(extraDates.unknownDate, 0, 'empty publishedAt falls back to published_at');
  equal(extraDates.relevant, 4, 'four in-range extra-date candidates relevant');

  const extraText: readonly ExtendedSource[] = [
    { url: 'https://example.org/a', title: '  Alpha\n  guide ', snippet: 'short\ttext', summary: 'short text' },
    { url: 'https://example.org/b', title: 'Other', snippet: '', summary: 'alpha details' },
    { url: 'https://example.org/c', title: 'Other', description: 'alpha description' },
    { url: 'https://example.org/d', title: 'unrelated', snippet: 'other words' },
    { url: 'https://example.org/a?utm_source=x', title: 'Alpha guide', snippet: 'short text' },
  ];
  const textScore = scoreSearch(searchSample({ terms: ['alpha'] }), searchResult(extraText));
  equal(textScore.duplicates, 1, 'tracking param URL deduplicated');
  equal(textScore.relevant, 3, 'summary and description fields searched for keywords');
  equal(textScore.characters, 85, 'character count across distinct fields matches independent count');
});

invariant('quality:score-search-real-bank-coverage', () => {
  ok(searchCases.length > 0, 'search bank non-empty');
  equal(new Set(searchCases.map((item) => item.id)).size, searchCases.length, 'search case ids unique');
  let chineseCount = 0;
  for (const item of searchCases) {
    ok(item.domains.length > 0 && item.terms.length > 0, `${item.id} has domains and terms`);
    const domain = item.domains[0];
    const term = item.terms[0];
    if (domain === undefined || term === undefined) throw new Error(`empty fixture ${item.id}`);
    const constrained = item.from !== undefined || item.to !== undefined;
    const raw: readonly WebSearchSource[] = [
      {
        url: `https://${domain}/reference`,
        title: `Official ${term} documentation`,
        snippet: `Official reference for ${item.query}`,
        ...(constrained ? { publishedAt: item.from ?? item.to } : {}),
      },
    ];
    const scored = scoreSearch(item, searchResult(raw));
    equal(scored.top1Official, true, `${item.id} ideal official top1`);
    equal(scored.top3Useful, true, `${item.id} ideal official top3 useful`);
    equal(scored.relevant, 1, `${item.id} ideal relevant`);
    equal(scored.noise, 0, `${item.id} ideal not noise`);
    equal(scored.dated, constrained ? 1 : 0, `${item.id} ideal dated`);
    equal(scored.unknownDate, constrained ? 0 : 1, `${item.id} ideal unknownDate`);
    const zhTerm = item.terms.find((candidate) => /[\u3400-\u9fff]/u.test(candidate));
    if (zhTerm !== undefined) {
      chineseCount += 1;
      const zhRaw: readonly WebSearchSource[] = [
        {
          url: `https://${domain}/zh`,
          title: '中文官方页面',
          snippet: `内容包含${zhTerm}，可供核对`,
          ...(constrained ? { publishedAt: item.from ?? item.to } : {}),
        },
      ];
      const zhScored = scoreSearch(item, searchResult(zhRaw));
      equal(zhScored.relevant, 1, `${item.id} Chinese term matches`);
      equal(zhScored.top3Useful, true, `${item.id} Chinese term top3 useful`);
    }
  }
  ok(chineseCount > 0, 'bank includes Chinese keyword cases');

  const publisherCases: readonly (readonly [string, string, string, string])[] = [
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
  ];
  for (const [id, url, correct, unrelated] of publisherCases) {
    const item = searchCases.find((entry) => entry.id === id);
    ok(item !== undefined, `missing case ${id}`);
    equal(scoreSearch(item, searchResult([source(url, correct)])).top3Useful, true, `${id} publisher wording is useful`);
    equal(scoreSearch(item, searchResult([source(url, unrelated)])).top3Useful, false, `${id} unrelated wording is not useful`);
  }
  const semantic = scoreSearch(
    searchSample({ domains: ['typescriptlang.org'], terms: ['satisfies', 'TypeScript 4.9'] }),
    searchResult([
      source(
        'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html',
        'TypeScript 4.9 release notes',
        'TypeScript 4.9 does not support satisfies in this legacy example.',
      ),
    ]),
  );
  equal(semantic.relevant, 1, 'keyword scoring reports lexical hit even under negation');
});

await runChecks(asEntries());
