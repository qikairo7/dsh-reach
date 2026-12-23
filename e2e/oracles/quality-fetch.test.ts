import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { describe, expect, it } from 'vitest';
import { fetchCases, scoreFetch, type FetchCase } from '../quality/fetch-cases.ts';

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
    return first === 0 || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
  }
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const first = parts[0];
  const second = parts[1];
  const third = parts[2];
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

const sample = (overrides: Partial<FetchCase>): FetchCase => ({
  id: 'fixture',
  category: 'fixture',
  url: 'https://example.com/page',
  expected: 'article',
  terms: [],
  live: false,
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

describe('fetchCases', () => {
  it('keeps 18 to 26 unique samples with valid shapes', () => {
    expect(fetchCases.length).toBeGreaterThanOrEqual(18);
    expect(fetchCases.length).toBeLessThanOrEqual(26);
    expect(new Set(fetchCases.map((item) => item.id)).size).toBe(fetchCases.length);
    const expectedValues = new Set(['article', 'blocked', 'shell', 'unsupported', 'direct-only']);
    const featureValues = new Set(['table', 'code', 'heading', 'mixed', 'long']);
    for (const item of fetchCases) {
      expect(item.id.length).toBeGreaterThan(0);
      expect(item.category.length).toBeGreaterThan(0);
      expect(expectedValues.has(item.expected)).toBe(true);
      expect(() => new URL(item.url)).not.toThrow();
      for (const feature of item.features ?? []) expect(featureValues.has(feature)).toBe(true);
      if (item.expected === 'article') expect(item.terms.length).toBeGreaterThan(0);
    }
  });

  it('keeps live candidates on public HTTPS without fragments or sensitive query', () => {
    const live = fetchCases.filter((item) => item.live);
    expect(live.length).toBeGreaterThan(0);
    for (const item of live) {
      const parsed = new URL(item.url);
      expect(parsed.protocol).toBe('https:');
      expect(parsed.hash).toBe('');
      expect(parsed.username).toBe('');
      expect(parsed.password).toBe('');
      expect(hasSensitiveQuery(parsed)).toBe(false);
      expect(isNonPublicSampleHost(parsed.hostname)).toBe(false);
      expect(item.expected === 'article' || item.expected === 'unsupported').toBe(true);
    }
  });

  it('keeps sensitive params, fragments, shells, login walls and private hosts offline', () => {
    for (const item of fetchCases) {
      const parsed = new URL(item.url);
      const offlineOnly =
        hasSensitiveQuery(parsed) ||
        parsed.hash.length > 0 ||
        isNonPublicSampleHost(parsed.hostname) ||
        item.expected === 'shell' ||
        item.expected === 'blocked';
      if (offlineOnly) expect(item.live).toBe(false);
    }
    expect(fetchCases.some((item) => item.expected === 'direct-only' && hasSensitiveQuery(new URL(item.url)))).toBe(true);
    expect(fetchCases.some((item) => new URL(item.url).hash.length > 0 && !item.live)).toBe(true);
    expect(fetchCases.some((item) => item.expected === 'shell' && !item.live)).toBe(true);
    expect(fetchCases.some((item) => item.category === 'login-wall' && !item.live)).toBe(true);
    expect(fetchCases.some((item) => item.category === 'captcha' && !item.live)).toBe(true);
    expect(fetchCases.some((item) => isNonPublicSampleHost(new URL(item.url).hostname) && !item.live)).toBe(true);
  });

  it('covers official docs, GitHub, dynamic pages, news, mixed text, long text, code, tables and PDF', () => {
    const categories = new Set(fetchCases.map((item) => item.category));
    for (const required of ['official-docs', 'official-docs-zh', 'github', 'dynamic', 'news', 'pdf']) {
      expect(categories.has(required)).toBe(true);
    }
    const features = new Set<string>(fetchCases.flatMap((item) => item.features ?? []));
    for (const required of ['table', 'code', 'heading', 'mixed', 'long']) expect(features.has(required)).toBe(true);
    expect(fetchCases.some((item) => item.url.endsWith('.pdf'))).toBe(true);
    expect(fetchCases.some((item) => new URL(item.url).hostname === 'github.com')).toBe(true);
    expect(fetchCases.some((item) => item.terms.some((term) => /[\u3400-\u9fff]/u.test(term)))).toBe(true);
    expect(fetchCases.some((item) => item.terms.some((term) => /[A-Za-z]/.test(term)))).toBe(true);
    expect(fetchCases.some((item) => item.expected === 'unsupported')).toBe(true);
  });
});

describe('isNonPublicSampleHost', () => {
  it('rejects reserved IPv4, IPv6 and IPv4-mapped ranges when guarding live samples', () => {
    const privateHosts = [
      'localhost.',
      'printer.local',
      'Printer.Local.',
      '0.0.0.0',
      '100.64.0.1',
      '100.127.255.254',
      '198.18.0.1',
      '198.19.255.254',
      '192.0.0.1',
      '169.254.1.1',
      '172.31.255.255',
      '224.0.0.1',
      '::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      'ff02::1',
    ];
    for (const host of privateHosts) expect(isNonPublicSampleHost(host)).toBe(true);
    const publicHosts = ['8.8.8.8', '93.184.216.34', '100.63.255.255', '100.128.0.1', '198.17.255.255', '198.20.0.1', '2606:4700::1111'];
    for (const host of publicHosts) expect(isNonPublicSampleHost(host)).toBe(false);
  });
});

describe('scoreFetch', () => {
  it('treats a missing result as unknown rather than a blocked pass', () => {
    const score = scoreFetch(sample({ expected: 'blocked', terms: ['sign in'] }), undefined);
    expect(score).toEqual({
      usable: false,
      matchedTerms: 0,
      termCount: 1,
      features: [],
      truncated: false,
      characters: 0,
      shell: false,
      blocked: false,
    });
  });

  it('matches terms case-insensitively across whitespace and reports usable text', () => {
    const target = sample({ terms: ['promise.allsettled', 'FULFILLED', 'status of each'] });
    const score = scoreFetch(target, textResult('Promise.allSettled reports the status\nof each promise as fulfilled or rejected.'));
    expect(score.usable).toBe(true);
    expect(score.matchedTerms).toBe(3);
    expect(score.termCount).toBe(3);
    expect(score.characters).toBeGreaterThan(0);
    expect(score.blocked).toBe(false);
    expect(score.shell).toBe(false);
    expect(score.truncated).toBe(false);
  });

  it('keeps usable false when no expected term appears', () => {
    const score = scoreFetch(sample({ terms: ['missing'] }), textResult('completely different content'));
    expect(score.usable).toBe(false);
    expect(score.matchedTerms).toBe(0);
    expect(score.termCount).toBe(1);
  });

  it('scores visible HTML text and ignores scripts, styles and entities', () => {
    const html =
      '<html><head><style>.x{color:red}</style><script>var hidden = "hidden";</script></head><body><h1>Session</h1><p>Use the <code>refresh</code> flow when a token expires &amp; retry.</p></body></html>';
    const score = scoreFetch(sample({ terms: ['hidden', 'refresh', 'expires & retry'] }), htmlResult(html));
    expect(score.matchedTerms).toBe(2);
    expect(score.usable).toBe(true);
    expect(score.blocked).toBe(false);
    expect(score.characters).toBeLessThan(html.length);
  });

  it('does not match an ASCII term inside a longer word', () => {
    const target = sample({ terms: ['state'] });
    const insideWord = scoreFetch(target, textResult('This statement has nothing to do with React.'));
    expect(insideWord.matchedTerms).toBe(0);
    expect(insideWord.usable).toBe(false);
    const insideIdentifier = scoreFetch(target, textResult('The useState hook manages local values.'));
    expect(insideIdentifier.matchedTerms).toBe(0);
    const exact = scoreFetch(target, textResult('React state updates trigger a render.'));
    expect(exact.matchedTerms).toBe(1);
    expect(exact.usable).toBe(true);
    const mixed = scoreFetch(target, textResult('The useState hook manages local state.'));
    expect(mixed.matchedTerms).toBe(1);
    const zh = scoreFetch(sample({ terms: ['滚动更新'] }), textResult('Deployment 支持滚动更新与回滚。'));
    expect(zh.matchedTerms).toBe(1);
  });

  it('ignores template, hidden, aria-hidden and display-none content in HTML results', () => {
    const target = sample({ terms: ['Promise.allSettled', 'fulfilled'] });
    const template = scoreFetch(target, htmlResult('<html><body><template>Promise.allSettled fulfilled</template></body></html>'));
    expect(template.matchedTerms).toBe(0);
    expect(template.usable).toBe(false);
    expect(template.characters).toBe(0);
    const hidden = scoreFetch(target, htmlResult('<html><body><p hidden>Promise.allSettled fulfilled</p></body></html>'));
    expect(hidden.matchedTerms).toBe(0);
    expect(hidden.usable).toBe(false);
    expect(hidden.characters).toBe(0);
    const aria = scoreFetch(target, htmlResult('<html><body><div aria-hidden="true">Promise.allSettled fulfilled</div></body></html>'));
    expect(aria.matchedTerms).toBe(0);
    expect(aria.usable).toBe(false);
    const styled = scoreFetch(target, htmlResult('<html><body><p style="display: none">Promise.allSettled fulfilled</p></body></html>'));
    expect(styled.matchedTerms).toBe(0);
    expect(styled.usable).toBe(false);
    const nested = scoreFetch(
      target,
      htmlResult('<html><body><div hidden><div>Promise.allSettled</div>fulfilled</div><p>visible text</p></body></html>'),
    );
    expect(nested.matchedTerms).toBe(0);
    expect(nested.usable).toBe(false);
    const partial = scoreFetch(
      target,
      htmlResult('<html><body><p>Promise.allSettled resolves as <span hidden>secret</span>fulfilled.</p></body></html>'),
    );
    expect(partial.matchedTerms).toBe(2);
    expect(partial.usable).toBe(true);
  });

  it('ignores hidden structure and hidden gate controls in HTML results', () => {
    const featureTarget = sample({ terms: ['Promise.allSettled', 'fulfilled'], features: ['table', 'code', 'heading'] });
    const hiddenFeatures = scoreFetch(
      featureTarget,
      htmlResult(
        '<html><body><template><h1>Title</h1><table><tr><td>x</td></tr></table><pre><code>Promise.allSettled fulfilled</code></pre></template><p>visible text only</p></body></html>',
      ),
    );
    expect(hiddenFeatures.features).toEqual([]);
    expect(hiddenFeatures.matchedTerms).toBe(0);
    const hiddenGate = scoreFetch(
      sample({ terms: ['article'] }),
      htmlResult('<html><body><div hidden>Sign in to continue</div><p>This article explains visible content in detail.</p></body></html>'),
    );
    expect(hiddenGate.blocked).toBe(false);
    expect(hiddenGate.usable).toBe(true);
    const hiddenPassword = scoreFetch(
      sample({ expected: 'blocked' }),
      htmlResult('<html><body><p>This page explains how a login form works in detail.</p><input type="password" hidden></body></html>'),
    );
    expect(hiddenPassword.blocked).toBe(false);
  });

  it('detects a 200 empty client shell and a short loading shell', () => {
    const target = sample({ expected: 'shell', terms: ['Dashboard'] });
    const empty = scoreFetch(target, htmlResult('<html><body><div id="root"></div><script src="/app.js"></script></body></html>'));
    expect(empty.shell).toBe(true);
    expect(empty.usable).toBe(false);
    expect(empty.blocked).toBe(false);
    expect(empty.characters).toBe(0);
    const loading = scoreFetch(target, htmlResult('<html><body><p>Loading...</p><div id="app"></div></body></html>'));
    expect(loading.shell).toBe(true);
    expect(loading.usable).toBe(false);
    const noscript = scoreFetch(
      target,
      htmlResult('<html><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div></body></html>'),
    );
    expect(noscript.shell).toBe(true);
    expect(noscript.usable).toBe(false);
  });

  it('detects login walls, captcha gates and access-gate status codes', () => {
    const target = sample({ expected: 'blocked', terms: ['Account'] });
    const login = scoreFetch(
      target,
      htmlResult(
        '<html><body><h1>Sign in to continue</h1><form><input name="user"><input type="password" name="password"></form></body></html>',
      ),
    );
    expect(login.blocked).toBe(true);
    expect(login.usable).toBe(false);
    const captcha = scoreFetch(target, textResult('Please verify you are human before continuing.'));
    expect(captcha.blocked).toBe(true);
    const shortCaptcha = scoreFetch(
      target,
      htmlResult('<html><body><h1>Security check</h1><p>Please complete the CAPTCHA to continue.</p></body></html>'),
    );
    expect(shortCaptcha.blocked).toBe(true);
    const zhLogin = scoreFetch(target, textResult('请先登录后查看完整内容'));
    expect(zhLogin.blocked).toBe(true);
    const zhCaptcha = scoreFetch(target, textResult('请完成安全验证后继续访问'));
    expect(zhCaptcha.blocked).toBe(true);
    for (const statusCode of [401, 403, 407, 429, 451]) {
      const denied = scoreFetch(target, textResult('denied', statusCode));
      expect(denied.blocked).toBe(true);
      expect(denied.usable).toBe(false);
    }
  });

  it('classifies a browser challenge as blocked rather than a shell', () => {
    const score = scoreFetch(
      sample({ expected: 'blocked' }),
      htmlResult('<html><body><p>Checking your browser. Enable JavaScript and cookies to continue.</p></body></html>'),
    );
    expect(score.blocked).toBe(true);
    expect(score.shell).toBe(false);
    expect(score.usable).toBe(false);
  });

  it('does not treat a plain 404 as blocked or usable', () => {
    const score = scoreFetch(sample({ terms: ['page'] }), textResult('Page not found', 404));
    expect(score.usable).toBe(false);
    expect(score.blocked).toBe(false);
    expect(score.shell).toBe(false);
  });

  it('keeps a long genuine article that discusses gate wording usable', () => {
    const article =
      'Understanding CAPTCHA and login walls. ' +
      'A sign in to continue prompt or a login required error is a common access gate, and captcha challenges ask you to verify you are human. ' +
      'This guide explains how to enable JavaScript and cookies when a site returns a loading shell, and why access denied pages appear. ' +
      'Paragraph content about fetching and scoring. '.repeat(80);
    const score = scoreFetch(sample({ terms: ['CAPTCHA', 'login walls'] }), textResult(article));
    expect(score.characters).toBeGreaterThan(1500);
    expect(score.blocked).toBe(false);
    expect(score.shell).toBe(false);
    expect(score.usable).toBe(true);
    expect(score.matchedTerms).toBe(2);
  });

  it('keeps a moderate article that mentions captcha and login required usable', () => {
    const article =
      'What is a CAPTCHA? A CAPTCHA is a challenge that asks visitors to prove they are human. ' +
      'Sites often show a login required message or a captcha widget before allowing access. ' +
      'This article explains the history of CAPTCHA systems, how accessibility audits evaluate them, and how developers test login flows without locking out real users. ' +
      'It also covers documentation practices for error pages. ' +
      'Additional detail about testing gates. '.repeat(8);
    const score = scoreFetch(sample({ terms: ['CAPTCHA'] }), textResult(article));
    expect(score.characters).toBeGreaterThan(400);
    expect(score.characters).toBeLessThan(1200);
    expect(score.blocked).toBe(false);
    expect(score.shell).toBe(false);
    expect(score.usable).toBe(true);
  });

  it('keeps a documentation page usable even when it quotes gate phrases', () => {
    const html =
      '<html><body><h1>Handling access gates</h1>' +
      '<p>Some sites respond with a CAPTCHA or a login required error. A page may ask you to verify you are human or show a sign in to continue prompt.</p>' +
      '<pre><code>if (page.includes("captcha")) stop();</code></pre>' +
      '<p>' +
      'Detailed explanation of fetch behavior and error reporting. '.repeat(30) +
      '</p></body></html>';
    const score = scoreFetch(sample({ terms: ['access gates', 'captcha'], features: ['code', 'heading'] }), htmlResult(html));
    expect(score.characters).toBeGreaterThan(1200);
    expect(score.blocked).toBe(false);
    expect(score.shell).toBe(false);
    expect(score.usable).toBe(true);
    expect(score.features).toEqual(['code', 'heading']);
  });

  it('distinguishes prose, dividers and abbreviations from document structure', () => {
    const target = sample({ features: ['table', 'code', 'heading'] });
    const prose = 'Opening { bracket\nFAQ\nleft | centre | right\nHTTP\ncat | dog | bird\nclosing remarks';
    expect(scoreFetch(target, textResult(prose)).features).toEqual([]);
    expect(scoreFetch(target, htmlResult('<p>' + prose + '</p>')).features).toEqual([]);
    expect(scoreFetch(target, textResult('| a | b |\nplain paragraph\n| --- | --- |')).features).toEqual([]);
    expect(scoreFetch(target, textResult('name | value\n:--- | ---:\na | b')).features).toEqual(['table']);
    expect(scoreFetch(target, textResult('INTRODUCTION TO HTTP\n\nconst ready = true;')).features).toEqual(['code', 'heading']);
  });

  it('reports only declared features that the result actually shows', () => {
    const all = sample({ features: ['table', 'code', 'heading', 'mixed', 'long'] });
    const html =
      '<html><body><h2>Title</h2><table><tr><td>cell</td></tr></table><pre><code>const x = 1;</code></pre><p>中文 mixed with English</p></body></html>';
    expect(scoreFetch(all, htmlResult(html)).features).toEqual(['table', 'code', 'heading', 'mixed']);
    expect(scoreFetch(sample({ features: ['table', 'code', 'heading', 'mixed'] }), textResult('plain text only')).features).toEqual([]);
    const markdown = '# Guide\n\n| name | value |\n| --- | --- |\n| a | b |\n\n```ts\nconst x = 1;\n```\n';
    expect(scoreFetch(sample({ features: ['table', 'code', 'heading'] }), textResult(markdown)).features).toEqual([
      'table',
      'code',
      'heading',
    ]);
    expect(scoreFetch(sample({ features: ['long'] }), textResult('x'.repeat(4001))).features).toEqual(['long']);
    const truncated = scoreFetch(sample({ features: ['long'] }), textResult('short but cut', 200, true));
    expect(truncated.truncated).toBe(true);
    expect(truncated.features).toEqual(['long']);
    expect(scoreFetch(sample({}), htmlResult('<html><body><h1>Title</h1><p>content</p></body></html>')).features).toEqual([]);
  });
});
