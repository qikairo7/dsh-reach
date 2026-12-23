#!/usr/bin/env node

import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';

import { cleanMarkdown, htmlToMarkdown, htmlToText } from '../../src/clean.ts';
import { cloudPageProblem } from '../../src/cloudPolicy.ts';
import { HttpFetchProvider } from '../../src/providers/http.ts';
import { isAccessGateText, isScriptPrompt } from '../../src/routingPolicy.ts';
import { OFFLINE_FETCH_STUB, createInvariantRegistry, equal, ok, runChecks, same } from '../../scripts/gates-lib.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const { invariant, asEntries } = createInvariantRegistry();

const githubUrl = 'https://github.com/fixture-owner/fixture-repo';

const readmeHtml = [
  '<!DOCTYPE html><html><head><title>fixture-owner/fixture-repo</title>',
  '<style>.markdown-body { color: red; }</style></head><body>',
  '<nav><a href="/">Skip to content</a><a href="/login">Sign in</a></nav>',
  '<main>',
  '<h1>fixture-owner/fixture-repo</h1>',
  '<p>Example README with a table.</p>',
  '<table><thead><tr><th>Option</th><th>Default</th></tr></thead>',
  '<tbody><tr><td>retries</td><td>3</td></tr><tr><td>mode</td><td>fast | safe</td></tr></tbody></table>',
  '<pre><code class="language-ts">const config = {',
  '  retries: 3,',
  '  nested: {',
  "    name: 'demo'",
  '  },',
  '',
  '  signIn: true',
  '};</code></pre>',
  '<div class="highlight highlight-source-shell"><pre>if [ -f a ]; then',
  '    echo "&lt;ok&gt;" &amp;&amp; exit 0',
  'fi</pre></div>',
  '<ul><li>first</li><li>second <code>npm i</code></li></ul>',
  '<footer>Footer</footer>',
  '<script>window.x = "&lt;pre&gt;evil()&lt;/pre&gt;";</script>',
  '<noscript>enable javascript</noscript><svg><text>vector</text></svg><template><p>hidden</p></template>',
  '</main></body></html>',
].join('\n');

invariant('content-structure:markdown-fences', () => {
  const document = [
    'Intro paragraph.',
    '',
    '```ts',
    'const nav = "sign in";',
    'navigation menu',
    '# Releases',
    '  indented();',
    '',
    '',
    'after blanks',
    '```',
    '',
    'sign in',
    'footer',
  ].join('\n');
  const expected = [
    'Intro paragraph.',
    '',
    '```ts',
    'const nav = "sign in";',
    'navigation menu',
    '# Releases',
    '  indented();',
    '',
    '',
    'after blanks',
    '```',
  ].join('\n');
  const cleaned = cleanMarkdown(document, githubUrl);
  equal(cleaned, expected, 'a fenced block must stay verbatim while outside boilerplate is still removed');
  equal(cleanMarkdown(cleaned, githubUrl), cleaned, 'fenced cleanup must be idempotent');

  const tilde = ['~~~', 'sign in', '  keep', '', '', 'end', '~~~', 'sign in'].join('\r\n');
  equal(
    cleanMarkdown(tilde, githubUrl),
    ['~~~', 'sign in', '  keep', '', '', 'end', '~~~'].join('\n'),
    'tilde fences must protect code lines and CRLF must normalize outside them',
  );

  const longer = ['````md', '```js', 'sign in', '```', '````', 'footer'].join('\n');
  equal(
    cleanMarkdown(longer, githubUrl),
    ['````md', '```js', 'sign in', '```', '````'].join('\n'),
    'a longer fence must not close on a shorter run inside it',
  );

  const unclosed = ['```', 'sign in', 'never closed', '', '', 'sign in'].join('\n');
  equal(
    cleanMarkdown(unclosed, githubUrl),
    ['```', 'sign in', 'never closed', '', '', 'sign in'].join('\n'),
    'an unclosed fence must protect the rest of the document',
  );

  const invalidInfo = ['``` a`b', 'sign in', '```'].join('\n');
  equal(cleanMarkdown(invalidInfo, githubUrl), ['``` a`b', '```'].join('\n'), 'a backtick in a fence info string must not open a fence');

  equal(
    cleanMarkdown('navigation menu\nsign in\nfooter\nreal body', githubUrl),
    'real body',
    'boilerplate lines outside fences must still be removed',
  );
});

