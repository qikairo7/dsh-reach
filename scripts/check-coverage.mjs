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
const GROWTH_FLAG = '--allow-growth';
const INIT_FLAG = '--init';
const HELP_FLAG = '--help';
const GROWTH_KEY = 'growthReasons';
const CLIENT_ROOT = 'src/client/';
const CHILD_ENV = 'DSH_COVERAGE_CHILD';
const COLLECTORS = ['scripts/check-invariants.mjs', 'e2e/replay.mjs'];
const REPORT_FILES = 20;
const REPORT_LINES = 20;
const TAIL_LINES = 12;
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/u;

function helpText() {
  return [
    'check-coverage.mjs：把 src 下从未执行的行钉在基线里，只降不升。',
    '用法：node scripts/check-coverage.mjs [--write [--init | --allow-growth <理由>] | --help]',
    `不带参数时只采集并比对，C202 拿 scripts/coverage-baseline.json 逐行核对，任何不在基线里的从未执行行都让它失败；本门禁已强制，不再挂在观察名单里。`,
    `${RECORD_FLAG} 按本次采集重录基线。重录时若出现旧基线没有的从未执行行就拒绝写入并逐行打印；确实要增长时加 ${GROWTH_FLAG} "<理由>"，理由与日期记进 ${BASELINE_FILE} 顶部的 ${GROWTH_KEY} 数组，评审者在 diff 里看得见。基线变短不需要理由。基线文件不存在时首次记录必须加 ${INIT_FLAG}，否则拒绝，免得整份删掉绕过守卫。`,
    `${HELP_FLAG} 只打印本说明后退出。采集器是 ${COLLECTORS.join('、')}，收它们跑出来的 NODE_V8_COVERAGE 记录；pnpm e2e:ui、pnpm e2e:live、pnpm check:types、pnpm build 不计入。`,
    `排除 ${CLIENT_ROOT}：设置页源码只在 dist/client.js 里以构建产物运行，行覆盖采不到，行为由 scripts/check-ui-contract.mjs 的用例与 pnpm e2e:ui 守，所以基线里不再记这 8 个文件。`,
  ].join('\n');
}

const isGrowthReason = (entry) =>
  entry !== null &&
  typeof entry === 'object' &&
  !Array.isArray(entry) &&
  typeof entry.date === 'string' &&
  DATE_SHAPE.test(entry.date) &&
  typeof entry.reason === 'string' &&
  entry.reason.trim() !== '';

function parseBaseline(parsed) {
  ok(
    parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed),
    `${BASELINE_FILE} must map every src file to its never-executed line numbers`,
  );
  for (const [file, lines] of Object.entries(parsed)) {
    if (file === GROWTH_KEY) {
      ok(Array.isArray(lines) && lines.every(isGrowthReason), `${BASELINE_FILE} ${GROWTH_KEY} must list { date, reason } objects`);
      continue;
    }
    ok(
      Array.isArray(lines) && lines.every((line) => Number.isInteger(line) && line > 0),
      `${BASELINE_FILE} entry for ${file} must list positive line numbers`,
    );
  }
  return parsed;
}

function fileEntries(baseline) {
  const table = {};
  for (const [file, lines] of Object.entries(baseline)) {
    if (file !== GROWTH_KEY) table[file] = lines;
  }
  return table;
}

function growthReasonOf(argv) {
  const index = argv.indexOf(GROWTH_FLAG);
  if (index < 0) return null;
  const value = argv[index + 1];
  if (value === undefined || value.trim() === '' || value.startsWith('--')) {
    throw new Error(`${GROWTH_FLAG} requires a reason argument after it, for example ${GROWTH_FLAG} "new branch no case reaches yet"`);
  }
  return value.trim();
}

function growthGuard(before, table, reason, date) {
  const growth = unrecordedLines(fileEntries(before), table);
  const reasons = Array.isArray(before[GROWTH_KEY]) ? before[GROWTH_KEY] : [];
  if (growth.length === 0) return { growth, reasons, refused: false };
  if (reason === null) return { growth, reasons, refused: true };
  return { growth, reasons: [...reasons, { date, reason }], refused: false };
}

const needsInit = (before, init) => before === null && !init;

