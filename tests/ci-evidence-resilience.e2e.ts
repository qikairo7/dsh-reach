import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const E2E_CI = resolve(ROOT, 'scripts/e2e-ci.ts');

test.describe('CI 失败证据保全与并发替代', { platforms: ['node'] }, () => {
  test('分组执行失败时仍写出带失败标记的 part.json，且正式汇总拒绝该产物', () => {
    const root = mkdtempSync(resolve('.e2e/ci-failure-'));
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 15000 }).trim();
    const env = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      HOME: process.env.HOME,
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      CI: 'true',
      GITHUB_RUN_ID: '321',
      GITHUB_RUN_ATTEMPT: '1',
      TARGET_SHA: revision,
      PART_COUNT: '2',
      PART: '1',
      PLAN: 'logic',
    };
    try {
      mkdirSync(join(root, 'tests'), { recursive: true });
      writeFileSync(
        join(root, 'e2e.config.ts'),
        "export default { tests: 'tests/**/*.e2e.ts', targets: [{ name: 'logic', platform: 'node' }], output: '.e2e/run' };",
      );
      for (const file of ['one', 'two']) {
        writeFileSync(
          join(root, 'tests', file + '.e2e.ts'),
          [
            "import { test, expect } from 'e2e';",
            "test('故意失败', { platforms: ['node'] }, () => {",
            "  expect('actual', '故意失败').toBe('different');",
            '});',
          ].join('\n'),
        );
      }
      execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'init', '-q'], { cwd: root });
      execFileSync('git', ['add', '-A'], { cwd: root });
      execFileSync(
        'git',
        ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'],
        { cwd: root },
      );
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
      const runEnv = { ...env, TARGET_SHA: head, PATH: join(ROOT, 'node_modules', '.bin') + ';' + (process.env.PATH ?? '') };
      const failed = spawnSync(process.execPath, [E2E_CI, 'run'], {
        cwd: root,
        env: runEnv,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60000,
      });
      expect(failed.status).not.toBe(0);
      const manifestPath = join(root, '.e2e/part.json');
      expect(existsSync(manifestPath)).toBe(true);
      const part = JSON.parse(readFileSync(manifestPath, 'utf8'));
      expect(part).toMatchObject({ number: 1, status: 'failed' });
      expect(part.exitCode).not.toBe(0);
      expect(existsSync(join(root, '.e2e/run/report.json'))).toBe(true);
      const report = JSON.parse(readFileSync(join(root, '.e2e/run/report.json'), 'utf8'));
      expect(report.run.status).not.toBe('passed');

      const incomingPart = join(root, '.e2e/incoming/part-321-1-1');
      mkdirSync(incomingPart, { recursive: true });
      cpSync(join(root, '.e2e/part.json'), join(incomingPart, 'part.json'));
      cpSync(join(root, '.e2e/run'), join(incomingPart, 'run'), { recursive: true });
      const merge = spawnSync(process.execPath, [E2E_CI, 'merge'], {
        cwd: root,
        env: { ...runEnv, PART: '' },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60000,
      });
      expect(merge.status).not.toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('兼容性使用 Playwright 缓存、主线新提交取消旧兼容性运行、汇总迁移到 Linux', () => {
    const workflow = readFileSync(join(ROOT, '.github/workflows/compatibility.yml'), 'utf8');
    expect(workflow).toContain('key: playwright-${{ runner.os }}-');
    expect(workflow).toContain('path: ~/AppData/Local/ms-playwright');
    expect(workflow).toContain("cancel-in-progress: ${{ github.ref != 'refs/heads/main' || github.event_name != 'workflow_dispatch' }}");
    expect(workflow).toContain('host-compatibility:\n    needs: hosts\n    if: always()\n    runs-on: ubuntu-latest');
    expect(workflow).toContain('install=${{steps.install.outcome}}');
    expect(workflow).toContain(
      'HOST_RESULTS: ${{ runner.temp }}/host-results\n          GITHUB_SHA: ${{ inputs.target_sha || github.event.pull_request.head.sha || github.sha }}',
    );
  });

  test('E2E 汇总在分组失败时仍输出失败详情并明确要求整组重跑', () => {
    const workflow = readFileSync(join(ROOT, '.github/workflows/e2e-agent.yml'), 'utf8');
    expect(workflow).toContain('name: Download partition evidence from this attempt\n        if: ${{ always() && !cancelled() }}');
    expect(workflow).toContain('id: summary\n        if: ${{ always() && !cancelled() }}');
    expect(workflow).toContain('## 分片失败详情');
    expect(workflow).toContain('未发现任何分片证据');
    expect(workflow).toContain('Re-run all jobs');
    expect(workflow).toContain("cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}");
    expect(workflow).toContain(
      'TARGET_SHA: ${{ inputs.target_sha || github.event.pull_request.head.sha || github.sha }}\n          GITHUB_SHA: ${{ inputs.target_sha || github.event.pull_request.head.sha || github.sha }}',
    );
  });

  test('E2E 分片执行显式继承被测提交，合并失败时列出各分片提交', () => {
    const runner = readFileSync(join(ROOT, 'scripts/e2e-ci.ts'), 'utf8');
    expect(runner).toContain('GITHUB_SHA: process.env.TARGET_SHA');
    const sharded = readFileSync(join(ROOT, 'scripts/e2e-sharded.ts'), 'utf8');
    expect(sharded).toContain('分片报告提交：');
  });
});
