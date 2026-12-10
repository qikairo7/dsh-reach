#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FAILURE_CLASSES, classifyFailure, isRecoverable, isSeamError, toWebError, webError } from '../src/errors.ts';
import { ProviderRunner } from '../src/providerRunner.ts';
import { AnySearchClient, AnySearchClientError } from '../src/providers/anysearchClient.ts';
import { AnySearchProvider, anySearchErrorCode } from '../src/providers/anysearch.ts';
import { FirecrawlProvider } from '../src/providers/firecrawl.ts';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

export const EXPECTED_CLASS_BY_CODE = Object.freeze({
  WEB_ABORTED: 'unknown',
  WEB_BLOCKED_URL: 'bot-wall',
  WEB_FETCH_TIMEOUT: 'transient',
  WEB_FETCH_TOO_LARGE: 'invalid-response',
  WEB_INVALID_RESPONSE: 'invalid-response',
  WEB_INVALID_URL: 'unknown',
  WEB_PRIVATE_URL: 'unknown',
  WEB_PROVIDER_CREDENTIAL_MISSING: 'auth',
  WEB_PROVIDER_ERROR: 'unknown',
  WEB_PROVIDER_UNAVAILABLE: 'unknown',
  WEB_RATE_LIMITED: 'quota',
  WEB_REDIRECT_BLOCKED: 'unknown',
  WEB_UNSUPPORTED_CONTENT_TYPE: 'invalid-response',
});

const TERMINAL_CODES = Object.freeze(['WEB_ABORTED', 'WEB_INVALID_URL', 'WEB_PRIVATE_URL']);

export const CODE_LANDINGS = Object.freeze({
  WEB_ABORTED: Object.freeze({ gate: 'A12' }),
  WEB_BLOCKED_URL: Object.freeze({ gate: 'A11' }),
  WEB_FETCH_TIMEOUT: Object.freeze({ gate: 'A11' }),
  WEB_FETCH_TOO_LARGE: Object.freeze({ gate: 'A15' }),
  WEB_INVALID_RESPONSE: Object.freeze({ gate: 'A15' }),
  WEB_INVALID_URL: Object.freeze({ gate: 'A12' }),
  WEB_PRIVATE_URL: Object.freeze({ e2e: 'fetch-private-blocked' }),
  WEB_PROVIDER_CREDENTIAL_MISSING: Object.freeze({ gate: 'A15' }),
  WEB_PROVIDER_ERROR: Object.freeze({ e2e: 'search-auth-failure' }),
  WEB_PROVIDER_UNAVAILABLE: Object.freeze({ gate: 'D13' }),
  WEB_RATE_LIMITED: Object.freeze({ gate: 'A11' }),
  WEB_REDIRECT_BLOCKED: Object.freeze({ gate: 'D14' }),
  WEB_UNSUPPORTED_CONTENT_TYPE: Object.freeze({ gate: 'C32' }),
});

const E2E_CASES = 'e2e/lib/cases.mjs';
const GATE_ROOT = 'scripts';
const LANDING_KINDS = new Set(['e2e', 'gate', 'exempt']);

export async function collect(dir) {
  const found = [];
  const walk = async (current) => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.ts')) found.push(full.replaceAll('\\', '/'));
    }
  };
  await walk(dir);
  return found.sort();
}

