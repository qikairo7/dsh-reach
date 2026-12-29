import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

import { createTempGitRepo, removeTempDir, runOrThrow } from './support/release-helpers.ts';

const script = resolve(import.meta.dirname, '../scripts/release-notes.ts');

function commitNotes(dir: string) {
  runOrThrow('git', ['add', 'CHANGELOG.md'], dir);
  runOrThrow('git', ['commit', '-qm', 'docs: 更新用户说明'], dir);
  return runOrThrow('git', ['rev-parse', 'HEAD'], dir).trim();
}

function runNotes(dir: string, args: readonly string[]) {
  return spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', windowsHide: true });
}

test.describe('用户发布说明', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('优先读取精确版本分区，并在尚未写入版本标题时使用 Unreleased', () => {
    const { dir } = createTempGitRepo('user-release-notes-');
    try {
      const changelog = join(dir, 'CHANGELOG.md');
      writeFileSync(
        changelog,
        [
          '# Changelog',
          '',
          '## Unreleased',
          '',
          '### 搜索与抓取',
          '',
          '- 来自 Unreleased 的变化。',
          '',
          '## v0.6.1 - 2026-12-30',
          '',
          '### 宿主与设置',
          '',
          '- 来自 v0.6.1 的变化。',
          '',
          '## v0.6.0 - 2026-12-24',
          '',
          '- 已发布内容。',
          '',
        ].join('\n'),
      );
      const versionedSha = commitNotes(dir);
      writeFileSync(changelog, '未提交的错误版本');
      const versionedOut = join(dir, 'versioned');
      const versioned = runNotes(dir, ['generate', 'v0.6.0', versionedSha, '0.6.1', versionedOut]);
      expect(versioned.status, versioned.stderr).toBe(0);
      const versionedNotes = readFileSync(join(versionedOut, 'release-notes.md'), 'utf8');
      for (const heading of ['## 安装', '## 升级', '## 实际用户影响', '## 限制']) {
        expect(versionedNotes).toContain(heading);
      }
      expect(versionedNotes).toContain('来自 v0.6.1 的变化。');
      expect(versionedNotes).not.toContain('来自 Unreleased 的变化。');
      expect(versionedNotes).toContain('dsh plugin --profile web add @qikairo7/dsh-reach');
      expect(versionedNotes).toContain('dsh plugin --profile web update @qikairo7/dsh-reach@latest');
      expect(versionedNotes).not.toContain('未提交的错误版本');
      expect(versionedNotes.indexOf('来自 v0.6.1 的变化。')).toBeLessThan(versionedNotes.indexOf('## 安装'));
      const engineering = JSON.parse(readFileSync(join(versionedOut, 'engineering-changelog.json'), 'utf8')) as {
        commits: Array<{ summary: string }>;
      };
      expect(engineering.commits.some((commit) => commit.summary.includes('add recoverable release planning'))).toBe(true);
      expect(readFileSync(join(versionedOut, 'engineering-changelog.md'), 'utf8')).toContain('| 哈希 | 类型 | 范围 | 破坏性 | 摘要 |');

      writeFileSync(
        changelog,
        [
          '# Changelog',
          '',
          '## Unreleased',
          '',
          '### 搜索与抓取',
          '',
          '- 来自 Unreleased 的变化。',
          '',
          '## v0.6.0 - 2026-12-24',
          '',
          '- 已发布内容。',
          '',
        ].join('\n'),
      );
      const headSha = commitNotes(dir);
      const unreleasedOut = join(dir, 'unreleased');
      const unreleased = runNotes(dir, ['generate', 'v0.6.0', headSha, '0.6.1', unreleasedOut]);
      expect(unreleased.status, unreleased.stderr).toBe(0);
      const unreleasedNotes = readFileSync(join(unreleasedOut, 'release-notes.md'), 'utf8');
      expect(unreleasedNotes).toContain('来自 Unreleased 的变化。');
      expect(unreleasedNotes).toContain('`CHANGELOG.md` 的 `## Unreleased`');
      const stdout = runNotes(dir, ['v0.6.0', headSha, '0.6.1']);
      expect(stdout.status, stdout.stderr).toBe(0);
      expect(stdout.stdout).toBe(unreleasedNotes);
    } finally {
      removeTempDir(dir);
    }
  });

  test('隔离仓库没有 CHANGELOG 时保留生成和工程制品，并明确回退边界', () => {
    const { dir, headSha } = createTempGitRepo('user-release-notes-fallback-');
    try {
      const output = join(dir, 'fallback');
      const result = runNotes(dir, ['generate', 'v0.6.0', headSha, '0.6.1', output]);
      expect(result.status, result.stderr).toBe(0);
      const notes = readFileSync(join(output, 'release-notes.md'), 'utf8');
      expect(notes).toContain('未找到 `CHANGELOG.md`');
      expect(notes).toContain('以下仅为提交记录，用于核对本次变更范围，不等同于用户影响承诺。');
      expect(notes).toContain('add recoverable release planning');
      expect(notes).toContain('## 安装');
      expect(notes).toContain('## 升级');
      expect(notes).toContain('## 限制');
      const engineering = JSON.parse(readFileSync(join(output, 'engineering-changelog.json'), 'utf8')) as {
        commits: Array<{ summary: string }>;
      };
      expect(engineering.commits).toHaveLength(1);
      expect(readFileSync(join(output, 'engineering-changelog.md'), 'utf8')).toContain('add recoverable release planning');
    } finally {
      removeTempDir(dir);
    }
  });

  test('CHANGELOG 存在但没有匹配内容时不虚构用户影响', () => {
    const { dir } = createTempGitRepo('user-release-notes-empty-');
    try {
      writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n## v0.6.0 - 2026-12-24\n\n- 已发布内容。\n');
      const headSha = commitNotes(dir);
      const output = join(dir, 'empty');
      const result = runNotes(dir, ['generate', 'v0.6.0', headSha, '0.6.1', output]);
      expect(result.status, result.stderr).toBe(0);
      const notes = readFileSync(join(output, 'release-notes.md'), 'utf8');
      expect(notes).toContain('未提供 `v0.6.1` 或 `Unreleased` 的用户可见变化记录');
      expect(notes).toContain('本说明不根据提交日志推断用户影响');
      expect(notes).not.toContain('add recoverable release planning');
      expect(readFileSync(join(output, 'engineering-changelog.json'), 'utf8')).toContain('add recoverable release planning');
    } finally {
      removeTempDir(dir);
    }
  });
});
