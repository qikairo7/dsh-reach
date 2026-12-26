import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'e2e';

const MODULE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/pr-review/evidence.ts');

import type { ReviewEvidenceResult as Report } from '../scripts/pr-review/evidence.ts';

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function writeRepoFile(root: string, path: string, content: string): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function commitAll(root: string, message: string): string {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

function runCli(cwd: string, base: string, head: string, allowed: readonly string[]): Report {
  const run = spawnSync(process.execPath, [MODULE_PATH, base, head, JSON.stringify(allowed)], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
  if (run.status !== 0) throw new Error(`CLI failed: ${run.stderr}`);
  const parsed: unknown = JSON.parse(run.stdout);
  if (!parsed || typeof parsed !== 'object') throw new Error('CLI 输出不是对象');
  const report = parsed as Partial<Report>;
  if (typeof report.mergeBase !== 'string' || !Array.isArray(report.lines) || !report.scope || !Array.isArray(report.scope.files))
    throw new Error('CLI 输出缺少 mergeBase、lines 或 scope.files');
  if (report.scope.safety !== 'unverified' || typeof report.scope.complete !== 'boolean' || !Array.isArray(report.scope.addedRisks))
    throw new Error('CLI scope 字段契约不符');
  return report as Report;
}

function buildPositionFixture() {
  const root = mkdtempSync(join(tmpdir(), 'review-position-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', '{{EMAIL_pl6ktxub}}');
  git(root, 'config', 'user.name', 'Position Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  writeRepoFile(
    root,
    'src/anchor.ts',
    [
      "import { exec, spawn } from 'node:child_process';",
      'export function runBoth(cmd: string) {',
      '  const a = exec(cmd);',
      '  return a;',
      '}',
      'export function keepGuard(host: string) {',
      "  if (!host) throw new Error('denied-secret-detail');",
      '  return host;',
      '}',
      '',
    ].join('\n'),
  );
  writeRepoFile(
    root,
    'src/equal.ts',
    ["import { exec } from 'node:child_process';", 'export function first(cmd: string) {', '  return exec(cmd);', '}', ''].join('\n'),
  );
  writeRepoFile(
    root,
    'src/gone.ts',
    ['export function guardGone(host: string) {', "  if (!host) throw new Error('gone-secret');", '  return host;', '}', ''].join('\n'),
  );
  writeRepoFile(
    root,
    'src/old-name.ts',
    [
      'export function renamed(cmd: string, flag = false) {',
      '  if (flag) return cmd;',
      '  return cmd.trim();',
      '}',
      'export const extraA = 1;',
      'export const extraB = 2;',
      'export const extraC = 3;',
      ...Array.from({ length: 18 }, (_, i) => `export const item${i} = ${i};`),
      '',
    ].join('\n'),
  );
  writeRepoFile(root, 'src/pair-only.ts', 'export const pairOld = 1;\n');
  const base = commitAll(root, 'base');
  writeRepoFile(
    root,
    'src/anchor.ts',
    [
      "import { exec, spawn } from 'node:child_process';",
      'export function runBoth(cmd: string) {',
      '  const a = exec(cmd);',
      '  const b = spawn(cmd);',
      '  return [a, b];',
      '}',
      'export function keepGuard(host: string) {',
      '  return host;',
      '}',
      '',
    ].join('\n'),
  );
  writeRepoFile(
    root,
    'src/equal.ts',
    [
      "import { exec, execFile } from 'node:child_process';",
      'export function second(cmd: string) {',
      '  const trimmed = cmd.trim();',
      '  const cached = trimmed.toLowerCase();',
      '  if (cached === "") return null;',
      '  return execFile(trimmed, []);',
      '}',
      '',
    ].join('\n'),
  );
  git(root, 'rm', '-q', 'src/gone.ts');
  git(root, 'mv', 'src/old-name.ts', 'src/new-name.ts');
  writeRepoFile(
    root,
    'src/new-name.ts',
    [
      'export function renamed(cmd: string, flag = true) {',
      '  if (flag) return cmd;',
      '  return cmd.trim();',
      '}',
      'export const extraA = 1;',
      'export const extraB = 2;',
      'export const extraC = 3;',
      ...Array.from({ length: 18 }, (_, i) => `export const item${i} = ${i};`),
      '',
    ].join('\n'),
  );
  git(root, 'mv', 'src/pair-only.ts', 'src/pair-renamed.ts');
  writeRepoFile(root, 'docs/note.md', 'docs only\n');
  writeRepoFile(root, 'src/outside.ts', 'export const outsideMarker = "OUTSIDE_SECRET_VALUE";\n');
  const head = commitAll(root, 'head');
  return { root, base, head };
}

test.describe('PR 静态证据行级定位与覆盖范围', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('新增风险与移除防护按 diff 新旧侧改动行锚定，去重且不拿未改动行冒充', () => {
    const fixture = buildPositionFixture();
    try {
      const allowed = [
        'src/anchor.ts',
        'src/equal.ts',
        'src/gone.ts',
        'src/old-name.ts',
        'src/new-name.ts',
        'src/pair-only.ts',
        'src/pair-renamed.ts',
        'docs/note.md',
        'src/outside.ts',
      ];
      const result = runCli(fixture.root, fixture.base, fixture.head, allowed);
      const scope = result.scope;
      assert.equal(scope.baseTip, fixture.base);
      assert.equal(scope.head, fixture.head);
      assert.equal(scope.mergeBase, fixture.base);
      assert.equal(scope.safety, 'unverified');
      assert.ok(scope.addedRisks.some((item) => item.path === 'src/anchor.ts' && item.line === 4 && item.tag === '子进程调用'));
      assert.ok(!scope.addedRisks.some((item) => item.path === 'src/anchor.ts' && item.line === 3 && item.tag === '子进程调用'));
      assert.ok(scope.addedRisks.some((item) => item.path === 'src/equal.ts' && item.line === 6 && item.tag === '子进程调用'));
      assert.equal(
        scope.addedRisks.filter((item) => item.path === 'src/anchor.ts' && item.line === 4 && item.tag === '子进程调用').length,
        1,
      );
      assert.ok(scope.removedGuards.some((item) => item.path === 'src/anchor.ts' && item.line === 7 && item.tag === '条件守卫分支'));
      assert.ok(!scope.removedGuards.some((item) => item.path === 'src/equal.ts' && item.tag === '子进程调用'));
      assert.ok(scope.removedGuards.some((item) => item.path === 'src/gone.ts' && item.line === 2 && item.tag === '条件守卫分支'));
      const text = result.lines.join('\n');
      assert.ok(text.includes('src/equal.ts:6'));
      assert.ok(text.includes('src/gone.ts'));
      for (const leaked of ['denied-secret-detail', 'gone-secret', 'OUTSIDE_SECRET_VALUE']) {
        assert.ok(!text.includes(leaked));
        assert.ok(!JSON.stringify(scope).includes(leaked));
      }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('scope 逐文件给出 reviewed/skipped/why，处理删除、改名双向授权和截断边界', () => {
    const fixture = buildPositionFixture();
    try {
      const allowed = [
        'src/anchor.ts',
        'src/equal.ts',
        'src/gone.ts',
        'src/old-name.ts',
        'src/new-name.ts',
        'src/pair-renamed.ts',
        'docs/note.md',
      ];
      const result = runCli(fixture.root, fixture.base, fixture.head, allowed);
      const byPath = new Map(result.scope.files.map((file) => [file.path, file]));
      assert.equal(byPath.get('src/anchor.ts')?.state, 'reviewed');
      assert.equal(byPath.get('src/gone.ts')?.status, 'D');
      assert.equal(byPath.get('src/new-name.ts')?.status, 'R');
      assert.equal(byPath.get('src/new-name.ts')?.oldPath, 'src/old-name.ts');
      assert.equal(byPath.get('src/pair-renamed.ts')?.state, 'skipped');
      assert.ok(byPath.get('src/pair-renamed.ts')?.why.includes('未授权'));
      assert.equal(byPath.get('docs/note.md')?.state, 'skipped');
      assert.ok((byPath.get('docs/note.md')?.why.length ?? 0) > 0);
      assert.equal(byPath.get('src/outside.ts')?.state, 'skipped');
      for (const file of result.scope.files) assert.ok(file.why.length > 0);
      assert.equal(result.scope.complete, false);
      assert.equal(result.scope.truncated, false);
      assert.ok(result.lines.join('\n').includes('merge-base 侧 src/pair-only.ts 未授权'));

      const fullAllowed = [...allowed, 'src/pair-only.ts', 'src/outside.ts'];
      const full = runCli(fixture.root, fixture.base, fixture.head, fullAllowed);
      assert.equal(full.scope.truncated, false);
      assert.equal(full.scope.complete, false);
      assert.equal(full.scope.skippedFiles, 1);
      assert.equal(full.scope.safety, 'unverified');
      writeRepoFile(fixture.root, 'src/new.ts', 'export const value = 1;\n');
      const next = commitAll(fixture.root, 'code only');
      const codeOnly = runCli(fixture.root, fixture.head, next, ['src/new.ts']);
      assert.equal(codeOnly.scope.complete, true);
      assert.equal(codeOnly.scope.safety, 'unverified');
      assert.equal(runCli(fixture.root, fixture.head, next, []).scope.complete, false);
      assert.equal(full.scope.files.find((file) => file.path === 'src/new-name.ts')?.state, 'reviewed');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
