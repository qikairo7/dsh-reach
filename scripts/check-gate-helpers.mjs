#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { lineOf, lineStarts, rootOf, tokenize } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHARED = 'scripts/gates-lib.mjs';
const GATE_ROOT = 'scripts';
const SKIPPED_TREES = [];
const HELPER_ROOT = 'scripts/helpers';
const MODULE_ROOT = 'scripts/routing-tables';
const PROVIDER_MODULE_ROOT = 'scripts/provider-contract';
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
  const found = [];
  for (const entry of await readdir(join(root, GATE_ROOT), { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue;
    found.push(relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  }
  return found.filter((file) => file !== SHARED && !SKIPPED_TREES.some((tree) => file.startsWith(tree))).sort();
}

export async function duplicateProblems(root) {
  const sharedText = await readFile(join(root, SHARED), 'utf8');
  const shared = sharedExportsOf(sharedText);
  const reserved = new Set([...shared, ...PUBLIC_HELPERS]);
  const duplicate = new Map();
  for (const file of await gateSources(root)) {
    const text = await readFile(join(root, file), 'utf8');
    for (const entry of localDefinitions(text, reserved)) duplicate.set(file, [...(duplicate.get(file) ?? []), entry]);
  }
  const shadowed = [...duplicate.entries()].filter(([, names]) => names.some((entry) => shared.some((name) => entry.endsWith(` ${name}`))));
  return {
    shared,
    reserved: [...reserved].sort(),
    duplicate: [...duplicate.entries()].map(([file, names]) => `${file}:${names.join(',')}`),
    shadowed: shadowed.map(([file]) => file),
    files: (await gateSources(root)).length,
  };
}

const SHARED_SAMPLE = [
  'export const COMMENT_KINDS = new Set([]);',
  'export function scanTokens(text) {',
  '  return text.length;',
  '}',
  'export function lineOf(starts, offset) {',
  '  return starts.length + offset;',
  '}',
  'export function ok(condition, message) {',
  '  if (!condition) throw new Error(message);',
  '}',
  '',
].join('\n');

const LEAKY_GATE = [
  "import { scanTokens } from './gates-lib.mjs';",
  'function ok(condition, message) {',
  '  if (!condition) throw new Error(message);',
  '}',
  'function equal(actual, expected) {',
  '  if (actual !== expected) throw new Error(String(actual));',
  '}',
  'class Skipped extends Error {}',
  'async function withRecordingFetch(fn) {',
  '  return fn();',
  '}',
  'export { ok, equal, Skipped, withRecordingFetch };',
  '',
].join('\n');

const CLEAN_GATE = [
  "import { ok, equal, scanTokens } from './gates-lib.mjs';",
  'function scannerFor(text) {',
  '  return scanTokens(text);',
  '}',
  'function sampleCorpus() {',
  '  return [ok, equal, scannerFor];',
  '}',
  'export { sampleCorpus };',
  '',
].join('\n');

const SHADOWING_GATE = [
  "import { lineOf, scanTokens } from './gates-lib.mjs';",
  'function lineOf(starts, offset) {',
  '  return starts.length + offset;',
  '}',
  'export { lineOf, scanTokens };',
  '',
].join('\n');

const ASYNC_LEAK_GATE = [
  'async function ok(condition, message) {',
  '  if (!condition) throw new Error(message);',
  '}',
  'export { ok };',
  '',
].join('\n');

async function fixtureRoot() {
  const { mkdtemp, writeFile, mkdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const root = await mkdtemp(join(tmpdir(), 'gate-helpers-'));
  await mkdir(join(root, GATE_ROOT), { recursive: true });
  await mkdir(join(root, HELPER_ROOT), { recursive: true });
  await mkdir(join(root, MODULE_ROOT), { recursive: true });
  await mkdir(join(root, PROVIDER_MODULE_ROOT), { recursive: true });
  await writeFile(join(root, SHARED), SHARED_SAMPLE);
  return { root, writeFile, GATE_ROOT, HELPER_ROOT };
}

const root = rootOf(ROOT, process.argv.slice(2));

const CASES = [
  [
    'C173',
    async () => {
      const { shared, files, duplicate } = await duplicateProblems(root);
      if (shared.length === 0) throw new Error(`${SHARED} exports nothing, so there is no shared layer to defer to`);
      if (root === ROOT && files < 20) throw new Error(`only ${files} gate file(s) scanned; the scan drifted`);
      if (duplicate.length > 0) throw new Error(`${duplicate.length} gate file(s) redefine a public helper: ${duplicate.join(' | ')}`);
      return `${files} gate file(s) defer to the ${shared.length} export(s) of ${SHARED}`;
    },
  ],
  [
    'C174',
    async () => {
      const fixture = await fixtureRoot();
      await fixture.writeFile(join(fixture.root, `${GATE_ROOT}/check-sample.mjs`), LEAKY_GATE);
      const { shared, reserved, duplicate } = await duplicateProblems(fixture.root);
      for (const name of ['ok', 'equal', 'Skipped', 'withRecordingFetch']) {
        if (!reserved.includes(name)) throw new Error(`${name} must be reserved even when ${SHARED} does not export it yet`);
      }
      if (shared.includes('scanTokens') !== true) throw new Error(`the shared export list must name scanTokens, got ${shared.join(', ')}`);
      if (duplicate.length !== 1 || !duplicate[0].startsWith('scripts/check-sample.mjs:')) {
        throw new Error(`a gate that redefines ok, equal, Skipped and withRecordingFetch must be reported, got ${duplicate.join(' | ')}`);
      }
      return `a local ok, equal, Skipped and withRecordingFetch copy is caught: ${duplicate[0]}`;
    },
  ],
  [
    'C175',
    async () => {
      const fixture = await fixtureRoot();
      await fixture.writeFile(join(fixture.root, `${GATE_ROOT}/check-clean.mjs`), CLEAN_GATE);
      const clean = await duplicateProblems(fixture.root);
      if (clean.duplicate.length > 0)
        throw new Error(`importing the helper from ${SHARED} and keeping a local scanner must pass, got ${clean.duplicate.join(' | ')}`);
      await fixture.writeFile(
        join(fixture.root, `${HELPER_ROOT}/corpus.mjs`),
        "import { equal } from '../gates-lib.mjs';\nexport const corpus = equal;\n",
      );
      const withHelper = await duplicateProblems(fixture.root);
      if (withHelper.duplicate.length > 0)
        throw new Error(`a helper module that imports from ${SHARED} must pass, got ${withHelper.duplicate.join(' | ')}`);
      return 'importing from the shared layer and using non-reserved local helpers both pass, including under scripts/helpers/';
    },
  ],
  [
    'C176',
    async () => {
      const fixture = await fixtureRoot();
      await fixture.writeFile(join(fixture.root, `${GATE_ROOT}/check-shadow.mjs`), SHADOWING_GATE);
      const { shadowed, duplicate } = await duplicateProblems(fixture.root);
      if (shadowed.length !== 1 || shadowed[0] !== 'scripts/check-shadow.mjs') {
        throw new Error(`a local lineOf that shadows a ${SHARED} export must be reported as shadowing, got ${shadowed.join(' | ')}`);
      }
      if (duplicate.length !== 1) throw new Error(`exactly one file must be reported, got ${duplicate.join(' | ')}`);
      const real = await duplicateProblems(ROOT);
      if (real.shared.includes('lineOf') !== true) throw new Error(`the real ${SHARED} must export lineOf, got ${real.shared.join(', ')}`);
      return `a local copy of an exported scanner helper is flagged as shadowing; ${SHARED} exports ${real.shared.join(', ')}`;
    },
  ],
  [
    'C190',
    async () => {
      const fixture = await fixtureRoot();
      await fixture.writeFile(join(fixture.root, `${MODULE_ROOT}/copied.mjs`), LEAKY_GATE);
      await fixture.writeFile(join(fixture.root, `${PROVIDER_MODULE_ROOT}/copied.mjs`), LEAKY_GATE);
      const split = await duplicateProblems(fixture.root);
      const reported = split.duplicate.map((entry) => entry.split(':')[0]).sort();
      const expected = [`${MODULE_ROOT}/copied.mjs`, `${PROVIDER_MODULE_ROOT}/copied.mjs`].sort();
      if (reported.length !== 2 || reported[0] !== expected[0] || reported[1] !== expected[1]) {
        throw new Error(
          `gate modules under ${MODULE_ROOT} and ${PROVIDER_MODULE_ROOT} that redefine helpers must both be reported, got ${split.duplicate.join(' | ')}`,
        );
      }
      const scanned = await gateSources(ROOT);
      for (const moduleRoot of ['scripts/routing-tables/', 'scripts/provider-contract/']) {
        if (!scanned.some((file) => file.startsWith(moduleRoot)))
          throw new Error(`the real scan must reach ${moduleRoot}, got ${scanned.length} file(s) none of them there`);
      }
      return `hand-copied helpers under ${MODULE_ROOT} and ${PROVIDER_MODULE_ROOT} are both caught`;
    },
  ],
  [
    'C197',
    async () => {
      const fixture = await fixtureRoot();
      await fixture.writeFile(join(fixture.root, `${GATE_ROOT}/check-async.mjs`), ASYNC_LEAK_GATE);
      const { duplicate } = await duplicateProblems(fixture.root);
      if (duplicate.length !== 1 || !duplicate[0].startsWith('scripts/check-async.mjs:')) {
        throw new Error(`an async function that redefines a public helper must be reported, got ${duplicate.join(' | ')}`);
      }
      return 'an async function redefining a public helper is caught';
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
