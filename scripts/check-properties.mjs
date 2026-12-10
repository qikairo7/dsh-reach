#!/usr/bin/env node

import { classifyFailure, FAILURE_CLASSES } from '../src/errors.ts';
import { classifyIntent } from '../src/intent.ts';
import { detectLanguage } from '../src/text.ts';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const CLASSES = new Set(FAILURE_CLASSES);
const KNOWN_CODES = [
  'WEB_RATE_LIMITED',
  'WEB_PROVIDER_CREDENTIAL_MISSING',
  'WEB_BLOCKED_URL',
  'WEB_FETCH_TIMEOUT',
  'WEB_INVALID_RESPONSE',
  'WEB_UNSUPPORTED_CONTENT_TYPE',
];
const UNKNOWN_CODES = ['WEB_RANDOM_999', 'WEB_ABORTED', 'WEB_INVALID_URL', 'NOT_A_WEB_CODE'];
const STATUSES = [0, 100, 200, 301, 400, 401, 402, 403, 404, 408, 418, 429, 500, 501, 503, 999, -1, 1_000_000];
const QUERY = 'how to parse json in node.js site:stackoverflow.com';
const FIXED_NOW = Date.now();
const TENTH_OF_BASELINE_FLOORS = [
  { id: 'classifyIntent', floor: 200_000, iterations: 200_000, call: () => classifyIntent(QUERY, FIXED_NOW) },
  { id: 'classifyFailure', floor: 1_500_000, iterations: 2_000_000, call: () => classifyFailure({ code: 'WEB_RATE_LIMITED' }) },
  { id: 'detectLanguage', floor: 2_500_000, iterations: 2_000_000, call: () => detectLanguage(QUERY) },
];
const checks = [];

function invariant(id, body) {
  checks.push({ id, body });
}

function shapes() {
  const out = [
    { label: 'null', error: null },
    { label: 'undefined', error: undefined },
    { label: 'empty', error: {} },
  ];
  for (const status of STATUSES) {
    out.push({ label: `status:${status}`, error: { status } });
    out.push({ label: `cause.status:${status}`, error: { cause: { status } } });
    out.push({ label: `cause.httpStatus:${status}`, error: { cause: { httpStatus: status } } });
    for (const code of [...KNOWN_CODES, ...UNKNOWN_CODES]) out.push({ label: `${code}+status:${status}`, error: { code, status } });
  }
  out.push({ label: 'status:string', error: { status: '429' } });
  out.push({ label: 'code:number', error: { code: 429 } });
  out.push({ label: 'cause:null', error: { cause: null } });
  out.push({ label: 'throw:array', error: [] });
  return out;
}

function bestOfFiveRoundsPerSecond(fn, iterations, warmup = 50_000) {
  for (let i = 0; i < warmup; i += 1) fn();
  let best = 0;
  for (let round = 0; round < 5; round += 1) {
    const start = process.hrtime.bigint();
    for (let i = 0; i < iterations; i += 1) fn();
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    best = Math.max(best, iterations / seconds);
  }
  return best;
}

invariant('D29a', () => {
  const problems = [];
  for (const { label, error } of shapes()) {
    const cls = classifyFailure(error);
    if (!CLASSES.has(cls)) problems.push(`${label} classified to ${String(cls)}`);
  }
  if (FAILURE_CLASSES.length !== 6) problems.push(`FAILURE_CLASSES carries ${FAILURE_CLASSES.length} classes`);
  const byCode = {
    WEB_RATE_LIMITED: 'quota',
    WEB_PROVIDER_CREDENTIAL_MISSING: 'auth',
    WEB_BLOCKED_URL: 'bot-wall',
    WEB_FETCH_TIMEOUT: 'transient',
    WEB_INVALID_RESPONSE: 'invalid-response',
    WEB_UNSUPPORTED_CONTENT_TYPE: 'invalid-response',
  };
  for (const [code, expected] of Object.entries(byCode)) {
    for (const status of STATUSES) {
      const actual = classifyFailure({ code, status });
      if (actual !== expected) problems.push(`${code} with status ${status} classified to ${actual}, not ${expected}`);
    }
  }
  for (const status of STATUSES) {
    const expected =
      status === 402 || status === 429
        ? 'quota'
        : status === 401 || status === 403
          ? 'auth'
          : status === 408 || status >= 500
            ? 'transient'
            : 'unknown';
    for (const carrier of ['status', 'cause.status', 'cause.httpStatus']) {
      const error = carrier === 'status' ? { status } : { cause: { [carrier.slice(6)]: status } };
      const actual = classifyFailure(error);
      if (actual !== expected) problems.push(`${carrier} ${status} classified to ${actual}, not ${expected}`);
    }
  }
  if (problems.length > 0) throw new Error(problems.join('; '));
});

