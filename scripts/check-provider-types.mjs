#!/usr/bin/env node

import { fileURLToPath } from 'node:url';
import { gateFilesUnder, gateLoadSources, lineOf, lineStarts, tokenize } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function findSequences(sources, sequence) {
  const hits = [];
  for (const { file, text } of sources) {
    const tokens = tokenize(text);
    const starts = lineStarts(text);
    for (let index = 0; index + sequence.length <= tokens.length; index += 1) {
      if (sequence.every((word, offset) => tokens[index + offset].word === word)) {
        hits.push(`${file}:${lineOf(starts, tokens[index].start)}`);
      }
    }
  }
  return hits;
}

export async function providerTypeProblems() {
  const providerFiles = await gateFilesUnder(ROOT, 'src/providers', '.ts');
  return findSequences(await gateLoadSources(ROOT, [...providerFiles, 'src/index.ts']), ['Promise', '<', 'unknown', '>']);
}

export async function doubleCastProblems() {
  return findSequences(await gateLoadSources(ROOT, await gateFilesUnder(ROOT, 'src', '.ts')), ['as', 'unknown', 'as']);
}

const CORPUS = [
  ["'Promise<unknown>' inside a string literal", 'const note = "Promise<unknown>";\n', 0],
  ['a real Promise<unknown> return type', 'export function pick(): Promise<unknown> {\n  return read();\n}\n', 1],
  ['Promise<"" + "unknown">' + '> split across two strings', 'const note = "Promise<" + "unknown>";\n', 0],
  ['Promise<Record<string, unknown>>', 'export function pick(): Promise<Record<string, unknown>> {\n  return read();\n}\n', 0],
  ['a template string that spells Promise<unknown>', 'const note = `Promise<unknown>`;\n', 0],
];

const CAST_CORPUS = [
  ['a comment that spells the sequence', '// as unknown as\n', 0],
  ['a real double cast', 'const value = raw as unknown as string;\n', 1],
  ['a single cast next to an unrelated unknown', 'const value = raw as unknown;\nconst other = raw as string;\n', 0],
  ['as unknown as across two lines', 'const value = raw as unknown\n  as string;\n', 1],
];

const CASES = [
  [
    'C139',
    async () => {
      const problems = await providerTypeProblems();
      if (problems.length > 0) throw new Error(`provider methods must not return Promise<unknown>: ${problems.join(', ')}`);
      return 'no Promise<unknown> in src/providers or src/index.ts';
    },
  ],
  [
    'C140',
    async () => {
      const problems = await doubleCastProblems();
      if (problems.length > 0) throw new Error(`src must not use as unknown as: ${problems.join(', ')}`);
      return 'no as unknown as in src';
    },
  ],
  [
    'C180',
    () => {
      for (const [label, text, expected] of CORPUS) {
        const hits = findSequences([{ file: 'src/corpus.ts', text }], ['Promise', '<', 'unknown', '>']);
        if (hits.length !== expected) throw new Error(`${label}: expected ${expected} hit(s), got ${hits.length}`);
      }
      for (const [label, text, expected] of CAST_CORPUS) {
        const hits = findSequences([{ file: 'src/corpus.ts', text }], ['as', 'unknown', 'as']);
        if (hits.length !== expected) throw new Error(`${label}: expected ${expected} hit(s), got ${hits.length}`);
      }
      return 'string literals, template strings, comments, single casts and nested generics are distinguished from the real shapes';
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
