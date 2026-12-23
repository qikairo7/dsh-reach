import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { WebFetchResult, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { createInvariantRegistry, equal, ok, runChecks, same } from '../../scripts/gates-lib.ts';
import { fetchCases } from '../quality/fetch-cases.ts';
import { searchCases } from '../quality/search-cases.ts';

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

interface SearchCaseJson {
  readonly id: string;
  readonly category: string;
  readonly query: string;
  readonly language: 'zh' | 'en';
  readonly domains: readonly string[];
  readonly terms: readonly string[];
  readonly site?: string;
  readonly from?: string;
  readonly to?: string;
}

interface FetchCaseJson {
  readonly id: string;
  readonly category: string;
  readonly url: string;
  readonly terms: readonly string[];
  readonly features?: readonly ('table' | 'code' | 'heading' | 'mixed' | 'long')[];
}

interface ObservationJson {
  readonly ms: number;
  readonly requests: number;
  readonly services: readonly string[];
  readonly failure?: string;
  readonly status?: number;
  readonly usage?: readonly { readonly credits: number; readonly paid?: boolean }[];
  readonly credits?: number;
  readonly paid?: boolean;
}

interface SearchEntryJson {
  readonly route: string;
  readonly case: SearchCaseJson;
  readonly result?: WebSearchResult;
  readonly observation: ObservationJson;
}

interface FetchEntryJson {
  readonly route: string;
  readonly case: FetchCaseJson;
  readonly result?: WebFetchResult;
  readonly observation: ObservationJson;
}

type RowJson = Readonly<Record<string, unknown>>;

type ExtendedSource = WebSearchSource & {
  readonly published_at?: string;
  readonly published_date?: string;
  readonly publishedDate?: string;
  readonly date?: string;
  readonly description?: string;
};

interface FixtureJson {
  readonly search?: readonly SearchEntryJson[];
  readonly fetch?: readonly FetchEntryJson[];
  readonly rows?: readonly RowJson[];
}

type Observation = Record<string, unknown>;

interface FixtureRun {
  readonly observations: readonly Observation[];
}

const repositoryRoot = resolve(import.meta.dirname, '..', '..');
const ROUTE = 'fixture';
const OBSERVED: ObservationJson = { ms: 100, requests: 1, services: ['alpha'] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function runLive(arguments_: readonly string[]) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--import', './e2e/lib/offline-guard.ts', 'e2e/quality/live.ts', ...arguments_],
    { cwd: repositoryRoot, encoding: 'utf8', env },
  );
  if (result.error !== undefined) throw result.error;
  return result;
}

function output(result: ReturnType<typeof runLive>): string {
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
}

function readObservations(text: string, label: string): Observation[] {
  return text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed)) throw new Error(`${label} observation line must be a JSON object`);
      return parsed;
    });
}

