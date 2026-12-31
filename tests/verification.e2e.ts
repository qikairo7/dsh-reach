import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { readWorkspaceDigest } from './support/e2e-fixture.ts';

const script = resolve(import.meta.dirname, '../scripts/verification.ts');
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
function run(cwd: string, mode: string, env: Record<string, string>) {
  return spawnSync(process.execPath, [script, mode], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      GITHUB_REPOSITORY: 'example/repository',
      GITHUB_RUN_ID: '123',
      GITHUB_RUN_ATTEMPT: '2',
      GITHUB_WORKFLOW_SHA: 'b'.repeat(40),
      ...env,
    },
  });
}

test.describe('自动化验收证据', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('脱敏带引号的路径后，JSON 和逐行事件仍能复核原有用例', { tags: ['good'] }, () => {
    const root = mkdtempSync(join(tmpdir(), 'redaction-'));
    try {
      const report = JSON.stringify({ text: 'run "/home/runner/work" "C:\\fixture\\work" ?token=private', source: 'tests/flow.e2e.ts' });
      const files = [join(root, 'report.json'), join(root, 'events.jsonl')];
      writeFileSync(files[0], report);
      writeFileSync(files[1], report + '\n' + report + '\n');
      execFileSync(process.execPath, [resolve(import.meta.dirname, '../scripts/e2e-sanitize.ts'), root], { timeout: 15000 });
      const rows = files.flatMap((file) => readFileSync(file, 'utf8').trim().split('\n'));
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(JSON.parse(row)).toEqual({ text: 'run "<local-path>" "<local-path>" ?token=<redacted>', source: 'tests/flow.e2e.ts' });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('归属验证器与发行提交，缺少摘要不能声明产物通过', () => {
    const target = 'a'.repeat(40);
    const release = {
      GITHUB_JOB: 'verify',
      SUBJECT_SHA: target,
      RELEASE_SHA: target,
      RELEASE_VERSION: '1.0.0',
      CHECK_RESULTS: 'verify=success',
    };
    const result = run('.', 'report', { ...release, ARTIFACT_DIGEST: 'sha256:' + 'f'.repeat(64) });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.slice('verification-v1 '.length))).toMatchObject({
      attempt: 2,
      verifierSha: git('rev-parse', 'HEAD'),
      subjectSha: target,
      facts: { artifactDigest: 'f'.repeat(64) },
    });
    const missing = run('.', 'report', release);
    expect(missing.status).toBe(1);
    expect(missing.stdout).toBe('');
  });

  test('保留失败与跳过状态，拒绝另一提交的测试报告及未登记的检查', () => {
    const root = mkdtempSync(join(tmpdir(), 'evidence-'));
    try {
      const dir = join(root, '.e2e/run');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(root, '.gitignore'), '.e2e/\n');
      const fixtureGit = (...args: string[]) => {
        const result = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {
          cwd: root,
          encoding: 'utf8',
          timeout: 15000,
        });
        expect(result.status, result.stderr).toBe(0);
        return result.stdout.trim();
      };
      fixtureGit('init', '-q');
      fixtureGit('add', '-A');
      fixtureGit('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--no-verify', '-m', 'fixture');
      const revision = fixtureGit('rev-parse', 'HEAD');
      const env = { GITHUB_JOB: 'agent-e2e', PLAN: 'logic' };
      const failed = run(root, 'report', {
        ...env,
        CHECK_RESULTS: 'e2e=failure full=skipped versionBaseline=success baseline=success models=success',
      });
      expect(failed.status, failed.stderr).toBe(0);
      const evidence = JSON.parse(failed.stdout.slice('verification-v1 '.length));
      expect(evidence.checks).toMatchObject([
        { id: 'e2e', outcome: 'failure' },
        { id: 'full', outcome: 'skipped' },
        { id: 'versionBaseline', outcome: 'success' },
        { id: 'baseline', outcome: 'success' },
        { id: 'models', outcome: 'success' },
      ]);
      expect(evidence.checks[2].scope).toContain('工作树清单与 CHANGELOG');
      expect(evidence.checks[3].scope).toContain('进程身份');
      expect(evidence.checks[4].scope).toContain('轮次隔离');
      expect(evidence.facts).toEqual({});
      const verification = {
        schema: 'dsh-e2e-run-v1',
        id: 'fixture-run',
        coverage: false,
        reportId: 'fixture-report',
        unchanged: true,
        exitCode: 0,
        inputDigest: readWorkspaceDigest(root),
        inputAfter: readWorkspaceDigest(root),
      };
      const report = {
        schemaVersion: 'report-1',
        id: 'fixture-report',
        extensions: { 'dsh-reach.wrapper-id': 'fixture-run' },
        git: { commit: 'a'.repeat(40) },
        summary: { selected: 1, passed: 1, failed: 0, skipped: 0 },
        results: [{ selected: true, status: 'passed', source: { file: 'tests/flow.e2e.ts', line: 9 }, log: 'untrusted-output' }],
        status: 'passed',
      };
      const probe = () => {
        writeFileSync(join(dir, 'report.json'), JSON.stringify({ schemaVersion: 'report-1', run: report }));
        writeFileSync(join(dir, 'verification.json'), JSON.stringify(verification));
        return run(root, 'report', { ...env, CHECK_RESULTS: 'e2e=success' });
      };
      const stale = probe();
      expect(stale.status).toBe(1);
      expect(stale.stdout).toBe('');
      report.git.commit = revision;
      const current = probe();
      expect(current.status, current.stderr).toBe(0);
      expect(current.stdout).toContain('tests/flow.e2e.ts:9');
      expect(current.stdout).not.toContain('untrusted-output');
      verification.reportId = 'other-report';
      writeFileSync(join(dir, 'verification.json'), JSON.stringify(verification));
      expect(probe().stderr).toContain('belongs to another report');
      verification.reportId = 'fixture-report';
      report.extensions['dsh-reach.wrapper-id'] = 'other-wrapper';
      expect(probe().stderr).toContain('another wrapper run');
      report.extensions['dsh-reach.wrapper-id'] = 'fixture-run';
      verification.coverage = true;
      mkdirSync(join(root, '.e2e/coverage'), { recursive: true });
      writeFileSync(
        join(root, '.e2e/coverage/summary.json'),
        '{"total":{"lines":{"pct":100},"branches":{"pct":100},"functions":{"pct":100}}}',
      );
      expect(probe().stderr).toContain('coverage summary belongs to another run');
      verification.coverage = false;
      const missing = probe();
      expect(missing.status, missing.stderr).toBe(0);
      verification.inputAfter = 'stale';
      writeFileSync(join(dir, 'verification.json'), JSON.stringify(verification));
      expect(probe().status).toBe(1);
      verification.inputAfter = readWorkspaceDigest(root);
      const restored = probe();
      expect(restored.status, restored.stderr).toBe(0);
      const qa = {
        GITHUB_JOB: 'qa-security',
        PLAN: 'logic',
        QA_SUITES: 'tests/flow.e2e.ts',
        CHECK_RESULTS: 'revision=success leaks=success install=success e2e=success',
      };
      const verified = run(root, 'report', qa);
      expect(verified.status, verified.stderr).toBe(0);
      for (const change of [
        { QA_SUITES: qa.QA_SUITES + ' tests/absent.e2e.ts' },
        { CHECK_RESULTS: qa.CHECK_RESULTS.replace('leaks=success', 'leaks=skipped') },
        { CHECK_RESULTS: qa.CHECK_RESULTS.replace('e2e=success', 'e2e=skipped') },
      ]) {
        const incomplete = run(root, 'report', { ...qa, ...change });
        expect(incomplete.status).toBe(1);
        expect(incomplete.stderr).toContain('Incomplete QA or credential scan');
      }
      const workflows = join(root, '.github/workflows');
      mkdirSync(workflows, { recursive: true });
      writeFileSync(join(workflows, 'new.yml'), 'jobs: { gate: { steps: [ { run: "pnpm check" } ] } }');
      const omitted = run(root, 'audit', {});
      expect(omitted.status).toBe(1);
      expect(omitted.stderr).toContain('new.yml gate');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
