#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SyntaxKind } from 'typescript/unstable/ast';

import { lineOf, lineStarts, scanTokens, TRIVIA_KINDS } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = Object.freeze(['src/tools', 'src/providers']);

const CREDENTIAL_NAME = /cookie|token|session|csrf|secret|credential|auth(?!or)/iu;

const CREDENTIAL_NAME_ALLOWLIST = Object.freeze([
  'reference',
  'refKey',
  'refName',
  'cookieRef',
  'credentialRef',
  'keyRef',
  'tokenRef',
  'sessionRef',
  'secretRef',
  'apiKeyEnv',
]);

const SCANNER_CORPUS = Object.freeze([
  {
    label: 'corpus-regex-literal-before-credential',
    source:
      "export function gateProbe(value: string, cookie: string): Error {\n  return webError(/['\"]/.test(value) ? cookie : 'probe failed', 'WEB_GATE_PROBE');\n}",
    expected: ['2:error-constructor:cookie'],
  },
  {
    label: 'corpus-plain-credential',
    source:
      "export function gateProbe(value: string, session: string): Error {\n  return webError(value ? session : 'probe failed', 'WEB_GATE_PROBE');\n}",
    expected: ['2:error-constructor:session'],
  },
  {
    label: 'corpus-arrow-regex-before-credential',
    source:
      "export function gateProbe(value: string, cookie: string): Error {\n  return webError(((input: string) => /['\"]/.test(input))(value) ? cookie : 'probe failed', 'WEB_GATE_PROBE');\n}",
    expected: ['2:error-constructor:cookie'],
  },
  {
    label: 'corpus-multiline-concatenation',
    source:
      "export function gateProbe(cookie: string): Error {\n  return webError(\n    'failed: ' + cookie,\n    'WEB_GATE_PROBE',\n  );\n}",
    expected: ['2:error-constructor:cookie'],
  },
  {
    label: 'corpus-template-interpolation',
    source: 'export function gateProbe(cookie: string): Error {\n  return new Error(`cookie rejected: ${cookie}`, { cause: cookie });\n}',
    expected: ['2:error-constructor:cookie'],
  },
  {
    label: 'corpus-error-class-body',
    source:
      'export class GateProbeError extends Error {\n  constructor(cookie: string) {\n    super(cookie);\n    this.message = cookie;\n  }\n}',
    expected: ['3:error-class-super:cookie', '4:this.message:cookie'],
  },
  {
    label: 'corpus-string-literal-is-not-a-name',
    source: "export function gateProbe(value: string): Error {\n  return webError('missing cookie', 'WEB_GATE_PROBE');\n}",
    expected: [],
  },
  {
    label: 'corpus-template-text-is-not-a-name',
    source: "export function gateProbe(value: string): Error {\n  return webError(`missing cookie`, 'WEB_GATE_PROBE');\n}",
    expected: [],
  },
  {
    label: 'corpus-regex-text-is-not-a-name',
    source:
      "export function gateProbe(value: string): Error {\n  return webError(((input: string) => /cookie/.test(input))(value) ? 'a' : 'b', 'WEB_GATE_PROBE');\n}",
    expected: [],
  },
]);

const FAKE_COOKIE = 'SESSDATA=gate-fake-sess-7f3a; ct0=gate-fake-csrf-91c2; auth_token=gate-fake-auth-4e8d';
const FAKE_SECRETS = Object.freeze(['gate-fake-sess-7f3a', 'gate-fake-csrf-91c2', 'gate-fake-auth-4e8d']);

