#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { lineOf, runChecks, OFFLINE_FETCH_STUB } from './gates-lib.mjs';
import { memberTail, parseModule, walk } from './module-syntax.mjs';

globalThis.fetch = OFFLINE_FETCH_STUB;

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

function isCredentialName(name) {
  if (name === undefined) return false;
  if (!CREDENTIAL_NAME.test(name)) return false;
  if (CREDENTIAL_NAME_ALLOWLIST.includes(name)) return false;
  if (/(?:Ref|Reference|RefName|RefKey|Env)$/u.test(name)) return false;
  return true;
}

export function inspectSource(relPath, source) {
  const problems = [];
  const { parsed, starts } = parseModule(source, relPath);
  const scanRange = (range, line, kind, reportJson) => {
    const names = [];
    let jsonReported = false;
    walk(range, (child) => {
      if (child.type === 'Identifier' && isCredentialName(child.name)) names.push(child.name);
      if (reportJson && child.type === 'CallExpression' && !jsonReported) {
        const inner = child.callee;
        if (
          inner.type === 'MemberExpression' &&
          !inner.computed &&
          inner.object.type === 'Identifier' &&
          inner.object.name === 'JSON' &&
          memberTail(inner) === 'stringify'
        ) {
          problems.push({ file: relPath, line, name: 'JSON.stringify(...)', kind });
          jsonReported = true;
        }
      }
    });
    for (const name of names) problems.push({ file: relPath, line, name, kind });
  };
  walk(parsed.program, (node, ancestors) => {
    if (node.type === 'NewExpression' || node.type === 'CallExpression') {
      const callee = node.callee;
      const calleeName = callee.type === 'Identifier' ? callee.name : undefined;
      const isErrorClass = node.type === 'NewExpression' && calleeName !== undefined && ERROR_CLASS_NAMES.has(calleeName);
      const parent = ancestors.at(-1);
      const chained = parent?.type === 'MemberExpression' && parent.property === callee;
      const isErrorCall = node.type === 'CallExpression' && calleeName !== undefined && ERROR_CALL_NAMES.has(calleeName) && !chained;
      if (!isErrorClass && !isErrorCall) return;
      const line = lineOf(starts, node.start);
      for (const argument of node.arguments) scanRange(argument, line, 'error-constructor', true);
      return;
    }
    if (node.type !== 'ClassDeclaration' && node.type !== 'ClassExpression') return;
    if (node.superClass?.type !== 'Identifier' || !ERROR_EXTENDS_NAMES.has(node.superClass.name)) return;
    walk(node.body, (child, innerAncestors) => {
      if (innerAncestors.some((entry) => entry.type === 'ClassDeclaration' || entry.type === 'ClassExpression')) return;
      if (child.type === 'CallExpression' && child.callee.type === 'Super') {
        const line = lineOf(starts, child.start);
        for (const argument of child.arguments) scanRange(argument, line, 'error-class-super', true);
      }
      if (child.type !== 'AssignmentExpression') return;
      const target = child.left;
      if (
        target.type !== 'MemberExpression' ||
        target.computed ||
        target.object.type !== 'ThisExpression' ||
        memberTail(target) !== 'message'
      ) {
        return;
      }
      scanRange(child.right, lineOf(starts, child.start), 'this.message', true);
    });
  });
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
    const found = inspectSource(`${entry.label}.ts`, entry.source).map((problem) => `${problem.line}:${problem.kind}:${problem.name}`);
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
  await runChecks(Object.entries(CHECKS), { failStream: 'error' });
}
