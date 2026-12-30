import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { DSH_COMPATIBILITY_VERSIONS } from '../config/compatibility.ts';
import { reportFor, testLocations } from './support/compatibility-results.ts';

const script = resolve(import.meta.dirname, '../scripts/compatibility-matrix.ts');
const repo = resolve(import.meta.dirname, '..');
const workspaceScript = resolve(repo, 'scripts/workspace-state.ts');
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', timeout: 15000 }).trim();
const subject = { repository: 'example/reach', runId: 123, attempt: 2, sha: head };
const versions = [...DSH_COMPATIBILITY_VERSIONS];
const suites = {
  standard: ['tests/settings.e2e.ts', 'tests/web-tools.e2e.ts', 'tests/web-preset.e2e.ts'],
  ptc: ['tests/settings.e2e.ts', 'tests/web-preset.e2e.ts'],
} as const;
const other = 'b'.repeat(40);
const job = (version: string) => 'compatibility-runs (' + version + ')';

function run(root: string, args: string[], env: Record<string, string> = {}) {
  const base: Record<string, string> = {};
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'HOME', 'USERPROFILE', 'TEMP', 'TMP']) {
    const value = process.env[key];
    if (value !== undefined) base[key] = value;
  }
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env: { ...base, ...env },
  });
}

function optionsArgs(command: string, options: Record<string, string>) {
  return [command, ...Object.entries(options).flatMap(([name, value]) => ['--' + name, value])];
}

function digestOf(cwd: string) {
  const result = spawnSync(process.execPath, [workspaceScript, 'digest'], { cwd, encoding: 'utf8', timeout: 30000, windowsHide: true });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

function planArgs(overrides: Record<string, string> = {}) {
  return optionsArgs('plan', {
    repository: subject.repository,
    'run-id': String(subject.runId),
    attempt: String(subject.attempt),
    sha: subject.sha,
    ...overrides,
  });
}

function summarizeArgs(root: string, directory: string, overrides: Record<string, string> = {}) {
  return optionsArgs('summarize', {
    repository: subject.repository,
    'run-id': String(subject.runId),
    attempt: String(subject.attempt),
    sha: subject.sha,
    results: directory,
    'plan-result': 'success',
    'matrix-result': 'success',
    output: join(root, 'summary.json'),
    ...overrides,
  });
}

function reportArgs(root: string, overrides: Record<string, string> = {}) {
  return optionsArgs('report', {
    repository: subject.repository,
    'run-id': String(subject.runId),
    attempt: String(subject.attempt),
    sha: subject.sha,
    summary: join(root, 'summary.json'),
    ...overrides,
  });
}

function recordArgs(outputRoot: string, version: string, overrides: Record<string, string> = {}) {
  return optionsArgs('record', {
    repository: subject.repository,
    'run-id': String(subject.runId),
    attempt: String(subject.attempt),
    sha: head,
    version,
    'job-name': job(version),
    standard: join(outputRoot, 'standard'),
    ptc: join(outputRoot, 'ptc'),
    output: join(outputRoot, 'result.json'),
    ...overrides,
  });
}

type PresetFixture = { counts: Record<string, number>; tests: string[] };
type ResultFixture = {
  version: number;
  repository: string;
  runId: number;
  attempt: number;
  sha: string;
  versionExpected: string;
  actualVersion: string;
  jobName: string;
  status: 'passed' | 'failed' | 'cancelled' | 'unknown';
  error?: string;
  presets: Record<string, PresetFixture>;
};

function result(version: string, status: 'passed' | 'failed' | 'cancelled' = 'passed'): ResultFixture {
  const presets: Record<string, PresetFixture> = {};
  if (status === 'passed') {
    for (const [preset, files] of Object.entries(suites)) {
      const tests = testLocations(files);
      presets[preset] = {
        counts: { selected: tests.length, passed: tests.length, failed: 0, interrupted: 0, flaky: 0, skipped: 0 },
        tests,
      };
    }
  }
  return {
    version: 1,
    ...subject,
    versionExpected: version,
    actualVersion: version,
    jobName: job(version),
    status,
    ...(status === 'passed' ? {} : { error: 'fixture ' + status }),
    presets,
  };
}

function writeResults(root: string, rows: readonly unknown[]) {
  const directory = join(root, 'results');
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  rows.forEach((row, index) => {
    const nested = join(directory, 'compatibility-result-' + index);
    mkdirSync(nested);
    writeFileSync(join(nested, 'compatibility-result.json'), typeof row === 'string' ? row : JSON.stringify(row));
  });
  return directory;
}

function writePresets(outputRoot: string, commit: string, overrides: { standard?: unknown; ptc?: unknown } = {}) {
  const digest = digestOf(repo);
  for (const preset of ['standard', 'ptc'] as const) {
    const directory = join(outputRoot, preset);
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });
    const report = overrides[preset] ?? reportFor('report-' + preset, commit, suites[preset]);
    writeFileSync(join(directory, 'report.json'), JSON.stringify(report));
    writeFileSync(
      join(directory, 'verification.json'),
      JSON.stringify({
        schema: 'dsh-e2e-run-v1',
        id: 'wrapper-' + preset,
        reportId: 'report-' + preset,
        coverage: false,
        coverageGate: false,
        inputDigest: digest,
        inputAfter: digest,
        unchanged: true,
        exitCode: 0,
      }),
    );
  }
}

