import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const PRE_COMMIT = join(ROOT, 'scripts/pre-commit.ts');
const BAD = 'export const value: any = 1;\n';
const GOOD = 'export const value: unknown = 1;\n';

function git(cwd: string, args: readonly string[]) {
  const result = spawnSync('git', [...args], { cwd, encoding: 'utf8', timeout: 20_000, windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(result.stderr || result.error?.message || 'git failed');
  return result;
}

function createRepository(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-staged-lint-'));
  mkdirSync(join(dir, 'config'), { recursive: true });
  copyFileSync(join(ROOT, '.oxlintrc.json'), join(dir, '.oxlintrc.json'));
  copyFileSync(join(ROOT, 'config/oxlint-contracts.mjs'), join(dir, 'config/oxlint-contracts.mjs'));
  writeFileSync(join(dir, 'untouched.ts'), BAD);
  writeFileSync(join(dir, 'sample.ts'), GOOD);
  git(dir, ['init', '--quiet']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'user.name', 'DSH Reach Test']);
  git(dir, ['config', 'user.email', 'dsh-reach-test@example.invalid']);
  git(dir, ['add', '.oxlintrc.json', 'config/oxlint-contracts.mjs', 'untouched.ts', 'sample.ts']);
  git(dir, ['commit', '--quiet', '--no-verify', '-m', 'baseline']);
  return dir;
}

function runHook(cwd: string) {
  return spawnSync(process.execPath, [PRE_COMMIT, '--staged'], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
}

test.describe('pre-commit 暂存 Oxlint', { platforms: ['node'], tags: ['integration', 'lint'] }, () => {
  test('暂存坏代码且未暂存修复时拒绝并报告精确规则', { timeout: 40_000 }, () => {
    const dir = createRepository();
    try {
      writeFileSync(join(dir, 'sample.ts'), BAD);
      git(dir, ['add', 'sample.ts']);
      writeFileSync(join(dir, 'sample.ts'), GOOD);
      const result = runHook(dir);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('pre-commit: FAIL（1 项）lint/oxlint');
      expect(result.stderr).toContain('typescript(no-explicit-any)');
      expect(readFileSync(join(dir, 'sample.ts'), 'utf8')).toBe(GOOD);
      expect(git(dir, ['show', ':sample.ts']).stdout).toBe(BAD);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('暂存好代码且未暂存坏代码时通过，删除暂存文件不误扫全仓', { timeout: 40_000 }, () => {
    const dir = createRepository();
    try {
      writeFileSync(join(dir, 'sample.ts'), BAD);
      const result = runHook(dir);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('Oxlint 原生快检全部通过');
      expect(readFileSync(join(dir, 'sample.ts'), 'utf8')).toBe(BAD);
      rmSync(join(dir, 'sample.ts'));
      git(dir, ['add', '-u', 'sample.ts']);
      const deleted = runHook(dir);
      expect(deleted.status, deleted.stderr).toBe(0);
      expect(deleted.stdout).toContain('Oxlint 原生快检全部通过');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('根目录前导短横线文件仍被检查，且原始诊断文本不落盘不展示', { timeout: 40_000 }, () => {
    const dir = createRepository();
    try {
      const marker = 'RAW_DIAGNOSTIC_SENSITIVE_MARKER_7f3a';
      const file = '-leading.ts';
      writeFileSync(join(dir, file), `export const value: any = "${marker}";\n`);
      git(dir, ['add', '--', file]);
      const result = runHook(dir);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('typescript(no-explicit-any)');
      expect(result.stderr).toContain(`${file}:1:`);
      expect(result.stdout).not.toContain(marker);
      expect(result.stderr).not.toContain(marker);
      const logPath = /全部明细：(.+)$/mu.exec(result.stderr)?.[1]?.trim();
      expect(logPath).toBeTruthy();
      expect(readFileSync(logPath ?? '', 'utf8')).not.toContain(marker);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
