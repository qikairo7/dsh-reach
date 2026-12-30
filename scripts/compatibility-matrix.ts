#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DSH_COMPATIBILITY_VERSIONS } from '../config/compatibility.ts';
import { workspaceDigest } from './workspace-state.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SHA = /^[0-9a-f]{40}$/u;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const PRESETS = ['standard', 'ptc'] as const;
const SUITES = {
  standard: { 'tests/settings.e2e.ts': 3, 'tests/web-tools.e2e.ts': 3, 'tests/web-preset.e2e.ts': 1 },
  ptc: { 'tests/settings.e2e.ts': 3, 'tests/web-preset.e2e.ts': 1 },
} as const;
const OPTIONS = {
  plan: { required: ['repository', 'run-id', 'attempt', 'sha'], optional: [] },
  record: {
    required: ['repository', 'run-id', 'attempt', 'sha', 'version', 'job-name', 'standard', 'ptc'],
    optional: ['output'],
  },
  summarize: {
    required: ['repository', 'run-id', 'attempt', 'sha', 'results', 'plan-result', 'matrix-result', 'output'],
    optional: [],
  },
  report: { required: ['repository', 'run-id', 'attempt', 'sha', 'summary'], optional: ['report-dir'] },
} as const;
const COMMANDS = ['plan', 'record', 'summarize', 'report'] as const;
const JOB_RESULTS = ['success', 'failure', 'cancelled', 'skipped'];

type Command = (typeof COMMANDS)[number];
type Preset = (typeof PRESETS)[number];
type Status = 'passed' | 'failed' | 'cancelled';
type Counts = Record<'selected' | 'passed' | 'failed' | 'interrupted' | 'flaky' | 'skipped', number>;
type PresetResult = { counts: Counts; tests: string[] };
type Result = {
  version: 1;
  repository: string;
  runId: number;
  attempt: number;
  sha: string;
  versionExpected: string;
  actualVersion?: string;
  jobName: string;
  status: Status;
  error?: string;
  presets: Record<Preset, PresetResult>;
};
type Identity = { repository: string; runId: number; attempt: number; sha: string };

function parseArguments() {
  const command = process.argv[2];
  if (!command || !(COMMANDS as readonly string[]).includes(command)) throw new Error('Expected plan, record, summarize or report');
  const spec = OPTIONS[command as Command];
  const allowed = new Set<string>([...spec.required, ...spec.optional]);
  const values = new Map<string, string>();
  const args = process.argv.slice(3);
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] as string;
    if (!token.startsWith('--') || token.length <= 2) throw new Error('Unexpected argument');
    const name = token.slice(2);
    if (!allowed.has(name)) throw new Error('Invalid option --' + name);
    if (values.has(name)) throw new Error('Duplicate option --' + name);
    const value = args[index + 1];
    if (value === undefined || value === '' || value.startsWith('--')) throw new Error('Missing value for --' + name);
    values.set(name, value);
    index += 1;
  }
  for (const name of spec.required) if (!values.has(name)) throw new Error('Missing option --' + name);
  return { command: command as Command, values };
}

function text(values: Map<string, string>, name: string) {
  const value = values.get(name);
  if (value === undefined) throw new Error('Missing option --' + name);
  return value;
}

