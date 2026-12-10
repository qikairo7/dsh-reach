#!/usr/bin/env node

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalUrl, installRecorder } from '../e2e/lib/recorder.mjs';
import { equal, ok, same } from './gates-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = join(ROOT, 'e2e', 'fixtures');

const SECRET_HEADER = /^(?:authorization|proxy-authorization|cookie|set-cookie)$|(?:api[-_]?key|token|secret|credential|password)/u;
const TOKEN_SHAPES = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/u,
  /\bsk-[A-Za-z0-9]{20,}/u,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/u,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
];
const REDACTED = '<redacted>';
const FAKE = ['gate', 'probe', 'not', 'a', 'key'].join('-');
const FAKE_COOKIE = `${'SESSION'}=${FAKE}; ${'ct0'}=${FAKE}`;
const MACHINE_TWO = [FAKE, 'machine', 'two'].join('-');

const CASES = [];
const invariant = (id, body) => CASES.push({ id, body });

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function recordOne({ url = 'https://api.fixture-gate.invalid/usage', init = {}, respond = () => jsonResponse({ ok: true }) }) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => respond();
  const recorder = installRecorder('fixture-gate-probe');
  try {
    await globalThis.fetch(url, init);
  } finally {
    recorder.restore();
    globalThis.fetch = original;
  }
  return recorder.entries();
}

function leakProblems(label, exchange) {
  const problems = [];
  for (const [name, value] of Object.entries(exchange.request.headers ?? {})) {
    if (SECRET_HEADER.test(name) && value !== REDACTED) problems.push(`${label}: request header ${name} is not redacted`);
  }
  if (canonicalUrl(exchange.request.url) !== exchange.request.url) {
    problems.push(`${label}: request url still carries a secret query value: ${exchange.request.url}`);
  }
  if (exchange.response.headers?.['set-cookie'] !== undefined) problems.push(`${label}: response set-cookie was stored`);
  return problems;
}

invariant('C410', async () => {
  const [exchange] = await recordOne({
    init: {
      headers: {
        Authorization: `Bearer ${FAKE}`,
        Cookie: FAKE_COOKIE,
        'X-Api-Key': FAKE,
      },
    },
  });
  ok(exchange !== undefined, 'the recorder stored no exchange for the probe request');
  same(leakProblems('C410', exchange), [], 'the recorded request still carries a credential header');
  equal(exchange.request.headers.authorization, REDACTED, 'Authorization must be stored as a redacted placeholder');
  equal(exchange.request.headers.cookie, REDACTED, 'Cookie must be stored as a redacted placeholder');
  equal(exchange.request.headers['x-api-key'], REDACTED, 'X-Api-Key must be stored as a redacted placeholder');
});

invariant('C411', async () => {
  const [exchange] = await recordOne({
    url: `https://api.fixture-gate.invalid/usage?api_key=${FAKE}&window=30d&monkey=1&Key=${FAKE}`,
  });
  ok(exchange !== undefined, 'the recorder stored no exchange for the query-string probe');
  equal(
    exchange.request.url,
    'https://api.fixture-gate.invalid/usage?api_key=<redacted>&window=30d&monkey=1&Key=<redacted>',
    'secret query parameters must be redacted while ordinary ones stay',
  );
  same(leakProblems('C411', exchange), [], 'the recorded url still carries a secret query value');
  equal(
    canonicalUrl('https://api.fixture-gate.invalid/usage?api_key=gate-first-value'),
    canonicalUrl('https://api.fixture-gate.invalid/usage?api_key=gate-second-value'),
    'two requests that differ only in the secret must share one replay key',
  );
  ok(
    canonicalUrl('https://api.fixture-gate.invalid/usage?monkey=1') === 'https://api.fixture-gate.invalid/usage?monkey=1',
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
});

invariant('C413', async () => {
  const names = readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith('.json'))
    .sort();
  ok(names.length > 0, 'no fixture file was found, so the scan proves nothing');
  const problems = [];
  for (const name of names) {
    const text = readFileSync(join(FIXTURE_DIR, name), 'utf8');
    let fixture;
    try {
      fixture = JSON.parse(text);
    } catch (error) {
      problems.push(`${name}: not valid JSON (${String(error?.message ?? error)})`);
      continue;
    }
    if (fixture.case !== name.slice(0, -'.json'.length)) problems.push(`${name}: the case name inside does not match the file name`);
    if (!Array.isArray(fixture.exchanges)) problems.push(`${name}: exchanges is not an array`);
    else for (const exchange of fixture.exchanges) problems.push(...leakProblems(name, exchange));
    for (const shape of TOKEN_SHAPES) {
      if (shape.test(text)) problems.push(`${name}: the fixture text matches a token shape ${String(shape)}`);
    }
  }
  same(problems, [], `the committed fixtures carry credentials: ${problems.join(' | ')}`);
});

invariant('C414', async () => {
  const { recordArgs, recordEnv } = await import('../e2e/record.mjs');
  const caseKey = [FAKE, 'case'].join('-');
  const pinnedOnly = [FAKE, 'pinned'].join('-');
  const machineKey = [FAKE, 'machine', 'one'].join('-');
  const machine = { TAVILY_API_KEY: machineKey, ZHIPU_KEY: MACHINE_TWO };
  const pinned = { TAVILY_API_KEY: caseKey, PINNED_ONLY_KEY: pinnedOnly };
  same(
    recordEnv({ env: pinned }, machine, false),
    { TAVILY_API_KEY: caseKey, PINNED_ONLY_KEY: pinnedOnly },
    'without --with-env the recorder must stay keyless apart from the keys a case pins itself',
  );
  same(
    recordEnv({ env: pinned }, machine, true),
    { TAVILY_API_KEY: machineKey, PINNED_ONLY_KEY: pinnedOnly, ZHIPU_KEY: MACHINE_TWO },
    'with --with-env the machine key must win over a replay placeholder while a case-only key survives',
  );
  same(recordArgs(['--with-env', 'quota']), { withEnv: true, filters: ['quota'] }, 'the flag must not be mistaken for a case filter');
  same(recordArgs(['quota']), { withEnv: false, filters: ['quota'] }, 'a bare filter must not turn the environment on');
});

let passed = 0;
let failed = 0;
for (const { id, body } of CASES) {
  try {
    await body();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error?.message ?? error).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
