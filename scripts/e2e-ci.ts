import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverageThresholdProblems, mergeCoverageSnapshots, writeCoverageReports, type CoverageSnapshot } from './check-coverage.ts';
import { captureChild, e2eCli, runChild } from './e2e-cli.ts';
import { acceptsPartition } from './e2e-ci-policy.ts';
import { combineLogicAndRender, printMergedSummary } from './e2e-report.ts';
import { logicSelectionArgs, type ListedPair } from './e2e-selection.ts';
import { workspaceDigest } from './workspace-state.ts';

type Selection = { file: string; target: 'logic' | 'desktop'; titlePath: string[] };
type Part = { tests: Selection[]; load: number };
const timingFile = new URL('../config/e2e-timings.json', import.meta.url);

function identity(test: Selection) {
  return JSON.stringify([test.target, test.file, test.titlePath]);
}

function selection(pair: ListedPair): Selection {
  if (
    (pair.target !== 'logic' && pair.target !== 'desktop') ||
    typeof pair.file !== 'string' ||
    !/^tests\/[\w./-]+\.e2e\.ts$/u.test(pair.file) ||
    pair.file.includes('..') ||
    !Array.isArray(pair.titlePath) ||
    !pair.titlePath.length ||
    !pair.titlePath.every((title) => typeof title === 'string')
  )
    throw new Error('Invalid E2E test identity');
  return { file: pair.file, target: pair.target, titlePath: pair.titlePath };
}

function distribute(tests: Selection[], count: number) {
  const parts: Part[] = Array.from({ length: count }, () => ({ load: 0, tests: [] }));
  const desktop = tests.some((test) => test.target === 'desktop') ? positive(process.env.DESKTOP_PARTS) : 0;
  if (desktop >= count) throw new Error('No partition available for logic tests');
  const history: Record<string, number> = JSON.parse(readFileSync(timingFile, 'utf8')).files;
  const groups = Map.groupBy(tests, (test) => test.target + '::' + test.file);
  const weight = (file: string) => {
    const value = history[file] ?? 1000;
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid E2E timing');
    return value;
  };
  for (const [file, group] of [...groups].sort(([a], [b]) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))) {
    const available = group[0].target === 'desktop' ? parts.slice(0, desktop) : parts.slice(desktop);
    const part = available.reduce((a, b) => (a.load <= b.load ? a : b));
    part.load += weight(file);
    part.tests.push(...group);
  }
  return parts;
}

function positive(value: string | undefined) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result <= 0) throw new Error('Invalid CI run or partition');
  return result;
}

async function plan() {
  const scope = process.env.PLAN;
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 15000 }).trim();
  if (!/^[a-f0-9]{40}$/u.test(head) || head !== process.env.TARGET_SHA) throw new Error('Unexpected E2E revision');
  const count = positive(process.env.PART_COUNT);
  if (count < 2 || count > 8) throw new Error('Unexpected partition count');
  const args: string[] = [];
  if (scope === 'logic') args.push('--target', 'logic');
  else if (scope === 'incremental') {
    const base = process.env.CHANGED_SINCE;
    if (!base || !/^[0-9a-f]{40}$/u.test(base)) throw new Error('Missing incremental base');
    args.push('--changed-since', base);
  } else if (scope !== 'full') throw new Error('Unknown E2E plan');
  const tests = await listTests(args);
  const keys = tests.map(identity).sort();
  if (!keys.length || keys.length !== new Set(keys).size) throw new Error('Empty or duplicate E2E selection');
  if (scope === 'full' && (!tests.some((t) => t.target === 'desktop') || !tests.some((t) => t.target === 'logic')))
    throw new Error('Full E2E needs both targets');
  const run = positive(process.env.GITHUB_RUN_ID);
  const attempt = positive(process.env.GITHUB_RUN_ATTEMPT);
  const parts = distribute(tests, count);
  const digest = createHash('sha256')
    .update(JSON.stringify({ head, run, attempt, scope, args, assigned: parts.map((part) => part.tests.map(identity).sort()) }))
    .update(readFileSync(timingFile))
    .digest('hex');
  return { parts, args, digest, head, scope };
}

type Plan = Awaited<ReturnType<typeof plan>>;

async function listTests(args: string[]) {
  const result = await captureChild(process.execPath, [e2eCli, 'list', ...args, '--reporter', 'json'], process.env);
  if (result.code !== 0) throw new Error('E2E selection failed');
  const pairs: ListedPair[] = JSON.parse(result.stdout).pairs;
  return pairs.filter((pair) => pair.kind === 'test' && pair.disposition === 'run').map(selection);
}

