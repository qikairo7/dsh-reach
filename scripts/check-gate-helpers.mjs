#!/usr/bin/env node

import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind, gateFilesUnder, lineOf, lineStarts, rootOf, tokenize } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHARED = 'scripts/gates-lib.mjs';
const GATE_ROOT = 'scripts';
const CONTRACT_ROOT = 'e2e/contracts';
const SKIPPED_TREES = [];
const DEFINITIONS = new Set([
  SyntaxKind.FunctionKeyword,
  SyntaxKind.ClassKeyword,
  SyntaxKind.ConstKeyword,
  SyntaxKind.LetKeyword,
  SyntaxKind.VarKeyword,
]);
const PUBLIC_HELPERS = [
  'ok',
  'equal',
  'same',
  'Skipped',
  'createInvariantRegistry',
  'printTally',
  'offlineFetchStub',
  'withRecordingFetch',
];

export function sharedExportsOf(text) {
  const tokens = tokenize(text);
  const names = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== SyntaxKind.ExportKeyword) continue;
    let cursor = index + 1;
    if (tokens[cursor]?.word === 'default') continue;
    while (cursor < tokens.length && DEFINITIONS.has(tokens[cursor].kind)) cursor += 1;
    if (tokens[cursor]?.kind === SyntaxKind.Identifier) names.push(tokens[cursor].word);
  }
  return names;
}

function functionValued(tokens, equals) {
  let depth = 0;
  for (let index = equals + 1; index < tokens.length; index += 1) {
    const { kind, word } = tokens[index];
    if (kind === SyntaxKind.EqualsGreaterThanToken && depth === 0) return true;
    if (word === 'function') return true;
    if (kind === SyntaxKind.OpenParenToken || kind === SyntaxKind.OpenBracketToken || kind === SyntaxKind.OpenBraceToken) depth += 1;
    else if (kind === SyntaxKind.CloseParenToken || kind === SyntaxKind.CloseBracketToken || kind === SyntaxKind.CloseBraceToken)
      depth -= 1;
    else if (depth === 0 && kind === SyntaxKind.SemicolonToken) return false;
  }
  return false;
}

function declaredName(tokens, index) {
  const token = tokens[index];
  if (token.kind === SyntaxKind.FunctionKeyword || token.kind === SyntaxKind.ClassKeyword) {
    let cursor = index + 1;
    while (cursor < tokens.length && tokens[cursor].kind === SyntaxKind.AsteriskToken) cursor += 1;
    const name = tokens[cursor];
    return name?.kind === SyntaxKind.Identifier ? name : null;
  }
  const name = tokens[index + 1];
  if (name?.kind !== SyntaxKind.Identifier) return null;
  const equals = tokens[index + 2];
  if (equals?.kind !== SyntaxKind.EqualsToken || !functionValued(tokens, index + 2)) return null;
  return name;
}

export function localDefinitions(text, reserved) {
  const tokens = tokenize(text);
  const starts = lineStarts(text);
  const found = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (!DEFINITIONS.has(tokens[index].kind)) continue;
    if (tokens[index].depth !== 0) continue;
    const name = declaredName(tokens, index);
    if (name === null || !reserved.has(name.word)) continue;
    found.push(`${lineOf(starts, name.start)} ${name.word}`);
  }
  return found;
}

export async function gateSources(root) {
  const found = await gateFilesUnder(root, GATE_ROOT, '.mjs');
  const contracts = await gateFilesUnder(root, CONTRACT_ROOT, '.mjs');
  return [...found, ...contracts].filter((file) => file !== SHARED && !SKIPPED_TREES.some((tree) => file.startsWith(tree))).sort();
}

export async function duplicateProblems(root) {
  const sharedText = await readFile(join(root, SHARED), 'utf8');
  const shared = sharedExportsOf(sharedText);
  const reserved = new Set([...shared, ...PUBLIC_HELPERS]);
  const duplicate = new Map();
  const files = await gateSources(root);
  for (const file of files) {
    const text = await readFile(join(root, file), 'utf8');
    for (const entry of localDefinitions(text, reserved)) duplicate.set(file, [...(duplicate.get(file) ?? []), entry]);
  }
  const shadowed = [...duplicate.entries()].filter(([, names]) => names.some((entry) => shared.some((name) => entry.endsWith(` ${name}`))));
  return {
    shared,
    reserved: [...reserved].sort(),
    duplicate: [...duplicate.entries()].map(([file, names]) => `${file}:${names.join(',')}`),
    shadowed: shadowed.map(([file]) => file),
    files: files.length,
  };
}

const root = rootOf(ROOT, process.argv.slice(2));

const CASES = [
  [
    'C173',
    async () => {
      const { shared, files, duplicate } = await duplicateProblems(root);
      if (shared.length === 0) throw new Error(`${SHARED} exports nothing, so there is no shared layer to defer to`);
      if (root === ROOT && files < 20) throw new Error(`only ${files} gate file(s) scanned; the scan drifted`);
      if (root === ROOT) {
        const scanned = await gateSources(root);
        if (!scanned.some((file) => file.startsWith(`${CONTRACT_ROOT}/`)))
          throw new Error(`no gate file under ${CONTRACT_ROOT}/ was scanned; an empty or missing contract root must not pass`);
      }
      if (duplicate.length > 0) throw new Error(`${duplicate.length} gate file(s) redefine a public helper: ${duplicate.join(' | ')}`);
      return `${files} gate file(s) defer to the ${shared.length} export(s) of ${SHARED}`;
    },
  ],
  [
    'C174',
    async () => {
      const fixture = await mkdtemp(join(tmpdir(), 'gate-helpers-'));
      try {
        await mkdir(join(fixture, GATE_ROOT, 'deep', 'nested'), { recursive: true });
        await mkdir(join(fixture, CONTRACT_ROOT), { recursive: true });
        await writeFile(
          join(fixture, SHARED),
          'export function ok(c, m) { if (!c) throw new Error(m); }\nexport function scanTokens(text) { return text.length; }\n',
        );
        const sample = join(fixture, GATE_ROOT, 'deep/nested/check-sample.mjs');
        await writeFile(sample, 'function ok(c, m) { if (!c) throw new Error(m); }\nexport { ok };\n');
        const flagged = await duplicateProblems(fixture);
        if (flagged.duplicate.length !== 1 || !flagged.duplicate[0].startsWith('scripts/deep/nested/check-sample.mjs:'))
          throw new Error(`a nested local ok copy must be reported, got ${flagged.duplicate.join(' | ')}`);
        await writeFile(sample, "import { ok } from '../gates-lib.mjs';\nexport const run = ok;\n");
        const clean = await duplicateProblems(fixture);
        if (clean.duplicate.length > 0) throw new Error(`importing ok from the shared layer must pass, got ${clean.duplicate.join(' | ')}`);
        return 'nested local ok copy flagged; shared import passes';
      } finally {
        await rm(fixture, { recursive: true, force: true });
      }
    },
  ],
];

let passed = 0;
let failed = 0;
for (const [id, body] of CASES) {
  try {
    const detail = await body();
    passed += 1;
    console.log(`${id} ok: ${detail}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
