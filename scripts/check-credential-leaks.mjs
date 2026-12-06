#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

function skipQuoted(text, index, quote) {
  let i = index + 1;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === quote) return i + 1;
    i += 1;
  }
  return i;
}

function skipTemplate(text, index) {
  let i = index + 1;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === '`') return i + 1;
    if (text[i] === '$' && text[i + 1] === '{') {
      i = matchingBracket(text, i + 1, '{', '}') + 1;
      continue;
    }
    i += 1;
  }
  return i;
}

function skipLineComment(text, index) {
  let i = index;
  while (i < text.length && text[i] !== '\n') i += 1;
  return i;
}

function skipBlockComment(text, index) {
  let i = index + 2;
  while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
  return Math.min(i + 2, text.length);
}

function matchingBracket(text, openIndex, open, close) {
  let depth = 0;
  let i = openIndex;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      i = skipQuoted(text, i, ch);
      continue;
    }
    if (ch === '`') {
      i = skipTemplate(text, i);
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      i = skipLineComment(text, i);
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = skipBlockComment(text, i);
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return text.length - 1;
}

function codeOnly(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      i = skipQuoted(text, i, ch);
      out += ' ';
      continue;
    }
    if (ch === '`') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') {
          j += 2;
          continue;
        }
        if (text[j] === '`') {
          j += 1;
          break;
        }
        if (text[j] === '$' && text[j + 1] === '{') {
          const close = matchingBracket(text, j + 1, '{', '}');
          out += ` ${codeOnly(text.slice(j + 2, close))} `;
          j = close + 1;
          continue;
        }
        j += 1;
      }
      out += ' ';
      i = j;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      i = skipLineComment(text, i);
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = skipBlockComment(text, i);
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function credentialIdentifiers(code) {
  const found = [];
  for (const match of code.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/gu)) {
    const name = match[0];
    if (!CREDENTIAL_NAME.test(name)) continue;
    if (CREDENTIAL_NAME_ALLOWLIST.includes(name)) continue;
    if (/(?:Ref|Reference|RefName|RefKey|Env)$/u.test(name)) continue;
    found.push(name);
  }
  return found;
}

function lineAt(source, index) {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) if (source[i] === '\n') line += 1;
  return line;
}

function inspectSource(relPath, source) {
  const problems = [];
  const scanExpression = (start, end, kind) => {
    const code = codeOnly(source.slice(start, end));
    const line = lineAt(source, start);
    for (const name of credentialIdentifiers(code)) problems.push({ file: relPath, line, name, kind });
    if (/\bJSON\.stringify\s*\(/u.test(code)) problems.push({ file: relPath, line, name: 'JSON.stringify(...)', kind });
  };

  const ERROR_CALL =
    /new\s+(?:XSearchError|XUpstreamError|ProviderError|WebError|Error)\s*\(|(?<![\w$.])(?:webError|upstreamChanged)\s*\(/gu;
  for (const match of source.matchAll(ERROR_CALL)) {
    const open = match.index + match[0].length - 1;
    const close = matchingBracket(source, open, '(', ')');
    scanExpression(open + 1, close, 'error-constructor');
  }

  const ERROR_CLASS = /class\s+[A-Za-z_$][\w$]*\s+extends\s+(?:Error|ProviderError|WebError)\b/gu;
  for (const match of source.matchAll(ERROR_CLASS)) {
    const bodyOpen = source.indexOf('{', match.index + match[0].length);
    if (bodyOpen < 0) continue;
    const bodyClose = matchingBracket(source, bodyOpen, '{', '}');
    const body = source.slice(bodyOpen, bodyClose + 1);
    for (const superMatch of body.matchAll(/\bsuper\s*\(/gu)) {
      const open = bodyOpen + superMatch.index + superMatch[0].length - 1;
      const close = matchingBracket(source, open, '(', ')');
      scanExpression(open + 1, close, 'error-class-super');
    }
    for (const assignMatch of body.matchAll(/\bthis\.message\s*=/gu)) {
      const start = bodyOpen + assignMatch.index + assignMatch[0].length;
      let end = start;
      while (end < source.length && source[end] !== ';' && source[end] !== '\n') end += 1;
      scanExpression(start, end, 'this.message');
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

export async function l2ToolLayerErrorsCarryNoCredentialValues() {
  const { XClient } = await import('../src/tools/x/client.ts');
  const { setSenderForTests } = await import('../src/tools/x/http.ts');
  const { searchWork } = await import('../src/tools/x/search.ts');
  const captured = [];
  let surfaced = 0;
  for (const scenario of X_GRAPHQL_RISK_AUTH_SCENARIOS) {
    const restore = setSenderForTests(async (prepared) => {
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
  const { setSenderForTests } = await import('../src/tools/x/http.ts');
  const settings = () => ({
    xTools: { enabled: true, cookieRef: 'x-cookie' },
    requestTimeoutMs: 30_000,
    maxSnippetChars: 4_000,
  });
  const provider = new XProvider({ settings, resolveKey: async () => FAKE_COOKIE });
  for (const scenario of X_GRAPHQL_RISK_AUTH_SCENARIOS) {
    const restore = setSenderForTests(async () => scenario.respond());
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
  const restore = setSenderForTests(() => {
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
  const { setSenderForTests: setBiliSender } = await import('../src/tools/bili/http.ts');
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
    const restore = setBiliSender(async () => scenario.respond());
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
  const { setSenderForTests: setXhsSender } = await import('../src/tools/xhs/http.ts');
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
    const restore = setXhsSender(async (prepared) => {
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
