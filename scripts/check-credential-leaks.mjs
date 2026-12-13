#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SyntaxKind, TRIVIA_KINDS, lineOf, lineStarts, scanTokens } from './gates-lib.mjs';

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

const ERROR_CALL_NAMES = new Set(['webError', 'upstreamChanged']);
const ERROR_CLASS_NAMES = new Set(['ProviderError', 'WebError', 'Error']);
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

async function sourceFiles() {
  const files = [];
  for (const dir of SCAN_DIRS) {
    try {
      files.push(...(await listSourceFiles(resolve(ROOT, dir))));
    } catch {}
  }
  return files;
}

export async function l2ToolLayerErrorsCarryNoCredentialValues() {
  const removed = (await sourceFiles())
    .map((file) => relative(ROOT, file).replaceAll('\\', '/'))
    .filter((file) => /^(?:providers\/(?:x|xhs)\.ts|tools\/(?:x|xhs)\/)/u.test(file));
  if (removed.length > 0) throw new Error(`已移除的专用适配器仍在工作树：${removed.join(', ')}`);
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

export async function l4SigningSandboxHidesProcessEnv() {
  const stale = [];
  for (const file of await sourceFiles()) {
    const source = await readFile(file, 'utf8');
    if (/\b(?:xTools|xhsTools|XProvider|XhsProvider|XClient|XhsState|wantsXhs)\b/u.test(source)) {
      stale.push(relative(ROOT, file).replaceAll('\\', '/'));
    }
  }
  if (stale.length > 0) throw new Error(`源码仍引用已移除的专用适配器：${stale.join(', ')}`);
}

const CHECKS = {
  L1: l1CredentialValuesStayOutOfErrorMessages,
  L2: l2ToolLayerErrorsCarryNoCredentialValues,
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
