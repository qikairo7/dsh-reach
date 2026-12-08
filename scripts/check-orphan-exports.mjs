#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyntaxKind } from 'typescript/unstable/ast';
import { TRIVIA_KINDS, scanTokens } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DECLARATION_WORDS = new Set(['const', 'let', 'var', 'function', 'class', 'interface', 'type', 'enum']);
const GATE_MODULE_DIRS = ['scripts/routing-tables/', 'scripts/provider-contract/'];
const GATE_ONLY = new Map([
  ['sandboxGlobalType', ['scripts/check-credential-leaks.mjs', 'scripts/check-fetch-safety.mjs']],
  ['sandboxReadThrows', ['scripts/check-fetch-safety.mjs']],
  ['sandboxRequireThrows', ['scripts/check-credential-leaks.mjs', 'scripts/check-fetch-safety.mjs']],
  [
    'toolWires',
    [
      'scripts/check-credential-leaks.mjs',
      'scripts/provider-contract/lib.mjs',
      'scripts/provider-contract/cases-c.mjs',
      'scripts/provider-contract/cases-tools.mjs',
    ],
  ],
]);

function gateFileOf(file) {
  if (/^scripts\/check-.+\.mjs$/u.test(file)) return file;
  return GATE_MODULE_DIRS.some((dir) => file.startsWith(dir)) ? file : null;
}

async function filesUnder(dir, suffix) {
  const found = [];
  const entries = await readdir(join(ROOT, dir), { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(suffix)) continue;
    found.push(relative(ROOT, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  }
  return found.sort();
}

async function load(files) {
  return Promise.all(files.map(async (file) => ({ file, text: await readFile(join(ROOT, file), 'utf8') })));
}

function tokensOf(text) {
  return scanTokens(text).filter((token) => !TRIVIA_KINDS.has(token.kind));
}

function exportedNames(text) {
  const tokens = tokensOf(text);
  const names = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (text.slice(token.start, token.end) !== 'export') continue;
    let next = index + 1;
    const word = tokens[next] === undefined ? '' : text.slice(tokens[next].start, tokens[next].end);
    if (word === 'default' || word === '*') continue;
    if (tokens[next]?.kind === SyntaxKind.OpenBraceToken) {
      next += 1;
      while (next < tokens.length && tokens[next].kind !== SyntaxKind.CloseBraceToken) {
        if (tokens[next].kind === SyntaxKind.Identifier) names.push(text.slice(tokens[next].start, tokens[next].end));
        next += 1;
      }
      continue;
    }
    if (word === 'async') next += 1;
    const declaration = tokens[next] === undefined ? '' : text.slice(tokens[next].start, tokens[next].end);
    if (!DECLARATION_WORDS.has(declaration)) continue;
    next += 1;
    if (tokens[next]?.kind === SyntaxKind.Identifier) names.push(text.slice(tokens[next].start, tokens[next].end));
  }
  return names;
}

function referenceCounts(sources, names) {
  const counts = new Map([...names].map((name) => [name, 0]));
  const files = new Map([...names].map((name) => [name, new Set()]));
  for (const { file, text } of sources) {
    for (const token of tokensOf(text)) {
      const word = text.slice(token.start, token.end);
      if (!counts.has(word)) continue;
      counts.set(word, counts.get(word) + 1);
      files.get(word).add(file);
    }
  }
  return { counts, files };
}

export function orphanProblems({ sources, users, gateSources, gateOnly = GATE_ONLY }) {
  const declarations = new Map();
  for (const { file, text } of sources) {
    for (const name of exportedNames(text)) {
      if (!declarations.has(name)) declarations.set(name, { count: 0, files: new Set() });
      const entry = declarations.get(name);
      entry.count += 1;
      entry.files.add(file);
    }
  }
  const names = new Set(declarations.keys());
  const counted = referenceCounts(users, names);
  const gates = referenceCounts(gateSources, new Set([...gateOnly.keys()]));
  const problems = [];
  for (const [name, entry] of declarations) {
    if (counted.counts.get(name) > entry.count) continue;
    if (gateOnly.has(name)) {
      for (const gate of gateOnly.get(name)) {
        if (!gates.files.get(name).has(gate)) problems.push(`${name} is allowlisted for ${gate}, but that gate does not reference it`);
      }
      continue;
    }
    problems.push(`${name} (${[...entry.files].join(', ')}) is exported but unused in src and e2e, and not in the gate-only allowlist`);
  }
  for (const name of gateOnly.keys()) {
    if (!declarations.has(name)) problems.push(`${name} is in the gate-only allowlist but src no longer exports it`);
  }
  return { declarations: declarations.size, problems };
}

async function audit() {
  const sourceFiles = await filesUnder('src', '.ts');
  const e2eFiles = await filesUnder('e2e', '.mjs');
  const gateFiles = await filesUnder('scripts', '.mjs').then((files) => files.filter((file) => gateFileOf(file) !== null));
  const sources = await load(sourceFiles);
  return orphanProblems({
    sources,
    users: [...sources, ...(await load(e2eFiles))],
    gateSources: await load(gateFiles),
  });
}

const CASES = [
  [
    'C138',
    async () => {
      const { declarations, problems } = await audit();
      if (problems.length > 0) throw new Error(`${problems.length} orphan export(s): ${problems.join(' | ')}`);
      return `${declarations} exports all have a user or a gate-only allowlist entry`;
    },
  ],
  [
    'C179',
    () => {
      const sources = [
        {
          file: 'src/used.ts',
          text: 'export const USED = 1;\nexport function READ_BY_E2E() { return USED; }\nexport const ORPHAN = 2;\nexport const GATE_ONLY_VALUE = 3;\n',
        },
      ];
      const users = [...sources, { file: 'src/other.ts', text: 'import { READ_BY_E2E } from "./used.ts";\n' }];
      const gateSources = [{ file: 'scripts/check-x.mjs', text: 'const value = GATE_ONLY_VALUE;\n' }];
      const gateOnly = new Map([['GATE_ONLY_VALUE', ['scripts/check-x.mjs']]]);
      const { problems } = orphanProblems({ sources, users, gateSources, gateOnly });
      if (problems.length !== 1 || !problems[0].startsWith('ORPHAN (')) {
        throw new Error(`only the unlisted orphan must be reported, got ${problems.join(' | ') || 'nothing'}`);
      }
      const missing = orphanProblems({ sources, users, gateSources: [], gateOnly });
      if (missing.problems.length !== 2 || !missing.problems.some((problem) => problem.includes('that gate does not reference it')))
        throw new Error(`an allowlisted export with no gate reference must be reported too, got ${missing.problems.join(' | ')}`);
      const stale = orphanProblems({ sources: [], users: [], gateSources, gateOnly });
      if (!stale.problems.some((problem) => problem.includes('src no longer exports it')))
        throw new Error(`an allowlist entry whose export is gone must be reported, got ${stale.problems.join(' | ')}`);
      const counted = orphanProblems({
        sources: [{ file: 'src/twice.ts', text: 'export const TWICE = 1;\n' }],
        users: [
          { file: 'src/twice.ts', text: 'export const TWICE = 1;\n' },
          { file: 'src/twice.ts', text: 'const value = TWICE;\n' },
        ],
        gateSources: [],
        gateOnly: new Map(),
      });
      if (counted.problems.length !== 0)
        throw new Error(`a name used inside its own file must count as used, got ${counted.problems.join(' | ')}`);
      return 'an orphan is caught, a gate-only export with no gate reference and a stale allowlist entry are caught, and an in-file use passes';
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