async function requiresCoverage(layout: Plan) {
  if (layout.scope !== 'incremental') return layout.scope === 'full';
  const all = (await listTests([])).map(identity).sort();
  const selected = layout.parts.flatMap((part) => part.tests.map(identity)).sort();
  return JSON.stringify(all) === JSON.stringify(selected);
}

function validateReport(path: string, tests: Selection[], head: string) {
  const document = JSON.parse(readFileSync(path, 'utf8'));
  const run = document.run;
  if (run.vcs?.commit !== head || run.status !== 'passed' || run.exitCode !== 0 || run.errors.length !== 0)
    throw new Error('Missing or unsuccessful E2E report for the requested revision');
  if (run.summary.discovered !== run.results.length || run.usage.discoveredResults !== run.results.length)
    throw new Error('Inconsistent E2E discovery counts');
  for (const value of Object.values(run.usage)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Invalid E2E usage');
  }
  for (const row of run.results) {
    if (typeof row.testId !== 'string' || !row.testId || typeof row.selected !== 'boolean') throw new Error('Invalid E2E result identity');
    if (!row.selected && (row.status !== 'skipped' || row.attempts.length !== 0)) throw new Error('Unexpected unselected E2E result');
  }
  const rows = run.results.filter((row: { selected: boolean }) => row.selected);
  const actual = rows
    .map((row: ListedPair & { targetId: string; status: string }) => {
      if (row.status !== 'passed') throw new Error('Unexpected E2E status');
      return identity(selection({ ...row, target: row.targetId }));
    })
    .sort();
  const { selected, executed, passed, failed, skipped, flaky, interrupted } = run.summary;
  if (
    ![selected, executed, passed].every((n) => n === tests.length) ||
    ![failed, skipped, flaky, interrupted].every((n) => n === 0) ||
    JSON.stringify(actual) !== JSON.stringify(tests.map(identity).sort())
  )
    throw new Error('E2E report differs from the planned tests');
  return run;
}

async function execute(layout: Plan) {
  const number = positive(process.env.PART);
  const part = layout.parts[number - 1];
  if (!part) throw new Error('Unplanned E2E partition');
  const tests = part.tests;
  const inputBefore = workspaceDigest();
  if (tests.length) {
    const desktop = tests[0].target === 'desktop';
    const args = [fileURLToPath(new URL('./e2e-run.ts', import.meta.url)), '--strict-cache', '--no-coverage-gate', '--reporter', 'junit'];
    const files = logicSelectionArgs(tests, []);
    if (desktop) args.push('--target', 'desktop', ...files, ...layout.args);
    else {
      mkdirSync('.e2e', { recursive: true });
      copyFileSync(timingFile, '.e2e/logic-timings.json');
      args.push('--target', 'logic', '--workers', '3', '--timings', '.e2e/logic-timings.json', ...files);
      if (layout.scope === 'incremental') args.push(...layout.args);
    }
    console.log('Part %d: %d %s tests', number, tests.length, tests[0].target);
    const code = await runChild(process.execPath, args, {
      ...process.env,
      ...(process.env.TARGET_SHA === undefined ? {} : { GITHUB_SHA: process.env.TARGET_SHA }),
      DSH_E2E_CI_DIGEST: layout.digest,
    });
    if (code !== 0) {
      mkdirSync('.e2e', { recursive: true });
      writeFileSync(
        '.e2e/part.json',
        JSON.stringify({ number, digest: layout.digest, tests: tests.length, inputDigest: inputBefore, status: 'failed', exitCode: code }),
      );
      throw new Error('E2E partition failed: ' + number);
    }
    validateReport('.e2e/run/report.json', tests, layout.head);
  }
  const inputDigest = workspaceDigest();
  if (inputDigest !== inputBefore) throw new Error('E2E partition inputs changed during execution');
  mkdirSync('.e2e', { recursive: true });
  writeFileSync('.e2e/part.json', JSON.stringify({ number, digest: layout.digest, tests: tests.length, inputDigest }));
}

function mergeLogs(directory: string, index: number) {
  const logs = readdirSync(directory).filter((name) => /^network(?:-logic|-w\d+)?\.jsonl$/u.test(name));
  if (!logs.includes('network-logic.jsonl') || !logs.includes('network.jsonl')) throw new Error('Missing network log');
  for (const name of logs) {
    const path = join(directory, name);
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/u)) {
      if (line && JSON.parse(line).kind === 'external') throw new Error('Forbidden external request');
    }
    const output = index === 0 ? name : name.replace('network', 'network-part' + (index + 1));
    copyFileSync(path, join('.e2e', output));
  }
  const host = join(directory, 'logs');
  if (existsSync(host)) {
    mkdirSync('.e2e/logs', { recursive: true });
    for (const name of readdirSync(host).filter((item) => /^host-[\w.-]+\.log$/u.test(item))) {
      copyFileSync(join(host, name), join('.e2e/logs', name.replace('host-', 'host-part' + (index + 1) + '-')));
    }
  }
}

