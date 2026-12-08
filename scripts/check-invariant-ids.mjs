#!/usr/bin/env node

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { TRIVIA_KINDS, rootOf, scanTokens } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ID = /^[A-Z][A-Z0-9]*[0-9][A-Za-z]?$/u;
const CASE_ID = /^[A-Z][A-Z0-9_]*(?:\/[A-Z0-9]+)?[A-Za-z]?$/u;
const REGISTRY_NAME = /^[A-Z][A-Z0-9_]*$/u;
const GATE_FILE = /^check-.+\.mjs$/u;
const GATE_ROOT = 'scripts';
const BASELINE_FILE = 'scripts/invariant-ids-baseline.json';
const WRITE_FLAG = '--write';
const PRINT_WIDTH = 140;

function tokensOf(text) {
  return scanTokens(text)
    .filter((token) => !TRIVIA_KINDS.has(token.kind))
    .map((token) => ({ kind: token.kind, word: text.slice(token.start, token.end) }));
}

function isHandler(tokens, index) {
  const token = tokens[index];
  if (token === undefined) return false;
  if (token.kind === SyntaxKind.Identifier || token.kind === SyntaxKind.OpenParenToken) return true;
  return token.word === 'async';
}

function registryObjectIds(tokens, start) {
  let index = start;
  while (index < tokens.length && tokens[index].kind !== SyntaxKind.EqualsToken) index += 1;
  if (tokens[index + 1]?.kind !== SyntaxKind.OpenBraceToken) return [];
  const ids = [];
  let depth = 0;
  for (index += 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === SyntaxKind.OpenBraceToken) depth += 1;
    else if (token.kind === SyntaxKind.CloseBraceToken) {
      depth -= 1;
      if (depth === 0) return ids;
    } else if (
      depth === 1 &&
      token.kind === SyntaxKind.Identifier &&
      ID.test(token.word) &&
      tokens[index + 1]?.kind === SyntaxKind.ColonToken &&
      isHandler(tokens, index + 2)
    ) {
      ids.push(token.word);
    }
  }
  return ids;
}

export function registrationsOf(text) {
  const tokens = tokensOf(text);
  const ids = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === SyntaxKind.Identifier && token.word === 'invariant') {
      const id = tokens[index + 2];
      if (tokens[index + 1]?.kind === SyntaxKind.OpenParenToken && id?.kind === SyntaxKind.StringLiteral && ID.test(id.word.slice(1, -1))) {
        ids.push(id.word.slice(1, -1));
      }
    } else if (token.kind === SyntaxKind.OpenBracketToken) {
      const id = tokens[index + 1];
      if (
        id?.kind === SyntaxKind.StringLiteral &&
        tokens[index + 2]?.kind === SyntaxKind.CommaToken &&
        isHandler(tokens, index + 3) &&
        ID.test(id.word.slice(1, -1))
      ) {
        ids.push(id.word.slice(1, -1));
      }
    } else if (
      token.kind === SyntaxKind.Identifier &&
      REGISTRY_NAME.test(token.word) &&
      tokens[index + 1]?.kind === SyntaxKind.EqualsToken
    ) {
      ids.push(...registryObjectIds(tokens, index));
    }
  }
  return ids;
}

export function findDuplicateIds(sources) {
  const sites = new Map();
  for (const { file, text } of sources) {
    for (const id of registrationsOf(text)) {
      if (!sites.has(id)) sites.set(id, []);
      sites.get(id).push(file);
    }
  }
  return [...sites.entries()]
    .filter(([, files]) => files.length > 1)
    .map(([id, files]) => ({ id, files }))
    .sort((one, other) => (one.id < other.id ? -1 : one.id > other.id ? 1 : 0));
}

export function formatDuplicates(duplicates) {
  return duplicates.map(({ id, files }) => `${id}: ${files.join(' + ')}`);
}

function caseKeyOf(token) {
  if (token === undefined) return null;
  const word = token.kind === SyntaxKind.Identifier ? token.word : token.kind === SyntaxKind.StringLiteral ? token.word.slice(1, -1) : null;
  return word !== null && CASE_ID.test(word) ? word : null;
}

