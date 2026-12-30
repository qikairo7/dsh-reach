import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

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
      GIT_DIR: git('rev-parse', '--absolute-git-dir'),
      GITHUB_REPOSITORY: 'example/repository',
      GITHUB_RUN_ID: '123',
      GITHUB_RUN_ATTEMPT: '2',
      GITHUB_WORKFLOW_SHA: 'b'.repeat(40),
      ...env,
    },
  });
}

test.describe('自动化验收证据', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('区分版本核对与进程基线，并记录轮次隔离模型', () => {
    const result = run(process.cwd(), 'report', {
      GITHUB_JOB: 'check',
      CHECK_RESULTS: 'versionBaseline=success baseline=success models=success',
    });
    expect(result.status, result.stderr).toBe(0);
    const { checks } = JSON.parse(result.stdout.slice('verification-v1 '.length));
    expect(checks[0].scope).toContain('工作树清单与 CHANGELOG');
    expect(checks[1].scope).toContain('进程身份');
    expect(checks[2].scope).toContain('轮次隔离');
  });

  test('并行质量检查只在全部分项通过后接受成功结果', () => {
    const report = (result: string) =>
      run('.', 'report', {
        GITHUB_JOB: 'check',
        CHECK_RESULTS: 'quality=success tests=success build=success standards=success format=success models=success ' + result,
      });
    const complete = report('contracts=success vet=success');
    expect(complete.status, complete.stderr).toBe(0);
    for (const incomplete of ['vet=success', 'contracts=success', 'contracts=failure vet=skipped', 'contracts=success vet=failure']) {
      const rejected = report(incomplete);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain('Missing parallel check results');
      expect(rejected.stdout).toBe('');
    }
  });

  test('审查所需的 AEL 步骤改名或不再执行原命令时拒绝工作流', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-ael-steps-'));
    try {
      const file = '.github/workflows/check.yml';
      const workflow = readFileSync(resolve(import.meta.dirname, '..', file), 'utf8');
      mkdirSync(join(root, '.github/workflows'), { recursive: true });
      for (const original of [
        'Check AEL contracts',
        'Vet AEL specification',
        'ael check --allow-spec-edit --no-daemon',
        'ael vet --no-daemon',
      ]) {
        const changed = workflow.replace(original, 'removed');
        expect(changed).not.toBe(workflow);
        writeFileSync(join(root, file), changed);
        const result = run(root, 'audit', {});
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Missing AEL review step');
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('任一模型检查失败都不能放行，其余检查仍全部执行', () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-check-models-'));
    try {
      const scripts = join(work, 'scripts');
      mkdirSync(scripts);
      const names = ['tla', 'review-model', 'adaptive', 'delivery', 'turn', 'cooldown'];
      for (const name of names) {
        writeFileSync(join(scripts, 'check-' + name + '.ts'), "if (process.env.FAIL_MODEL === '" + name + "') process.exit(7);");
      }
      for (const failure of ['', 'turn', 'cooldown']) {
        const run = spawnSync(process.execPath, [resolve(import.meta.dirname, '../scripts/check-models.ts')], {
          cwd: work,
          env: { SystemRoot: process.env.SystemRoot, FAIL_MODEL: failure },
          encoding: 'utf8',
          timeout: 60_000,
          windowsHide: true,
        });
        expect(run.status, run.stderr).toBe(failure ? 1 : 0);
        const passed = Array.from(run.stdout.matchAll(/^PASS scripts\/check-([\w-]+)\.ts /gmu), (match) => match[1]);
        const expected = names.filter((name) => name !== failure);
        expect(passed.sort()).toEqual(expected.sort());
        if (failure) expect(run.stderr).toContain('check-' + failure + '.ts failed: 7');
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test('脱敏带引号的路径后，JSON 和逐行事件仍能复核原有用例', () => {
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
      const env = { GITHUB_JOB: 'agent-e2e', PLAN: 'logic' };
      const failed = run(root, 'report', { ...env, CHECK_RESULTS: 'e2e=failure full=skipped' });
      expect(failed.status, failed.stderr).toBe(0);
      const evidence = JSON.parse(failed.stdout.slice('verification-v1 '.length));
      expect(evidence.checks).toMatchObject([{ outcome: 'failure' }, { outcome: 'skipped' }]);
      expect(evidence.facts).toEqual({});
      const dir = join(root, '.e2e/run');
      mkdirSync(dir, { recursive: true });
      const report = {
        vcs: { commit: 'a'.repeat(40) },
        summary: { selected: 1, passed: 1, failed: 0, skipped: 0 },
        results: [{ selected: true, status: 'passed', source: { file: 'tests/flow.e2e.ts', line: 9 }, log: 'untrusted-output' }],
        status: 'passed',
      };
      const probe = () => {
        writeFileSync(join(dir, 'report.json'), JSON.stringify({ run: report }));
        return run(root, 'report', { ...env, CHECK_RESULTS: 'e2e=success' });
      };
      const stale = probe();
      expect(stale.status).toBe(1);
      expect(stale.stdout).toBe('');
      report.vcs.commit = git('rev-parse', 'HEAD');
      const current = probe();
      expect(current.status, current.stderr).toBe(0);
      expect(current.stdout).toContain('tests/flow.e2e.ts:9');
      expect(current.stdout).not.toContain('untrusted-output');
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