async function merge(layout: Plan) {
  const input = resolve('.e2e/incoming');
  const dirs = readdirSync(input);
  if (dirs.length !== layout.parts.length) throw new Error('Missing or extra E2E partition');
  const reports: string[] = [];
  const reportNumbers: number[] = [];
  const snapshots: CoverageSnapshot[] = [];
  const metadata = [];
  const runDir = resolve('.e2e/run');
  if (existsSync(runDir)) throw new Error('E2E merge needs a clean output directory');
  const mergeInputDigest = workspaceDigest();
  for (const [index, part] of layout.parts.entries()) {
    const name = 'part-' + process.env.GITHUB_RUN_ID + '-' + process.env.GITHUB_RUN_ATTEMPT + '-' + (index + 1);
    if (!dirs.includes(name)) throw new Error('Unexpected E2E partition: ' + name);
    const dir = join(input, name);
    const record = JSON.parse(readFileSync(join(dir, 'part.json'), 'utf8'));
    if (
      !acceptsPartition(
        record.digest === layout.digest,
        record.number === index + 1,
        record.tests === part.tests.length && record.inputDigest === mergeInputDigest,
      )
    )
      throw new Error('Stale E2E partition');
    if (!part.tests.length) continue;
    const report = join(dir, 'run');
    const path = join(report, 'report.json');
    const { changes, filters, usage, summary } = validateReport(path, part.tests, layout.head);
    metadata.push({ part: index + 1, changes, filters, usage, summary });
    mergeLogs(dir, index);
    reports.push(report);
    reportNumbers.push(index + 1);
    snapshots.push({ path: join(dir, 'coverage-part.json'), head: layout.head, digest: layout.digest, number: index + 1 });
  }
  const [first, ...others] = reports;
  if (!first) throw new Error('No E2E reports');
  const coverage = mergeCoverageSnapshots(process.cwd(), snapshots);
  writeCoverageReports('.e2e/coverage', coverage);
  cpSync(first, runDir, { recursive: true });
  writeFileSync(join(runDir, 'partitions.json'), JSON.stringify(metadata));
  await combineLogicAndRender(runDir, others, true, true, reportNumbers.slice(1));
  validateReport(
    join(runDir, 'report.json'),
    layout.parts.flatMap((part) => part.tests),
    layout.head,
  );
  printMergedSummary(runDir);
  const fullCoverage = await requiresCoverage(layout);
  if (fullCoverage) {
    const problems = coverageThresholdProblems(coverage.summary, coverage.total, coverage.allSummary);
    if (problems.length) throw new Error('Coverage gate failed:\n' + problems.join('\n'));
  }
  if (workspaceDigest() !== mergeInputDigest) throw new Error('E2E merge inputs changed during execution');
  const inputDigest = mergeInputDigest;
  const mergedReport = JSON.parse(readFileSync(join(runDir, 'report.json'), 'utf8'));
  const coverageDigest = createHash('sha256').update(readFileSync('.e2e/coverage/summary.json')).digest('hex');
  const verification = {
    schema: 'dsh-e2e-run-v1',
    id: randomUUID(),
    coverage: true,
    coverageGate: layout.scope === 'full' || (layout.scope === 'incremental' && fullCoverage),
    startedAt: mergedReport.run.startedAt,
    finishedAt: mergedReport.run.finishedAt,
    inputDigest,
    inputAfter: inputDigest,
    unchanged: true,
    exitCode: 0,
    reportId: mergedReport.run.id,
    coverageDigest,
  };
  mergedReport.run.wrapperId = verification.id;
  writeFileSync(join(runDir, 'report.json'), JSON.stringify(mergedReport, null, 2), 'utf8');
  writeFileSync(join(runDir, 'verification.json'), JSON.stringify(verification, null, 2) + '\n', 'utf8');
}

const layout = await plan();
switch (process.argv[2]) {
  case 'run':
    await execute(layout);
    break;
  case 'merge':
    await merge(layout);
    break;
  case 'plan':
    console.log(
      JSON.stringify(layout.parts.map(({ tests, load }) => ({ tests: tests.length, load, files: [...new Set(tests.map((t) => t.file))] }))),
    );
    break;
  default:
    throw new Error('Expected E2E run, merge or plan');
}
