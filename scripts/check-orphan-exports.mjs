#!/usr/bin/env node

import { fileURLToPath } from 'node:url';
import { SyntaxKind, gateFilesUnder, gateLoadSources, tokenize } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DECLARATION_WORDS = new Set(['const', 'let', 'var', 'function', 'class', 'interface', 'type', 'enum']);

function gateFileOf(file) {
  if (/^(?:scripts|e2e\/contracts)\/.*\.mjs$/u.test(file)) return file;
  return null;
}

function exportedNames(text) {
  const tokens = tokenize(text);
  const names = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.word !== 'export') continue;
    let next = index + 1;
    const word = tokens[next]?.word ?? '';
    if (word === 'default' || word === '*') continue;
    if (tokens[next]?.kind === SyntaxKind.OpenBraceToken) {
      next += 1;
      while (next < tokens.length && tokens[next].kind !== SyntaxKind.CloseBraceToken) {
        if (tokens[next].kind === SyntaxKind.Identifier) names.push(tokens[next].word);
        next += 1;
      }
      continue;
    }
    if (word === 'async') next += 1;
    const declaration = tokens[next]?.word ?? '';
    if (!DECLARATION_WORDS.has(declaration)) continue;
    next += 1;
    if (tokens[next]?.kind === SyntaxKind.Identifier) names.push(tokens[next].word);
  }
  return names;
}

function referenceCounts(sources, names) {
  const counts = new Map([...names].map((name) => [name, 0]));
  const files = new Map([...names].map((name) => [name, new Set()]));
  for (const { file, text } of sources) {
    for (const token of tokenize(text)) {
      const word = token.word;
      if (!counts.has(word)) continue;
      counts.set(word, counts.get(word) + 1);
      files.get(word).add(file);
    }
  }
  return { counts, files };
}

export function orphanProblems({ sources, users, gateSources }) {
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
  const gates = referenceCounts(gateSources, names);
  const problems = [];
  for (const [name, entry] of declarations) {
    if (counted.counts.get(name) > entry.count) continue;
    if (gates.counts.get(name) > 0) continue;
    problems.push(`${name} (${[...entry.files].join(', ')}) is exported but unused in src, e2e, or gate scripts`);
  }
  return { declarations: declarations.size, problems };
}

async function audit() {
  const sourceFiles = await gateFilesUnder(ROOT, 'src', '.ts');
  const e2eFiles = await gateFilesUnder(ROOT, 'e2e', '.mjs');
  const gateFiles = [...(await gateFilesUnder(ROOT, 'scripts', '.mjs')), ...(await gateFilesUnder(ROOT, 'e2e/contracts', '.mjs'))].filter(
    (file) => gateFileOf(file) !== null,
  );
  const sources = await gateLoadSources(ROOT, sourceFiles);
  return orphanProblems({
    sources,
    users: [...sources, ...(await gateLoadSources(ROOT, e2eFiles))],
    gateSources: await gateLoadSources(ROOT, gateFiles),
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
      const { problems } = orphanProblems({ sources, users, gateSources });
      if (problems.length !== 1 || !problems[0].startsWith('ORPHAN (')) {
        throw new Error(`only the unlisted orphan must be reported, got ${problems.join(' | ') || 'nothing'}`);
      }
      const missingGate = orphanProblems({ sources, users, gateSources: [] });
      if (missingGate.problems.length !== 2 || !missingGate.problems.some((problem) => problem.startsWith('GATE_ONLY_VALUE (')))
        throw new Error(`an export with no remaining gate reader must be reported, got ${missingGate.problems.join(' | ')}`);
      const counted = orphanProblems({
        sources: [{ file: 'src/twice.ts', text: 'export const TWICE = 1;\n' }],
        users: [
          { file: 'src/twice.ts', text: 'export const TWICE = 1;\n' },
          { file: 'src/twice.ts', text: 'const value = TWICE;\n' },
        ],
        gateSources: [],
      });
      if (counted.problems.length !== 0)
        throw new Error(`a name used inside its own file must count as used, got ${counted.problems.join(' | ')}`);
      const coverageSources = [
        {
          file: 'src/coverage.ts',
          text: 'export const CONTRACT_TOP = 1;\nexport const CONTRACT_SUB = 2;\nexport const SCRIPT_HELPER = 3;\nexport const EXCLUDED_READER = 4;\n',
        },
      ];
      const candidates = [
        { file: 'e2e/contracts/check-top.mjs', text: 'const value = CONTRACT_TOP;\n' },
        { file: 'e2e/contracts/routing-tables/lib.mjs', text: 'const value = CONTRACT_SUB;\n' },
        { file: 'scripts/helpers/run-gates.mjs', text: 'const value = SCRIPT_HELPER;\n' },
        { file: 'e2e/lib/not-a-gate.mjs', text: 'const value = EXCLUDED_READER;\n' },
      ];
      const coverage = orphanProblems({
        sources: coverageSources,
        users: coverageSources,
        gateSources: candidates.filter((candidate) => gateFileOf(candidate.file) !== null),
      });
      if (coverage.problems.length !== 1 || !coverage.problems[0].startsWith('EXCLUDED_READER ('))
        throw new Error(
          `exports read only by scripts or e2e/contracts gates must pass, and a read outside those trees must be reported, got ${coverage.problems.join(' | ') || 'nothing'}`,
        );
      return 'an orphan is caught, a gate-only export is accepted only while a gate reads it, an in-file use passes, and scripts plus e2e/contracts coverage is proven by a negative sample';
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
