#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { format } from 'prettier';

import { lineOf, lineStarts, ok, same } from './gates-lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_ROOT = join(ROOT, 'src');
const BASELINE_FILE = 'scripts/coverage-baseline.json';
const RECORD_FLAG = '--write';
const CHILD_ENV = 'DSH_COVERAGE_CHILD';
const COLLECTORS = ['scripts/check-invariants.mjs', 'e2e/replay.mjs'];
const REPORT_FILES = 20;
const REPORT_LINES = 20;
const TAIL_LINES = 12;

function tailOf(text) {
  return text.split(/\r?\n/u).slice(-TAIL_LINES).join('\n');
}

function codeLinesOf(text) {
  return text.split('\n').flatMap((line, index) => (line.trim() === '' ? [] : [index + 1]));
}

function rangesOf(script) {
  const ranges = [];
  for (const fn of script.functions ?? []) ranges.push(...(fn.ranges ?? []));
  return ranges;
}

function segmentsOf(ranges) {
  const sorted = [...ranges]
    .filter((range) => range.endOffset > range.startOffset)
    .sort((left, right) => left.startOffset - right.startOffset || right.endOffset - left.endOffset);
  const segments = [];
  const stack = [];
  const emit = (startOffset, endOffset, count) => {
    if (endOffset > startOffset) segments.push({ startOffset, endOffset, count });
  };
  const close = () => {
    const done = stack.pop();
    emit(done.cursor, done.endOffset, done.count);
    if (stack.length > 0) stack[stack.length - 1].cursor = done.endOffset;
  };
  for (const range of sorted) {
    while (stack.length > 0 && stack[stack.length - 1].endOffset <= range.startOffset) close();
    if (stack.length > 0) {
      const parent = stack[stack.length - 1];
      emit(parent.cursor, range.startOffset, parent.count);
      parent.cursor = range.startOffset;
    }
    stack.push({ endOffset: range.endOffset, count: range.count, cursor: range.startOffset });
  }
  while (stack.length > 0) close();
  return segments;
}

function executedLinesOf(source, scripts) {
  const starts = lineStarts(source);
  const executed = new Set();
  const lastOffset = Math.max(source.length - 1, 0);
  for (const script of scripts) {
    for (const segment of segmentsOf(rangesOf(script))) {
      if (segment.count <= 0) continue;
      const from = Math.min(segment.startOffset, lastOffset);
      const to = Math.min(segment.endOffset - 1, lastOffset);
      if (to < from) continue;
      for (let line = lineOf(starts, from); line <= lineOf(starts, to); line += 1) executed.add(line);
    }
  }
  return executed;
}

function neverExecutedLines(source, scripts) {
  const executed = executedLinesOf(source, scripts);
  return codeLinesOf(source).filter((line) => !executed.has(line));
}

function unrecordedLines(baseline, table) {
  const found = [];
  for (const [file, lines] of Object.entries(table)) {
    const recorded = new Set(baseline[file] ?? []);
    const fresh = lines.filter((line) => !recorded.has(line));
    if (fresh.length > 0) found.push({ file, lines: fresh });
  }
  return found;
}

function formatReports(reports) {
  const rows = [];
  for (const { file, lines } of reports.slice(0, REPORT_FILES)) {
    rows.push(`  ${file}: ${lineListOf(lines)}`);
  }
  if (reports.length > REPORT_FILES) rows.push(`  ... (+${reports.length - REPORT_FILES} more file(s))`);
  return rows;
}

function lineListOf(lines) {
  const shown = lines.slice(0, REPORT_LINES).join(',');
  return lines.length > REPORT_LINES ? `${shown},... (+${lines.length - REPORT_LINES} more)` : shown;
}

function baselineDiff(before, after) {
  const rows = [];
  const files = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  for (const file of files) {
    if (!(file in after)) {
      rows.push(`  ${file}: dropped`);
      continue;
    }
    const was = new Set(before[file] ?? []);
    const now = new Set(after[file]);
    const added = [...now].filter((line) => !was.has(line)).sort((left, right) => left - right);
    const removed = [...was].filter((line) => !now.has(line)).sort((left, right) => left - right);
    const parts = [];
    if (!(file in before)) parts.push('file added');
    if (added.length > 0) parts.push(`never-executed lines added ${lineListOf(added)}`);
    if (removed.length > 0) parts.push(`never-executed lines removed ${lineListOf(removed)}`);
    if (parts.length > 0) rows.push(`  ${file}: ${parts.join('; ')}`);
  }
  return rows;
}

