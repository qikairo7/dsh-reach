import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');

function runCli(script: string, args: string[], envOverrides: Record<string, string | undefined>) {
  const env: NodeJS.ProcessEnv = { ...process.env, ...envOverrides };
  for (const key of ['CI', 'GITHUB_ACTIONS', 'DSH_LOCAL_E2E']) {
    if (envOverrides[key] === undefined) delete env[key];
  }
  return spawnSync(process.execPath, [join(ROOT, script), ...args], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 20_000,
    windowsHide: true,
  });
}

test.describe('本机全量 E2E 硬闸拦截', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('非 GitHub Actions 环境未指定具体测试文件时 e2e-run 与整包套件拒绝执行，指定文件与筛选放行', () => {
    const blocked: Array<[string, string[]]> = [
      ['scripts/e2e-run.ts', []],
      ['scripts/e2e-run.ts', ['--fast', '--target', 'logic']],
      ['scripts/e2e-product.ts', []],
      ['scripts/e2e-product.ts', ['infra']],
    ];
    for (const [script, args] of blocked) {
      const result = runCli(script, args, { CI: 'false' });
      expect(result.status, `${script}: ${result.stderr}`).toBe(78);
      expect(result.stderr).toContain('LOCAL_FULL_E2E_BLOCKED');
      expect(result.stderr).toContain('DSH_LOCAL_E2E=1');
    }
  });

  test('本机仅设 CI=true 不能冒充 GitHub Actions 绕过全量硬闸，显式 DSH_LOCAL_E2E=1 才放行', () => {
    const fakeCi = runCli('scripts/e2e-run.ts', ['--target', 'logic'], { CI: 'true' });
    expect(fakeCi.status).toBe(78);
    expect(fakeCi.stderr).toContain('LOCAL_FULL_E2E_BLOCKED');

    const explicit = runCli('scripts/e2e-run.ts', ['--help'], { DSH_LOCAL_E2E: '1' });
    expect(explicit.status).not.toBe(78);
    expect(explicit.stderr).not.toContain('LOCAL_FULL_E2E_BLOCKED');
  });

  test('局部测试文件、--grep、--tag 与帮助参数不受全量硬闸拦截，test:changed 与 prove-fix 参数校验正常执行', () => {
    const partials: string[][] = [
      ['--help'],
      ['tests/some-local-test.e2e.ts', '--unknown-option-probe'],
      ['--grep', 'some-case', '--unknown-option-probe'],
      ['--tag', 'smoke', '--unknown-option-probe'],
      ['--changed-since', 'HEAD~1', '--unknown-option-probe'],
    ];
    for (const args of partials) {
      const result = runCli('scripts/e2e-run.ts', args, { CI: 'false' });
      expect(result.status, `${args.join(' ')}: ${result.stderr}`).not.toBe(78);
      expect(result.stderr).not.toContain('LOCAL_FULL_E2E_BLOCKED');
    }
  });

  test('GitHub Actions 远端环境可正常放行运行器帮助与版本检查', () => {
    const result = runCli('scripts/e2e-run.ts', ['--help'], { CI: 'true', GITHUB_ACTIONS: 'true' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toContain('LOCAL_FULL_E2E_BLOCKED');
  });

  test('test:plan 只生成计划不执行测试，不受本机执行硬闸影响', () => {
    const dir = mkdtempSync(join(tmpdir(), 'local-e2e-gate-plan-'));
    try {
      const result = runCli('scripts/test-selection.ts', ['README.md'], {
        DSH_TEST_SELECTION_DIR: dir,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).not.toContain('LOCAL_E2E_BLOCKED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
