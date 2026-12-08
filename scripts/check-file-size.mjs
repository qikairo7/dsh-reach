#!/usr/bin/env node

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASELINE = 'scripts/file-size-baseline.json';
const LIMIT = 1000;
const SKIP = new Set(['node_modules', 'dist', 'coverage']);

async function filesUnder(dir) {
  const found = [];
  const entries = await readdir(join(ROOT, dir), { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (entry.isDirectory()) continue;
    if (!/\.(?:ts|mjs)$/u.test(entry.name)) continue;
    const file = relative(ROOT, join(entry.parentPath, entry.name)).replaceAll('\\', '/');
    if (file.split('/').some((part) => SKIP.has(part) || part.startsWith('.'))) continue;
    found.push(file);
  }
  return found.sort();
}

function physicalLines(text) {
  const parts = text.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts.length;
}

async function measure() {
  const rows = new Map();
  for (const file of await filesUnder('.')) rows.set(file, physicalLines(await readFile(join(ROOT, file), 'utf8')));
  return rows;
}

export function sizeProblems(rows, baseline) {
  const ratchet = [];
  const oversized = [];
  for (const [file, recorded] of Object.entries(baseline)) {
    if (!rows.has(file)) {
      ratchet.push(`${file} is listed in ${BASELINE} but no longer exists`);
      continue;
    }
    const size = rows.get(file);
    if (size > recorded) ratchet.push(`${file} grew from the recorded ${recorded} to ${size} lines`);
    if (size < LIMIT) ratchet.push(`${file} is ${size} lines, below the ${LIMIT}-line baseline; remove it from ${BASELINE}`);
  }
  for (const [file, size] of rows) {
    if (baseline[file] !== undefined) continue;
    if (size >= LIMIT) oversized.push(`${file} is ${size} lines and not in ${BASELINE}`);
  }
  return { ratchet, oversized };
}

async function baselineOf() {
  const parsed = JSON.parse(await readFile(join(ROOT, BASELINE), 'utf8'));
  return parsed.files ?? {};
}

async function audit() {
  const rows = await measure();
  return { ...sizeProblems(rows, await baselineOf()), files: rows.size };
}

const CASES = [
  [
    'C148',
    async () => {
      const { ratchet, files } = await audit();
      if (ratchet.length > 0) throw new Error(`file-size baseline drift: ${ratchet.join(' | ')}`);
      return `${files} files stay at or below their recorded sizes`;
    },
  ],
  [
    'C149',
    async () => {
      const { oversized } = await audit();
      if (oversized.length > 0) throw new Error(`files at ${LIMIT} lines or more must be split: ${oversized.join(' | ')}`);
      return `every ${'.ts'}/${'.mjs'} file outside the baseline is under ${LIMIT} lines`;
    },
  ],
  [
    'C183',
    () => {
      const rows = new Map([
        ['src/big.ts', 1200],
        ['src/shrunk.ts', 800],
        ['src/new.ts', 1000],
        ['src/small.ts', 12],
      ]);
      const baseline = { 'src/big.ts': 1100, 'src/shrunk.ts': 1500, 'src/gone.ts': 2000 };
      const { ratchet, oversized } = sizeProblems(rows, baseline);
      if (ratchet.length !== 3)
        throw new Error(`growth, a shrunk entry and a vanished entry must all be reported, got ${ratchet.join(' | ')}`);
      if (!ratchet.some((entry) => entry.includes('grew from the recorded 1100 to 1200')))
        throw new Error(`growth must name both numbers, got ${ratchet.join(' | ')}`);
      if (!ratchet.some((entry) => entry.includes('remove it from')))
        throw new Error(`a shrunk entry must ask to be removed, got ${ratchet.join(' | ')}`);
      if (oversized.length !== 1 || !oversized[0].startsWith('src/new.ts is 1000 lines'))
        throw new Error(`a new file at the limit must be reported, got ${oversized.join(' | ')}`);
      const within = sizeProblems(
        new Map([
          ['src/big.ts', 1100],
          ['src/small.ts', 12],
        ]),
        { 'src/big.ts': 1100 },
      );
      if (within.ratchet.length !== 0 || within.oversized.length !== 0)
        throw new Error(`a file exactly at its recorded size must pass, got ${[...within.ratchet, ...within.oversized].join(' | ')}`);
      return 'growth, a shrunk baseline entry, a vanished entry and a new file at the limit are all caught; a file at its recorded size passes';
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