function runFixture(name: string, fixture: FixtureJson): FixtureRun {
  const root = mkdtempSync(join(tmpdir(), 'quality-fixture-'));
  try {
    const fixturePath = join(root, 'fixture.json');
    const out = join(root, 'output');
    writeFileSync(fixturePath, JSON.stringify(fixture));
    const result = runLive(['--fixture', fixturePath, '--out', out]);
    const text = output(result);
    equal(result.status, 0, `${name} exits 0: ${text}`);
    ok(!text.includes('WEB_OFFLINE_BLOCKED'), `${name} attempts no network request`);
    return { observations: readObservations(readFileSync(join(out, 'observations.jsonl'), 'utf8'), name) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function rowOf(observations: readonly Observation[], id: string): Observation {
  const found = observations.filter((row) => row.route === ROUTE && row.id === id);
  equal(found.length, 1, `exactly one observation for ${id}`);
  const row = found[0];
  if (row === undefined) throw new Error(`missing observation for ${id}`);
  return row;
}

function scoreOf(row: Observation, key: 'search' | 'fetch'): Observation {
  const score = row[key];
  if (!isRecord(score)) throw new Error(`observation ${String(row.id)} has no ${key} score`);
  return score;
}

const searchResult = (sources: readonly WebSearchSource[]): WebSearchResult => ({ sources, truncated: false });

const extendedResult = (sources: readonly ExtendedSource[]): WebSearchResult => ({ sources, truncated: false });

const source = (url: string, title = '', snippet = '', extra: Partial<WebSearchSource> = {}): WebSearchSource => ({
  url,
  title,
  snippet,
  ...extra,
});

const searchEntry = (id: string, sample: Partial<SearchCaseJson>, result?: WebSearchResult): SearchEntryJson => ({
  route: ROUTE,
  case: { category: 'fixture', query: 'fixture query', language: 'en', domains: ['example.org'], terms: ['alpha'], ...sample, id },
  observation: OBSERVED,
  ...(result === undefined ? {} : { result }),
});

const fetchEntry = (id: string, sample: Partial<FetchCaseJson>, result?: WebFetchResult): FetchEntryJson => ({
  route: ROUTE,
  case: { category: 'fixture', url: 'https://example.com/page', terms: [], ...sample, id },
  observation: OBSERVED,
  ...(result === undefined ? {} : { result }),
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
  const hiddenTerms = ['Promise.allSettled', 'fulfilled'];
  const hiddenHtml: Record<string, string> = {
    'hidden-template': '<html><body><template>Promise.allSettled fulfilled</template></body></html>',
    'hidden-attribute': '<html><body><p hidden>Promise.allSettled fulfilled</p></body></html>',
    'hidden-aria': '<html><body><div aria-hidden="true">Promise.allSettled fulfilled</div></body></html>',
    'hidden-style': '<html><body><p style="display: none">Promise.allSettled fulfilled</p></body></html>',
    'hidden-nested': '<html><body><div hidden><div>Promise.allSettled</div>fulfilled</div><p>visible text</p></body></html>',
  };
  const scriptHtml =
    '<html><head><style>.x{color:red}</style><script>var hidden = "hidden";</script></head><body><h1>Session</h1><p>Use the <code>refresh</code> flow when a token expires &amp; retry.</p></body></html>';
  const run = runFixture('fetch terms and hidden DOM', {
    fetch: [
      fetchEntry('missing-result', { terms: ['sign in'] }),
      fetchEntry('ascii-inside-word', { terms: ['state'] }, textResult('This statement has nothing to do with React.')),
      fetchEntry('camel-case', { terms: ['state'] }, textResult('The useState hook manages local values.')),
      fetchEntry('standalone-term', { terms: ['state'] }, textResult('React state updates trigger a render.')),
      fetchEntry('mixed-text', { terms: ['state'] }, textResult('The useState hook manages local state.')),
      fetchEntry('chinese-substring', { terms: ['滚动更新'] }, textResult('Deployment 支持滚动更新与回滚。')),
      ...Object.entries(hiddenHtml).map(([id, html]) => fetchEntry(id, { terms: hiddenTerms }, htmlResult(html))),
      fetchEntry(
        'hidden-partial',
        { terms: hiddenTerms },
        htmlResult('<html><body><p>Promise.allSettled resolves as <span hidden>secret</span>fulfilled.</p></body></html>'),
      ),
      fetchEntry(
        'hidden-features',
        { terms: hiddenTerms, features: ['table', 'code', 'heading'] },
        htmlResult(
          '<html><body><template><h1>Title</h1><table><tr><td>x</td></tr></table><pre><code>Promise.allSettled fulfilled</code></pre></template><p>visible text only</p></body></html>',
        ),
      ),
      fetchEntry('script-and-style', { terms: ['hidden', 'refresh', 'expires & retry'] }, htmlResult(scriptHtml)),
    ],
  });
  same(
    run.observations[0],
    {
      route: ROUTE,
      task: 'fetch',
      id: 'missing-result',
      category: 'fixture',
      state: 'failed',
      observation: OBSERVED,
      fetch: { usable: false, matchedTerms: 0, termCount: 1, features: [], truncated: false, characters: 0, shell: false, blocked: false },
    },
    'missing fetch result is a failed row whose score is unobserved, not blocked',
  );
  equal(scoreOf(rowOf(run.observations, 'ascii-inside-word'), 'fetch').matchedTerms, 0, 'ASCII term must not match inside word');
  equal(scoreOf(rowOf(run.observations, 'camel-case'), 'fetch').matchedTerms, 0, 'camelCase must not match state');
  equal(scoreOf(rowOf(run.observations, 'standalone-term'), 'fetch').matchedTerms, 1, 'standalone state must match');
  equal(scoreOf(rowOf(run.observations, 'mixed-text'), 'fetch').matchedTerms, 1, 'mixed text must match standalone state once');
  equal(scoreOf(rowOf(run.observations, 'chinese-substring'), 'fetch').matchedTerms, 1, 'Chinese term matches as substring');
  for (const id of Object.keys(hiddenHtml)) {
    equal(scoreOf(rowOf(run.observations, id), 'fetch').matchedTerms, 0, `hidden subtree must be ignored: ${id}`);
    equal(scoreOf(rowOf(run.observations, id), 'fetch').usable, false, `hidden subtree must not be usable: ${id}`);
  }
  equal(
    scoreOf(rowOf(run.observations, 'hidden-partial'), 'fetch').matchedTerms,
    2,
    'visible text around hidden span must still match both terms',
  );
  same(scoreOf(rowOf(run.observations, 'hidden-features'), 'fetch').features, [], 'hidden features must not be counted');
  const script = scoreOf(rowOf(run.observations, 'script-and-style'), 'fetch');
  equal(script.matchedTerms, 2, 'script/style text ignored and entity decoded');
  ok(
    script.usable === true && typeof script.characters === 'number' && script.characters < scriptHtml.length,
    'visible HTML text must be usable',
  );
  equal(run.observations.length, 14, 'one observation per fetch entry in fixture order');
});

invariant('quality:score-fetch-gates-shells-and-features', () => {
  const shellHtml = [
    '<html><body><div id="root"></div><script src="/app.js"></script></body></html>',
    '<html><body><p>Loading...</p><div id="app"></div></body></html>',
    '<html><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div></body></html>',
  ];
  const gateText = ['Please verify you are human before continuing.', '请先登录后查看完整内容', '请完成安全验证后继续访问'];
  const gateStatus = [401, 403, 407, 429, 451];
  const run = runFixture('fetch gates, shells and features', {
    fetch: [
      ...shellHtml.map((html, index) => fetchEntry(`shell-${index + 1}`, { terms: ['Dashboard'] }, htmlResult(html))),
      fetchEntry(
        'login-wall',
        { terms: ['Account'] },
        htmlResult(
          '<html><body><h1>Sign in to continue</h1><form><input name="user"><input type="password" name="password"></form></body></html>',
        ),
      ),
      ...gateText.map((body, index) => fetchEntry(`gate-text-${index + 1}`, { terms: ['Account'] }, textResult(body))),
      ...gateStatus.map((statusCode) => fetchEntry(`status-${statusCode}`, { terms: ['Account'] }, textResult('denied', statusCode))),
      fetchEntry(
        'browser-challenge',
        { terms: ['Account'] },
        htmlResult('<html><body><p>Checking your browser. Enable JavaScript and cookies to continue.</p></body></html>'),
      ),
      fetchEntry('plain-404', { terms: ['page'] }, textResult('Page not found', 404)),
      fetchEntry(
        'hidden-gate-phrase',
        { terms: ['article'] },
        htmlResult(
          '<html><body><div hidden>Sign in to continue</div><p>This article explains visible content in detail.</p></body></html>',
        ),
      ),
      fetchEntry(
        'hidden-password-input',
        {},
        htmlResult('<html><body><p>This page explains how a login form works in detail.</p><input type="password" hidden></body></html>'),
      ),
      fetchEntry(
        'long-gate-article',
        { terms: ['CAPTCHA', 'login walls'] },
        textResult(
          'Understanding CAPTCHA and login walls. A sign in to continue prompt or a login required error is a common access gate, and captcha challenges ask you to verify you are human. This guide explains how to enable JavaScript and cookies when a site returns a loading shell, and why access denied pages appear. Paragraph content about fetching and scoring. '.repeat(
            12,
          ),
        ),
      ),
      fetchEntry(
        'moderate-gate-article',
        { terms: ['CAPTCHA'] },
        textResult(
          'What is a CAPTCHA? A CAPTCHA is a challenge that asks visitors to prove they are human. ' +
            'Sites often show a login required message or a captcha widget before allowing access. ' +
            'This article explains the history of CAPTCHA systems, how accessibility audits evaluate them, and how developers test login flows without locking out real users. ' +
            'It also covers documentation practices for error pages. ' +
            'Additional detail about testing gates. '.repeat(8),
        ),
      ),
      fetchEntry(
        'documentation-quoting-gates',
        { terms: ['access gates', 'captcha'], features: ['code', 'heading'] },
        htmlResult(
          '<html><body><h1>Handling access gates</h1>' +
            '<p>Some sites respond with a CAPTCHA or a login required error. A page may ask you to verify you are human or show a sign in to continue prompt.</p>' +
            '<pre><code>if (page.includes("captcha")) stop();</code></pre>' +
            '<p>' +
            'Detailed explanation of fetch behavior and error reporting. '.repeat(30) +
            '</p></body></html>',
        ),
      ),
      fetchEntry(
        'html-features',
        { features: ['table', 'code', 'heading', 'mixed', 'long'] },
        htmlResult(
          '<html><body><h2>Title</h2><table><tr><td>cell</td></tr></table><pre><code>const x = 1;</code></pre><p>中文 mixed with English</p></body></html>',
        ),
      ),
      fetchEntry(
        'markdown-features',
        { features: ['table', 'code', 'heading'] },
        textResult('# Guide\n\n| name | value |\n| --- | --- |\n| a | b |\n\n```ts\nconst x = 1;\n```\n'),
      ),
      fetchEntry(
        'plain-pipes',
        { features: ['table', 'code', 'heading'] },
        textResult('Opening { bracket\nFAQ\nleft | centre | right\nHTTP\ncat | dog | bird\nclosing remarks'),
      ),
      fetchEntry('colon-delimiter', { features: ['table', 'code', 'heading'] }, textResult('name | value\n:--- | ---:\na | b')),
      fetchEntry('heading-and-code', { features: ['table', 'code', 'heading'] }, textResult('INTRODUCTION TO HTTP\n\nconst ready = true;')),
      fetchEntry('truncated-page', { features: ['long'] }, textResult('short but cut', 200, true)),
    ],
  });
  const fetchScore = (id: string) => scoreOf(rowOf(run.observations, id), 'fetch');
  for (const [index, html] of shellHtml.entries()) {
    equal(fetchScore(`shell-${index + 1}`).shell, true, `expected shell: ${html}`);
    equal(fetchScore(`shell-${index + 1}`).usable, false, 'shell is not usable');
    equal(fetchScore(`shell-${index + 1}`).blocked, false, 'shell is not blocked');
  }
  equal(fetchScore('login-wall').blocked, true, 'login wall blocked');
  equal(fetchScore('login-wall').usable, false, 'login wall not usable');
  for (const [index, body] of gateText.entries()) equal(fetchScore(`gate-text-${index + 1}`).blocked, true, `gate text blocked: ${body}`);
  for (const statusCode of gateStatus) equal(fetchScore(`status-${statusCode}`).blocked, true, `status ${statusCode} blocked`);
  equal(fetchScore('browser-challenge').blocked, true, 'browser challenge blocked');
  equal(fetchScore('browser-challenge').shell, false, 'browser challenge is not shell');
  equal(fetchScore('plain-404').blocked, false, 'plain 404 is not blocked');
  equal(fetchScore('plain-404').usable, false, 'plain 404 is not usable');
  equal(fetchScore('hidden-gate-phrase').blocked, false, 'hidden gate phrase must not block');
  equal(fetchScore('hidden-password-input').blocked, false, 'hidden password input must not block');
  equal(fetchScore('long-gate-article').blocked, false, 'long genuine article discussing gates is not blocked');
  equal(fetchScore('long-gate-article').usable, true, 'long genuine article is usable');
  equal(fetchScore('long-gate-article').matchedTerms, 2, 'long article matches both terms');
  const moderate = fetchScore('moderate-gate-article');
  ok(
    typeof moderate.characters === 'number' && moderate.characters > 400 && moderate.characters < 1200,
    'moderate article stays below blocking threshold',
  );
  equal(moderate.blocked, false, 'moderate article quoting gate wording is not blocked');
  equal(moderate.shell, false, 'moderate article is not shell');
  equal(moderate.usable, true, 'moderate article is usable');
  const documentation = fetchScore('documentation-quoting-gates');
  ok(typeof documentation.characters === 'number' && documentation.characters > 1200, 'documentation page is long enough');
  equal(documentation.blocked, false, 'documentation quoting gate phrases is not blocked');
  equal(documentation.shell, false, 'documentation quoting gate phrases is not shell');
  equal(documentation.usable, true, 'documentation quoting gate phrases is usable');
  same(documentation.features, ['code', 'heading'], 'documentation features detected');
  same(fetchScore('html-features').features, ['table', 'code', 'heading', 'mixed'], 'html features detected');
  same(fetchScore('markdown-features').features, ['table', 'code', 'heading'], 'markdown features detected');
  same(fetchScore('plain-pipes').features, [], 'plain pipes/prose are not table or code');
  same(fetchScore('colon-delimiter').features, ['table'], 'colon delimiter is a table');
  same(fetchScore('heading-and-code').features, ['code', 'heading'], 'heading and code recognized');
  equal(fetchScore('truncated-page').truncated, true, 'truncated flag preserved');
  same(fetchScore('truncated-page').features, ['long'], 'truncated page counts long feature');
  equal(run.observations.length, 25, 'one observation per fetch entry in fixture order');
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
  const run = runFixture('search official domain and keywords', {
    search: [
      searchEntry('missing-result', {}),
      searchEntry('empty-result', {}, searchResult([])),
      searchEntry(
        'host-boundary',
        { domains: ['nodejs.org'], terms: ['node:test'] },
        searchResult([
          source('https://nodejs.org/api/test.html', 'Node.js test runner', 'node:test mock timers'),
          source('https://www.nodejs.org/docs/latest/api/test.html', 'Test runner', 'node:test coverage'),
          source('https://docs.nodejs.org/guide', 'Docs', 'node:test'),
          source('https://notnodejs.org/api/test.html', 'node:test', 'node:test'),
          source('https://nodejs.org.evil.example/test', 'node:test', 'node:test'),
          source('https://mozilla.org/nodejs.org', 'node:test', 'node:test'),
        ]),
      ),
      searchEntry(
        'bare-www',
        { domains: ['www.rfc-editor.org'], terms: ['RFC 9114'] },
        searchResult([source('https://rfc-editor.org/rfc/rfc9114', 'RFC 9114', 'HTTP/3')]),
      ),
      searchEntry(
        'noisy',
        { terms: ['alpha'] },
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
      ),
      searchEntry(
        'short-errors',
        { terms: ['alpha'] },
        searchResult([
          source('https://example.org/a', '404 Error - Page not found', 'alpha details'),
          source('https://example.org/b', '404 Error - Page not found | example.com', 'alpha details'),
          source('https://example.org/c', 'Example', 'alpha details 404 Not Found'),
          source('https://example.org/d', 'Access Denied', 'alpha details'),
          source('https://example.org/e', '502 Bad Gateway', 'alpha details'),
        ]),
      ),
      searchEntry(
        'manual-error-terms',
        { domains: ['dev.mysql.com'], terms: ['Access denied', 'authentication plugin'] },
        searchResult([
          source(
            'https://dev.mysql.com/doc/refman/8.0/en/connection-access.html',
            'MySQL Reference Manual',
            'ERROR 1045 (28000): Access denied for user root at localhost authentication plugin mismatch',
          ),
        ]),
      ),
      searchEntry(
        'status-documentation',
        { domains: ['developer.mozilla.org'], terms: ['alpha'] },
        searchResult([
          source(
            'https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/404',
            '404 Not Found - HTTP | MDN',
            'alpha details about the HTTP status code',
          ),
        ]),
      ),
      searchEntry(
        'punctuation',
        { terms: ['satisfies', 'TypeScript 4.9', 'node:test', '--onto', '304 Not Modified'] },
        searchResult([
          source('https://example.org/a', 'TypeScript 4.9 introduces satisfies', ''),
          source('https://example.org/b', 'Dissatisfies and satisfiesX', 'mynode:test'),
          source('https://example.org/c', 'git rebase --onto main', ''),
          source('https://example.org/d', 'HTTP 304 Not Modified response', ''),
          source('https://example.org/e', 'HTTP 1304 Not Modified', ''),
          source('https://example.org/f', 'node:test runner', ''),
        ]),
      ),
      searchEntry(
        'url-only',
        { terms: ['satisfies'] },
        searchResult([source('https://example.org/satisfies', 'Unrelated page', 'Nothing here')]),
      ),
      searchEntry(
        'whitespace',
        { terms: ['mock timers'] },
        searchResult([source('https://example.org/g', 'Node test', 'mock\n\t  timers')]),
      ),
      searchEntry(
        'chinese',
        { language: 'zh', domains: ['nodejs.org'], terms: ['事件循环', '非阻塞'] },
        searchResult([
          source('https://nodejs.org/zh-cn/docs/guides/event-loop', 'Node.js 中文文档', '事件循环与非阻塞 I/O'),
          source('https://nodejs.org/zh-cn/docs/a', '事件循环', ''),
          source('https://nodejs.org/en/docs/b', 'Event loop', 'non-blocking I/O'),
          source('https://nodejs.org/zh-cn/docs/c', '其他文档', '非阻塞队列'),
        ]),
      ),
    ],
  });
  same(
    run.observations[0],
    {
      route: ROUTE,
      id: 'missing-result',
      category: 'fixture',
      task: 'search',
      state: 'failed',
      observation: OBSERVED,
      search: emptyExpected,
    },
    'missing search result is a failed row with an empty score',
  );
  same(scoreOf(rowOf(run.observations, 'empty-result'), 'search'), emptyExpected, 'empty search result is empty');
  const boundary = scoreOf(rowOf(run.observations, 'host-boundary'), 'search');
  equal(boundary.results, 6, 'all six candidates counted');
  equal(boundary.relevant, 3, 'only host-boundary official domains are relevant');
  equal(boundary.offSite, 3, 'lookalike domains are off-site');
  equal(boundary.top1Official, true, 'top1 official');
  equal(boundary.top3Useful, true, 'top3 useful');
  equal(boundary.evidenceIndex, 0, 'evidence at index 0');
  equal(scoreOf(rowOf(run.observations, 'bare-www'), 'search').top1Official, true, 'www-prefixed domain constraint matches bare host');
  const noisy = scoreOf(rowOf(run.observations, 'noisy'), 'search');
  equal(noisy.noise, 8, 'invalid urls, error pages and spam are noise');
  equal(noisy.relevant, 0, 'noise is not relevant');
  equal(noisy.evidenceIndex, null, 'noise has no evidence index');
  equal(scoreOf(rowOf(run.observations, 'short-errors'), 'search').noise, 5, 'short error snippets are noise even with matching keywords');
  const docs = scoreOf(rowOf(run.observations, 'manual-error-terms'), 'search');
  equal(docs.noise, 0, 'genuine manual discussing error terms is not noise');
  equal(docs.relevant, 1, 'genuine manual is relevant');
  const statusDoc = scoreOf(rowOf(run.observations, 'status-documentation'), 'search');
  equal(statusDoc.noise, 0, 'status documentation page is not a short error page');
  equal(statusDoc.top3Useful, true, 'status documentation is useful');
  equal(
    scoreOf(rowOf(run.observations, 'punctuation'), 'search').relevant,
    4,
    'English terms respect word boundaries including punctuation terms',
  );
  equal(scoreOf(rowOf(run.observations, 'url-only'), 'search').relevant, 0, 'URL text alone does not count as keyword hit');
  equal(scoreOf(rowOf(run.observations, 'whitespace'), 'search').relevant, 1, 'whitespace in snippets normalizes for keyword match');
  const zh = scoreOf(rowOf(run.observations, 'chinese'), 'search');
  equal(zh.relevant, 3, 'Chinese terms match title and snippet, English page does not count for Chinese terms');
  equal(zh.top1Official, true, 'Chinese official top1');
  equal(zh.top3Useful, true, 'Chinese official top3 useful');
  equal(run.observations.length, 12, 'one observation per search entry in fixture order');
});

invariant('quality:score-search-dedup-site-and-evidence', () => {
  const run = runFixture('search dedup, site and evidence', {
    search: [
      searchEntry(
        'tracking-dedup',
        { domains: ['nodejs.org'], terms: ['node:test'] },
        searchResult([
          source('https://nodejs.org/api/test.html?utm_source=newsletter&utm_medium=email', 'node:test', 'mock timers'),
          source('https://www.nodejs.org/api/test.html?fbclid=abc#coverage', 'node:test', 'mock timers'),
          source('https://nodejs.org/api/test.html/?gclid=xyz', 'node:test', 'mock timers'),
          source('https://nodejs.org/api/test.html?b=2&a=1', 'node:test', 'mock timers'),
          source('https://nodejs.org/api/test.html?a=1&b=2', 'node:test', 'mock timers'),
        ]),
      ),
      searchEntry(
        'fourth-result',
        { terms: ['alpha'] },
        searchResult([
          source('https://other.example/a', 'alpha'),
          source('https://other.example/b', 'alpha'),
          source('https://other.example/c', 'alpha'),
          source('https://example.org/match', 'alpha'),
        ]),
      ),
      searchEntry(
        'duplicate-spam',
        { terms: ['alpha'] },
        searchResult([
          source('https://spam.example/deal?utm_source=1', 'alpha', 'casino bonus'),
          source('https://spam.example/deal?utm_source=2', 'alpha', 'casino bonus'),
          source('https://spam.example/deal?fbclid=3', 'alpha', 'casino bonus'),
        ]),
      ),
      searchEntry('official-home', { terms: ['alpha'] }, searchResult([source('https://example.org/home', 'Example home', 'Welcome')])),
      searchEntry(
        'site-constraint',
        { domains: ['github.com', 'docs.github.com'], site: 'docs.github.com', terms: ['ready_for_review'] },
        searchResult([
          source('https://docs.github.com/en/rest/pulls/pulls', 'Pull requests', 'ready_for_review'),
          source('https://github.com/owner/repo/pull/1', 'Pull request', 'ready_for_review'),
          source('https://docs.github.com.evil.example/pulls', 'Pull request', 'ready_for_review'),
        ]),
      ),
    ],
  });
  const dedup = scoreOf(rowOf(run.observations, 'tracking-dedup'), 'search');
  equal(dedup.results, 5, 'dedup still counts raw results');
  equal(dedup.duplicates, 3, 'tracking params, fragment, www, slash and param order duplicates removed');
  equal(dedup.relevant, 2, 'two distinct URLs remain relevant');
  const fourth = scoreOf(rowOf(run.observations, 'fourth-result'), 'search');
  equal(fourth.top3Useful, false, 'fourth result is outside top3');
  equal(fourth.evidenceIndex, 3, 'evidence index still records fourth result');
  const spam = scoreOf(rowOf(run.observations, 'duplicate-spam'), 'search');
  equal(spam.top3Useful, false, 'duplicate spam in top3 is not useful');
  equal(spam.duplicates, 2, 'duplicate tracking URLs counted');
  equal(spam.noise, 1, 'first spam counted as noise');
  equal(spam.evidenceIndex, null, 'spam has no evidence index');
  const officialHome = scoreOf(rowOf(run.observations, 'official-home'), 'search');
  equal(officialHome.top1Official, true, 'top1Official only requires official host');
  equal(officialHome.top3Useful, false, 'official host without keywords is not top3Useful');
  const site = scoreOf(rowOf(run.observations, 'site-constraint'), 'search');
  equal(site.relevant, 1, 'site constraint enforced inside official domains');
  equal(site.offSite, 2, 'non-site and lookalike domains counted off-site');
  equal(run.observations.length, 5, 'one observation per search entry in fixture order');
});

invariant('quality:score-search-date-semantics', () => {
  const month = (publishedAt: string) => searchResult([source('https://example.org/a', 'alpha', 'details', { publishedAt })]);
  const run = runFixture('search date semantics', {
    search: [
      searchEntry(
        'dated-range',
        { domains: ['logging.apache.org', 'nvd.nist.gov'], terms: ['CVE-2021-44228', 'Log4Shell'], from: '2021-12-01', to: '2021-12-31' },
        searchResult([
          source('https://nvd.nist.gov/vuln/detail/CVE-2021-44228', 'CVE-2021-44228 Log4Shell', 'critical', {
            publishedAt: '2021-12-10T12:00:00Z',
          }),
          source('https://logging.apache.org/log4j/2.x/security.html', 'Log4Shell advisory', 'CVE-2021-44228', {
            publishedAt: '2021-12-15',
          }),
          source('https://nvd.nist.gov/vuln/detail/CVE-2021-44228-old', 'CVE-2021-44228 Log4Shell', 'stale', { publishedAt: '2022-01-05' }),
          source('https://logging.apache.org/log4j/2.x/undated.html', 'Log4Shell', 'CVE-2021-44228'),
          source('https://nvd.nist.gov/vuln/detail/CVE-2021-44228-bad', 'CVE-2021-44228', 'bad date', { publishedAt: 'not a date' }),
        ]),
      ),
      searchEntry(
        'inclusive-boundaries',
        { terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' },
        searchResult([
          source('https://example.org/a', 'alpha', '', { publishedAt: '2021-12-01T00:00:00Z' }),
          source('https://example.org/b', 'alpha', '', { publishedAt: '2021-12-31T23:59:59Z' }),
          source('https://example.org/c', 'alpha', '', { publishedAt: '2021-11-30T23:59:59Z' }),
          source('https://example.org/d', 'alpha', '', { publishedAt: '2022-01-01T00:00:00Z' }),
        ]),
      ),
      searchEntry(
        'unconstrained',
        { terms: ['alpha'] },
        searchResult([
          source('https://example.org/old', 'alpha', 'details', { publishedAt: '1999-01-01' }),
          source('https://example.org/undated', 'alpha', 'details'),
        ]),
      ),
      searchEntry('partial-month-overlap', { terms: ['alpha'], from: '2021-12-15', to: '2021-12-31' }, month('2021-12')),
      searchEntry('full-month', { terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }, month('2021-12')),
      searchEntry('non-overlapping-month', { terms: ['alpha'], from: '2022-01-01', to: '2022-12-31' }, month('2021-12')),
      searchEntry('open-start-month', { terms: ['alpha'], from: '2021-12-15' }, month('2021-12')),
      searchEntry('start-at-month-start', { terms: ['alpha'], from: '2021-12-01' }, month('2021-12')),
      searchEntry('open-end-month', { terms: ['alpha'], to: '2021-12-15' }, month('2021-12')),
      searchEntry('end-at-month-end', { terms: ['alpha'], to: '2021-12-31' }, month('2021-12')),
      searchEntry('unconstrained-month', { terms: ['alpha'] }, month('2021-12')),
      searchEntry('chinese-year-month', { terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }, month('2021年12月')),
      searchEntry('slash-year-month', { terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }, month('2021/12')),
      searchEntry('english-month-name', { terms: ['alpha'], from: '2018-08-01', to: '2018-08-31' }, month('August 2018')),
      searchEntry('english-partial-month', { terms: ['alpha'], from: '2018-08-15', to: '2018-08-31' }, month('August 2018')),
      ...['December 15, 2021', '15 Dec 2021', 'Wed, 15 Dec 2021 10:00:00 GMT'].map((publishedAt, index) =>
        searchEntry(`alternate-day-${index + 1}`, { terms: ['alpha'], from: '2021-12-15', to: '2021-12-15' }, month(publishedAt)),
      ),
      searchEntry('month-13', { terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' }, month('2021-13')),
      searchEntry('leap-february-full', { terms: ['alpha'], from: '2024-02-01', to: '2024-02-29' }, month('2024-02')),
      searchEntry('leap-february-partial', { terms: ['alpha'], from: '2024-02-01', to: '2024-02-28' }, month('2024-02')),
      searchEntry(
        'alternate-date-fields',
        { terms: ['alpha'], from: '2021-12-01', to: '2021-12-31' },
        extendedResult([
          { url: 'https://example.org/a', title: 'alpha', published_at: '2021-12-15' },
          { url: 'https://example.org/b', title: 'alpha', published_date: '2022-01-01' },
          { url: 'https://example.org/c', title: 'alpha', publishedDate: '2021-12-20' },
          { url: 'https://example.org/d', title: 'alpha', date: '2021年12月25日' },
          { url: 'https://example.org/e', title: 'alpha', publishedAt: '', published_at: '2021-12-05' },
        ]),
      ),
      searchEntry(
        'alternate-text-fields',
        { terms: ['alpha'] },
        extendedResult([
          { url: 'https://example.org/a', title: '  Alpha\n  guide ', snippet: 'short\ttext', summary: 'short text' },
          { url: 'https://example.org/b', title: 'Other', snippet: '', summary: 'alpha details' },
          { url: 'https://example.org/c', title: 'Other', description: 'alpha description' },
          { url: 'https://example.org/d', title: 'unrelated', snippet: 'other words' },
          { url: 'https://example.org/a?utm_source=x', title: 'Alpha guide', snippet: 'short text' },
        ]),
      ),
    ],
  });
  const score = (id: string) => scoreOf(rowOf(run.observations, id), 'search');
  const dated = score('dated-range');
  equal(dated.results, 5, 'five candidates counted');
  equal(dated.dated, 3, 'three parseable dates');
  equal(dated.outOfDate, 1, 'one out of date');
  equal(dated.unknownDate, 2, 'missing and invalid dates are unknown');
  equal(dated.relevant, 2, 'only in-range dated candidates are relevant');
  const boundary = score('inclusive-boundaries');
  equal(boundary.outOfDate, 2, 'inclusive date boundaries');
  equal(boundary.relevant, 2, 'only two in-range candidates relevant');
  const unconstrained = score('unconstrained');
  equal(unconstrained.outOfDate, 0, 'no out-of-date without date constraint');
  equal(unconstrained.relevant, 2, 'undated and old candidates both relevant without constraint');
  equal(score('partial-month-overlap').unknownDate, 1, 'month precision overlapping partial range is unknown');
  equal(score('partial-month-overlap').relevant, 0, 'unknown month precision cannot confirm date range');
  equal(score('full-month').dated, 1, 'full-month range resolves month');
  equal(score('non-overlapping-month').outOfDate, 1, 'non-overlapping month is out of date');
  equal(score('open-start-month').unknownDate, 1, 'open start cannot resolve month containing boundary');
  equal(score('start-at-month-start').dated, 1, 'start at month start resolves month');
  equal(score('open-end-month').unknownDate, 1, 'open end cannot resolve month containing boundary');
  equal(score('end-at-month-end').dated, 1, 'end at month end resolves month');
  equal(score('unconstrained-month').relevant, 1, 'unconstrained month matches');
  equal(score('chinese-year-month').relevant, 1, 'Chinese year-month format');
  equal(score('slash-year-month').relevant, 1, 'slash year-month format');
  equal(score('english-month-name').relevant, 1, 'English month name');
  equal(score('english-partial-month').unknownDate, 1, 'English partial month unknown');
  for (const [index, publishedAt] of ['December 15, 2021', '15 Dec 2021', 'Wed, 15 Dec 2021 10:00:00 GMT'].entries()) {
    equal(score(`alternate-day-${index + 1}`).relevant, 1, `alternate day date ${publishedAt}`);
  }
  equal(score('month-13').unknownDate, 1, 'month 13 invalid');
  equal(score('leap-february-full').relevant, 1, 'leap year February full');
  equal(score('leap-february-partial').unknownDate, 1, 'non-leap range leaves leap-day month partial');
  const extraDates = score('alternate-date-fields');
  equal(extraDates.dated, 5, 'alternate date fields recognized');
  equal(extraDates.outOfDate, 1, 'one alternate date out of range');
  equal(extraDates.unknownDate, 0, 'empty publishedAt falls back to published_at');
  equal(extraDates.relevant, 4, 'four in-range extra-date candidates relevant');
  const textScore = score('alternate-text-fields');
  equal(textScore.duplicates, 1, 'tracking param URL deduplicated');
  equal(textScore.relevant, 3, 'summary and description fields searched for keywords');
  equal(textScore.characters, 85, 'character count across distinct fields matches independent count');
  equal(run.observations.length, 23, 'one observation per search entry in fixture order');
});

invariant('quality:score-search-real-bank-coverage', () => {
  ok(searchCases.length > 0, 'search bank non-empty');
  equal(new Set(searchCases.map((item) => item.id)).size, searchCases.length, 'search case ids unique');
  let chineseCount = 0;
  const entries: SearchEntryJson[] = [];
  for (const item of searchCases) {
    ok(item.domains.length > 0 && item.terms.length > 0, `${item.id} has domains and terms`);
    const domain = item.domains[0];
    const term = item.terms[0];
    if (domain === undefined || term === undefined) throw new Error(`empty fixture ${item.id}`);
    const constrained = item.from !== undefined || item.to !== undefined;
    const publishedAt = constrained ? { publishedAt: item.from ?? item.to } : {};
    entries.push(
      searchEntry(
        item.id,
        item,
        searchResult([
          {
            url: `https://${domain}/reference`,
            title: `Official ${term} documentation`,
            snippet: `Official reference for ${item.query}`,
            ...publishedAt,
          },
        ]),
      ),
    );
    const zhTerm = item.terms.find((candidate) => /[\u3400-\u9fff]/u.test(candidate));
    if (zhTerm === undefined) continue;
    chineseCount += 1;
    entries.push(
      searchEntry(
        `${item.id}-zh`,
        item,
        searchResult([
          {
            url: `https://${domain}/zh`,
            title: '中文官方页面',
            snippet: `内容包含${zhTerm}，可供核对`,
            ...publishedAt,
          },
        ]),
      ),
    );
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
    entries.push(searchEntry(`${id}-publisher`, item ?? {}, searchResult([source(url, correct)])));
    entries.push(searchEntry(`${id}-unrelated`, item ?? {}, searchResult([source(url, unrelated)])));
  }
  entries.push(
    searchEntry(
      'negated-keyword',
      { domains: ['typescriptlang.org'], terms: ['satisfies', 'TypeScript 4.9'] },
      searchResult([
        source(
          'https://www.typescriptlang.org/docs/handbook/release-notes/typescript-4-9.html',
          'TypeScript 4.9 release notes',
          'TypeScript 4.9 does not support satisfies in this legacy example.',
        ),
      ]),
    ),
  );
  const run = runFixture('search bank coverage', { search: entries });
  equal(run.observations.length, entries.length, 'one observation per bank entry');
  for (const item of searchCases) {
    const constrained = item.from !== undefined || item.to !== undefined;
    const score = scoreOf(rowOf(run.observations, item.id), 'search');
    equal(score.top1Official, true, `${item.id} ideal official top1`);
    equal(score.top3Useful, true, `${item.id} ideal official top3 useful`);
    equal(score.relevant, 1, `${item.id} ideal relevant`);
    equal(score.noise, 0, `${item.id} ideal not noise`);
    equal(score.dated, constrained ? 1 : 0, `${item.id} ideal dated`);
    equal(score.unknownDate, constrained ? 0 : 1, `${item.id} ideal unknownDate`);
    if (item.terms.some((candidate) => /[\u3400-\u9fff]/u.test(candidate))) {
      const zhScored = scoreOf(rowOf(run.observations, `${item.id}-zh`), 'search');
      equal(zhScored.relevant, 1, `${item.id} Chinese term matches`);
      equal(zhScored.top3Useful, true, `${item.id} Chinese term top3 useful`);
    }
  }
  for (const [id] of publisherCases) {
    equal(scoreOf(rowOf(run.observations, `${id}-publisher`), 'search').top3Useful, true, `${id} publisher wording is useful`);
    equal(scoreOf(rowOf(run.observations, `${id}-unrelated`), 'search').top3Useful, false, `${id} unrelated wording is not useful`);
  }
  equal(
    scoreOf(rowOf(run.observations, 'negated-keyword'), 'search').relevant,
    1,
    'keyword scoring reports lexical hit even under negation',
  );
});

invariant('quality:fixture-cli-file-fixture', () => {
  const root = mkdtempSync(join(tmpdir(), 'quality-fixture-file-'));
  try {
    const out = join(root, 'output');
    const result = runLive(['--fixture', 'e2e/quality/fixtures/smoke.json', '--out', out]);
    const text = output(result);
    equal(result.status, 0, `file fixture exits 0: ${text}`);
    ok(!text.includes('WEB_OFFLINE_BLOCKED'), 'file fixture attempts no network request');
    same(readdirSync(out).sort(), ['observations.jsonl', 'report.md'], 'fixture run writes observations and report only');
    const observations = readObservations(readFileSync(join(out, 'observations.jsonl'), 'utf8'), 'file fixture');
    const report = readFileSync(join(out, 'report.md'), 'utf8');
    same(
      observations,
      [
        {
          route: 'fast',
          id: 'smoke-search-hit',
          category: 'technical',
          task: 'search',
          state: 'observed',
          observation: { ms: 120, requests: 1, services: ['keenable'], credits: 1, paid: false },
          search: {
            top1Official: true,
            top3Useful: true,
            results: 2,
            relevant: 1,
            duplicates: 0,
            noise: 0,
            offSite: 1,
            dated: 0,
            outOfDate: 0,
            unknownDate: 2,
            characters: 73,
            evidenceIndex: 0,
          },
        },
        {
          route: 'fast',
          id: 'smoke-search-quota',
          category: 'technical',
          task: 'search',
          state: 'failed',
          observation: { ms: 40, requests: 1, services: ['keenable'], failure: 'quota', status: 429 },
          search: {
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
          },
        },
        {
          route: 'fast',
          task: 'fetch',
          id: 'smoke-fetch-hit',
          category: 'official-docs',
          expectedFeatures: ['code', 'heading'],
          state: 'observed',
          observation: { ms: 300, requests: 1, services: ['http'] },
          fetch: {
            usable: true,
            matchedTerms: 2,
            termCount: 2,
            features: ['code', 'heading'],
            truncated: false,
            characters: 63,
            shell: false,
            blocked: false,
          },
          sameSource: true,
        },
        {
          route: 'fast',
          task: 'fetch',
          id: 'smoke-fetch-blocked',
          category: 'login-wall',
          state: 'observed',
          observation: { ms: 80, requests: 1, services: ['http'] },
          fetch: {
            usable: false,
            matchedTerms: 0,
            termCount: 1,
            features: [],
            truncated: false,
            characters: 6,
            shell: false,
            blocked: true,
          },
          sameSource: true,
        },
        { route: 'auto', id: 'docs-pdf-sample', category: 'pdf', task: 'fetch', state: 'unsupported' },
        { route: 'auto', id: 'smoke-search-hit', category: 'technical', task: 'citation', state: 'no-candidate' },
        { route: 'quality', id: 'zh-mdn-array-map', category: 'technical', task: 'search', state: 'unavailable' },
      ],
      'observations carry scored search, scored fetch and recorded rows in fixture order',
    );
    for (const line of [
      '| fast | 搜索 | 2 | 1 | 2 | 1/2 | 2 | 1/2 | 1 | 0 | 1 | 0 | 0 | 0 | 0 |',
      '| fast | 正文 | 2 | 1 | 2 | 1/2 | 2 | 1/2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |',
      '| auto | 正文 | 1 | 0 | 0 | — | 0 | — | 0 | 0 | 0 | 0 | 1 | 0 | 0 |',
      '| auto | 连续（引用） | 1 | 0 | 1 | 0/1 | 0 | — | 0 | 0 | 0 | 0 | 0 | 1 | 0 |',
      '| quality | 搜索 | 1 | 0 | 0 | — | 0 | — | 0 | 0 | 0 | 0 | 0 | 0 | 1 |',
      '| fast | 搜索 | 2 | 2 | 2 | 40 | 120 | 1 credits（覆盖 1/2 请求，其余未知） | 0 | 1 | 0 | 1 |',
      '| fast | 正文 | 2 | 2 | 2 | 80 | 300 | 未报告（未知） | 0 | 0 | 0 | 2 |',
      '| fast | 2 | 2 | 1/2 | 1/2 | 1/2 | 1/2 |',
      '| fast | 2 | 1/2 | 0/2 | 0/2 | 1/2 | — | 2/2 | 73 |',
      '| fast | 正文 | 2 | 1 | — | 2/3 | 2/2 | 0/2 | 1/2 | 0/2 | 2/1 | 69 |',
      '| fast | 搜索 | 失败（quota，HTTP 429） | 1 | smoke-search-quota |',
      '| fast | 正文 | 登录墙或拦截 | 1 | smoke-fetch-blocked |',
      '| auto | 连续（引用） | 无候选 | 1 | smoke-search-hit |',
      '| quality | 搜索 | 未就绪 | 1 | zh-mdn-array-map |',
    ]) {
      ok(report.includes(line), `report includes ${line}`);
    }
    ok(
      report.endsWith('## 本轮配置\n\n离线夹具运行，未发起网络请求。搜索结果 2 条，抓取结果 2 条，观察记录 3 条。\n'),
      'report closes with the fixture configuration',
    );
    same(
      result.stdout.trimEnd().split('\n'),
      [
        'fast search smoke-search-hit observed 1 120',
        'fast search smoke-search-quota failed 1 40',
        'fast fetch smoke-fetch-hit observed 1 300',
        'fast fetch smoke-fetch-blocked observed 1 80',
        'auto fetch docs-pdf-sample unsupported - -',
        'auto citation smoke-search-hit no-candidate - -',
        'quality search zh-mdn-array-map unavailable - -',
        'Quality observations: 7',
      ],
      'stdout lists every observation in fixture order',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

invariant('quality:fixture-cli-rejects-bad-input', () => {
  const root = mkdtempSync(join(tmpdir(), 'quality-fixture-bad-'));
  try {
    const out = join(root, 'output');
    const missing = runLive(['--fixture', join(root, 'missing.json'), '--out', out]);
    equal(missing.status, 1, `missing fixture file exits 1: ${output(missing)}`);
    ok(output(missing).includes('Fixture file could not be read.'), 'missing fixture file message');
    equal(existsSync(out), false, 'missing fixture file creates no output');

    const fixturePath = join(root, 'fixture.json');
    const malformed: readonly (readonly [string, string])[] = [
      ['{"search": [}', 'Fixture file is not valid JSON.'],
      ['{"searchh": []}', 'Invalid fixture: fixture has unknown field searchh.'],
      [
        '{"rows": [{"route": "alpha", "id": "s1", "category": "fixture", "task": "search", "state": "done"}]}',
        'Invalid fixture: fixture.rows[1].state must be observed, failed, unsupported, unavailable or no-candidate.',
      ],
      [
        '{"search": [{"route": "alpha", "case": {"id": "s1", "category": "fixture", "query": "q", "language": "en", "domains": ["example.org"], "terms": ["alpha"]}, "observation": {"ms": 100, "requests": 1, "services": []}, "result": {"sources": [{"url": 1}], "truncated": false}}]}',
        'Invalid fixture: fixture.search[1].result.sources must be an array of search sources.',
      ],
      [
        '{"fetch": [{"route": "alpha", "case": {"id": "f1", "category": "fixture", "url": "example.com", "terms": []}, "observation": {"ms": 100, "requests": 1, "services": []}}]}',
        'Invalid fixture: fixture.fetch[1].case.url must be an absolute URL.',
      ],
      [
        '{"fetch": [{"route": "alpha", "case": {"id": "f1", "category": "fixture", "url": "https://example.com/", "terms": []}, "result": {"url": "https://example.com/", "statusCode": 200, "body": {"kind": "pdf", "content": "x"}, "truncated": false}, "observation": {"ms": 100, "requests": 1, "services": []}}]}',
        'Invalid fixture: fixture.fetch[1].result.body.kind must be html or text.',
      ],
      [
        '{"fetch": [{"route": "alpha", "case": {"id": "f1", "category": "fixture", "url": "https://example.com/", "terms": []}, "result": {"url": "https://example.com/", "statusCode": 200, "body": {"kind": "text", "content": "x"}, "truncated": false}, "observation": {"ms": -1, "requests": 1, "services": []}}]}',
        'Invalid fixture: fixture.fetch[1].observation.ms must be a non-negative finite number.',
      ],
    ];
    for (const [content, message] of malformed) {
      writeFileSync(fixturePath, content);
      const result = runLive(['--fixture', fixturePath, '--out', out]);
      equal(result.status, 1, `malformed fixture exits 1: ${output(result)}`);
      ok(output(result).includes(message), `malformed fixture reports: ${message}`);
      equal(existsSync(out), false, 'malformed fixture creates no output');
    }

    const conflict = runLive(['--fixture', 'e2e/quality/fixtures/smoke.json', '--out', out, '--public']);
    equal(conflict.status, 1, 'live option with fixture exits 1');
    ok(output(conflict).includes('Use --fixture without --public.'), 'conflict names the live option');
    equal(existsSync(out), false, 'conflict creates no output');

    const modeless = runLive(['--out', out]);
    equal(modeless.status, 1, 'missing mode exits 1');
    ok(
      output(modeless).includes('Use --live --out <new directory> or --fixture <json> --out <new directory>.'),
      'mode message lists both modes',
    );
    equal(existsSync(out), false, 'missing mode creates no output');

    const accepted = runLive(['--fixture', 'e2e/quality/fixtures/smoke.json', '--out', out]);
    equal(accepted.status, 0, `file fixture exits 0: ${output(accepted)}`);
    const before = readFileSync(join(out, 'observations.jsonl'), 'utf8');
    const reused = runLive(['--fixture', 'e2e/quality/fixtures/smoke.json', '--out', out]);
    equal(reused.status, 1, 'existing output directory is rejected');
    equal(readFileSync(join(out, 'observations.jsonl'), 'utf8'), before, 'existing observations are left untouched');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await runChecks(asEntries());