const unrecordedText = (count) =>
  `${count} file(s) hold never-executed lines that ${BASELINE_FILE} does not record; cover them with a case, or confirm they are only line shifts and record the growth with node scripts/check-coverage.mjs ${RECORD_FLAG} ${GROWTH_FLAG} "<reason>"`;

function rejected(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

async function baselineText(table, reasons) {
  const body = { [GROWTH_KEY]: reasons, ...table };
  return format(`${JSON.stringify(body, null, 2)}\n`, { parser: 'json', printWidth: 140, tabWidth: 2 });
}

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

async function readBaseline() {
  let text;
  try {
    text = await readFile(join(ROOT, BASELINE_FILE), 'utf8');
  } catch {
    throw new Error(`${BASELINE_FILE} is missing; record it with node scripts/check-coverage.mjs ${RECORD_FLAG}`);
  }
  return parseBaseline(JSON.parse(text));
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

function isClientFile(file) {
  return file.startsWith(CLIENT_ROOT);
}

async function sourceFiles() {
  const names = await readdir(SRC_ROOT, { recursive: true });
  return names
    .filter((name) => name.endsWith('.ts'))
    .map((name) => `src/${name.split(sep).join('/')}`)
    .filter((file) => !isClientFile(file))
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

async function recordBaseline(table, reason, init) {
  const before = await readFile(join(ROOT, BASELINE_FILE), 'utf8').then(
    (text) => parseBaseline(JSON.parse(text)),
    () => null,
  );
  if (needsInit(before, init)) {
    console.error(
      `refused to record ${BASELINE_FILE} from scratch: a full rebuild skips the growth guard, so it needs ${INIT_FLAG}; rerun with node scripts/check-coverage.mjs ${RECORD_FLAG} ${INIT_FLAG}`,
    );
    process.exitCode = 1;
    return;
  }
  if (before === null) {
    await writeFile(join(ROOT, BASELINE_FILE), await baselineText(table, []), 'utf8');
    console.log(`recorded ${BASELINE_FILE} from scratch with ${INIT_FLAG}: ${summaryOf(table)}`);
    return;
  }
  const { growth, reasons, refused } = growthGuard(before, table, reason, new Date().toLocaleDateString('en-CA'));
  if (growth.length > 0) {
    if (refused) {
      console.error(
        `refused to record ${BASELINE_FILE}: ${growth.length} file(s) hold never-executed lines the old baseline does not have, so the ratchet would loosen; cover them, or rerun with node scripts/check-coverage.mjs ${RECORD_FLAG} ${GROWTH_FLAG} "<reason>" after confirming they are line shifts or a branch that no case can reach yet`,
      );
      process.exitCode = 1;
      return;
    }
    console.log(`growing ${BASELINE_FILE} by ${growth.length} file(s), justified: ${reason}`);
  }
  await writeFile(join(ROOT, BASELINE_FILE), await baselineText(table, reasons), 'utf8');
  const rows = baselineDiff(fileEntries(before), table);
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
  const baseline = fileEntries(await readBaseline());
  ok(
    Object.keys(baseline).every((file) => !isClientFile(file)),
    `${BASELINE_FILE} must not record ${CLIENT_ROOT}`,
  );
  const reports = unrecordedLines(baseline, table);
  if (reports.length === 0) return `every never-executed line is in ${BASELINE_FILE}`;
  for (const row of formatReports(reports)) console.log(row);
  throw new Error(unrecordedText(reports.length));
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

invariant('C270', async () => {
  same(growthReasonOf([GROWTH_FLAG, 'new branch']), 'new branch', 'a reason argument must come back trimmed');
  for (const argv of [[GROWTH_FLAG], [GROWTH_FLAG, '--write'], [GROWTH_FLAG, '   ']]) {
    ok(rejected(growthReasonOf.bind(null, argv)), 'a missing, blank or flag-like reason must be rejected');
  }
  const reasons = [{ date: '2026-12-10', reason: 'new branch' }];
  const text = await baselineText({ 'src/a.ts': [3, 5] }, reasons);
  ok(text.startsWith(`{\n  "${GROWTH_KEY}": [`), `the growth reasons must sit at the top of ${BASELINE_FILE}`);
  ok(text.includes('"reason": "new branch"'), 'the recorded reason must be readable in the diff');
  same(JSON.parse(text), { [GROWTH_KEY]: reasons, 'src/a.ts': [3, 5] }, 'the recorded text must parse back into the same table');
  same(
    JSON.parse(await baselineText({ 'src/a.ts': [] }, [])),
    { [GROWTH_KEY]: [], 'src/a.ts': [] },
    'a baseline with nothing justified must still carry an empty reasons array',
  );
  return 'the growth reason is read from its own flag, a missing or blank value is rejected, and the baseline text keeps the reasons at the top';
});

invariant('C271', () => {
  const parsed = parseBaseline({ [GROWTH_KEY]: [{ date: '2026-12-10', reason: 'new branch' }], 'src/a.ts': [3] });
  same(fileEntries(parsed), { 'src/a.ts': [3] }, 'the growth reasons must never be read as a source file');
  const malformed = [{ [GROWTH_KEY]: 'no reason' }, { [GROWTH_KEY]: [{ date: '10/12/2026', reason: 'bad date' }] }, { 'src/a.ts': [0] }];
  for (const entry of malformed) {
    ok(rejected(parseBaseline.bind(null, entry)), 'a malformed baseline entry must be rejected');
  }
  return 'growth reasons parse as dated justifications, stay out of the source table, and malformed entries including a zero line are rejected';
});

invariant('C272', () => {
  const before = { [GROWTH_KEY]: [{ date: '2026-12-01', reason: 'older' }], 'src/a.ts': [4] };
  const grown = { 'src/a.ts': [4, 7], 'src/b.ts': [2] };
  const refused = growthGuard(before, grown, null, '2026-12-10');
  same(
    refused.growth,
    [
      { file: 'src/a.ts', lines: [7] },
      { file: 'src/b.ts', lines: [2] },
    ],
    'every line the old baseline lacks must be listed file by file',
  );
  ok(refused.refused === true, 'growth without a reason must be refused');
  const allowed = growthGuard(before, grown, 'new branch', '2026-12-10');
  ok(allowed.refused === false, 'growth with a reason must be allowed');
  same(
    allowed.reasons,
    [...before[GROWTH_KEY], { date: '2026-12-10', reason: 'new branch' }],
    'an allowed growth must append its dated reason after the older ones',
  );
  const shrunk = growthGuard(before, { 'src/a.ts': [] }, 'unused', '2026-12-10');
  same(shrunk.growth, [], 'a shorter list must not count as growth');
  same(shrunk.reasons, before[GROWTH_KEY], 'a reason handed in without growth must not be recorded');
  ok(shrunk.refused === false, 'shrinking must never be refused');
  return 'growth without a reason is refused while a justified growth is recorded with its date, and shrinking always passes';
});

invariant('C273', async () => {
  const files = await sourceFiles();
  ok(
    files.every((file) => !isClientFile(file)) && !isClientFile('src/clientExtra/page.ts') && files.includes('src/index.ts'),
    'the exclusion must be the src/client/ prefix while every other src file stays in',
  );
  return 'the settings page is left out by its exact prefix while the rest of src stays in';
});

invariant('C274', () => {
  ok(needsInit(null, false) && !needsInit(null, true), 'a deleted baseline needs --init while an existing one never does');
  return 'a deleted baseline can only be rebuilt with --init, and an existing baseline never needs it';
});

invariant('C275', () => {
  const text = unrecordedText(2);
  ok(text.includes('cover them') && text.includes(GROWTH_FLAG), 'the failure must name both ways out');
  return 'the C202 failure names both ways out: cover the lines, or record a justified growth';
});

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes(HELP_FLAG)) {
    console.log(helpText());
    return;
  }
  let reason;
  try {
    reason = growthReasonOf(argv);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  if ((reason !== null || argv.includes(INIT_FLAG)) && !argv.includes(RECORD_FLAG)) {
    console.error(`${GROWTH_FLAG} and ${INIT_FLAG} only apply together with ${RECORD_FLAG}`);
    process.exitCode = 2;
    return;
  }
  const { table, failures } = await currentCoverage();
  console.log(`coverage: ${summaryOf(table)}`);
  if (argv.includes(RECORD_FLAG)) {
    if (failures.length === 0) await recordBaseline(table, reason, argv.includes(INIT_FLAG));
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
