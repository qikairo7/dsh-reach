#!/usr/bin/env node

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalUrl, installRecorder } from '../e2e/lib/recorder.ts';
import type { RecordedExchange } from '../e2e/lib/recorder.ts';
import { redact } from '../scripts/verify-live/shared.ts';
import { equal, ok, same, runChecks } from './gates-lib.ts';
import type { CheckBody } from './gates-lib.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = join(ROOT, 'e2e', 'fixtures');
const DEFAULT_URL = 'https://api.fixture-gate.invalid/usage';

const SECRET_HEADER =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|auth|pwd|csrf|appkey|accesskey|sig|signature|session|session-id|x-sig|x-signature|x-sign)$|(?:api[-_]?key|token|secret|credential|password)/u;
const SESSION_SHAPE = /(?:SESSDATA|d_c0|z_c0|bili_jct)=[^"'\s]{16,}/u;
const SESSION_NAMES = ['SESSDATA', 'd_c0', 'z_c0', 'bili_jct'];
const SESSION_VALUE = ['gate', 'probe', 'not', 'a', 'session'].join('');
const JWT_SAMPLE = ['gateProbeJwtHeader01', 'gateProbeJwtPayload2', 'gateProbeJwtSignature'].join('.');
const SHAPES: ReadonlyArray<readonly [name: string, shape: RegExp, sample: string]> = [
  ['jwt', /[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/u, JWT_SAMPLE],
  ['tavily', /tvly-[A-Za-z0-9]{8,}/u, ['tvly', ['gate', 'probe', 'value', '0123'].join('')].join('-')],
  ['bili-cookie', SESSION_SHAPE, ['SESSDATA', SESSION_VALUE].join('=')],
];
const REDACTED = '<redacted>';
const ACCOUNT_HEADERS = ['github-authentication-token-expiration', 'x-oauth-scopes'];
const FAKE = ['gate', 'probe', 'not', 'a', 'key'].join('-');
const FAKE_COOKIE = `${'SESSION'}=${FAKE}; ${'ct0'}=${FAKE}`;
const MACHINE_TWO = [FAKE, 'machine', 'two'].join('-');
const REDACTED_HEADERS = [
  'authorization',
  'cookie',
  'x-api-key',
  'auth',
  'pwd',
  'session-id',
  'x-sig',
  'x-signature',
  'x-sign',
  'csrf',
  'appkey',
  'accesskey',
  'x-auth-token',
  'x-csrf-token',
];
const CORPUS_HEADERS = {
  Authorization: `Bearer ${FAKE}`,
  Cookie: FAKE_COOKIE,
  'X-Api-Key': FAKE,
  Auth: FAKE,
  Pwd: FAKE,
  'Session-Id': FAKE,
  'X-Sig': FAKE,
  'X-Signature': FAKE,
  'X-Sign': FAKE,
  Csrf: FAKE,
  Appkey: FAKE,
  Accesskey: FAKE,
  'X-Auth-Token': FAKE,
  'X-Csrf-Token': FAKE,
};

const CASES: Array<{ id: string; body: CheckBody }> = [];
const invariant = (id: string, body: CheckBody): void => {
  CASES.push({ id, body });
};

type Responder = (url: string) => Response | Promise<Response>;

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function recordBatch(
  requests: ReadonlyArray<{ url?: string; init?: RequestInit }>,
  respond: Responder = () => jsonResponse({ ok: true }),
) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => respond(String(url));
  const recorder = installRecorder('fixture-gate-batch');
  try {
    for (const request of requests) await globalThis.fetch(request.url ?? DEFAULT_URL, request.init ?? {});
  } finally {
    recorder.restore();
    globalThis.fetch = original;
  }
  return recorder;
}

async function recordOne({ url = DEFAULT_URL, init = {}, respond }: { url?: string; init?: RequestInit; respond?: Responder } = {}) {
  const recorder = await recordBatch([{ url, init }], respond);
  return recorder.entries();
}

function leakProblems(label: string, exchange: RecordedExchange): string[] {
  const problems: string[] = [];
  for (const [name, value] of Object.entries(exchange.request.headers ?? {})) {
    if (SECRET_HEADER.test(name) && value !== REDACTED) problems.push(`${label}: request header ${name} is not redacted`);
  }
  if (canonicalUrl(exchange.request.url) !== exchange.request.url) {
    problems.push(`${label}: request url still carries a secret query value: ${exchange.request.url}`);
  }
  if (exchange.response.headers?.['set-cookie'] !== undefined) problems.push(`${label}: response set-cookie was stored`);
  for (const name of ACCOUNT_HEADERS) {
    if (exchange.response.headers?.[name] !== undefined)
      problems.push(`${label}: response header ${name} carries account metadata and must not be stored`);
  }
  return problems;
}

function shapeHits(text: string): string[] {
  return SHAPES.filter(([, shape]) => shape.test(text)).map(([name]) => name);
}

invariant('C410', async () => {
  const [exchange] = await recordOne({ init: { headers: CORPUS_HEADERS } });
  ok(exchange !== undefined, 'the recorder stored no exchange for the probe request');
  same(leakProblems('C410', exchange), [], 'the recorded request still carries a credential header');
  const kept = REDACTED_HEADERS.filter((name) => exchange.request.headers[name] !== REDACTED);
  same(kept, [], 'these credential header names reached the fixture unredacted');
});

invariant('C411', async () => {
  const [exchange] = await recordOne({
    url: `${DEFAULT_URL}?api_key=${FAKE}&window=30d&monkey=1&Key=${FAKE}`,
  });
  ok(exchange !== undefined, 'the recorder stored no exchange for the query-string probe');
  equal(
    exchange.request.url,
    `${DEFAULT_URL}?api_key=<redacted>&window=30d&monkey=1&Key=<redacted>`,
    'secret query parameters must be redacted while ordinary ones stay',
  );
  same(leakProblems('C411', exchange), [], 'the recorded url still carries a secret query value');
  const sameSecret = await recordBatch([
    { url: `${DEFAULT_URL}?api_key=gate-first-value` },
    { url: `${DEFAULT_URL}?api_key=gate-second-value` },
  ]);
  equal(sameSecret.count(), 1, 'two requests that differ only in the secret must share one exchange key');
  const otherValue = await recordBatch([{ url: `${DEFAULT_URL}?window=one` }, { url: `${DEFAULT_URL}?window=two` }]);
  equal(otherValue.count(), 2, 'two requests that differ in an ordinary parameter must keep two exchange keys');
  ok(
    canonicalUrl(`${DEFAULT_URL}?monkey=1`) === `${DEFAULT_URL}?monkey=1`,
    'a parameter whose name merely contains a secret word must not be touched',
  );
});

invariant('C412', async () => {
  const [exchange] = await recordOne({
    respond: () =>
      new Response('{"ok":true}', {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': FAKE_COOKIE,
          'x-ratelimit-remaining': '42',
        },
      }),
  });
  ok(exchange !== undefined, 'the recorder stored no exchange for the response-header probe');
  equal(exchange.response.headers['set-cookie'], undefined, 'a recorded response must not carry set-cookie');
  equal(exchange.response.headers['x-ratelimit-remaining'], '42', 'ordinary response headers must be kept for replay');
  ok(!JSON.stringify(exchange).includes(FAKE), 'the set-cookie value leaked into the recorded exchange');
  const [accountExchange] = await recordOne({
    respond: () =>
      new Response('{"ok":true}', {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'github-authentication-token-expiration': '2030-01-01 00:00:00 UTC',
          'x-oauth-scopes': 'repo, delete_repo',
        },
      }),
  });
  equal(
    accountExchange.response.headers['github-authentication-token-expiration'],
    undefined,
    'the token expiration date must not be stored in a fixture',
  );
  equal(accountExchange.response.headers['x-oauth-scopes'], undefined, 'the oauth scope list must not be stored in a fixture');
  equal(
    accountExchange.response.headers['content-type'],
    'application/json',
    'ordinary response headers must survive the account-header drop',
  );
});