function describeValue(value) {
  try {
    return String(value);
  } catch {
    return '<a value whose String() throws>';
  }
}

invariant('D29b', () => {
  const corpus = [
    '',
    'a',
    '字',
    'abc 字 def',
    '搜索测试中文',
    'ascii query text 123',
    '\uD800',
    '\uDFFF',
    '😀🀄',
    'カタカナ',
    '한국어',
    'ｆｕｌｌ',
    '漢'.repeat(10_000),
  ];
  for (let position = 0; position <= 12; position += 1) {
    const base = 'ascii text';
    corpus.push(`${base.slice(0, Math.min(position, base.length))}字${base.slice(Math.min(position, base.length))}`);
  }
  for (const value of [undefined, null, 0, Number.NaN, true, {}, [], ['字']]) corpus.push(value);
  corpus.push(
    Symbol('word'),
    10n,
    () => 'ascii',
    new Map([['字', 'ascii']]),
    new Proxy(
      {},
      {
        get() {
          throw new TypeError('a proxy that throws on any property read');
        },
      },
    ),
  );
  const problems = [];
  for (const value of corpus) {
    let language;
    try {
      language = detectLanguage(value);
    } catch (error) {
      problems.push(`${describeValue(value)} threw ${String(error.message)}`);
      continue;
    }
    if (language !== 'zh' && language !== 'en') problems.push(`${describeValue(value)} answered ${String(language)}`);
  }
  if (problems.length > 0) throw new Error(problems.join('; '));
  if (detectLanguage('') !== 'en') throw new Error('an empty string must read as en');
  if (detectLanguage('字') !== 'zh') throw new Error('a Han character must read as zh');
});

invariant('D29c', () => {
  const problems = [];
  const calls = [
    ['classifyIntent', () => classifyIntent(QUERY, FIXED_NOW), () => classifyIntent(QUERY, FIXED_NOW)],
    ['classifyIntent-news', () => classifyIntent('今天的新闻发布了吗', FIXED_NOW), () => classifyIntent('今天的新闻发布了吗', FIXED_NOW)],
    ['detectLanguage', () => detectLanguage('搜索测试'), () => detectLanguage('搜索测试')],
    ['classifyFailure', () => classifyFailure({ status: 429 }), () => classifyFailure({ status: 429 })],
    ['classifyFailure-cause', () => classifyFailure({ cause: { httpStatus: 503 } }), () => classifyFailure({ cause: { httpStatus: 503 } })],
  ];
  for (const [label, first, second] of calls) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (first() !== second()) problems.push(`${label} did not replay identically`);
    }
  }
  if (problems.length > 0) throw new Error(problems.join('; '));
});

invariant('D29d', () => {
  const readings = [];
  const failed = [];
  for (const entry of TENTH_OF_BASELINE_FLOORS) {
    const measured = bestOfFiveRoundsPerSecond(entry.call, entry.iterations);
    readings.push(`${entry.id} ${Math.round(measured)}/s (floor ${entry.floor})`);
    if (!(measured > entry.floor)) failed.push(`${entry.id} at ${Math.round(measured)}/s is under its floor of ${entry.floor}`);
  }
  for (const reading of readings) console.log(`  floor ${reading}`);
  if (failed.length > 0) throw new Error(failed.join('; '));
});

let passed = 0;
let failed = 0;
const skipped = 0;
for (const check of checks) {
  try {
    await check.body();
    passed += 1;
    console.log(`${check.id} ok`);
  } catch (error) {
    failed += 1;
    console.log(`${check.id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
