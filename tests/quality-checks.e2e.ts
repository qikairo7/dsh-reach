import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const script = resolve(import.meta.dirname, '../scripts/verification.ts');
function run(cwd: string, mode: 'audit' | 'report', env: Record<string, string>) {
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

test.describe('并行工程检查', { platforms: ['node'], tags: ['smoke'] }, () => {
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
      const names = ['tla', 'review-model', 'adaptive', 'delivery', 'turn', 'cooldown', 'verification-model'];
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
});
