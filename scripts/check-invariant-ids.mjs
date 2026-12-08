#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { TRIVIA_KINDS, scanTokens } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ID = /^[A-Z][A-Z0-9]*[0-9][A-Za-z]?$/u;
const REGISTRY_NAME = /^[A-Z][A-Z0-9_]*$/u;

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

async function gateScripts() {
  const names = await readdir(join(ROOT, 'scripts'), { recursive: true });
  const sources = [];
  for (const name of names.filter((entry) => entry.endsWith('.mjs')).sort()) {
    const file = `scripts/${name.replaceAll('\\', '/')}`;
    sources.push({ file, text: await readFile(join(ROOT, 'scripts', name), 'utf8') });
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

const CASES = [
  [
    'C136',
    async () => {
      const duplicates = findDuplicateIds(await gateScripts());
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