function parseBaseline(parsed) {
  ok(
    parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed),
    `${BASELINE_FILE} must map every src file to its never-executed line numbers`,
  );
  for (const [file, lines] of Object.entries(parsed)) {
    ok(
      Array.isArray(lines) && lines.every((line) => Number.isInteger(line) && line > 0),
      `${BASELINE_FILE} entry for ${file} must list positive line numbers`,
    );
  }
  return parsed;
}

async function readBaseline() {
  let text;
  try {
    text = await readFile(join(ROOT, BASELINE_FILE), 'utf8');
  } catch {
    throw new Error(`${BASELINE_FILE} is missing; record it with node scripts/check-coverage.mjs ${RECORD_FLAG}`);
  }
  return parseBaseline(JSON.parse(text));
}

async function baselineOrEmpty() {
  try {
    return await readBaseline();
  } catch {
    return {};
  }
}

function runCollector(script, environment) {
  return new Promise((settle, fail) => {
    const child = spawn(process.execPath, [join(ROOT, script)], { cwd: ROOT, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (output += chunk));
    child.on('error', fail);
    child.on('close', (code) => settle({ code: code ?? -1, output }));
  });
}

async function readRecords(dir) {
  const records = new Map();
  for (const name of await readdir(dir)) {
    let parsed;
    try {
      parsed = JSON.parse(await readFile(join(dir, name), 'utf8'));
    } catch {
      continue;
    }
    for (const script of parsed.result ?? []) {
      if (typeof script.url !== 'string' || !script.url.startsWith('file:')) continue;
      const path = fileURLToPath(script.url);
      if (!path.endsWith('.ts') || !path.startsWith(`${SRC_ROOT}${sep}`)) continue;
      const file = relative(ROOT, path).split(sep).join('/');
      records.set(file, [...(records.get(file) ?? []), script]);
    }
  }
  return records;
}

async function collect() {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-reach-coverage-'));
  const environment = { ...process.env, NODE_V8_COVERAGE: dir, [CHILD_ENV]: '1' };
  try {
    const failures = [];
    for (const script of COLLECTORS) {
      const { code, output } = await runCollector(script, environment);
      if (code !== 0) failures.push({ script, code, output });
    }
    const records = await readRecords(dir);
    if (records.size === 0) throw new Error(`no src/*.ts coverage was recorded under NODE_V8_COVERAGE, so the map would be empty`);
    return { records, failures };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function sourceFiles() {
  const names = await readdir(SRC_ROOT, { recursive: true });
  return names
    .filter((name) => name.endsWith('.ts'))
    .map((name) => `src/${name.split(sep).join('/')}`)
    .sort();
}

async function currentCoverage() {
  const { records, failures } = await collect();
  const table = {};
  for (const file of await sourceFiles()) {
    const source = await readFile(join(ROOT, file), 'utf8');
    table[file] = neverExecutedLines(source, records.get(file) ?? []);
  }
  return { table, failures };
}

function summaryOf(table) {
  const files = Object.keys(table);
  const touched = files.filter((file) => table[file].length > 0);
  const total = touched.reduce((sum, file) => sum + table[file].length, 0);
  return `${files.length} src file(s), ${total} never-executed line(s) in ${touched.length} file(s)`;
}

async function recordBaseline(table) {
  const before = await baselineOrEmpty();
  const text = await format(`${JSON.stringify(table, null, 2)}\n`, { parser: 'json', printWidth: 140, tabWidth: 2 });
  await writeFile(join(ROOT, BASELINE_FILE), text, 'utf8');
  const rows = baselineDiff(before, table);
  console.log(`recorded ${BASELINE_FILE}: ${rows.length === 0 ? 'no change' : `${rows.length} change(s)`}`);
  for (const row of rows) console.log(row);
}

const CASES = [];
const invariant = (id, body) => CASES.push({ id, body });

invariant('C202', async ({ table, failures }) => {
  if (failures.length > 0) {
    for (const failure of failures) {
      for (const line of tailOf(failure.output).split('\n')) console.log(`  | ${line}`);
    }
    throw new Error(
      `${failures.map((failure) => `${failure.script} exited ${String(failure.code)}`).join(', ')} while recording coverage, so ${BASELINE_FILE} cannot be compared`,
    );
  }
  const reports = unrecordedLines(await readBaseline(), table);
  if (reports.length === 0) return `every never-executed line is in ${BASELINE_FILE}`;
  for (const row of formatReports(reports)) console.log(row);
  throw new Error(
    `${reports.length} file(s) hold never-executed lines that ${BASELINE_FILE} does not record; read them, then re-record with node scripts/check-coverage.mjs ${RECORD_FLAG}`,
  );
});

invariant('C203', () => {
  const source = Array.from({ length: 12 }, (_, index) => `statement ${index + 1};`).join('\n');
  const lines = source.split('\n');
  const innerStart = lines.slice(0, 4).join('\n').length + 1;
  const innerEnd = lines.slice(0, 6).join('\n').length + 1;
  const scripts = [
    {
      functions: [
        {
          ranges: [
            { startOffset: 0, endOffset: source.length, count: 1 },
            { startOffset: innerStart, endOffset: innerEnd, count: 0 },
          ],
        },
      ],
    },
  ];
  same(neverExecutedLines(source, scripts), [5, 6], 'a never-executed block inside an executed function must keep its own zero count');
  same(
    segmentsOf([{ startOffset: 0, endOffset: 9, count: 4 }]),
    [{ startOffset: 0, endOffset: 9, count: 4 }],
    'a lone range must stay whole',
  );
  const holes = segmentsOf([
    { startOffset: 0, endOffset: 9, count: 4 },
    { startOffset: 2, endOffset: 4, count: 0 },
    { startOffset: 6, endOffset: 8, count: 2 },
  ]);
  same(
    holes,
    [
      { startOffset: 0, endOffset: 2, count: 4 },
      { startOffset: 2, endOffset: 4, count: 0 },
      { startOffset: 4, endOffset: 6, count: 4 },
      { startOffset: 6, endOffset: 8, count: 2 },
      { startOffset: 8, endOffset: 9, count: 4 },
    ],
    'an executed range must be split around its nested blocks and resume after each one',
  );
  return 'nested blocks override the enclosing count, and the enclosing range resumes between and after them';
});

invariant('C204', () => {
  same(
    unrecordedLines({ 'src/a.ts': [2, 3], 'src/b.ts': [] }, { 'src/a.ts': [2, 3, 9], 'src/b.ts': [4], 'src/c.ts': [7] }),
    [
      { file: 'src/a.ts', lines: [9] },
      { file: 'src/b.ts', lines: [4] },
      { file: 'src/c.ts', lines: [7] },
    ],
    'a fresh line, a fresh file and a fresh line in a fully executed file must all surface',
  );
  same(unrecordedLines({ 'src/a.ts': [2, 3] }, { 'src/a.ts': [2], 'src/b.ts': [] }), [], 'recorded lines and clean files must stay quiet');
  const long = formatReports([{ file: 'src/a.ts', lines: Array.from({ length: 27 }, (_, index) => index + 1) }]);
  ok(long.length === 1 && long[0].includes('(+7 more)'), `a long line list must be cut, got ${long.join(' | ')}`);
  same(formatReports([{ file: 'src/a.ts', lines: [1] }]), ['  src/a.ts: 1'], 'one line must be printed as one row');
  return 'a fresh line, a fresh file and a crowded list are reported; recorded lines and clean files stay quiet';
});

async function main() {
  const { table, failures } = await currentCoverage();
  console.log(`coverage: ${summaryOf(table)}`);
  if (process.argv.includes(RECORD_FLAG)) {
    if (failures.length === 0) await recordBaseline(table);
    else console.log(`not recording ${BASELINE_FILE}: a coverage run failed, see C202`);
  }
  let passed = 0;
  let failed = 0;
  for (const { id, body } of CASES) {
    try {
      const detail = await body({ table, failures });
      passed += 1;
      console.log(`${id} ok: ${detail}`);
    } catch (error) {
      failed += 1;
      console.log(`${id} FAIL: ${String(error?.message ?? error).split('\n')[0]}`);
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped 0`);
  if (failed > 0) process.exitCode = 1;
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (process.env[CHILD_ENV] === '1') {
  console.log('coverage: skipped, this run already records coverage for an outer check');
  console.log(`passed 0 / failed 0 / skipped ${String(CASES.length)}`);
} else if (isMain) await main();