function registryCaseKeys(tokens, open) {
  const ids = [];
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === SyntaxKind.OpenBraceToken) {
      depth += 1;
      continue;
    }
    if (token.kind === SyntaxKind.CloseBraceToken) {
      depth -= 1;
      if (depth === 0) return ids;
      continue;
    }
    if (depth !== 1 || tokens[index + 1]?.kind !== SyntaxKind.ColonToken || !isHandler(tokens, index + 2)) continue;
    const key = caseKeyOf(token);
    if (key !== null) ids.push(key);
  }
  return ids;
}

function pairCaseKeys(tokens, open) {
  const ids = [];
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === SyntaxKind.OpenBracketToken) {
      depth += 1;
      if (depth === 2 && tokens[index + 2]?.kind === SyntaxKind.CommaToken && isHandler(tokens, index + 3)) {
        const key = caseKeyOf(tokens[index + 1]);
        if (key !== null) ids.push(key);
      }
      continue;
    }
    if (token.kind === SyntaxKind.CloseBracketToken) {
      depth -= 1;
      if (depth === 0) return ids;
    }
  }
  return ids;
}

export function caseIdsOf(text) {
  const tokens = tokensOf(text);
  const ids = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind !== SyntaxKind.Identifier) continue;
    if (token.word === 'invariant' && tokens[index + 1]?.kind === SyntaxKind.OpenParenToken) {
      const key = caseKeyOf(tokens[index + 2]);
      if (key !== null) ids.push(key);
      continue;
    }
    if (!REGISTRY_NAME.test(token.word) || tokens[index + 1]?.kind !== SyntaxKind.EqualsToken) continue;
    const open = tokens[index + 2];
    if (open?.kind === SyntaxKind.OpenBraceToken) ids.push(...registryCaseKeys(tokens, index + 2));
    else if (open?.kind === SyntaxKind.OpenBracketToken) ids.push(...pairCaseKeys(tokens, index + 2));
  }
  return ids;
}

async function moduleIdsOf(root, dir) {
  const names = await readdir(join(root, GATE_ROOT, dir), { recursive: true });
  const ids = [];
  for (const name of names.filter((entry) => entry.endsWith('.mjs')).sort()) {
    ids.push(...caseIdsOf(await readFile(join(root, GATE_ROOT, dir, name), 'utf8')));
  }
  return ids;
}

export async function idsByOwner(root) {
  const entries = await readdir(join(root, GATE_ROOT), { withFileTypes: true });
  const owners = new Map();
  for (const entry of entries
    .filter((item) => item.isFile() && GATE_FILE.test(item.name))
    .sort((one, other) => (one.name < other.name ? -1 : 1))) {
    owners.set(`${GATE_ROOT}/${entry.name}`, caseIdsOf(await readFile(join(root, GATE_ROOT, entry.name), 'utf8')));
  }
  for (const entry of entries.filter((item) => item.isDirectory()).sort((one, other) => (one.name < other.name ? -1 : 1))) {
    const owner = `${GATE_ROOT}/check-${entry.name}.mjs`;
    const key = owners.has(owner) ? owner : `${GATE_ROOT}/${entry.name}/`;
    owners.set(key, [...(owners.get(key) ?? []), ...(await moduleIdsOf(root, entry.name))]);
  }
  const result = new Map();
  for (const [owner, ids] of owners) {
    if (ids.length > 0) result.set(owner, [...new Set(ids)].sort());
  }
  return result;
}

export function compareIds(baseline, actual) {
  const lost = [];
  const gained = [];
  for (const [owner, ids] of baseline) {
    const now = new Set(actual.get(owner) ?? []);
    const missing = ids.filter((id) => !now.has(id));
    if (missing.length > 0) lost.push(`${owner} (${missing.join(', ')})`);
  }
  for (const [owner, ids] of actual) {
    const before = new Set(baseline.get(owner) ?? []);
    const extra = ids.filter((id) => !before.has(id));
    if (extra.length > 0) gained.push(`${owner} (${extra.join(', ')})`);
  }
  return { lost, gained };
}

