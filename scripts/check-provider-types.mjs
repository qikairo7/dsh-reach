#!/usr/bin/env node

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { gateFilesUnder, gateLoadSources, lineOf, runChecks } from './gates-lib.mjs';
import { parseModule, walk } from './module-syntax.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function findPromiseUnknown(sources) {
  const hits = [];
  for (const { file, text } of sources) {
    const { parsed, starts } = parseModule(text, file);
    walk(parsed.program, (node, ancestors) => {
      if (node.type !== 'TSTypeParameterInstantiation') return;
      if (node.params.length !== 1 || node.params[0].type !== 'TSUnknownKeyword') return;
      const parent = ancestors.at(-1);
      if (parent?.type !== 'TSTypeReference') return;
      if (parent.typeName?.type !== 'Identifier' || parent.typeName.name !== 'Promise') return;
      hits.push(`${file}:${lineOf(starts, parent.typeName.start)}`);
    });
  }
  return hits;
}

function findDoubleCast(sources) {
  const hits = [];
  for (const { file, text } of sources) {
    const { parsed, starts } = parseModule(text, file);
    walk(parsed.program, (node, ancestors) => {
      if (node.type !== 'TSAsExpression') return;
      if (node.typeAnnotation?.type !== 'TSUnknownKeyword') return;
      const parent = ancestors.at(-1);
      if (parent?.type !== 'TSAsExpression') return;
      hits.push(`${file}:${lineOf(starts, node.start)}`);
    });
  }
  return hits;
}

export async function providerTypeProblems() {
  const providerFiles = await gateFilesUnder(ROOT, 'src/providers', '.ts');
  return findPromiseUnknown(await gateLoadSources(ROOT, [...providerFiles, 'src/index.ts']));
}

export async function doubleCastProblems() {
  return findDoubleCast(await gateLoadSources(ROOT, await gateFilesUnder(ROOT, 'src', '.ts')));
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
  ['as unknown as across two lines', 'const value = raw as\n  unknown as string;\n', 1],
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
        const hits = findPromiseUnknown([{ file: 'src/corpus.ts', text }]);
        if (hits.length !== expected) throw new Error(`${label}: expected ${expected} hit(s), got ${hits.length}`);
      }
      for (const [label, text, expected] of CAST_CORPUS) {
        const hits = findDoubleCast([{ file: 'src/corpus.ts', text }]);
        if (hits.length !== expected) throw new Error(`${label}: expected ${expected} hit(s), got ${hits.length}`);
      }
      assert.throws(
        () => findDoubleCast([{ file: 'src/corpus.ts', text: 'const value = raw as unknown\n  as string;\n' }]),
        /module syntax parse failed for src\/corpus\.ts/u,
        'an invalid cross-line double cast must be rejected by parseModule',
      );
      return 'string literals, template strings, comments, single casts and nested generics are distinguished from the real shapes';
    },
  ],
];

await runChecks(CASES, { note: 'colon' });
