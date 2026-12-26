import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { expect, test } from 'e2e';

test.describe('Git 历史迁移', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('离线恢复主线、标签和 Wiki，排除工作副本和私有分支，拒绝覆盖与损坏的历史', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'dsh-history-'));
    const cli = resolve(import.meta.dirname, '../scripts/continuity.ts');
    const git = (dir: string, ...args: string[]) =>
      execFileSync('git', args, { cwd: join(cwd, dir), encoding: 'utf8', stdio: 'pipe' }).trim();
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, timeout: 30000, encoding: 'utf8' });
    try {
      for (const dir of ['.', 'wiki']) {
        mkdirSync(join(cwd, dir), { recursive: true });
        git(dir, 'init', '-q', '-b', dir === '.' ? 'main' : 'master');
        writeFileSync(join(cwd, dir, 'file'), dir);
        git(dir, 'add', 'file');
        git(
          dir,
          '-c',
          'user.name=fixture',
          '-c',
          'user.email=fixture@example.invalid',
          '-c',
          'commit.gpgsign=false',
          'commit',
          '-qm',
          'base',
        );
        git(dir, 'branch', 'private');
        writeFileSync(join(cwd, dir, 'file'), 'uncommitted');
      }
      git('.', '-c', 'tag.gpgSign=false', 'tag', 'v1');
      const created = run('capture', 'backup', 'wiki');
      expect(created.status, created.stderr).toBe(0);
      expect(run('capture', 'backup').status).toBe(1);
      const restored = run('restore', 'backup', 'restored');
      expect(restored.status, restored.stderr).toBe(0);
      expect(git('restored/repository.git', 'show', 'v1:file')).toBe('.');
      expect(git('restored/wiki.git', 'show', 'HEAD:file')).toBe('wiki');
      expect(git('restored/repository.git', 'branch', '--list', 'private')).toBe('');
      expect(run('restore', 'backup', 'restored').status).toBe(1);
      appendFileSync(join(cwd, 'backup', 'wiki.bundle'), 'damage');
      expect(run('restore', 'backup', 'damaged').status).toBe(1);
      expect(existsSync(join(cwd, 'damaged'))).toBe(false);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