invariant('content-structure:html-document', () => {
  const document = htmlToMarkdown(readmeHtml, githubUrl);
  ok(document.includes('# fixture-owner/fixture-repo'), 'a heading must survive as a markdown heading');
  ok(
    document.includes("```ts\nconst config = {\n  retries: 3,\n  nested: {\n    name: 'demo'\n  },\n\n  signIn: true\n};\n```"),
    'pre/code must keep indentation, blank lines, newlines and the language fence',
  );
  ok(
    document.includes('```shell\nif [ -f a ]; then\n    echo "<ok>" && exit 0\nfi\n```'),
    'entities inside code must decode once and the highlight language must carry over',
  );
  ok(
    document.includes('| Option | Default |\n| --- | --- |\n| retries | 3 |\n| mode | fast \\| safe |'),
    'table columns must stay distinguishable',
  );
  ok(document.includes('- first\n- second `npm i`'), 'list items and inline code must survive');
  ok(!document.includes('evil()'), 'script bodies must be removed');
  ok(!document.includes('color: red'), 'style bodies must be removed');
  ok(!document.includes('enable javascript'), 'noscript bodies must be removed');
  ok(!document.includes('vector'), 'svg bodies must be removed');
  ok(!document.includes('hidden'), 'template bodies must be removed');
  ok(!document.includes('Sign in') && !document.includes('Skip to content'), 'navigation boilerplate must be removed on GitHub');
  ok(!document.includes('Footer'), 'footer boilerplate must be removed on GitHub');
  ok(!document.includes('<!DOCTYPE') && !document.includes('<html'), 'raw HTML markers must not leak');

  const nonGithub = htmlToMarkdown('<pre><code>  indented\n\n\nnavigation menu\n# Releases</code></pre>', 'https://docs.example/page');
  equal(nonGithub, '```\n  indented\n\n\nnavigation menu\n# Releases\n```', 'code structure must survive outside GitHub too');

  equal(htmlToMarkdown('', githubUrl), '', 'empty input must return empty text');
  equal(htmlToMarkdown(42, githubUrl), '', 'non-string input must return empty text');
  equal(
    htmlToMarkdown('<p>visible</p><script>const leaked = "<pre>evil</pre>";', githubUrl),
    'visible',
    'an unclosed script must drop its body',
  );
  equal(
    htmlToMarkdown('<pre><code>const fence = "```";</code></pre>'),
    '````\nconst fence = "```";\n````',
    'a code fence must outgrow backticks inside the code',
  );
  equal(
    htmlToMarkdown('<table><tr><th>A</th><th>B</th></tr><tr><td>1</td></tr><tr><td>2</td><td>3</td><td>4</td></tr></table>'),
    '| A | B |  |\n| --- | --- | --- |\n| 1 |  |  |\n| 2 | 3 | 4 |',
    'ragged table rows must pad to the widest row',
  );
  equal(
    htmlToMarkdown('<table><tr><td>C:\\temp|name</td><td>value</td></tr></table>'),
    '| C:\\\\temp\\|name | value |\n| --- | --- |',
    'table cells must preserve literal backslashes and pipes without changing column boundaries',
  );
  equal(
    htmlToMarkdown('<p>use <code>a`b</code> and <code>`x`</code></p>'),
    'use ``a`b`` and `` `x` ``',
    'inline code must pick a safe backtick fence',
  );

  const large = '<p>Paragraph with <b>bold</b> text.</p><pre><code>  keep\n    deeper</code></pre>'.repeat(2_000);
  const largeOut = htmlToMarkdown(large, githubUrl);
  ok(largeOut.includes('  keep\n    deeper'), 'large documents must keep code indentation');
  equal(largeOut.split('```').length % 2, 1, 'large documents must keep balanced fences');
  ok(
    htmlToMarkdown('<'.repeat(120_000) + '<div>'.repeat(20_000) + 'tail').length > 0,
    'malformed markup must still produce text without throwing',
  );
});

invariant('content-structure:html-to-text-safety', () => {
  equal(htmlToText('<p>hello</p><script>evil()</script>'), 'hello', 'htmlToText must keep dropping script bodies');
  equal(
    htmlToText('<pre><code>const x = 1;\n  const y = 2;</code></pre>'),
    'const x = 1;\nconst y = 2;',
    'htmlToText must keep its whitespace-collapsed safety text',
  );
  equal(htmlToText('<table><tr><td>a</td><td>b</td></tr></table>'), 'a b', 'htmlToText must not inject table pipes into safety text');
  equal(
    htmlToText('<style>.x{color:red}</style><noscript>n</noscript><svg><text>v</text></svg><p>ok</p>'),
    'ok',
    'htmlToText must keep dropping hidden blocks',
  );
});

