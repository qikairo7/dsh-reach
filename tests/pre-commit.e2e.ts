import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const repoRoot = resolve(import.meta.dirname, '..');
const preCommitScript = join(repoRoot, 'scripts/pre-commit.ts');
const hookSource = readFileSync(join(repoRoot, '.githooks/pre-commit'), 'utf8');

function makeFixture(run: (cwd: string) => void): void {
  const cwd = mkdtempSync(join(tmpdir(), 'reach-precommit-'));
  try {
    run(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function put(cwd: string, path: string, content: string): void {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  return result.stdout.trim();
}

function cli(cwd: string, args: string[] = ['--staged']) {
  const result = spawnSync(process.execPath, [preCommitScript, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
    env: { ...process.env, PATH: process.env.PATH },
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim(), all: result.stdout + result.stderr };
}

test.describe('提交前检查与规则入口门禁', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('移除自动安装参数且不修改本地 core.hooksPath，--install 仅在显式执行时设置', () => {
    makeFixture((cwd) => {
      const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
      expect(pkg.scripts.prepare).toBeUndefined();
      git(cwd, 'init', '--quiet', '--template=');
      mkdirSync(join(cwd, '.githooks'), { recursive: true });
      writeFileSync(join(cwd, '.githooks/pre-commit'), hookSource);
      git(cwd, 'config', 'core.hooksPath', 'custom-hooks');
      const rejected = cli(cwd, ['--auto-install']);
      expect(rejected.status).toBe(2);
      expect(rejected.stderr).not.toContain('--auto-install');
      expect(git(cwd, 'config', '--local', '--get', 'core.hooksPath')).toBe('custom-hooks');
      git(cwd, 'config', '--local', '--unset', 'core.hooksPath');
      const explicit = cli(cwd, ['--install']);
      expect(explicit.status).toBe(0);
      expect(explicit.stdout).toContain('core.hooksPath=.githooks');
      expect(git(cwd, 'config', '--local', '--get', 'core.hooksPath')).toBe('.githooks');
    });
  });
  test('拦截敏感文件名、非白名单规则入口与文档首句缺失，报错含修法与临时日志路径', () => {
    makeFixture((cwd) => {
      git(cwd, 'init', '--quiet', '--template=');
      git(cwd, 'config', 'user.name', 'fixture');
      git(cwd, 'config', 'user.email', 'fixture@example.invalid');
      put(cwd, 'README.md', '# Fixture\n');
      git(cwd, 'add', 'README.md');
      git(cwd, 'commit', '-qm', 'base');
      put(cwd, '.env.production', 'API_KEY=placeholder\n');
      put(cwd, 'docs/CLAUDE.md', '# 平行规则\n');
      put(cwd, 'docs/topic/AGENTS.md', '# 非白名单局部规则\n');
      put(cwd, 'docs/missing-when.md', '# 文档\n\n直接写正文没有时机说明。\n');
      put(cwd, 'REVIEW.md', '# 审查\n\n什么时候读本文：审查时读。\n' + '第\n'.repeat(60));
      git(cwd, 'add', '.env.production', 'docs', 'REVIEW.md');
      const result = cli(cwd);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('pre-commit: FAIL');
      expect(result.stderr).toContain('修法：');
      expect(result.stderr).toContain('全部明细：');
      expect(result.stderr.split('\n')).toHaveLength(1);
      const logPath = result.stderr.split('全部明细：')[1]?.trim() ?? '';
      expect(existsSync(logPath)).toBe(true);
      const log = readFileSync(logPath, 'utf8');
      expect(log).toContain('secret/file-name');
      expect(log).toContain('docs/CLAUDE.md');
      expect(log).toContain('docs/topic/AGENTS.md');
      expect(log).toContain('docs/missing-when.md');
      expect(log).toContain('REVIEW.md');
    });
  });

  test('只按暂存区内容检查：已暂存的非空断言被拒，未暂存工作区改动不干扰已暂存的干净版本', () => {
    makeFixture((cwd) => {
      git(cwd, 'init', '--quiet', '--template=');
      git(cwd, 'config', 'user.name', 'fixture');
      git(cwd, 'config', 'user.email', 'fixture@example.invalid');
      git(cwd, 'config', 'core.autocrlf', 'false');
      const prettierConfig = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).prettier;
      writeFileSync(join(cwd, 'package.json'), JSON.stringify({ type: 'module', prettier: prettierConfig }) + '\n');
      put(cwd, 'src/base.ts', 'export const base = 1;\n');
      git(cwd, 'add', 'package.json', 'src/base.ts');
      git(cwd, 'commit', '-qm', 'base');
      writeFileSync(join(cwd, 'src/clean.ts'), "export const clean = 'ok';\n");
      git(cwd, 'add', 'src/clean.ts');
      put(cwd, 'src/clean.ts', 'export const clean = value!.field;\n');
      const cleanPass = cli(cwd);
      expect(cleanPass.status, cleanPass.all).toBe(0);
      git(cwd, 'add', 'src/clean.ts');
      const dirtyFail = cli(cwd);
      expect(dirtyFail.status).toBe(1);
      expect(dirtyFail.all).toContain('src/clean.ts:1');
      expect(dirtyFail.all).toContain('non-null assertion');
    });
  });

  test('手改生成文件但不运行生成器会被暂存快照比对拒绝，并通过真实 git commit 钩子拦截', () => {
    const baseDir = join(repoRoot, '.e2e', 'pre-commit-tests');
    mkdirSync(baseDir, { recursive: true });
    const tempParent = mkdtempSync(join(baseDir, 'gen-'));
    const cwd = join(tempParent, 'repo');
    mkdirSync(cwd);
    try {
      git(cwd, 'init', '--quiet', '--template=');
      git(cwd, 'config', 'user.name', 'fixture');
      git(cwd, 'config', 'user.email', 'fixture@example.invalid');
      git(cwd, 'config', 'commit.gpgsign', 'false');
      git(cwd, 'config', 'core.autocrlf', 'false');
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
      const pkgText = JSON.stringify({ type: 'module', prettier: manifest.prettier }, null, 2) + '\n';
      writeFileSync(join(cwd, 'package.json'), pkgText);
      for (const file of [
        'scripts/pre-commit.ts',
        'scripts/rule-docs.ts',
        'scripts/green-zone.ts',
        'scripts/dev-runtime.ts',
        'scripts/windows-process-tree.ts',
        'scripts/posix-process-group.ts',
      ]) {
        const dest = join(cwd, file);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(join(repoRoot, file), dest);
      }
      cpSync(join(repoRoot, 'src'), join(cwd, 'src'), { recursive: true });
      for (const file of [
        '.node-version',
        '.gitignore',
        'README.md',
        'README.en.md',
        'package.json',
        'docs/configuration.md',
        'docs/configuration.en.md',
      ]) {
        const dest = join(cwd, file);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(join(repoRoot, file), dest);
      }
      symlinkSync(join(repoRoot, 'node_modules'), join(cwd, 'node_modules'), 'junction');
      git(cwd, 'add', 'package.json', 'docs', 'src', 'scripts');
      git(cwd, 'commit', '-qm', 'base');
      put(cwd, '.githooks/pre-commit', hookSource);
      chmodSync(join(cwd, '.githooks/pre-commit'), 0o755);
      git(cwd, 'config', 'core.hooksPath', '.githooks');
      const original = readFileSync(join(cwd, 'docs/configuration.md'), 'utf8');
      const edited = original.replace(/\| `false` \|/u, '| `true` |');
      expect(edited).not.toBe(original);
      writeFileSync(join(cwd, 'docs/configuration.md'), edited);
      const prettierBin = join(repoRoot, 'node_modules/prettier/bin/prettier.cjs');
      const fmt = spawnSync(process.execPath, [prettierBin, '--write', 'docs/configuration.md'], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30_000,
      });
      expect(fmt.status, fmt.stderr).toBe(0);
      git(cwd, 'add', 'docs/configuration.md');
      const checkResult = cli(cwd);
      expect(checkResult.status).toBe(1);
      const checkLog = checkResult.stderr.split('全部明细：')[1]?.trim() ?? '';
      expect(readFileSync(checkLog, 'utf8')).toContain('generated/config-reference');
      expect(readFileSync(checkLog, 'utf8')).not.toContain('ERR_MODULE_NOT_FOUND');
      const snapshotUsesStagedScript = (() => {
        writeFileSync(join(cwd, 'docs/configuration.md'), original);
        mkdirSync(join(cwd, 'scripts'), { recursive: true });
        copyFileSync(join(repoRoot, 'scripts/config-reference.ts'), join(cwd, 'scripts/config-reference.ts'));
        git(cwd, 'add', 'docs/configuration.md', 'scripts/config-reference.ts', 'scripts/pre-commit.ts');
        writeFileSync(join(cwd, 'scripts/config-reference.ts'), "throw new Error('WORKTREE_SCRIPT_RAN');\n", 'utf8');
        const run = spawnSync(process.execPath, [join(cwd, 'scripts/pre-commit.ts'), '--staged'], {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 60_000,
        });
        const result = { status: run.status ?? -1, all: (run.stdout ?? '') + (run.stderr ?? '') };
        copyFileSync(join(repoRoot, 'scripts/config-reference.ts'), join(cwd, 'scripts/config-reference.ts'));
        writeFileSync(join(cwd, 'docs/configuration.md'), edited);
        git(cwd, 'add', 'docs/configuration.md');
        return result;
      })();
      expect(snapshotUsesStagedScript.status, `未暂存工作树生成器抛错不得影响暂存快照：${snapshotUsesStagedScript.all}`).toBe(0);
      const commitResult = spawnSync('git', ['commit', '-qm', 'should fail'], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60_000,
      });
      expect(commitResult.status, commitResult.stdout + commitResult.stderr).not.toBe(0);
      expect(commitResult.stdout + commitResult.stderr).toContain('pre-commit: FAIL');
      const generate = spawnSync(process.execPath, [join(repoRoot, 'scripts/config-reference.ts'), '--write'], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30_000,
      });
      expect(generate.status, generate.stderr).toBe(0);
      git(cwd, 'add', 'docs/configuration.md', 'docs/configuration.en.md');
      const repairedCheck = cli(cwd);
      expect(repairedCheck.status, repairedCheck.all).toBe(0);
      put(cwd, 'docs/notes.md', '# 修复说明\n\n什么时候读本文：验证正常提交时阅读本文。\n');
      git(cwd, 'add', 'docs/notes.md');
      const goodCommit = spawnSync('git', ['commit', '-qm', 'should pass'], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60_000,
      });
      expect(goodCommit.status, goodCommit.stdout + goodCommit.stderr).toBe(0);
      expect(git(cwd, 'log', '-1', '--pretty=%s')).toBe('should pass');
    } finally {
      rmSync(tempParent, { recursive: true, force: true });
    }
  });

  test('暂存区新增真实密钥特征串与超 1500 行源码预算分别被对应规则拒绝', () => {
    makeFixture((cwd) => {
      git(cwd, 'init', '--quiet', '--template=');
      git(cwd, 'config', 'user.name', 'fixture');
      git(cwd, 'config', 'user.email', 'fixture@example.invalid');
      git(cwd, 'config', 'core.autocrlf', 'false');
      put(cwd, 'package.json', '{"type":"module"}\n');
      put(cwd, 'src/base.ts', 'export const base = 1;\n');
      git(cwd, 'add', 'package.json', 'src/base.ts');
      git(cwd, 'commit', '-qm', 'base');
      const key = ['sk', 'live', '4eC39HqLyjWDarjtT1zdp7dc'].join('_');
      put(cwd, 'src/secret-holder.ts', `export const value = "${key}";\n`);
      git(cwd, 'add', 'src/secret-holder.ts');
      const secretResult = cli(cwd);
      expect(secretResult.status, secretResult.all).toBe(1);
      expect(secretResult.all).toContain('secret/gitleaks');
      expect(secretResult.all).not.toContain(key);
      git(cwd, 'rm', '-q', '--cached', 'src/secret-holder.ts');
      const bigSource = Array.from({ length: 1510 }, (_, index) => `export const item${index} = ${index};`).join('\n') + '\n';
      put(cwd, 'src/big.ts', bigSource);
      git(cwd, 'add', 'src/big.ts');
      const budgetResult = cli(cwd);
      expect(budgetResult.status, budgetResult.all).toBe(1);
      expect(budgetResult.all).toContain('1500');
      const logPath = budgetResult.stderr.split('全部明细：')[1]?.trim() ?? '';
      expect(readFileSync(logPath, 'utf8')).toContain('budget/source-lines');
    });
  });

  test('合并提交暂存检查只按被合入分支计算净增量，不把主干文件误算为本次新增', () => {
    makeFixture((cwd) => {
      git(cwd, 'init', '--quiet', '--template=');
      git(cwd, 'config', 'user.name', 'fixture');
      git(cwd, 'config', 'user.email', 'fixture@example.invalid');
      git(cwd, 'config', 'core.autocrlf', 'false');
      git(cwd, 'config', 'commit.gpgsign', 'false');
      put(cwd, 'package.json', '{"type":"module"}\n');
      git(cwd, 'add', 'package.json');
      git(cwd, 'commit', '-qm', 'base');
      git(cwd, 'branch', 'main');
      git(cwd, 'checkout', '-qb', 'incoming');
      const manyLines = Array.from({ length: 4800 }, (_, index) => `line-${index}`).join('\n') + '\n';
      put(cwd, 'docs/notes.txt', manyLines);
      git(cwd, 'add', 'docs/notes.txt');
      git(cwd, 'commit', '-qm', 'incoming big docs');
      git(cwd, 'checkout', '-q', 'main');
      put(cwd, 'src/small.ts', 'export const small = 1;\n');
      git(cwd, 'add', 'src/small.ts');
      git(cwd, 'commit', '-qm', 'small main change');
      git(cwd, 'merge', '--no-commit', '--no-ff', 'incoming');
      git(cwd, 'update-ref', 'refs/remotes/origin/main', 'incoming');
      const result = cli(cwd);
      expect(result.status, result.all).toBe(0);
      expect(result.stdout).toContain('pre-commit: PASS');
    });
  });

  test('合并非主线分支时不漏计被合入分支的超预算改动且拦截残留冲突标记', () => {
    makeFixture((cwd) => {
      git(cwd, 'init', '--quiet', '--template=');
      git(cwd, 'config', 'user.name', 'fixture');
      git(cwd, 'config', 'user.email', 'fixture@example.invalid');
      git(cwd, 'config', 'core.autocrlf', 'false');
      git(cwd, 'config', 'commit.gpgsign', 'false');
      put(cwd, 'package.json', '{"type":"module"}\n');
      git(cwd, 'add', 'package.json');
      git(cwd, 'commit', '-qm', 'base');
      git(cwd, 'branch', '-M', 'main');
      git(cwd, 'checkout', '-qb', 'side');
      const bigSource = Array.from({ length: 1600 }, (_, index) => `export const side${index} = ${index};`).join('\n') + '\n';
      put(cwd, 'src/side.ts', bigSource);
      git(cwd, 'add', 'src/side.ts');
      git(cwd, 'commit', '-qm', 'side adds big source');
      git(cwd, 'checkout', '-q', 'main');
      put(cwd, 'docs/notes.txt', 'main only\n');
      git(cwd, 'add', 'docs/notes.txt');
      git(cwd, 'commit', '-qm', 'main local commit');
      git(cwd, 'merge', '--no-commit', '--no-ff', 'side');
      const sideMerge = cli(cwd);
      expect(sideMerge.status, sideMerge.all).toBe(1);
      expect(sideMerge.all).toContain('budget/source-lines');
      git(cwd, 'merge', '--abort');
      put(
        cwd,
        'docs/conflicted.md',
        '# 冲突样例\n\n什么时候读本文：测试冲突标记拦截时阅读本文。\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n',
      );
      git(cwd, 'add', 'docs/conflicted.md');
      const marker = cli(cwd);
      expect(marker.status, marker.all).toBe(1);
      const markerLog = marker.stderr.split('全部明细：')[1]?.trim() ?? '';
      expect(readFileSync(markerLog, 'utf8')).toContain('merge/conflict-markers');
    });
  });
});