function entryText(owner, ids, last) {
  const comma = last ? '' : ',';
  const list = ids.map((id) => JSON.stringify(id));
  const inline = `  ${JSON.stringify(owner)}: [${list.join(', ')}]${comma}`;
  if (inline.length <= PRINT_WIDTH) return inline;
  const rows = list.map((id, index) => `    ${id}${index === list.length - 1 ? '' : ','}`);
  return `  ${JSON.stringify(owner)}: [\n${rows.join('\n')}\n  ]${comma}`;
}

export function baselineText(owners) {
  const keys = [...owners.keys()].sort();
  const body = keys.map((key, index) => entryText(key, owners.get(key), index === keys.length - 1)).join('\n');
  return `{\n${body}\n}\n`;
}

async function readBaseline(root) {
  let text;
  try {
    text = await readFile(join(root, BASELINE_FILE), 'utf8');
  } catch {
    throw new Error(`${BASELINE_FILE} is missing; record it with node scripts/check-invariant-ids.mjs ${WRITE_FLAG}`);
  }
  const parsed = JSON.parse(text);
  const baseline = new Map();
  for (const [owner, ids] of Object.entries(parsed)) {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
      throw new Error(`${BASELINE_FILE} must map every gate to an array of case id strings; ${owner} does not`);
    }
    baseline.set(owner, ids);
  }
  return baseline;
}

async function recordBaseline(root) {
  const owners = await idsByOwner(root);
  let total = 0;
  for (const ids of owners.values()) total += ids.length;
  if (total === 0) throw new Error(`no case ids found anywhere, so ${BASELINE_FILE} would pin nothing`);
  await writeFile(join(root, BASELINE_FILE), baselineText(owners), 'utf8');
  return { owners: owners.size, total };
}

async function gateSources(gateRoot) {
  const names = await readdir(join(gateRoot, GATE_ROOT), { recursive: true });
  const sources = [];
  for (const name of names.filter((entry) => entry.endsWith('.mjs')).sort()) {
    const file = `${GATE_ROOT}/${name.replaceAll('\\', '/')}`;
    sources.push({ file, text: await readFile(join(gateRoot, GATE_ROOT, name), 'utf8') });
  }
  return sources;
}

const BRANCH_A = "invariant('Z900', () => {});\n";
const BRANCH_B_PAIR = "const CHECKS = [\n  ['Z900', z900Feature],\n];\n";
const BRANCH_B_OBJECT = 'const CHECKS = {\n  Z900: z900Feature,\n};\n';
const ADVERSARIAL = [
  ['an invariant id inside a string literal', 'const note = "invariant(\'Z900\', () => {})";\n', 0],
  ['an invariant id inside a template string', "const note = `invariant('Z900', () => {})`;\n", 0],
  ['a pair entry inside a regex literal', "const pattern = /\\['Z900', handler\\]/u;\n", 0],
  ['a registry object inside a string literal', 'const note = "const CHECKS = { Z900: handler }";\n', 0],
  ['a non-id string in a pair entry', "const list = ['handler', fn];\n", 0],
  ['a real invariant', "invariant('Z900', () => {});\n", 1],
  ['a real pair entry', "const CHECKS = [\n  ['Z900', handler],\n];\n", 1],
  ['a real registry object entry', 'const CHECKS = {\n  Z900: handler,\n};\n', 1],
  ['a quoted mixed id used by an existing gate', "invariant('A10/C68', () => {});\n", 0],
];

const SHAPE_CORPUS = [
  ["invariant('C1', () => {});\n", ['C1']],
  ["invariant('LOCALE', () => {});\n", ['LOCALE']],
  ["const CHECKS = [\n  ['C2', handler],\n  ['C3', async () => {}],\n];\n", ['C2', 'C3']],
  ["const CHECKS = {\n  A10: handler,\n  'A10/C68': handler,\n  B10_OUTBOUND: handler,\n};\n", ['A10', 'A10/C68', 'B10_OUTBOUND']],
  ["const LABELS = [\n  ['a string label', handler],\n  ['two words', handler],\n];\n", []],
  ["const CHECKS = [\n  ['paths/one', 1],\n];\n", []],
  ["const checks = [\n  ['C4', handler],\n];\n", []],
  ['const FAILURES = {\n  auth: () => new Error(),\n  quota: () => new Error(),\n};\n', []],
  ['function invariant(id, body) {\n  checks.push({ id, body });\n}\n', []],
  ['const ENV_ALLOWLIST = ["PATH", "HOME"];\n', []],
  ["const CHECKS = [\n  ...EXTRA,\n  ['C5', handler],\n];\n", ['C5']],
];