async function withFetch(impl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function codedError(code, message = 'boom') {
  return webError(message, code);
}

function rawCodedError(code, message = 'boom') {
  return Object.assign(new Error(message), { code });
}

function fakeSearchProvider(name, calls, { fail, result } = {}) {
  return {
    id: name,
    available: () => true,
    ready: async () => true,
    async search() {
      calls.push(name);
      if (fail !== undefined) throw fail;
      return result ?? { sources: [{ url: `https://${name}.example/` }], truncated: false };
    },
  };
}

function runnerOver(providers, sections = {}) {
  const settings = {
    requestTimeoutMs: 1_000,
    fallbackFailureClasses: FAILURE_CLASSES,
    breakerFailureThreshold: 3,
    breakerCooldownMs: 300_000,
    ...sections,
  };
  return new ProviderRunner({ settings: () => settings, providers, clock: Date.now });
}

export async function a11WebErrorVocabulary() {
  a11ToWebErrorTable();
  await a11EveryCodeIsClassified();
}

function a11ToWebErrorTable() {
  const seam = webError('Tavily search already failed', 'WEB_RATE_LIMITED');
  assert.equal(toWebError(seam, 'Tavily', 'search'), seam, 'a seam error must pass through unchanged');

  const aborted = toWebError(new DOMException('Aborted', 'AbortError'), 'Tavily', 'search');
  assert.equal(aborted.code, 'WEB_ABORTED');
  assert.equal(aborted.message, 'Tavily search aborted');
  assert.equal(toWebError(Object.assign(new Error('stop'), { code: 'WEB_ABORTED' }), 'T', 'fetch').code, 'WEB_ABORTED');

  const rateLimited = toWebError(rawCodedError('WEB_RATE_LIMITED', 'upstream throttled'), 'Zhihu', 'search');
  assert.equal(rateLimited.code, 'WEB_RATE_LIMITED', '已有 WEB_RATE_LIMITED 码必须保留');
  assert.equal(rateLimited.message, 'Zhihu search rate limited: upstream throttled', '限流措辞必须是 rate limited');

  const timedOut = toWebError(rawCodedError('WEB_FETCH_TIMEOUT', 'request timed out'), 'Keenable', 'fetch');
  assert.equal(timedOut.code, 'WEB_FETCH_TIMEOUT');
  assert.equal(timedOut.message, 'Keenable fetch timed out: request timed out');

  const blocked = toWebError(rawCodedError('WEB_BLOCKED_URL', 'target blocked'), 'AnySearch', 'fetch', { fetch: true });
  assert.equal(blocked.code, 'WEB_BLOCKED_URL');
  assert.equal(blocked.message, 'AnySearch fetch failed: target blocked');
  assert.equal(blocked.cause?.code, 'WEB_BLOCKED_URL', 'the original error must ride along as cause');

  const invalidResponse = toWebError(rawCodedError('WEB_INVALID_RESPONSE', 'no content'), 'Tavily', 'fetch', { fetch: true });
  assert.equal(invalidResponse.code, 'WEB_INVALID_RESPONSE');

  const rawFetchTimeout = toWebError(new DOMException('signal timed out', 'TimeoutError'), 'Exa', 'fetch', { fetch: true });
  assert.equal(rawFetchTimeout.code, 'WEB_FETCH_TIMEOUT');
  assert.equal(rawFetchTimeout.message, 'Exa fetch timed out: signal timed out');

  const rawTimeoutWithoutFetch = toWebError(new DOMException('signal timed out', 'TimeoutError'), 'Exa', 'search');
  assert.equal(
    rawTimeoutWithoutFetch.code,
    'WEB_PROVIDER_ERROR',
    'a raw timeout only becomes WEB_FETCH_TIMEOUT when the operation is a fetch',
  );

  const foreignCode = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
  assert.equal(toWebError(foreignCode, 'Exa', 'search').code, 'WEB_PROVIDER_ERROR', 'a non-WEB code is not carried over');

  const wrapped = toWebError(new Error('boom'), 'Exa', 'search');
  assert.equal(wrapped.code, 'WEB_PROVIDER_ERROR');
  assert.equal(wrapped.message, 'Exa search failed: boom');
  assert.equal(wrapped.cause?.message, 'boom');
}

async function a11EveryCodeIsClassified() {
  const files = await collect('src');
  assert.ok(files.length > 0, 'src/ 里扫不到任何 .ts 文件');
  const found = new Map();
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    for (const match of source.matchAll(/['"](WEB_[A-Z0-9_]+)['"]/gu)) {
      const code = match[1];
      if (!found.has(code)) found.set(code, file);
    }
  }
  assert.ok(found.size > 0, 'src/ 里搜不到任何 WEB_* 码字面量');
  const unregistered = [...found.keys()].filter((code) => EXPECTED_CLASS_BY_CODE[code] === undefined);
  assert.deepEqual(unregistered, [], `新 WEB_* 码没登记类别：${unregistered.map((code) => `${code} (${found.get(code)})`).join(', ')}`);
  for (const [code, expected] of Object.entries(EXPECTED_CLASS_BY_CODE)) {
    assert.equal(classifyFailure({ code }), expected, `${code} 应落 ${expected}`);
  }
  for (const [code, file] of found) {
    assert.ok(FAILURE_CLASSES.includes(classifyFailure({ code })), `${code} (${file}) 的类别不在六类里`);
  }
}

export async function sourceCodes() {
  const codes = new Set();
  for (const file of await collect('src')) {
    const source = await readFile(file, 'utf8');
    for (const match of source.matchAll(/['"](WEB_[A-Z0-9_]+)['"]/gu)) codes.add(match[1]);
  }
  return codes;
}

async function e2eCaseNames() {
  const source = await readFile(E2E_CASES, 'utf8');
  const names = new Set();
  for (const match of source.matchAll(/^\s{4}name: '([^']+)',/gmu)) names.add(match[1]);
  return names;
}

export async function registeredInvariantIds() {
  const names = await readdir(GATE_ROOT, { recursive: true });
  const ids = new Set();
  const add = (text) => {
    for (const part of text.split('/')) if (part !== '') ids.add(part);
  };
  for (const name of names.filter((entry) => entry.endsWith('.mjs'))) {
    const source = await readFile(join(GATE_ROOT, name), 'utf8');
    for (const match of source.matchAll(/invariant\('([^']+)'/gu)) add(match[1]);
    for (const match of source.matchAll(/'([A-Z][A-Z0-9/]*)'\s*,\s*[A-Za-z_$]/gu)) add(match[1]);
    for (const match of source.matchAll(/^\s{2}([A-Z][A-Z0-9_]*):\s*[A-Za-z_$]/gmu)) add(match[1]);
  }
  return ids;
}

export async function c198EveryCodeHasLanding() {
  const codes = await sourceCodes();
  assert.ok(codes.size >= 10, `src 里只扫到 ${codes.size} 个 WEB_* 码，扫描可能已经失效`);
  const e2e = await e2eCaseNames();
  assert.ok(e2e.size >= 5, `${E2E_CASES} 里只扫到 ${e2e.size} 个用例名，扫描可能已经失效`);
  const gates = await registeredInvariantIds();
  assert.ok(gates.size >= 100, `${GATE_ROOT}/ 里只扫到 ${gates.size} 个用例编号，扫描可能已经失效`);
  for (const code of codes) {
    const landing = CODE_LANDINGS[code];
    assert.ok(landing !== undefined, `${code} 没有登记行为落点（e2e 用例名、门禁用例编号或豁免）`);
    const kinds = Object.keys(landing).filter((key) => LANDING_KINDS.has(key));
    assert.equal(kinds.length, 1, `${code} 的落点必须且只能写一个 e2e 用例名、门禁用例编号或豁免`);
    const [kind] = kinds;
    if (kind === 'e2e') assert.ok(e2e.has(landing.e2e), `${code} 的 e2e 落点 ${landing.e2e} 不在 ${E2E_CASES} 里`);
    if (kind === 'gate') assert.ok(gates.has(landing.gate), `${code} 的编号落点 ${landing.gate} 不是已登记的不变量编号`);
    if (kind === 'exempt') assert.ok(typeof landing.exempt === 'string' && landing.exempt.trim() !== '', `${code} 的豁免必须写明原因`);
    assert.ok(EXPECTED_CLASS_BY_CODE[code] !== undefined, `${code} 有行为落点但没有类别登记`);
  }
  for (const code of Object.keys(CODE_LANDINGS)) {
    assert.ok(codes.has(code), `${code} 在 src 里已经不存在，${code} 的落点与豁免必须一起删掉`);
  }
}

export async function a12TerminalCodes() {
  for (const code of TERMINAL_CODES) assert.equal(isRecoverable(codedError(code)), false, `${code} 必须终止`);
  assert.equal(isRecoverable(Object.assign(new Error('x'), { name: 'AbortError' })), false, 'AbortError 必须终止');
  const recoverable = [];
  for (const code of Object.keys(EXPECTED_CLASS_BY_CODE)) {
    if (!TERMINAL_CODES.includes(code)) recoverable.push([code, isRecoverable(codedError(code))]);
  }
  for (const [code, value] of recoverable) assert.equal(value, true, `${code} 必须可回退`);
  assert.equal(isRecoverable(new Error('network down')), true, '裸错误可回退');
}

export function a14FailureClassesOrder() {
  assert.deepEqual(
    [...FAILURE_CLASSES],
    ['quota', 'auth', 'bot-wall', 'transient', 'invalid-response', 'unknown'],
    '六个失败类别的顺序就是默认白名单',
  );
}

export function a15ClassifyFailureMatrix() {
  const byCode = {
    WEB_RATE_LIMITED: 'quota',
    WEB_PROVIDER_CREDENTIAL_MISSING: 'auth',
    WEB_BLOCKED_URL: 'bot-wall',
    WEB_FETCH_TIMEOUT: 'transient',
    WEB_FETCH_TOO_LARGE: 'invalid-response',
    WEB_INVALID_RESPONSE: 'invalid-response',
    WEB_UNSUPPORTED_CONTENT_TYPE: 'invalid-response',
  };
  for (const [code, expected] of Object.entries(byCode)) {
    assert.equal(classifyFailure({ code }), expected, `${code} 应落 ${expected}`);
  }
  assert.equal(classifyFailure({ status: 401 }), 'auth');
  assert.equal(classifyFailure({ status: 402 }), 'quota');
  assert.equal(classifyFailure({ status: 403 }), 'auth');
  assert.equal(classifyFailure({ status: 408 }), 'transient', '408 记 transient');
  assert.equal(classifyFailure({ status: 429 }), 'quota');
  assert.equal(classifyFailure({ status: 500 }), 'transient');
  assert.equal(classifyFailure({ status: 503 }), 'transient');
  for (const status of [400, 404, 410, 418, 499]) assert.equal(classifyFailure({ status }), 'unknown', `HTTP ${status} 应落 unknown`);
  assert.equal(classifyFailure({ cause: { status: 402 } }), 'quota', 'cause.status 要读');
  assert.equal(classifyFailure({ code: 'WEB_PROVIDER_ERROR', cause: { httpStatus: 403 } }), 'auth', 'cause.httpStatus 要读');
  assert.equal(classifyFailure({ code: 'WEB_PROVIDER_ERROR', cause: { httpStatus: 503 } }), 'transient');
  assert.equal(classifyFailure({ code: 'WEB_PROVIDER_ERROR', status: 503 }), 'transient', '未命中码之后才看状态');
  assert.equal(classifyFailure({ code: 'WEB_PROVIDER_ERROR' }), 'unknown');
  assert.equal(classifyFailure({ code: 'WEB_RATE_LIMITED', status: 401 }), 'quota', '命中码优先于状态');
  assert.equal(classifyFailure({ code: 'WEB_REDIRECT_BLOCKED' }), 'unknown');
  assert.equal(classifyFailure(new Error('network down')), 'unknown');
}

export async function a8BareErrorsDoNotEscape() {
  await a8NoUnwrappedBareThrow();
  await a8FirecrawlBareErrorWrapped();
}

async function a8NoUnwrappedBareThrow() {
  const adapterDir = 'src/providers';
  const exempt = new Set(['src/providers/anysearchClient.ts']);
  const files = (await collect(adapterDir)).filter((file) => !exempt.has(file));
  assert.ok(files.length > 0, `${adapterDir}/ 里扫不到适配器`);
  const violations = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    violations.push(...findUnwrappedBareThrows(file, source));
  }
  assert.deepEqual(violations, [], `裸 Error 不在 providerOperation 的 map 回调里：${violations.join('; ')}`);
}

export function findUnwrappedBareThrows(file, source) {
  const lines = source.split(/\r?\n/u);
  const spans = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = /\bmap:\s*/u.exec(lines[index]);
    if (match === null) continue;
    const open = lines[index].indexOf('{', match.index + match[0].length);
    if (open < 0) continue;
    let depth = 0;
    let endLine = index;
    let endColumn = open;
    for (let line = index; line < lines.length; line += 1) {
      const from = line === index ? open : 0;
      for (let column = from; column < lines[line].length; column += 1) {
        const char = lines[line][column];
        if (char === '{') depth += 1;
        if (char === '}') {
          depth -= 1;
          if (depth === 0) {
            endLine = line;
            endColumn = column;
            line = lines.length;
            break;
          }
        }
      }
    }
    const text = [lines.slice(index, endLine).join('\n'), lines[endLine].slice(0, endColumn + 1)].join('\n');
    spans.push({ start: index, end: endLine, identifiers: new Set(text.match(/[A-Za-z_$][\w$]*/gu) ?? []) });
  }
  const violations = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!/\bthrow\s+new\s+(?:Type)?Error\s*\(/u.test(lines[index])) continue;
    if (spans.some((span) => index >= span.start && index <= span.end)) continue;
    const name = enclosingFunctionName(lines, index);
    if (name !== undefined && spans.some((span) => span.identifiers.has(name))) continue;
    violations.push(`${file}:${index + 1}`);
  }
  return violations;
}

function enclosingFunctionName(lines, index) {
  for (let line = index; line >= 0; line -= 1) {
    const match = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/u.exec(lines[line]);
    if (match !== null) return match[1];
    const assigned = /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/u.exec(lines[line]);
    if (assigned !== null) return assigned[1];
  }
  return undefined;
}

async function a8FirecrawlBareErrorWrapped() {
  const settings = () => ({
    requestTimeoutMs: 5_000,
    maxFetchChars: 10_000,
    maxSnippetChars: 800,
    firecrawl: { enabled: true, apiKeyEnv: 'FIRECRAWL_API_KEY', baseURL: 'https://api.example.com' },
  });
  const provider = new FirecrawlProvider({ settings, resolveKey: async () => 'fake-key' });
  await withFetch(
    async () => jsonResponse({ success: false, error: 'upstream says no' }),
    async () => {
      for (const [operation, request] of [
        ['search', { query: 'deepseek' }],
        ['fetch', { url: 'https://example.com/' }],
      ]) {
        await assert.rejects(
          () => provider[operation](request),
          (error) => {
            assert.equal(isSeamError(error), true, `${operation} 逃出了非 seam 错误：${error?.name}`);
            assert.equal(error.code, 'WEB_PROVIDER_ERROR', `${operation} 的裸错误应映射为 WEB_PROVIDER_ERROR`);
            assert.match(error.message, /Firecrawl .*failed: upstream says no/u);
            assert.ok(error instanceof Error);
            return true;
          },
        );
      }
    },
  );
}

export async function c13AnySearchWithholdsCredentialBodies() {
  const body = { message: 'account paused; username=alice password=hunter2 api_key=sk-FAKE123', request_id: 'req_1' };
  const headers = { 'content-type': 'application/json', 'retry-after': '30' };
  for (const status of [401, 402, 403]) {
    await withFetch(
      async () => jsonResponse(body, status, headers),
      async () => {
        const client = new AnySearchClient({ baseURL: 'https://api.anysearch.com', resolveApiKey: async () => undefined });
        await assert.rejects(
          () => client.search({ query: 'q' }),
          (error) => {
            assert.ok(error instanceof AnySearchClientError);
            assert.doesNotMatch(error.message, /hunter2|sk-FAKE123|account paused|username=alice/u, `HTTP ${status} 的报文泄漏了凭据`);
            assert.match(error.message, new RegExp(`HTTP ${status}`, 'u'));
            assert.match(error.message, /upstream body withheld/u);
            assert.match(error.message, /request_id req_1/u);
            assert.match(error.message, /retry-after 30/u);
            assert.equal(error.httpStatus, status);
            assert.equal(error.requestId, 'req_1');
            assert.equal(error.retryAfter, '30');
            return true;
          },
        );
      },
    );
  }
  await withFetch(
    async () => jsonResponse({ message: 'boom' }, 500, { 'content-type': 'application/json' }),
    async () => {
      const client = new AnySearchClient({ baseURL: 'https://api.anysearch.com', resolveApiKey: async () => undefined });
      await assert.rejects(
        () => client.search({ query: 'q' }),
        (error) => {
          assert.match(error.message, /boom/u, '非凭据状态码的细节要保留');
          assert.doesNotMatch(error.message, /upstream body withheld/u);
          return true;
        },
      );
    },
  );
}

export async function c27TerminalCodesStopTheChain() {
  for (const code of TERMINAL_CODES) {
    const calls = [];
    const providers = {
      first: fakeSearchProvider('first', calls, { fail: codedError(code, `${code} failure`) }),
      second: fakeSearchProvider('second', calls),
    };
    const runner = runnerOver(providers, { first: { enabled: true }, second: { enabled: true } });
    await assert.rejects(
      () => runner.run({ capability: 'search', order: ['first', 'second'], request: { query: 'q' } }),
      (error) => error.code === code,
      `${code} 必须原样抛出而不是被吞`,
    );
    assert.deepEqual(calls, ['first'], `${code} 之后不许调用下一家`);
  }
}

export async function c32AnySearchRefusalIsProviderError() {
  const table = {
    invalid_extract_url: 'WEB_INVALID_URL',
    extract_target_blocked: 'WEB_PROVIDER_ERROR',
    extract_content_too_large: 'WEB_FETCH_TOO_LARGE',
    extract_unsupported_content: 'WEB_UNSUPPORTED_CONTENT_TYPE',
    extract_timeout: 'WEB_FETCH_TIMEOUT',
    extract_canceled: 'WEB_ABORTED',
    unknown_code: 'WEB_PROVIDER_ERROR',
  };
  for (const [errorCode, expected] of Object.entries(table)) {
    assert.equal(anySearchErrorCode(new AnySearchClientError('failed', { operation: 'fetch', errorCode })), expected, errorCode);
  }
  assert.notEqual(
    anySearchErrorCode(new AnySearchClientError('x', { operation: 'fetch', errorCode: 'extract_target_blocked' })),
    'WEB_BLOCKED_URL',
  );

  const settings = () => ({
    requestTimeoutMs: 30_000,
    maxFetchChars: 10_000,
    anysearch: { enabled: true, apiKeyEnv: 'ANYSEARCH_API_KEY', baseURL: 'https://api.anysearch.com', cleanContent: true },
  });
  const provider = new AnySearchProvider({ settings, resolveKey: async () => undefined });
  await withFetch(
    async () => jsonResponse({ code: 1, message: 'target refused', error_code: 'extract_target_blocked' }),
    async () => {
      await assert.rejects(
        () => provider.fetch({ url: 'https://example.com/' }),
        (error) => {
          assert.equal(error.code, 'WEB_PROVIDER_ERROR');
          assert.equal(isRecoverable(error), true, '上游拒绝应让下一家继续尝试');
          return true;
        },
      );
    },
  );
}

export async function d13AllFailedCodeSplit() {
  const called = [];
  const calledRunner = runnerOver(
    {
      a: fakeSearchProvider('a', called, { fail: new Error('network down') }),
      b: fakeSearchProvider('b', called, { fail: new Error('network down') }),
    },
    { a: { enabled: true }, b: { enabled: true } },
  );
  await assert.rejects(
    () => calledRunner.run({ capability: 'search', order: ['a', 'b'], request: { query: 'q' } }),
    (error) => error.code === 'WEB_PROVIDER_ERROR',
    '真正发起过调用后全败应抛 WEB_PROVIDER_ERROR',
  );
  const skippedRunner = runnerOver(
    { a: fakeSearchProvider('a', called), b: fakeSearchProvider('b', called) },
    { a: { enabled: false }, b: { enabled: false } },
  );
  await assert.rejects(
    () => skippedRunner.run({ capability: 'search', order: ['a', 'b'], request: { query: 'q' } }),
    (error) => {
      assert.equal(error.code, 'WEB_PROVIDER_UNAVAILABLE', '一次都没发起调用应抛 WEB_PROVIDER_UNAVAILABLE');
      assert.match(error.message, /All search providers failed/u);
      return true;
    },
  );
  assert.deepEqual(called, ['a', 'b'], '只有真正发起过调用的两家才计数');
}

export function d14RedirectBlockedIsRecoverable() {
  const redirectBlocked = codedError('WEB_REDIRECT_BLOCKED', 'HTTP fetch exceeded 5 redirects');
  assert.equal(isRecoverable(redirectBlocked), true, 'WEB_REDIRECT_BLOCKED 不在终止码里');
  assert.equal(classifyFailure(redirectBlocked), 'unknown');
  assert.ok([...FAILURE_CLASSES].includes('unknown'));
  const calls = [];
  const providers = {
    first: fakeSearchProvider('first', calls, { fail: redirectBlocked }),
    second: fakeSearchProvider('second', calls),
  };
  const runner = runnerOver(providers, { first: { enabled: true }, second: { enabled: true } });
  return runner.run({ capability: 'search', order: ['first', 'second'], request: { query: 'q' } }).then((result) => {
    assert.deepEqual(calls, ['first', 'second'], '超跳数必须换下一家');
    assert.equal(result.sources[0].url, 'https://second.example/');
  });
}

const CHECKS = {
  A8: a8BareErrorsDoNotEscape,
  A11: a11WebErrorVocabulary,
  A12: a12TerminalCodes,
  A14: a14FailureClassesOrder,
  A15: a15ClassifyFailureMatrix,
  C13: c13AnySearchWithholdsCredentialBodies,
  C198: c198EveryCodeHasLanding,
  C27: c27TerminalCodesStopTheChain,
  C32: c32AnySearchRefusalIsProviderError,
  D13: d13AllFailedCodeSplit,
  D14: d14RedirectBlockedIsRecoverable,
};

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let passed = 0;
  let failed = 0;
  for (const [id, check] of Object.entries(CHECKS)) {
    try {
      await check();
      passed += 1;
      console.log(`${id} ok`);
    } catch (error) {
      failed += 1;
      const message = String(error?.message ?? error).split('\n')[0];
      console.error(`${id} FAIL: ${message}`);
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped 0`);
  if (failed > 0) process.exitCode = 1;
}