const httpSettings = (maxFetchChars: number) => ({
  http: { enabled: true },
  requestTimeoutMs: 5_000,
  maxFetchChars,
  minDirectHtmlChars: 2_048,
});

const pageResult = (content: string, kind: 'html' | 'text' = 'text'): WebFetchResult => ({
  url: 'https://docs.example/page',
  statusCode: 200,
  body: { kind, content },
  truncated: false,
});

const fetchControlledHtml = (html: string, url: string, maxFetchChars = 100_000, status = 200) => {
  const provider = new HttpFetchProvider({
    settings: () => httpSettings(maxFetchChars),
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async () => new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8' } }),
  });
  return provider.fetch({ url });
};

const fetchControlledText = (text: string, url: string, maxFetchChars: number) => {
  const provider = new HttpFetchProvider({
    settings: () => httpSettings(maxFetchChars),
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetch: async () => new Response(text, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }),
  });
  return provider.fetch({ url });
};

async function rejectionOf(run: () => Promise<unknown>): Promise<{ readonly code: unknown; readonly message: string }> {
  try {
    await run();
    return { code: undefined, message: '' };
  } catch (error) {
    return {
      code: error !== null && typeof error === 'object' && 'code' in error ? error.code : undefined,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

invariant('content-structure:quoted-attributes', async () => {
  const html = `<div data-info="a>b" title="HIDDEN">visible</div><p data-extra='x>y'>next</p><script title="a>b">bad()</script>`;
  equal(htmlToMarkdown(html), 'visible\n\nnext', 'quoted angle brackets must not expose tag attributes in Markdown');
  equal(htmlToText(html), 'visible\nnext', 'quoted angle brackets must not expose tag attributes in safety text');
  const page = await fetchControlledHtml('<article>' + html + '<p>' + 'useful content '.repeat(180) + '</p></article>', githubUrl);
  ok(page.body.content.includes('visible') && page.body.content.includes('next'), 'visible text must survive a public fetch');
  ok(!/HIDDEN|title=|data-extra|bad\(\)/u.test(page.body.content), 'attributes and script text are not article content');
});

invariant('content-structure:incomplete-tags', async () => {
  for (const malformed of ['<div class="private>hello</div>', "<div title='private>hello</div>"]) {
    equal(htmlToText(malformed), 'hello', 'an incomplete attribute must not appear in safety text');
    equal(htmlToMarkdown(malformed), 'hello', 'an incomplete attribute must not appear in prose');
    const delivered = await fetchControlledHtml(malformed + '<p>' + 'useful content '.repeat(240) + '</p>', githubUrl);
    ok(!delivered.body.content.includes('private'), 'the fetch provider must drop incomplete attributes');
  }
  const example = '<code>&lt;div attr=&quot;a&gt;b&quot;&gt;</code>';
  equal(htmlToText(example), '<div attr="a>b">', 'escaped examples must keep their literal angle brackets');
  equal(htmlToMarkdown(example), '`<div attr="a>b">`', 'escaped code must not be parsed as markup');
});

invariant('content-structure:alternative-notices', async () => {
  for (const source of [
    '<svg><p>Sign in to continue</p>',
    '<svg/><p>Sign in to continue</p>',
    '<svg><text>Please sign in to continue</text></svg>',
    '<noscript>Please sign in to continue</noscript>',
  ]) {
    const rejection = await rejectionOf(() => fetchControlledHtml(source, 'https://docs.example/notice'));
    equal(rejection.code, 'WEB_BLOCKED_URL', 'a visible or alternate login notice must stop a direct fetch');
    equal(cloudPageProblem(pageResult(source, 'html')), 'page is a login wall', 'a provider must not turn a notice into a weak page');
  }
  for (const hidden of [
    '<svg><title>Sign in to continue</title></svg>',
    '<template><svg><text>Please sign in to continue</text></svg></template>',
    '<script>const label = "<noscript>Sign in to continue</noscript>"',
    '<style>p { content: "Sign in to continue" }',
  ]) {
    equal(cloudPageProblem(pageResult(hidden, 'html')), 'page body is empty', 'inert text must stay hidden');
  }
  const article = 'This article describes a public API with runnable examples and a complete reference. '.repeat(40);
  for (const prefix of [
    '<svg/>',
    '<svg><text>icon</text>',
    '<svg><text>Sign in to continue</text></svg>',
    '<noscript>Sign in to continue</noscript>',
  ]) {
    const html = prefix + '<p>' + article + '</p>';
    equal(htmlToText(html), article.trim(), 'HTML paragraphs must survive an SVG boundary');
    equal(htmlToMarkdown(html), article.trim(), 'only the article belongs in the Markdown output');
    equal(cloudPageProblem(pageResult(html, 'html')), undefined, 'a real article takes precedence over fallback labels');
  }
});

invariant('content-structure:short-shell-alternative-notices', async () => {
  const chrome = 'Navigation link '.repeat(3).trim();
  for (const [source, expected] of [
    ['<header>Example</header><svg><text>Please sign in to continue</text></svg>', 'page is a login wall'],
    ['<div id="root">Loading...</div><noscript><p>Please sign in to continue</p></noscript>', 'page is a login wall'],
    [chrome + '<svg><text>Please sign in to continue</text></svg>', 'page is a login wall'],
    [chrome + '<noscript><p>Verify that you are human</p></noscript>', 'page is a bot challenge'],
    ['<svg><text>icon Please sign in to continue</text></svg>', 'page is a login wall'],
  ] as const) {
    const rejection = await rejectionOf(() => fetchControlledHtml(source, 'https://docs.example/short-shell'));
    equal(rejection.code, 'WEB_BLOCKED_URL', 'a short shell cannot hide an alternate access notice');
    equal(cloudPageProblem(pageResult(source, 'html')), expected, 'the alternate notice must keep its gate kind');
  }
});

invariant('content-structure:nested-table', () => {
  const html =
    '<table><tr><th>Key</th><th>Example</th></tr><tr><td>option</td><td>before<table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>after</td></tr><tr><td>last</td><td>end</td></tr></table>';
  equal(
    htmlToMarkdown(html),
    '| Key | Example |\n| --- | --- |\n| option | before A · B / C · D after |\n| last | end |',
    'inner rows stay in their original outer cell',
  );
  equal(htmlToText(html), 'Key Example\noption before\nA B\nC D\nafter\nlast end', 'nested table boundaries separate rows in safety text');
});

invariant('content-structure:language-scope', () => {
  const html =
    '<div class="highlight-source-js"><div><pre>first</pre></div></div><div class="highlight-source-ts">caption</div><div><pre>plain</pre></div>';
  const nested = htmlToMarkdown(
    '<div class="highlight-source-ts"><div>Copy</div><pre>one</pre><div class="highlight-source-sh"><pre>two</pre></div>' +
      '<pre><code class="language-rust">three</code></pre><pre>four</pre></div>',
  );
  same(
    [...nested.matchAll(/^`{3}([a-z]+)$/gmu)].map((match) => match[1]),
    ['ts', 'sh', 'rust', 'ts'],
    'nested labels must respect the nearest code block and restore their parent',
  );
  const output = htmlToMarkdown(html);
  ok(output.includes('```js\nfirst\n```'), 'a surrounding highlight applies inside an ordinary wrapper');
  ok(output.includes('```\nplain\n```') && !output.includes('```ts'), 'a closed highlight cannot label the next code block');
});

invariant('content-structure:http-provider', async () => {
  const result = await fetchControlledHtml(readmeHtml, githubUrl);
  equal(result.statusCode, 200, 'the controlled GitHub response must return HTTP 200');
  equal(result.body.kind, 'text', 'GitHub HTML must convert to text');
  equal(result.truncated, false, 'a short controlled response must not be marked truncated');
  const content = result.body.content;
  ok(content.includes('```ts\nconst config = {\n  retries: 3,'), 'direct GitHub HTML must keep fenced indentation');
  ok(content.includes('| Option | Default |\n| --- | --- |'), 'direct GitHub HTML must keep table columns');
  ok(!content.includes('evil()'), 'direct GitHub HTML must drop scripts');
  ok(!content.includes('Sign in'), 'direct GitHub HTML must still drop navigation');
  const truncated = await fetchControlledHtml(readmeHtml, githubUrl, 60);
  equal(truncated.truncated, true, 'an oversized page must keep the truncation flag');
  equal(truncated.body.content.length, 60, 'an oversized page must be cut to maxFetchChars');
});

invariant('content-structure:long-html-delivery', async () => {
  const maxFetchChars = 20_000;
  const navigation = `<nav>${Array.from({ length: 500 }, (_, index) => `<a href="/nav-${index}">Navigation item ${index}</a>`).join('')}</nav>`;
  const longArticleHtml = `<html><body>${navigation}<main><h1>Kubernetes 部署指南</h1><p>这是正文内容，说明如何部署应用。</p><pre><code class="language-yaml">apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: demo\n</code></pre><table><tr><th>字段</th><th>说明</th></tr><tr><td>replicas</td><td>副本数</td></tr></table></main></body></html>`;
  ok(longArticleHtml.length > maxFetchChars, 'the long article fixture must exceed maxFetchChars');
  ok(longArticleHtml.indexOf('Kubernetes 部署指南') > maxFetchChars, 'the article body must begin beyond maxFetchChars');

  const converted = await fetchControlledHtml(longArticleHtml, 'https://docs.example/k8s', maxFetchChars);
  equal(converted.statusCode, 200, 'a long successful non-GitHub HTML response must keep HTTP 200');
  equal(converted.body.kind, 'text', 'a long successful non-GitHub HTML response must convert to text');
  equal(converted.truncated, false, 'a converted page that fits must not be marked truncated');
  ok(converted.body.content.length <= maxFetchChars, 'the converted page must fit within maxFetchChars');
  ok(converted.body.content.includes('# Kubernetes 部署指南'), 'the converted page must keep the article heading beyond the old cut');
  ok(converted.body.content.includes('这是正文内容，说明如何部署应用。'), 'the converted page must keep the article body');
  ok(
    converted.body.content.includes('```yaml\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: demo\n```'),
    'the converted page must keep the YAML code block',
  );
  ok(
    converted.body.content.includes('| 字段 | 说明 |\n| --- | --- |\n| replicas | 副本数 |'),
    'the converted page must keep table columns',
  );

  const shortHtml = '<html><body><main><h1>Short page</h1><p>Body</p></main></body></html>';
  const short = await fetchControlledHtml(shortHtml, 'https://docs.example/short', maxFetchChars);
  equal(short.body.kind, 'html', 'a short non-GitHub HTML page must keep its HTML body kind');
  equal(short.body.content, shortHtml, 'a short non-GitHub HTML page must keep its original HTML');
  equal(short.truncated, false, 'a short non-GitHub HTML page must not be marked truncated');

  const atLimitHtml = shortHtml.padEnd(maxFetchChars, ' ');
  equal(atLimitHtml.length, maxFetchChars, 'the boundary fixture must exactly meet maxFetchChars');
  const atLimit = await fetchControlledHtml(atLimitHtml, 'https://docs.example/at-limit', maxFetchChars);
  equal(atLimit.body.kind, 'html', 'HTML at maxFetchChars must keep its original body kind');
  equal(atLimit.body.content, atLimitHtml, 'HTML at maxFetchChars must keep its original HTML');
  equal(atLimit.truncated, false, 'HTML at maxFetchChars must not be marked truncated');

  const prose = '部署指南'.repeat(6_250);
  for (const prefix of ['', navigation]) {
    const overlongProseHtml = `<html><body>${prefix}<main><p>${prose}</p></main></body></html>`;
    const article = await fetchControlledHtml(overlongProseHtml, 'https://docs.example/long', maxFetchChars);
    equal(article.body.kind, 'text', 'a long readable page must keep the converted body');
    equal(article.body.content.length, maxFetchChars, 'a long visible page must respect the requested character budget');
    equal(article.truncated, true, 'an overlong visible page must keep the truncation flag');
    equal(article.body.content, prose.slice(0, maxFetchChars), 'navigation and HTML tags must not displace visible prose');
  }

  const spaced = '<span>A </span><b></b> <i></i> <main><p>Article</p></main>';
  equal(htmlToMarkdown(spaced, undefined, 5), 'Article\n\nA', 'whitespace before the main element cannot displace its first paragraph');
  const padded = '<span>' + 'Navigation '.repeat(2200) + '</span><b></b> <i></i> <main><p>' + prose + '</p></main>';
  const prioritized = await fetchControlledHtml(padded, 'https://docs.example/spaced', maxFetchChars);
  equal(prioritized.body.content, prose.slice(0, maxFetchChars), 'long navigation must not take the first paragraph of the article');

  const outside = '<p>Page introduction</p><main><p>Article text</p></main><p>Page ending</p>';
  equal(
    htmlToMarkdown(outside, undefined, 10),
    'Article text\n\nPage introduction\n\nPage ending',
    'prioritizing the article must retain surrounding text',
  );
  equal(
    htmlToMarkdown(outside, undefined, 100),
    'Page introduction\n\nArticle text\n\nPage ending',
    'a page that fits must keep its original order',
  );
  for (const ambiguous of ['<main>one</main><main>two</main>', '<main>unclosed', '<main> </main>', '<main/>']) {
    const source = '<p>Start</p>' + ambiguous + '<p>End</p>';
    equal(htmlToMarkdown(source, undefined, 3), htmlToMarkdown(source), 'ambiguous or empty landmarks must not reorder the page');
  }

  const emptyConversionHtml = `<html><body><template>${'x'.repeat(25_000)}</template></body></html>`;
  const empty = await fetchControlledHtml(emptyConversionHtml, 'https://docs.example/empty', maxFetchChars);
  equal(empty.body.kind, 'html', 'an empty Markdown conversion must not be returned as successful text');
  equal(empty.body.content.length, maxFetchChars, 'an empty Markdown conversion must fall back to the original HTML cut');
  equal(empty.truncated, true, 'an empty Markdown conversion must keep the truncation flag');
  equal(
    empty.body.content,
    emptyConversionHtml.slice(0, maxFetchChars),
    'the empty conversion fallback must keep the original HTML prefix',
  );

  const notFound = await fetchControlledHtml(longArticleHtml, 'https://docs.example/missing', maxFetchChars, 404);
  equal(notFound.statusCode, 404, 'a non-2xx HTML response must keep its status');
  equal(notFound.body.kind, 'html', 'a non-2xx HTML response must not enter the conversion branch');
  equal(notFound.body.content.length, maxFetchChars, 'a non-2xx HTML response must keep the original HTML cut');
  equal(notFound.truncated, true, 'a non-2xx HTML response must keep the truncation flag');
  equal(notFound.body.content, longArticleHtml.slice(0, maxFetchChars), 'the non-2xx fallback must keep the original HTML prefix');

  const plainText = '<p>plain text</p>' + 'a'.repeat(25_000);
  const plain = await fetchControlledText(plainText, 'https://docs.example/plain', maxFetchChars);
  equal(plain.body.kind, 'text', 'a plain text response must keep its text body kind');
  equal(plain.body.content.length, maxFetchChars, 'a plain text response must keep the original cut');
  equal(plain.truncated, true, 'a plain text response must keep the truncation flag');
  equal(plain.body.content, plainText.slice(0, maxFetchChars), 'a plain text response must not be converted');

  const restrictedHtml = `<html><body><p>${'拒绝访问。'.repeat(5_000)}</p></body></html>`;
  const restricted = await rejectionOf(() => fetchControlledHtml(restrictedHtml, 'https://docs.example/denied', maxFetchChars));
  equal(restricted.code, 'WEB_BLOCKED_URL', 'a long restricted page must still stop before conversion');

  const loginHtml = `<html><body><p>${'Please sign in to continue. '.repeat(2_000)}</p></body></html>`;
  const login = await rejectionOf(() => fetchControlledHtml(loginHtml, 'https://docs.example/login', maxFetchChars));
  equal(login.code, 'WEB_BLOCKED_URL', 'a long login wall must still stop before conversion');

  const longShellHtml = `<div id="root">Loading...</div><script>${'const x=1;'.repeat(3_000)}</script>`;
  const shell = await rejectionOf(() => fetchControlledHtml(longShellHtml, 'https://docs.example/shell', maxFetchChars));
  equal(shell.code, 'WEB_INVALID_RESPONSE', 'a long client-rendered shell must still stop before conversion');
});

invariant('content-structure:access-gate-context', () => {
  const englishArticle = [
    'Authorization failures in web services',
    'A service may return access denied when a caller lacks a required role. This article explains policy evaluation, auditing, and recovery.',
    'Detailed explanation of request authorization. '.repeat(20),
  ].join(' ');
  ok(!isAccessGateText(englishArticle), 'a long article mentioning access denied must not be treated as an access gate');
  equal(cloudPageProblem(pageResult(englishArticle)), undefined, 'cloud page quality must accept a long article mentioning access denied');

  const chineseArticle = [
    '验证码系统设计与访问受限页面',
    '本文讨论验证码验证流程、访问受限提示和正常文档的访问控制设计。',
    '这里继续说明系统架构、接口边界、失败恢复和审计记录。'.repeat(20),
  ].join(' ');
  ok(
    !isAccessGateText(chineseArticle),
    'a long Chinese article discussing captcha and restricted access must not be treated as an access gate',
  );
  equal(cloudPageProblem(pageResult(chineseArticle)), undefined, 'cloud page quality must accept a long Chinese article');

  const longLoginArticle = [
    'Understanding login walls',
    'Article introduction. '.repeat(100),
    'The phrase Sign in to continue is one example of a login wall, while Authentication required appears in error documentation. ',
    'Detailed analysis. '.repeat(250),
  ].join(' ');
  ok(longLoginArticle.length > 5_000, 'the login discussion fixture must exceed the old login scan limit');
  equal(cloudPageProblem(pageResult(longLoginArticle)), undefined, 'a long article mentioning login phrases must remain usable');

  ok(isAccessGateText('Just a moment'), 'a concise browser challenge must remain blocked');
  ok(
    isAccessGateText('Verify that you are human. Enable JavaScript and cookies to continue.'),
    'a human verification challenge must remain blocked',
  );
  ok(isAccessGateText('Please sign in to continue. Authentication required.'), 'a concise login wall must remain blocked');
  ok(isAccessGateText('请先完成人机验证'), 'a concise Chinese human verification gate must remain blocked');
  ok(isAccessGateText('请登录后查看'), 'a concise Chinese login wall must remain blocked');
  ok(
    isAccessGateText('访问受限。当前页面暂时无法访问，请联系站点管理员确认访问权限，或稍后再试。'.repeat(2)),
    'a repeated Chinese access restriction notice must remain blocked',
  );
  ok(!isAccessGateText('Short weak page.'), 'an ordinary short weak page is not an access gate');
  equal(
    cloudPageProblem(pageResult('拒绝访问')),
    'page is access restricted',
    'a pure Chinese access denial page must be rejected by cloud page quality',
  );
  equal(
    cloudPageProblem(pageResult('访问受限。当前页面暂时无法访问，请联系站点管理员确认访问权限，或稍后再试。'.repeat(2))),
    'page is access restricted',
    'a repeated Chinese access restriction notice must be rejected by cloud page quality',
  );
  equal(
    cloudPageProblem(pageResult('访问受限，请联系管理员。')),
    'page is access restricted',
    'a comma-style Chinese access restriction notice must be rejected',
  );
  equal(
    cloudPageProblem(pageResult('拒绝访问。请稍后再试。')),
    'page is access restricted',
    'a sentence-style Chinese access denial must be rejected',
  );
  equal(
    cloudPageProblem(pageResult('访问受限。当前页面暂时无法访问，请联系站点管理员确认访问权限，或稍后再试。'.repeat(20))),
    'page is access restricted',
    'a long repeated Chinese restriction notice must be rejected',
  );
  equal(
    cloudPageProblem(pageResult('403 Access denied. Please contact the site administrator.')),
    'page is a bot challenge',
    'an explicit English access denial notice must be rejected',
  );
  equal(
    cloudPageProblem(pageResult('Cloudflare Ray ID: 1234567890')),
    'page is a bot challenge',
    'a Cloudflare challenge identifier must remain blocked',
  );
  equal(
    cloudPageProblem(pageResult('Please enter the captcha to continue')),
    'page is a bot challenge',
    'an explicit captcha prompt must remain blocked',
  );
});

invariant('content-structure:long-shell-and-login', () => {
  const repeatedPrompt = 'Please enable JavaScript to continue using this application. '.repeat(20);
  ok(repeatedPrompt.length > 400, 'the repeated prompt fixture must exceed the short prompt limit');
  ok(isScriptPrompt(repeatedPrompt), 'a long repeated script prompt must still be recognized as a shell');
  const longerPrompt = 'Please enable JavaScript to continue using this application. '.repeat(500);
  ok(longerPrompt.length > 20_000, 'the longer prompt fixture must exceed the previous scan cap');
  ok(isScriptPrompt(longerPrompt), 'a very long repeated script prompt must still be recognized as a shell');
  const unpunctuatedPrompt = 'Please enable JavaScript to continue using this application '.repeat(100);
  ok(isScriptPrompt(unpunctuatedPrompt), 'a long repeated prompt without punctuation must still be recognized');
  equal(
    cloudPageProblem(pageResult(longerPrompt)),
    'page is an empty client-rendered shell',
    'cloud page quality must reject a very long repeated script prompt',
  );
  ok(
    !isScriptPrompt('Browser diagnostics explains the phrase Please enable JavaScript to continue when scripts are disabled. '.repeat(8)),
    'an article discussing a script prompt must not be treated as a shell',
  );

  const repeatedLogin = 'Please sign in to continue. Authentication required. '.repeat(140);
  ok(repeatedLogin.length > 5_000, 'the login wall fixture must exceed the old length limit');
  equal(cloudPageProblem(pageResult(repeatedLogin)), 'page is a login wall', 'a long repeated login wall must be rejected');

  const loginHtml = `<html><body><h1>Sign in to continue</h1><form action="/login"><input name="user"><input type="password" name="password"></form><p>${'Account access notice. '.repeat(300)}</p></body></html>`;
  equal(cloudPageProblem(pageResult(loginHtml, 'html')), 'page is a login wall', 'a long login page with a password form must be rejected');

  const longHeadingLogin = `<html><body><h1>Sign in to continue</h1><p>${'Account access notice. '.repeat(300)}</p></body></html>`;
  equal(
    cloudPageProblem(pageResult(longHeadingLogin, 'html')),
    'page is a login wall',
    'a long login page with an explicit gate heading must be rejected',
  );

  const delayedLogin = [...Array.from({ length: 80 }, (_, index) => `Navigation link ${String(index + 1)}`), 'Sign in to continue'].join(
    '\n',
  );
  ok(delayedLogin.length > 1_000, 'the delayed login fixture must place the prompt beyond the old head window');
  equal(
    cloudPageProblem(pageResult(delayedLogin)),
    'page is a login wall',
    'a long page with an explicit login gate line must be rejected',
  );

  equal(
    cloudPageProblem(pageResult('Example\nSign in to continue')),
    'page is a login wall',
    'a short page with an explicit login gate line must be rejected',
  );
  equal(
    cloudPageProblem(pageResult('Sign in to continue. Forgot password?')),
    'page is a login wall',
    'a short login page with an explicit prompt and extra UI text must be rejected',
  );

  const delayedArticle = [
    'Understanding login walls',
    'Article introduction. '.repeat(100),
    'The phrase Sign in to continue is one example of a login wall. ',
    'Detailed analysis. '.repeat(250),
  ].join(' ');
  equal(cloudPageProblem(pageResult(delayedArticle)), undefined, 'a long article with login wording in prose must remain usable');

  const quotedArticle = [
    'Understanding login walls',
    'Article introduction. '.repeat(100),
    '> Sign in to continue',
    'Detailed analysis. '.repeat(250),
  ].join('\n');
  equal(cloudPageProblem(pageResult(quotedArticle)), undefined, 'a long article quoting a gate phrase in a blockquote must remain usable');

  const fencedArticle = [
    'Example article about authentication.',
    '```',
    'Sign in to continue',
    '```',
    'Additional explanation follows here.',
  ].join('\n');
  equal(
    cloudPageProblem(pageResult(fencedArticle)),
    undefined,
    'a fenced code block containing gate text must not be treated as a login wall',
  );

  const demoFormArticle = `<article><h1>Password security</h1><p>${'This article explains password forms and authentication design. '.repeat(100)}</p><form><input type="password" name="password"></form></article>`;
  equal(
    cloudPageProblem(pageResult(demoFormArticle, 'html')),
    undefined,
    'a long article with a demonstration password input must remain usable',
  );

  const scriptTemplateArticle = `<article><h1>Authentication guide</h1><script>const template = "<h1>Sign in to continue</h1>";</script><p>${'This article explains authentication and session design. '.repeat(100)}</p></article>`;
  equal(
    cloudPageProblem(pageResult(scriptTemplateArticle, 'html')),
    undefined,
    'gate markup inside a script must not block a normal article',
  );
});

invariant('content-structure:http-gates-and-shell', async () => {
  const loginWall = await rejectionOf(() => fetchControlledHtml('<html><body><p>Sign in to continue</p></body></html>', githubUrl));
  equal(loginWall.code, 'WEB_BLOCKED_URL', 'GitHub 200 login walls must be rejected before Markdown cleanup');
  ok(!loginWall.message.includes('Sign in to continue'), 'the login gate error must not echo the page body');

  const restrictedWall = await rejectionOf(() => fetchControlledHtml('<html><body><p>拒绝访问</p></body></html>', githubUrl));
  equal(restrictedWall.code, 'WEB_BLOCKED_URL', 'GitHub 200 restricted pages must be rejected before Markdown cleanup');
  ok(!restrictedWall.message.includes('拒绝访问'), 'the restricted gate error must not echo the page body');

  const shellHtml = `<div id="root">Loading...</div><script>const leaked = "INLINE_SCRIPT_SOURCE";${'const x=1;'.repeat(420)}</script>`;
  ok(shellHtml.length >= 2_048, 'the inline script shell fixture must exceed the direct HTML threshold');
  const shell = await rejectionOf(() => fetchControlledHtml(shellHtml, 'https://docs.example/app'));
  equal(shell.code, 'WEB_INVALID_RESPONSE', 'a long inline script with short Loading text must be rejected as a shell');
  ok(!shell.message.includes('INLINE_SCRIPT_SOURCE'), 'the shell error must not leak script source');

  const readable = `<div id="root">${'a'.repeat(200)}</div><script>const leaked = "INLINE_SCRIPT_SOURCE";${'const x=1;'.repeat(420)}</script>`;
  const readableResult = await fetchControlledHtml(readable, 'https://docs.example/app');
  equal(readableResult.statusCode, 200, '200 visible characters remain readable even with an inline script');
});

await runChecks(asEntries(), { failure: 'full' });