invariant('C413', async () => {
  const shapeMisses = SHAPES.filter(([, shape, sample]) => !shape.test(sample)).map(([name]) => name);
  same(shapeMisses, [], 'these credential shapes no longer match their own sample, so the fixture scan would stay quiet');
  const sessionMisses = SESSION_NAMES.filter((name) => !SESSION_SHAPE.test([name, SESSION_VALUE].join('=')));
  same(sessionMisses, [], 'these cookie names no longer match the cookie shape, so a leaked cookie value would pass');
  const names = readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort();
  ok(names.length > 0, 'no fixture file was found, so the scan proves nothing');
  const problems = [];
  for (const name of names) {
    const text = readFileSync(join(FIXTURE_DIR, name), 'utf8');
    let fixture: { case?: unknown; exchanges?: unknown } = {};
    try {
      fixture = JSON.parse(text);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      problems.push(`${name}: not valid JSON (${message})`);
      continue;
    }
    if (fixture.case !== name.slice(0, -'.json'.length)) problems.push(`${name}: the case name inside does not match the file name`);
    if (!Array.isArray(fixture.exchanges)) problems.push(`${name}: exchanges is not an array`);
    else for (const exchange of fixture.exchanges) problems.push(...leakProblems(name, exchange));
    for (const shape of shapeHits(text)) problems.push(`${name}: the fixture text matches the ${shape} credential shape`);
  }
  same(problems, [], `the committed fixtures carry credentials: ${problems.join(' | ')}`);
});