const X_GRAPHQL_RISK_AUTH_SCENARIOS = Object.freeze([
  { name: 'graphql-88', respond: () => jsonResponse({ errors: [{ code: 88, message: 'rate limit exceeded' }] }) },
  { name: 'graphql-226', respond: () => jsonResponse({ errors: [{ code: 226, message: 'automated traffic' }] }) },
  { name: 'graphql-344', respond: () => jsonResponse({ errors: [{ code: 344, message: 'daily limit' }] }) },
  { name: 'graphql-32', respond: () => jsonResponse({ errors: [{ code: 32, message: 'could not authenticate you' }] }) },
  { name: 'graphql-89', respond: () => jsonResponse({ errors: [{ code: 89, message: 'invalid or expired token' }] }) },
  { name: 'graphql-215', respond: () => jsonResponse({ errors: [{ code: 215, message: 'bad authentication data' }] }) },
  { name: 'graphql-326', respond: () => jsonResponse({ errors: [{ code: 326, message: 'account locked' }] }) },
  { name: 'graphql-353-ct0', respond: () => jsonResponse({ errors: [{ code: 353, message: 'ct0 mismatch' }] }) },
  {
    name: 'network',
    respond: () => {
      throw new Error('socket hang up');
    },
  },
  {
    name: 'malformed-json',
    respond: () => new Response('<html>not json</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  },
  {
    name: 'http-429',
    respond: () =>
      new Response('{"errors":[{"code":88,"message":"slow down"}]}', {
        status: 429,
        headers: { 'content-type': 'application/json' },
      }),
  },
  { name: 'http-500', respond: () => new Response('upstream boom', { status: 500 }) },
]);

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const ERROR_CALL_NAMES = new Set(['webError', 'upstreamChanged']);
const ERROR_CLASS_NAMES = new Set(['XSearchError', 'XUpstreamError', 'ProviderError', 'WebError', 'Error']);
const ERROR_EXTENDS_NAMES = new Set(['Error', 'ProviderError', 'WebError']);

function tokenText(source, token) {
  return source.slice(token.start, token.end);
}

function matchingTokenIndex(code, openIndex, openKind, closeKind) {
  let depth = 0;
  for (let index = openIndex; index < code.length; index += 1) {
    if (code[index].kind === openKind) depth += 1;
    else if (code[index].kind === closeKind) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

export function inspectSource(relPath, source) {
  const problems = [];
  const starts = lineStarts(source);
  const code = scanTokens(source).filter((token) => !TRIVIA_KINDS.has(token.kind));
  const nameOf = (index) => (code[index]?.kind === SyntaxKind.Identifier ? tokenText(source, code[index]) : undefined);
  const lineAt = (index) => lineOf(starts, code[index].start);

  const scanArguments = (from, to, line, kind) => {
    for (let index = from; index < to; index += 1) {
      const name = nameOf(index);
      if (name === undefined) continue;
      if (!CREDENTIAL_NAME.test(name)) continue;
      if (CREDENTIAL_NAME_ALLOWLIST.includes(name)) continue;
      if (/(?:Ref|Reference|RefName|RefKey|Env)$/u.test(name)) continue;
      problems.push({ file: relPath, line, name, kind });
    }
    for (let index = from; index + 3 < to; index += 1) {
      if (nameOf(index) !== 'JSON') continue;
      if (code[index + 1].kind !== SyntaxKind.DotToken || nameOf(index + 2) !== 'stringify') continue;
      if (code[index + 3].kind !== SyntaxKind.OpenParenToken) continue;
      problems.push({ file: relPath, line, name: 'JSON.stringify(...)', kind });
      return;
    }
  };

  for (let index = 0; index < code.length; index += 1) {
    let openIndex = -1;
    if (code[index].kind === SyntaxKind.NewKeyword) {
      const className = nameOf(index + 1);
      if (className !== undefined && ERROR_CLASS_NAMES.has(className) && code[index + 2]?.kind === SyntaxKind.OpenParenToken) {
        openIndex = index + 2;
      }
    } else if (code[index].kind === SyntaxKind.Identifier && ERROR_CALL_NAMES.has(tokenText(source, code[index]))) {
      const previous = code[index - 1];
      const chained = previous?.kind === SyntaxKind.DotToken || previous?.kind === SyntaxKind.QuestionDotToken;
      if (!chained && code[index + 1]?.kind === SyntaxKind.OpenParenToken) openIndex = index + 1;
    }
    if (openIndex < 0) continue;
    const closeIndex = matchingTokenIndex(code, openIndex, SyntaxKind.OpenParenToken, SyntaxKind.CloseParenToken);
    if (closeIndex < 0) continue;
    scanArguments(openIndex + 1, closeIndex, lineAt(openIndex), 'error-constructor');
  }

  for (let index = 0; index < code.length; index += 1) {
    if (code[index].kind !== SyntaxKind.ClassKeyword) continue;
    if (nameOf(index + 1) === undefined) continue;
    if (code[index + 2]?.kind !== SyntaxKind.ExtendsKeyword) continue;
    const baseClass = nameOf(index + 3);
    if (baseClass === undefined || !ERROR_EXTENDS_NAMES.has(baseClass)) continue;
    let bodyOpen = index + 4;
    while (bodyOpen < code.length && code[bodyOpen].kind !== SyntaxKind.OpenBraceToken) bodyOpen += 1;
    if (bodyOpen >= code.length) continue;
    const bodyClose = matchingTokenIndex(code, bodyOpen, SyntaxKind.OpenBraceToken, SyntaxKind.CloseBraceToken);
    if (bodyClose < 0) continue;
    for (let cursor = bodyOpen + 1; cursor < bodyClose; cursor += 1) {
      if (code[cursor].kind === SyntaxKind.SuperKeyword && code[cursor + 1]?.kind === SyntaxKind.OpenParenToken) {
        const closeIndex = matchingTokenIndex(code, cursor + 1, SyntaxKind.OpenParenToken, SyntaxKind.CloseParenToken);
        if (closeIndex > 0 && closeIndex < bodyClose) scanArguments(cursor + 2, closeIndex, lineAt(cursor + 1), 'error-class-super');
      }
      if (code[cursor].kind !== SyntaxKind.ThisKeyword) continue;
      if (code[cursor + 1]?.kind !== SyntaxKind.DotToken || nameOf(cursor + 2) !== 'message') continue;
      if (code[cursor + 3]?.kind !== SyntaxKind.EqualsToken) continue;
      const assignmentLine = lineOf(starts, code[cursor + 3].start);
      let stop = cursor + 4;
      while (stop < bodyClose && code[stop].kind !== SyntaxKind.SemicolonToken && lineOf(starts, code[stop].start) === assignmentLine) {
        stop += 1;
      }
      scanArguments(cursor + 4, stop, assignmentLine, 'this.message');
    }
  }

  return problems;
}

async function listSourceFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listSourceFiles(full)));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function errorSurface(error) {
  const parts = [];
  let current = error;
  for (let depth = 0; depth < 3 && current != null; depth += 1) {
    if (typeof current === 'object') {
      if (typeof current.message === 'string') parts.push(`message:${current.message}`);
      if (current.code !== undefined) parts.push(`code:${String(current.code)}`);
      current = current.cause;
    } else {
      parts.push(`value:${String(current)}`);
      break;
    }
  }
  return parts.join(' | ');
}

function assertNoFakeSecrets(label, text) {
  for (const secret of FAKE_SECRETS) {
    if (text.includes(secret)) throw new Error(`${label} 的错误串里出现假凭据值 ${secret}：${text}`);
  }
}

export async function l1CredentialValuesStayOutOfErrorMessages() {
  const files = [];
  for (const dir of SCAN_DIRS) {
    let found;
    try {
      found = await listSourceFiles(resolve(ROOT, dir));
    } catch {
      found = [];
    }
    if (found.length === 0) throw new Error(`静态扫描读不到源码：${dir} 下一个 .ts 都没有，判定失效`);
    files.push(...found);
  }
  const problems = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    problems.push(...inspectSource(relative(ROOT, file).replaceAll('\\', '/'), source));
  }
  if (problems.length > 0) {
    const detail = problems.map((problem) => `${problem.file}:${problem.line} [${problem.kind}] ${problem.name}`).join('；');
    throw new Error(`错误消息引用了凭据名或把请求头拼进错误串：${detail}`);
  }
}

export async function l5ScannerCorpusStaysDetectable() {
  const misses = [];
  for (const entry of SCANNER_CORPUS) {
    const found = inspectSource(entry.label, entry.source).map((problem) => `${problem.line}:${problem.kind}:${problem.name}`);
    const got = [...new Set(found)].sort();
    const expected = [...new Set(entry.expected)].sort();
    if (JSON.stringify(got) !== JSON.stringify(expected)) {
      misses.push(`${entry.label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got)}`);
    }
  }
  if (misses.length > 0) throw new Error(`固定源码语料的扫描结果不对：${misses.join('；')}`);
}

export async function l2ToolLayerErrorsCarryNoCredentialValues() {
  const { XClient } = await import('../src/tools/x/client.ts');
  const { toolWires } = await import('../src/tools/wire.ts');
  const { searchWork } = await import('../src/tools/x/search.ts');
  const captured = [];
  let surfaced = 0;
  for (const scenario of X_GRAPHQL_RISK_AUTH_SCENARIOS) {
    const restore = toolWires.x.setSenderForTests(async (prepared) => {
      const header = prepared.headers.find(([name]) => name.toLowerCase() === 'cookie');
      if (header !== undefined) captured.push(header[1]);
      return scenario.respond();
    });
    let error;
    try {
      const client = new XClient({ cookie: FAKE_COOKIE });
      await client.init();
      await searchWork(client, 'credential gate', {});
    } catch (caught) {
      error = caught;
    } finally {
      restore();
    }
    if (error === undefined) throw new Error(`L2 场景 ${scenario.name} 没有抛错，断言失效`);
    surfaced += 1;
    assertNoFakeSecrets(`L2/${scenario.name}`, errorSurface(error));
  }
  if (surfaced !== X_GRAPHQL_RISK_AUTH_SCENARIOS.length)
    throw new Error(`L2 只收到 ${surfaced}/${X_GRAPHQL_RISK_AUTH_SCENARIOS.length} 个错误`);
  if (!captured.some((value) => value.includes('gate-fake-sess-7f3a'))) throw new Error('假 cookie 没走进请求头，L2 断言空转');
}

export async function l3SeamErrorsCarryNoCredentialValues() {
  const { XProvider } = await import('../src/providers/x.ts');
  const { toolWires } = await import('../src/tools/wire.ts');
  const settings = () => ({
    xTools: { enabled: true, cookieRef: 'x-cookie' },
    requestTimeoutMs: 30_000,
    maxSnippetChars: 4_000,
  });
  const provider = new XProvider({ settings, resolveKey: async () => FAKE_COOKIE });
  for (const scenario of X_GRAPHQL_RISK_AUTH_SCENARIOS) {
    const restore = toolWires.x.setSenderForTests(async () => scenario.respond());
    let error;
    try {
      await provider.search({ query: 'credential gate', maxResults: 20 });
    } catch (caught) {
      error = caught;
    } finally {
      restore();
    }
    if (error === undefined) throw new Error(`L3 场景 ${scenario.name} 没有抛错，断言失效`);
    assertNoFakeSecrets(`L3/${scenario.name}`, errorSurface(error));
  }

  const missing = new XProvider({ settings, resolveKey: async () => undefined });
  const restore = toolWires.x.setSenderForTests(() => {
    throw new Error('credential-missing path must not send');
  });
  let missingError;
  try {
    await missing.search({ query: 'credential gate', maxResults: 20 });
  } catch (caught) {
    missingError = caught;
  } finally {
    restore();
  }
  if (missingError === undefined) throw new Error('L3 凭据缺失路径没有抛错，断言失效');
  const text = errorSurface(missingError);
  if (!text.includes('x-cookie')) throw new Error(`凭据缺失消息没有点名引用名 x-cookie：${text}`);
  assertNoFakeSecrets('L3/credential-missing', text);

  const { BilibiliProvider } = await import('../src/providers/bilibili.ts');
  const { toolWires: biliWires } = await import('../src/tools/wire.ts');
  const biliSettings = () => ({
    bilibiliTools: { enabled: true, cookieRef: 'bili-cookie' },
    requestTimeoutMs: 30_000,
    maxSnippetChars: 4_000,
  });
  const biliScenarios = [
    { name: 'bili-code-101', respond: () => jsonResponse({ code: -101, message: '账号未登录' }) },
    { name: 'bili-code-412', respond: () => jsonResponse({ code: -412, message: '请求被拦截' }) },
    { name: 'bili-code-352', respond: () => jsonResponse({ code: -352, message: '风控校验失败' }) },
    { name: 'bili-captcha', respond: () => jsonResponse({ code: 340022, message: '需要人机验证' }) },
    { name: 'bili-429', respond: () => jsonResponse({ code: -412, message: 'too many' }, 429) },
    { name: 'bili-malformed', respond: () => new Response('not json', { status: 200, headers: { 'content-type': 'application/json' } }) },
    {
      name: 'bili-network',
      respond: () => {
        throw new Error('socket hang up');
      },
    },
  ];
  const biliProvider = new BilibiliProvider({ settings: biliSettings, resolveKey: async () => FAKE_COOKIE });
  for (const scenario of biliScenarios) {
    const restore = biliWires.bilibili.setSenderForTests(async () => scenario.respond());
    let error;
    try {
      await biliProvider.search({ query: 'credential gate', maxResults: 20 });
    } catch (caught) {
      error = caught;
    } finally {
      restore();
    }
    if (error === undefined) throw new Error(`L3 B 站场景 ${scenario.name} 没有抛错，断言失效`);
    assertNoFakeSecrets(`L3/${scenario.name}`, errorSurface(error));
  }

  const biliMissing = new BilibiliProvider({ settings: biliSettings, resolveKey: async () => undefined });
  let biliMissingError;
  try {
    await biliMissing.search({ query: 'credential gate', maxResults: 20 });
  } catch (caught) {
    biliMissingError = caught;
  }
  if (biliMissingError === undefined) throw new Error('L3 B 站凭据缺失路径没有抛错，断言失效');
  const biliText = errorSurface(biliMissingError);
  if (!biliText.includes('bili-cookie')) throw new Error(`B 站凭据缺失消息没有点名引用名 bili-cookie：${biliText}`);
  assertNoFakeSecrets('L3/bili-credential-missing', biliText);

  const { XhsProvider } = await import('../src/providers/xhs.ts');
  const { toolWires: xhsWires } = await import('../src/tools/wire.ts');
  const xhsSettings = () => ({
    xhsTools: { enabled: true, cookieRef: 'xhs-cookie' },
    requestTimeoutMs: 30_000,
    maxSnippetChars: 4_000,
  });
  const xhsCookie = `${FAKE_COOKIE}; ${'a1'}=${['gate', 'fake', 'f'.repeat(42)].join('-')}; ${'web_session'}=${'gate-session'}-fake`;
  const xhsScenarios = [
    {
      name: 'xhs-461',
      respond: () => new Response(JSON.stringify({ success: true, data: null }), { status: 461, headers: { verifyuuid: 'gate-uuid-1' } }),
    },
    { name: 'xhs-471', respond: () => new Response(JSON.stringify({ success: true, data: null }), { status: 471 }) },
    { name: 'xhs-code-300012', respond: () => jsonResponse({ success: false, code: 300012, msg: '需要人机验证' }) },
    { name: 'xhs-code-300011', respond: () => jsonResponse({ success: false, code: 300011, msg: '账号被限制' }) },
    { name: 'xhs-code-101', respond: () => jsonResponse({ success: false, code: -101, msg: '登录已过期' }) },
    {
      name: 'xhs-malformed',
      respond: () => new Response('not json', { status: 200, headers: { 'content-type': 'application/json' } }),
    },
    {
      name: 'xhs-network',
      respond: () => {
        throw new Error('socket hang up');
      },
    },
  ];
  const xhsProvider = new XhsProvider({ settings: xhsSettings, resolveKey: async () => xhsCookie });
  const xhsCookiesOnWire = [];
  for (const scenario of xhsScenarios) {
    const calls = [];
    const restore = xhsWires.xhs.setSenderForTests(async (prepared) => {
      calls.push(prepared);
      const header = prepared.headers.find(([name]) => name.toLowerCase() === 'cookie');
      if (header !== undefined) xhsCookiesOnWire.push(header[1]);
      return scenario.respond();
    });
    let error;
    try {
      await xhsProvider.search({ query: 'site:xiaohongshu.com 露营' });
    } catch (caught) {
      error = caught;
    } finally {
      restore();
    }
    if (error === undefined) throw new Error(`L3 小红书场景 ${scenario.name} 没有抛错，断言失效`);
    if (calls.length === 0) throw new Error(`L3 小红书场景 ${scenario.name} 没走到发送路径，断言空转`);
    assertNoFakeSecrets(`L3/${scenario.name}`, errorSurface(error));
  }
  if (!xhsCookiesOnWire.some((value) => /web_session=/u.test(value))) {
    throw new Error('L3 小红书夹具缺 web_session，sender 一次没调，七个场景的空转守卫要它红');
  }

  const xhsMissing = new XhsProvider({ settings: xhsSettings, resolveKey: async () => undefined });
  let xhsMissingError;
  try {
    await xhsMissing.search({ query: 'site:xiaohongshu.com 露营' });
  } catch (caught) {
    xhsMissingError = caught;
  }
  if (xhsMissingError === undefined) throw new Error('L3 小红书凭据缺失路径没有抛错，断言失效');
  const xhsText = errorSurface(xhsMissingError);
  if (!xhsText.includes('xhs-cookie')) throw new Error(`小红书凭据缺失消息没有点名引用名 xhs-cookie：${xhsText}`);
  assertNoFakeSecrets('L3/xhs-credential-missing', xhsText);
}

export async function l4SigningSandboxHidesProcessEnv() {
  const { sandboxGlobalType, sandboxRequireThrows } = await import('../src/tools/xhs/vm.ts');
  if (sandboxGlobalType('process') !== 'undefined') throw new Error('签名沙箱里存在 process 全局，脚本可能读到 process.env');
  if (!sandboxRequireThrows('process')) throw new Error("签名沙箱的 require 放行了 'process'");
  if (!sandboxRequireThrows('node:process')) throw new Error("签名沙箱的 require 放行了 'node:process'");
}

const CHECKS = {
  L1: l1CredentialValuesStayOutOfErrorMessages,
  L2: l2ToolLayerErrorsCarryNoCredentialValues,
  L3: l3SeamErrorsCarryNoCredentialValues,
  L4: l4SigningSandboxHidesProcessEnv,
  L5: l5ScannerCorpusStaysDetectable,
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