function fakeDsh(root: string, output: string) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'dsh.cmd'), '@echo off\r\nexit /b 99\r\n');
    const entryDir = join(bin, 'node_modules', '@deepseek-ai', 'dsh', 'lib');
    mkdirSync(entryDir, { recursive: true });
    writeFileSync(join(entryDir, 'bin.js'), 'process.stdout.write(' + JSON.stringify(output + '\n') + ');\n');
  } else {
    const file = join(bin, 'dsh');
    writeFileSync(file, '#!/bin/sh\necho ' + output + '\n');
    chmodSync(file, 0o755);
  }
  return { PATH: bin + delimiter + (process.env.PATH ?? '') };
}

test.describe('兼容性矩阵离线汇总', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('公开 CLI 按配置生成精确 SHA 矩阵并严格拒绝未知、缺值与重复参数', () => {
    const root = mkdtempSync(join(tmpdir(), 'compatibility-plan-'));
    try {
      const plan = run(root, planArgs());
      expect(plan.status, plan.stderr).toBe(0);
      const output = readFileSync(join(root, 'compatibility-plan.json'), 'utf8');
      const matrix = JSON.parse(output.match(/^matrix=(.*)$/mu)?.[1] ?? 'null');
      const expected = versions.map((version) => ({ version, sha: subject.sha }));
      expect(matrix.include).toEqual(expected);
      expect(output).toContain('head=' + subject.sha);
      const invalid = [
        ['plan', '--repository', subject.repository, '--unknown', 'x'],
        [...planArgs(), '--sha', subject.sha],
        ['plan', '--repository', subject.repository, '--run-id', String(subject.runId), '--attempt', String(subject.attempt), '--sha'],
        planArgs().slice(0, -2),
        [...planArgs(), 'extra'],
        planArgs({ repository: 'invalid' }),
        planArgs({ 'run-id': '0' }),
        planArgs({ attempt: 'abc' }),
        planArgs({ sha: 'a'.repeat(39) }),
        ['unknown'],
      ];
      for (const args of invalid) {
        rmSync(join(root, 'compatibility-plan.json'), { force: true });
        expect(run(root, args).status, args.join(' ')).toBe(1);
        expect(existsSync(join(root, 'compatibility-plan.json'))).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('公开 CLI 校验实际宿主版本、HEAD 与精确预设报告后记录结果', () => {
    const root = mkdtempSync(join(tmpdir(), 'compatibility-record-'));
    const driftRoot = mkdtempSync(join(tmpdir(), 'compatibility-drift-'));
    const output = mkdtempSync(join(tmpdir(), 'compatibility-output-'));
    try {
      writeFileSync(join(driftRoot, 'input.txt'), 'drift\n');
      const driftDigest = digestOf(driftRoot);
      expect(driftDigest).not.toBe(digestOf(repo));
      const version = versions[0] as string;
      let env = fakeDsh(root, version);
      writePresets(output, head);
      const ok = run(root, recordArgs(output, version), env);
      expect(ok.status, ok.stderr).toBe(0);
      const recorded = JSON.parse(readFileSync(join(output, 'result.json'), 'utf8'));
      expect(recorded).toMatchObject({
        version: 1,
        ...subject,
        sha: head,
        versionExpected: version,
        actualVersion: version,
        jobName: job(version),
        status: 'passed',
      });
      expect(recorded.presets.standard.counts).toMatchObject({ selected: 7, passed: 7, failed: 0, skipped: 0 });
      expect(recorded.presets.ptc.counts).toMatchObject({ selected: 4, passed: 4, failed: 0, skipped: 0 });
      const standardTests = testLocations(suites.standard);
      expect(recorded.presets.standard.tests).toEqual(standardTests);
      const expectFailure = (args: string[], env: Record<string, string>, error: string) => {
        rmSync(join(output, 'result.json'), { force: true });
        expect(run(root, args, env).status).toBe(1);
        const failed = JSON.parse(readFileSync(join(output, 'result.json'), 'utf8'));
        expect(failed.status).toBe('failed');
        expect(failed.error).toContain(error);
      };
      const patchVerification = (preset: 'standard' | 'ptc', mutate: (value: Record<string, unknown>) => void) => {
        const file = join(output, preset, 'verification.json');
        const value = JSON.parse(readFileSync(file, 'utf8'));
        mutate(value);
        writeFileSync(file, JSON.stringify(value));
      };
      const patchReport = (preset: 'standard' | 'ptc', mutate: (value: { run: Record<string, unknown> }) => void) => {
        const file = join(output, preset, 'report.json');
        const value = JSON.parse(readFileSync(file, 'utf8'));
        mutate(value);
        writeFileSync(file, JSON.stringify(value));
      };
      expectFailure(recordArgs(output, version), fakeDsh(root, '9.9.9'), 'Expected DSH');
      env = fakeDsh(root, version);
      writePresets(output, head);
      expectFailure(recordArgs(output, version, { sha: other }), env, 'Compatibility HEAD does not match');
      writePresets(output, other);
      expectFailure(recordArgs(output, version), env, 'Stale standard preset report');
      writePresets(output, head);
      rmSync(join(output, 'ptc', 'report.json'));
      expectFailure(recordArgs(output, version), env, 'Missing ptc preset report');
      writePresets(output, head, { standard: reportFor('report-standard', head, suites.standard, { skipped: 1 }) });
      expectFailure(recordArgs(output, version), env, 'Incomplete standard preset report');
      writePresets(output, head, { ptc: reportFor('report-ptc', head, suites.ptc, {}, 'failed') });
      expectFailure(recordArgs(output, version), env, 'Unexpected preset test status');
      writePresets(output, head, { standard: reportFor('report-standard', head, suites.ptc) });
      expectFailure(recordArgs(output, version), env, 'Missing compatibility suite evidence');
      const partial = reportFor('report-standard', head, suites.standard);
      partial.run.results = partial.run.results.filter((row) => row.source.line === 1);
      partial.run.summary.selected = partial.run.results.length;
      partial.run.summary.passed = partial.run.results.length;
      writePresets(output, head, { standard: partial });
      expectFailure(recordArgs(output, version), env, 'Incomplete compatibility suite test evidence');
      const nonZero = reportFor('report-ptc', head, suites.ptc);
      nonZero.run.exitCode = 1;
      writePresets(output, head, { ptc: nonZero });
      expectFailure(recordArgs(output, version), env, 'Incomplete ptc preset report');
      writePresets(output, head);
      const verificationMutations: ((value: Record<string, unknown>) => void)[] = [
        (value) => (value.reportId = 'other'),
        (value) => (value.unchanged = false),
        (value) => (value.exitCode = 1),
        (value) => (value.coverage = true),
        (value) => (value.coverageGate = true),
        (value) => (value.coverageDigest = 'abc'),
        (value) => (value.inputAfter = driftDigest),
        (value) => (value.schema = 'other'),
        (value) => (value.id = ''),
      ];
      for (const mutate of verificationMutations) {
        patchVerification('standard', mutate);
        expectFailure(recordArgs(output, version), env, 'Stale or incomplete standard preset verification');
        writePresets(output, head);
      }
      patchVerification('standard', (value) => Object.assign(value, { inputDigest: driftDigest, inputAfter: driftDigest }));
      expectFailure(recordArgs(output, version), env, 'Stale or incomplete standard preset verification');
      writePresets(output, head);
      patchReport('standard', (value) => (value.run.id = 'other-report'));
      expectFailure(recordArgs(output, version), env, 'Stale or incomplete standard preset verification');
      writePresets(output, head);
      rmSync(join(output, 'standard', 'verification.json'));
      expectFailure(recordArgs(output, version), env, 'Missing standard preset verification');
      writePresets(output, head);
      rmSync(join(output, 'result.json'), { force: true });
      for (const args of [
        recordArgs(output, version, { unknown: 'x' }),
        [...recordArgs(output, version), '--sha', head],
        recordArgs(output, version).slice(0, -1),
        recordArgs(output, version, { version: '1.2' }),
        recordArgs(output, version, { 'job-name': 'compatibility-runs' }),
      ])
        expect(run(root, args, env).status).toBe(1);
      expect(existsSync(join(output, 'result.json'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(driftRoot, { recursive: true, force: true });
      rmSync(output, { recursive: true, force: true });
    }
  });

  test('公开 CLI 汇总三版本独立结果并按旧日志契约输出可复核证据', () => {
    const root = mkdtempSync(join(tmpdir(), 'compatibility-summary-'));
    try {
      const rows = versions.map((version) => result(version));
      const directory = writeResults(root, rows);
      const complete = run(root, summarizeArgs(root, directory));
      expect(complete.status, complete.stderr).toBe(0);
      const summary = JSON.parse(readFileSync(join(root, 'summary.json'), 'utf8'));
      expect(summary).toMatchObject({ status: 'passed', sha: subject.sha, expectedVersions: versions });
      expect(summary.results).toHaveLength(versions.length);
      for (const row of summary.results) {
        expect(row.standard.counts).toMatchObject({ selected: 7, passed: 7, failed: 0, skipped: 0 });
        expect(row.ptc.counts).toMatchObject({ selected: 4, passed: 4, failed: 0, skipped: 0 });
      }
      const reportDir = join(root, 'report');
      const stepSummary = join(root, 'step-summary.md');
      const report = run(root, reportArgs(root, { 'report-dir': reportDir }), { GITHUB_STEP_SUMMARY: stepSummary });
      expect(report.status, report.stderr).toBe(0);
      const lines = report.stdout.trim().split(/\r?\n/u);
      expect(lines).toHaveLength(versions.length * 3);
      for (const [index, version] of versions.entries()) {
        expect(lines[index * 3]).toBe('Expected DSH ' + version + ', got ' + version);
        expect(lines[index * 3 + 1]).toMatch(/^\s*"passed": 7, "failed": 0, "interrupted": 0, "flaky": 0, "skipped": 0 \}$/u);
        expect(lines[index * 3 + 2]).toMatch(/^\s*"passed": 4, "failed": 0, "interrupted": 0, "flaky": 0, "skipped": 0 \}$/u);
      }
      const legacyVersions = report.stdout.match(/^Expected DSH [0-9a-z.-]+, got [0-9a-z.-]+\r?$/gmu);
      const legacyCounts = report.stdout.match(/^\s*"passed": \d+, "failed": 0, "interrupted": 0, "flaky": 0, "skipped": 0\s*\}/gmu);
      expect(legacyVersions).toHaveLength(versions.length);
      expect(legacyCounts).toHaveLength(versions.length * 2);
      expect(readFileSync(join(reportDir, 'job.txt'), 'utf8')).toContain('Windows DSH');
      for (const version of versions) {
        expect(readFileSync(join(reportDir, version + '.log'), 'utf8')).toContain('Expected DSH ' + version);
      }
      expect(readFileSync(stepSummary, 'utf8')).toContain(versions[0] as string);
      const valid = readFileSync(join(root, 'summary.json'), 'utf8');
      const validSummary = JSON.parse(valid);
      const mutations: ((value: typeof validSummary) => void)[] = [
        (value) => (value.repository = 'other/repo'),
        (value) => (value.runId += 1),
        (value) => (value.attempt += 1),
        (value) => (value.sha = other),
        (value) => (value.status = 'failed'),
        (value) => (value.planResult = 'failure'),
        (value) => (value.matrixResult = 'cancelled'),
        (value) => (value.expectedVersions = value.expectedVersions.slice(1)),
        (value) => (value.expectedVersions = [...value.expectedVersions, '9.9.9']),
        (value) => (value.expectedVersions = [...value.expectedVersions].reverse()),
        (value) => value.results.pop(),
        (value) => value.results.push(value.results[0]),
        (value) => (value.results[0].version = versions[1]),
        (value) => (value.results[0].actualVersion = '0.0.0'),
        (value) => (value.results[0].jobName = 'compatibility-runs'),
        (value) => (value.results[0].standard.tests = value.results[0].standard.tests.slice(0, 2)),
        (value) => (value.results[0].standard.counts.passed = 2),
        (value) => (value.results[0].standard.counts.skipped = 1),
        (value) => (value.results[0].standard.tests[0] = value.results[0].standard.tests[1]),
        (value) => (value.results[0].standard.tests[0] = 'tests/other.e2e.ts:1'),
        (value) => (value.results[0].ptc = value.results[0].standard),
      ];
      for (const mutate of mutations) {
        const changed = JSON.parse(valid);
        mutate(changed);
        writeFileSync(join(root, 'summary.json'), JSON.stringify(changed));
        expect(run(root, reportArgs(root)).status).toBe(1);
      }
      writeFileSync(join(root, 'summary.json'), '{');
      expect(run(root, reportArgs(root)).status).toBe(1);
      writeFileSync(join(root, 'summary.json'), valid);
      for (const args of [
        reportArgs(root, { unknown: 'x' }),
        [...reportArgs(root), '--sha', subject.sha],
        reportArgs(root).slice(0, -1),
        ['report'],
      ])
        expect(run(root, args).status).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('公开 CLI 对失败、取消、缺项、重复、伪造与过期结果 fail closed', () => {
    const root = mkdtempSync(join(tmpdir(), 'compatibility-fail-'));
    try {
      const expectFailure = (directory: string, overrides: Record<string, string> = {}) => {
        const failed = run(root, summarizeArgs(root, directory, overrides));
        expect(failed.status).toBe(1);
        const summary = JSON.parse(readFileSync(join(root, 'summary.json'), 'utf8'));
        expect(summary.status).toBe('failed');
        expect(summary.results).toHaveLength(versions.length);
      };
      const passed = versions.map((version) => result(version));
      expectFailure(writeResults(root, passed), { 'matrix-result': 'cancelled' });
      expectFailure(writeResults(root, passed), { 'plan-result': 'failure' });
      expectFailure(writeResults(root, passed), { 'matrix-result': 'skipped' });
      expectFailure(writeResults(root, passed), { 'plan-result': 'unknown' });
      const first = (rows: ResultFixture[]) => {
        const row = rows[0];
        if (!row) throw new Error('Missing result fixture');
        return row;
      };
      const standard = (rows: ResultFixture[]) => {
        const preset = first(rows).presets.standard;
        if (!preset) throw new Error('Missing standard preset fixture');
        return preset;
      };
      const mutations: ((rows: ResultFixture[]) => void)[] = [
        (rows) => (rows[rows.length - 1] = result(versions[versions.length - 1] as string, 'failed')),
        (rows) => (rows[rows.length - 1] = result(versions[versions.length - 1] as string, 'cancelled')),
        (rows) => rows.pop(),
        (rows) => rows.push(result(versions[0] as string)),
        (rows) => {
          const last = rows[rows.length - 1] as ResultFixture;
          rows[rows.length - 1] = {
            ...last,
            versionExpected: '9.9.9',
            actualVersion: '9.9.9',
            jobName: job('9.9.9'),
          };
        },
        (rows) => (first(rows).repository = 'other/repo'),
        (rows) => (first(rows).runId += 1),
        (rows) => (first(rows).attempt += 1),
        (rows) => (first(rows).sha = other),
        (rows) => (first(rows).jobName = 'compatibility-runs'),
        (rows) => (first(rows).actualVersion = '0.0.0'),
        (rows) => (first(rows).version = 2),
        (rows) => (first(rows).status = 'unknown'),
        (rows) => ((first(rows).presets as Record<string, unknown>).ptc = undefined),
        (rows) => (first(rows).presets.ptc = standard(rows)),
        (rows) => (standard(rows).tests = standard(rows).tests.slice(0, 2)),
        (rows) => (standard(rows).tests[0] = standard(rows).tests[1] as string),
        (rows) => (standard(rows).tests[0] = 'tests/other.e2e.ts:1'),
        (rows) => (standard(rows).tests[0] = 'tests/settings.e2e.ts:0'),
        (rows) => (standard(rows).counts.skipped = 1),
        (rows) => (standard(rows).counts.passed = 2),
        (rows) => (standard(rows).counts.selected = 0),
        (rows) => {
          const preset = standard(rows);
          preset.tests.shift();
          preset.counts.selected = preset.tests.length;
          preset.counts.passed = preset.tests.length;
        },
        (rows) => ((first(rows).presets as Record<string, unknown>).extra = standard(rows)),
      ];
      for (const mutate of mutations) {
        const rows = versions.map((version) => result(version));
        mutate(rows);
        expectFailure(writeResults(root, rows));
      }
      expectFailure(writeResults(root, ['{']));
      expectFailure(join(root, 'absent'));
      for (const args of [
        summarizeArgs(root, join(root, 'results'), { unknown: 'x' }),
        [...summarizeArgs(root, join(root, 'results')), '--sha', subject.sha],
        summarizeArgs(root, join(root, 'results')).slice(0, -1),
      ])
        expect(run(root, args).status).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