invariant('C414', async () => {
  const { recordArgs, recordEnv } = await import('../e2e/record.ts');
  const caseKey = [FAKE, 'case'].join('-');
  const pinnedOnly = [FAKE, 'pinned'].join('-');
  const machineKey = [FAKE, 'machine', 'one'].join('-');
  const numbered = [FAKE, 'machine', 'two'].join('-');
  const machine = { TAVILY_API_KEY: machineKey, ZHIPU_KEY: MACHINE_TWO, TAVILY_API_KEY_2: numbered };
  const pinned = { TAVILY_API_KEY: caseKey, PINNED_ONLY_KEY: pinnedOnly };
  same(
    recordEnv({ env: pinned }, machine, false),
    { TAVILY_API_KEY: caseKey, PINNED_ONLY_KEY: pinnedOnly },
    'without --with-env the recorder must stay keyless apart from the keys a case pins itself',
  );
  same(
    recordEnv({ env: pinned }, machine, true),
    { TAVILY_API_KEY: machineKey, PINNED_ONLY_KEY: pinnedOnly, ZHIPU_KEY: MACHINE_TWO, TAVILY_API_KEY_2: numbered },
    'with --with-env the machine key must win over a replay placeholder while a case-only key survives',
  );
  same(
    recordEnv({ env: pinned, singleKey: 'TAVILY_API_KEY' }, machine, true),
    { TAVILY_API_KEY: machineKey, PINNED_ONLY_KEY: pinnedOnly, ZHIPU_KEY: MACHINE_TWO },
    'a single-key case must drop the numbered machine refs so a recording only sees one key',
  );
  same(recordEnv({ isolatedEnv: true, env: pinned }, machine, true), pinned, 'an isolated case must not see machine keys');
  same(recordArgs(['--with-env', 'quota']), { withEnv: true, filters: ['quota'] }, 'the flag must not be mistaken for a case filter');
  same(recordArgs(['quota']), { withEnv: false, filters: ['quota'] }, 'a bare filter must not turn the environment on');
});