const root = rootOf(ROOT, process.argv.slice(2));

const CASES = [
  [
    'C136',
    async () => {
      const duplicates = findDuplicateIds(await gateSources(root));
      if (duplicates.length > 0) throw new Error(`${duplicates.length} duplicate case id(s): ${formatDuplicates(duplicates).join(' | ')}`);
      return 'every case id registered once';
    },
  ],
  [
    'C137',
    () => {
      const forms = [
        ['pair', BRANCH_B_PAIR],
        ['object', BRANCH_B_OBJECT],
      ];
      for (const [label, text] of forms) {
        const merged = findDuplicateIds([
          { file: 'branches/a/check-feature.mjs', text: BRANCH_A },
          { file: 'branches/b/check-other.mjs', text },
        ]);
        if (merged.length !== 1 || merged[0].id !== 'Z900' || merged[0].files.length !== 2) {
          throw new Error(
            `two branches adding Z900 through the ${label} form must be reported once with both files, got ${formatDuplicates(merged).join(' | ')}`,
          );
        }
        const unique = findDuplicateIds([
          { file: 'check-one.mjs', text: "invariant('Z901', () => {});" },
          { file: 'check-other.mjs', text },
        ]);
        if (unique.length !== 0)
          throw new Error(`a unique Z901 alongside a Z900 ${label} entry must pass, got ${formatDuplicates(unique).join(' | ')}`);
      }
      return 'a same id added twice is caught in the invariant, pair and object forms';
    },
  ],
  [
    'C185',
    () => {
      for (const [label, text, expected] of ADVERSARIAL) {
        const found = registrationsOf(text);
        if (found.length !== expected)
          throw new Error(`${label}: expected ${expected} registration(s), got ${found.length} (${found.join(',')})`);
      }
      const strings = findDuplicateIds([
        { file: 'a.mjs', text: 'const note = "invariant(\'Z900\', () => {})";\n' },
        { file: 'b.mjs', text: "const note = `invariant('Z900', () => {})`;\n" },
      ]);
      if (strings.length !== 0)
        throw new Error(`ids that only appear inside strings must not collide, got ${formatDuplicates(strings).join(' | ')}`);
      return 'ids inside strings, template strings and regex literals are ignored while the three real registration forms are counted';
    },
  ],
  [
    'C186',
    async () => {
      for (const [text, expected] of SHAPE_CORPUS) {
        const found = caseIdsOf(text).sort();
        if (JSON.stringify(found) !== JSON.stringify([...expected].sort())) {
          throw new Error(
            `case id collection drifted on ${JSON.stringify(text.split('\n')[0])}: expected [${expected.join(', ')}], got [${found.join(', ')}]`,
          );
        }
      }
      const owners = await idsByOwner(root);
      let total = 0;
      for (const ids of owners.values()) total += ids.length;
      if (total === 0)
        throw new Error(`no case id is registered by any gate under ${GATE_ROOT}/, so an emptied case table would stay green`);
      const { lost, gained } = compareIds(await readBaseline(root), owners);
      if (lost.length > 0 || gained.length > 0) {
        throw new Error(
          `case id baseline drifted: lost ${lost.join(' | ') || 'none'} / gained ${gained.join(' | ') || 'none'}; re-record with node scripts/check-invariant-ids.mjs ${WRITE_FLAG}`,
        );
      }
      return `${total} case ids across ${owners.size} registered table(s) match ${BASELINE_FILE}`;
    },
  ],
];

async function main() {
  if (process.argv.slice(2).includes(WRITE_FLAG)) {
    const recorded = await recordBaseline(root);
    console.log(`recorded ${recorded.total} case ids for ${recorded.owners} registered table(s) into ${BASELINE_FILE}`);
  }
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
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