function integer(value: string, label: string) {
  if (!/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid ' + label);
  return Number(value);
}

function repository(value: string) {
  if (!REPOSITORY.test(value) || value.split('/').some((part) => part === '.' || part === '..')) throw new Error('Invalid repository');
  return value;
}

function revision(value: string) {
  if (!SHA.test(value)) throw new Error('Invalid compatibility SHA');
  return value;
}

function identity(values: Map<string, string>): Identity {
  return {
    repository: repository(text(values, 'repository')),
    runId: integer(text(values, 'run-id'), 'run id'),
    attempt: integer(text(values, 'attempt'), 'run attempt'),
    sha: revision(text(values, 'sha')),
  };
}

function readJson(path: string, limit = 1024 * 1024): unknown {
  const textValue = readFileSync(path, 'utf8');
  if (Buffer.byteLength(textValue) > limit) throw new Error('Compatibility result is too large');
  return JSON.parse(textValue);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid compatibility object');
  return value as Record<string, unknown>;
}

function count(value: unknown, label: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid ' + label);
  return value;
}

function counts(value: unknown): Counts {
  const summary = object(value);
  return Object.fromEntries(
    (['selected', 'passed', 'failed', 'interrupted', 'flaky', 'skipped'] as const).map((key) => [key, count(summary[key], key)]),
  ) as Counts;
}

function testLocations(value: unknown, selected: number): string[] {
  if (!Array.isArray(value) || value.some((test) => typeof test !== 'string')) throw new Error('Invalid preset test locations');
  const tests = value as string[];
  if (
    tests.length !== selected ||
    new Set(tests).size !== tests.length ||
    tests.some((test) => !/^tests\/[\w./-]+\.e2e\.ts:[1-9]\d*$/u.test(test) || test.includes('..'))
  )
    throw new Error('Incomplete preset test locations');
  return tests;
}

function presetResult(preset: Preset, entry: unknown): PresetResult {
  const value = object(entry);
  const result = counts(value.counts);
  if (!result.selected || result.passed !== result.selected || result.failed || result.interrupted || result.flaky || result.skipped)
    throw new Error('Incomplete ' + preset + ' preset evidence');
  const tests = testLocations(value.tests, result.selected);
  const names = [...new Set(tests.map((test) => test.slice(0, test.lastIndexOf(':'))))];
  const suites = Object.entries(SUITES[preset]);
  if (names.length !== suites.length || suites.some(([file]) => !names.includes(file)))
    throw new Error('Missing compatibility suite evidence');
  if (suites.some(([file, required]) => tests.filter((test) => test.slice(0, test.lastIndexOf(':')) === file).length !== required))
    throw new Error('Incomplete compatibility suite test evidence');
  return { counts: result, tests };
}

function suiteReport(path: string, preset: Preset, sha: string, digest: string): PresetResult {
  const file = join(path, 'report.json');
  if (!existsSync(file)) throw new Error('Missing ' + preset + ' preset report');
  const run = object(object(readJson(file, 16 * 1024 * 1024)).run);
  if (run.status !== 'passed' || run.exitCode !== 0) throw new Error('Incomplete ' + preset + ' preset report');
  const vcs = object(run.vcs);
  if (vcs.commit !== sha) throw new Error('Stale ' + preset + ' preset report');
  const metadataFile = join(path, 'verification.json');
  if (!existsSync(metadataFile)) throw new Error('Missing ' + preset + ' preset verification');
  const verification = object(readJson(metadataFile));
  if (
    verification.schema !== 'dsh-e2e-run-v1' ||
    typeof verification.id !== 'string' ||
    verification.id.length === 0 ||
    typeof run.id !== 'string' ||
    run.id.length === 0 ||
    verification.reportId !== run.id ||
    verification.exitCode !== 0 ||
    verification.unchanged !== true ||
    verification.coverage !== false ||
    verification.coverageGate !== false ||
    verification.coverageDigest !== undefined ||
    typeof verification.inputDigest !== 'string' ||
    typeof verification.inputAfter !== 'string' ||
    verification.inputDigest !== verification.inputAfter ||
    verification.inputAfter !== digest
  )
    throw new Error('Stale or incomplete ' + preset + ' preset verification');
  const result = counts(run.summary);
  if (!result.selected || result.passed !== result.selected || result.failed || result.interrupted || result.flaky || result.skipped)
    throw new Error('Incomplete ' + preset + ' preset report');
  if (!Array.isArray(run.results)) throw new Error('Missing preset test results');
  const tests: string[] = [];
  for (const value of run.results) {
    const row = object(value);
    if (row.selected !== true) continue;
    if (row.status !== 'passed') throw new Error('Unexpected preset test status');
    const source = object(row.source);
    tests.push(String(source.file) + ':' + String(source.line));
  }
  return presetResult(preset, { counts: result, tests });
}

function cleanError(value: unknown) {
  const candidate = value instanceof Error ? value.message : 'Compatibility command failed';
  const allowed = /^(?:Compatibility|DSH|Expected|Invalid|Incomplete|Missing|Unexpected|Duplicate|Stale)[ -]/u.test(candidate);
  const textValue = allowed ? candidate : 'Compatibility command failed';
  const clean = textValue
    .replace(/https?:\/\/\S+/gu, '[url]')
    .replace(/(?:[A-Za-z]:[\\/]|\\\\[^\\/\s"'<>]+[\\/]|\/(?:Users|home|tmp|root|opt|var)\/|\/[a-z]\/Users\/)[^\s"'<>]+/giu, '[path]');
  return clean.slice(0, 2000);
}

function temporary(file: string) {
  return resolve(process.env.RUNNER_TEMP ?? process.cwd(), file);
}

function jobName(version: string) {
  return 'compatibility-runs (' + version + ')';
}

function hostVersion() {
  const options = { encoding: 'utf8', timeout: 15000, windowsHide: true } as const;
  if (process.platform !== 'win32') return execFileSync('dsh', ['--version'], options).trim();
  for (const directory of (process.env.PATH ?? '').split(';')) {
    const root = directory.trim().replace(/^"|"$/gu, '');
    if (!root) continue;
    for (const name of ['dsh.exe', 'dsh.cmd', 'dsh.bat']) {
      const file = join(root, name);
      if (!existsSync(file)) continue;
      if (name === 'dsh.exe') return execFileSync(file, ['--version'], options).trim();
      const entry = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
      if (existsSync(entry)) return execFileSync(process.execPath, [entry, '--version'], options).trim();
      throw new Error('Missing dsh JavaScript entry beside ' + name);
    }
  }
  throw new Error('Missing dsh host command');
}

function record(values: Map<string, string>) {
  const subject = identity(values);
  const expected = text(values, 'version');
  if (!VERSION.test(expected)) throw new Error('Invalid DSH version');
  const expectedJob = jobName(expected);
  if (text(values, 'job-name') !== expectedJob) throw new Error('Invalid compatibility job name');
  const result: Result = {
    version: 1,
    ...subject,
    versionExpected: expected,
    jobName: expectedJob,
    status: 'failed',
    presets: {} as Result['presets'],
  };
  try {
    const actual = hostVersion();
    result.actualVersion = actual;
    if (actual !== expected) throw new Error('Expected DSH ' + expected + ', got ' + actual);
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', timeout: 10000, windowsHide: true }).trim();
    if (head !== subject.sha) throw new Error('Compatibility HEAD does not match the matrix SHA');
    const digest = workspaceDigest(ROOT);
    for (const preset of PRESETS) result.presets[preset] = suiteReport(text(values, preset), preset, subject.sha, digest);
    result.status = 'passed';
  } catch (error) {
    result.error = cleanError(error);
  }
  writeFileSync(values.get('output') ?? temporary('compatibility-result.json'), JSON.stringify(result, null, 2) + '\n');
  if (result.status !== 'passed') throw new Error(result.error);
}

function matrixVersions(): string[] {
  const values: string[] = [...DSH_COMPATIBILITY_VERSIONS];
  if (!values.length || values.some((version) => typeof version !== 'string' || !VERSION.test(version)))
    throw new Error('Invalid DSH compatibility matrix');
  if (new Set(values).size !== values.length) throw new Error('Duplicate DSH compatibility version');
  return values;
}

function plan(values: Map<string, string>) {
  const subject = identity(values);
  const matrix = { include: matrixVersions().map((version) => ({ version, sha: subject.sha })) };
  writeFileSync(temporary('compatibility-plan.json'), 'matrix=' + JSON.stringify(matrix) + '\nhead=' + subject.sha + '\n');
}

function statusValue(value: unknown): Status | undefined {
  return value === 'passed' || value === 'failed' || value === 'cancelled' ? value : undefined;
}

function parseResult(value: unknown, subject: Identity): Result {
  const row = object(value);
  const status = statusValue(row.status);
  if (
    row.version !== 1 ||
    row.repository !== subject.repository ||
    row.runId !== subject.runId ||
    row.attempt !== subject.attempt ||
    row.sha !== subject.sha ||
    typeof row.versionExpected !== 'string' ||
    !VERSION.test(row.versionExpected) ||
    typeof row.jobName !== 'string' ||
    row.jobName !== jobName(row.versionExpected) ||
    status === undefined ||
    (row.actualVersion !== undefined && typeof row.actualVersion !== 'string') ||
    (status === 'passed' && row.actualVersion !== row.versionExpected)
  )
    throw new Error('Missing, stale or mismatched matrix result');
  const presets = {} as Result['presets'];
  if (status === 'passed') {
    const entries = object(row.presets);
    if (Object.keys(entries).length !== PRESETS.length) throw new Error('Unexpected preset evidence');
    for (const preset of PRESETS) presets[preset] = presetResult(preset, entries[preset]);
  }
  return {
    version: 1,
    ...subject,
    versionExpected: row.versionExpected,
    ...(typeof row.actualVersion === 'string' ? { actualVersion: row.actualVersion } : {}),
    jobName: row.jobName,
    status,
    ...(status !== 'passed' ? { error: cleanError(row.error) } : {}),
    presets,
  };
}

function resultFiles(directory: string, failures: string[]): string[] {
  if (!existsSync(directory)) {
    failures.push('Missing compatibility results directory');
    return [];
  }
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...resultFiles(path, failures));
    else if (entry.isFile() && entry.name === 'compatibility-result.json') files.push(path);
  }
  return files;
}

function summarize(values: Map<string, string>) {
  const subject = identity(values);
  const planResult = text(values, 'plan-result');
  const matrixResult = text(values, 'matrix-result');
  if (!JOB_RESULTS.includes(planResult) || !JOB_RESULTS.includes(matrixResult)) throw new Error('Invalid compatibility job result');
  const results: Result[] = [];
  const failures: string[] = [];
  for (const file of resultFiles(text(values, 'results'), failures).sort()) {
    try {
      results.push(parseResult(readJson(file), subject));
    } catch (error) {
      failures.push(cleanError(error));
    }
  }
  const versions = matrixVersions();
  const rows = versions.map((version): Record<string, unknown> => {
    const matches = results.filter((result) => result.versionExpected === version);
    const result = matches[0];
    if (!result) return { version, status: 'missing', error: 'Missing matrix result' };
    if (matches.length > 1) return { version, status: 'failed', error: 'Duplicate matrix result' };
    if (result.status !== 'passed') return { version, status: result.status, error: result.error };
    return {
      version,
      jobName: result.jobName,
      actualVersion: result.actualVersion,
      status: result.status,
      standard: result.presets.standard,
      ptc: result.presets.ptc,
    };
  });
  if (planResult !== 'success') failures.push('Plan job: ' + planResult);
  if (matrixResult !== 'success') failures.push('Matrix job: ' + matrixResult);
  for (const row of rows) if (row.status !== 'passed') failures.push(String(row.version) + ': ' + String(row.error ?? row.status));
  for (const result of results)
    if (!versions.includes(result.versionExpected)) failures.push('Unexpected version: ' + result.versionExpected);
  const status =
    !failures.length && results.length === versions.length && rows.every((row) => row.status === 'passed') ? 'passed' : 'failed';
  const summary = { version: 1, ...subject, status, planResult, matrixResult, expectedVersions: versions, results: rows };
  writeFileSync(text(values, 'output'), JSON.stringify(summary, null, 2) + '\n');
  if (status !== 'passed') {
    for (const failure of failures) console.error(failure);
    throw new Error('Compatibility matrix failed: ' + cleanError(failures.join('; ')));
  }
}

function logLines(result: Result) {
  const lines = ['Expected DSH ' + result.versionExpected + ', got ' + String(result.actualVersion)];
  for (const preset of PRESETS)
    lines.push('  "passed": ' + result.presets[preset].counts.passed + ', "failed": 0, "interrupted": 0, "flaky": 0, "skipped": 0 }');
  return lines;
}

function report(values: Map<string, string>) {
  const subject = identity(values);
  const value = object(readJson(text(values, 'summary')));
  if (
    value.version !== 1 ||
    value.repository !== subject.repository ||
    value.runId !== subject.runId ||
    value.attempt !== subject.attempt ||
    value.sha !== subject.sha ||
    value.status !== 'passed' ||
    value.planResult !== 'success' ||
    value.matrixResult !== 'success'
  )
    throw new Error('Unverified compatibility summary');
  const expected = matrixVersions();
  const versions = value.expectedVersions;
  if (!Array.isArray(versions) || versions.length !== expected.length || versions.some((version, index) => version !== expected[index]))
    throw new Error('Compatibility summary versions differ from the contract');
  const rows = value.results;
  if (!Array.isArray(rows) || rows.length !== expected.length) throw new Error('Incomplete compatibility summary');
  const results = expected.map((version, index) => {
    const row = object(rows[index]);
    if (row.version !== version || row.status !== 'passed') throw new Error('Unverified compatibility result');
    return parseResult(
      {
        version: 1,
        ...subject,
        versionExpected: row.version,
        actualVersion: row.actualVersion,
        jobName: row.jobName,
        status: row.status,
        presets: { standard: row.standard, ptc: row.ptc },
      },
      subject,
    );
  });
  const reportDir = values.get('report-dir');
  if (reportDir) {
    mkdirSync(reportDir, { recursive: true });
    for (const result of results) writeFileSync(join(reportDir, result.versionExpected + '.log'), logLines(result).join('\n') + '\n');
    writeFileSync(join(reportDir, 'job.txt'), 'Windows DSH host compatibility evidence\n');
  }
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        '### 主机兼容性',
        '',
        '提交 `' + subject.sha + '`',
        '',
        ...results.map(
          (result) =>
            '- DSH `' +
            result.versionExpected +
            '`：standard `' +
            result.presets.standard.counts.passed +
            '`，ptc `' +
            result.presets.ptc.counts.passed +
            '`。',
        ),
        '',
      ].join('\n'),
    );
  for (const result of results) for (const line of logLines(result)) console.log(line);
}

const { command, values } = parseArguments();
if (command === 'plan') plan(values);
else if (command === 'record') record(values);
else if (command === 'summarize') summarize(values);
else report(values);