invariant('C492', async () => {
  const { main, recordStartup } = await import('../e2e/record.ts');
  same(recordStartup(['--help']), { usage: true, exitCode: 0 }, '--help must print the usage and exit 0');
  same(recordStartup([]), { usage: true, exitCode: 2 }, 'no filter must refuse to record and exit 2');
  same(recordStartup(['--with-env']), { usage: true, exitCode: 2 }, '--with-env alone is still a run without filters');
  same(recordStartup(['quota']), { usage: false, withEnv: false, filters: ['quota'] }, 'a filter keeps the run going');
  same(
    recordStartup(['--with-env', 'quota']),
    { usage: false, withEnv: true, filters: ['quota'] },
    'the flag next to a filter keeps the run going',
  );
  const lines: Array<[string, string]> = [];
  const originalLog = console.log;
  const originalError = console.error;
  const previousExitCode = process.exitCode;
  console.log = (line) => lines.push(['stdout', line]);
  console.error = (line) => lines.push(['stderr', line]);
  try {
    process.exitCode = undefined;
    await main(['--help']);
    equal(process.exitCode, 0, 'main(--help) must exit 0');
    ok(
      lines.some(([stream, line]) => stream === 'stdout' && line.includes('用法')),
      'main(--help) prints the usage on stdout',
    );
    lines.length = 0;
    process.exitCode = undefined;
    await main([]);
    equal(process.exitCode, 2, 'main([]) must exit 2');
    ok(lines.length > 0 && lines.every(([stream]) => stream === 'stderr'), 'the refusal goes to stderr');
    ok(
      lines.some(([, line]) => line.includes('用法')),
      'the refusal carries the usage',
    );
  } finally {
    console.log = originalLog;
    console.error = originalError;
    process.exitCode = previousExitCode;
  }
  return 'record --help exits 0 with the usage; running it with no filter refuses with exit 2 and records nothing';
});

invariant('C573', async () => {
  const loginQuery = [
    'https://127.0.0.1:4317/login?Token=demo-a',
    'refresh%5Ftoken=demo-b',
    'X-API-Key=demo-c',
    'token=demo-d',
    'beaReR=demo-e',
    'monkey=keep',
    'monkey=again',
  ].join('&');
  const loginRedacted =
    'https://127.0.0.1:4317/login?Token=[redacted]&refresh%5Ftoken=[redacted]&X-API-Key=[redacted]&token=[redacted]&beaReR=[redacted]&monkey=keep&monkey=again';
  same(redact(`open ${loginQuery}`), `open ${loginRedacted}`, 'log redaction must decode names and keep repeated ordinary parameters');
  same(redact(loginQuery, loginQuery), '[登录链接]', 'an exact login URL must keep its dedicated whole-URL replacement');
  same(
    redact(`${loginQuery}&extra=keep`, loginQuery),
    '[登录链接]&extra=keep',
    'ordinary appended query keeps exact-login replacement semantics',
  );
  const malformed = redact('open https://example.invalid/login?%E0%A4%A=synthetic-malformed&ok=yes');
  ok(
    !malformed.includes('synthetic-') && malformed.includes('ok=yes'),
    'malformed parameter names must fail closed without hiding ordinary keys',
  );
  const mixed =
    'bEaReR synthetic-bearer\naUtHoRiZaTiOn: bEaReR synthetic-auth\nx-api-key: [redacted]synthetic-tail\nbody secret=[redacted]synthetic-body&opaque-tail\nplain=keep';
  const cleaned = redact(mixed);
  ok(!cleaned.includes('synthetic-') && !cleaned.includes('opaque-tail'), 'Bearer, Authorization, headers and body tails must not escape');
  ok(cleaned.includes('plain=keep'), 'ordinary non-secret text must survive');
  same(redact('Bearer\nplain=keep'), 'Bearer\nplain=keep', 'Bearer whitespace must not cross a line');
  same(redact('Authorization:\nplain=keep'), 'Authorization:\nplain=keep', 'Authorization whitespace must not cross a line');
  same(redact('api_key=\nplain=keep'), 'api_key=\nplain=keep', 'credential assignment whitespace must not cross a line');
  same(
    redact(`${loginQuery}&extra=keep#access_token=synthetic-fragment\nnext=keep`, loginQuery),
    '[登录链接]&extra=keep#access_token=[redacted]\nnext=keep',
    'an appended sensitive fragment must be redacted without hiding the ordinary suffix or next line',
  );
  const canonical = loginRedacted.replaceAll('[redacted]', '<redacted>');
  same(canonicalUrl(loginQuery), canonical, 'recorder canonicalUrl must decode names and keep its own placeholder');
  const sent: string[] = [];
  const recorder = await recordBatch([{ url: loginQuery }], (url) => {
    sent.push(url);
    return jsonResponse({ ok: true });
  });
  const [exchange] = recorder.entries();
  same(sent, [loginQuery], 'redaction must not rewrite the outgoing request');
  same(exchange?.request.url, canonical, 'the recorded fixture URL must be redacted');
});

await runChecks(CASES.map(({ id, body }) => [id, body] as const));
