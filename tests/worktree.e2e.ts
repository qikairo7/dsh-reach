import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { test, expect } from 'e2e';

test.describe('工作树回收', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('主工作树、未登记的任务和仍有改动的工作树均保留', { tags: ['good'] }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'worktree-'));
    const linked = join(dir, 'task');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
    const cleanup = (cwd: string) => spawnSync(process.execPath, [resolve('scripts/worktree.ts'), 'cleanup'], { cwd, encoding: 'utf8' });
    try {
      git('init', '-q');
      writeFileSync(join(dir, '.gitignore'), 'tmp/\n.env\n');
      git('add', '.gitignore');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
      git('worktree', 'add', '-q', '--detach', linked);
      expect(cleanup(dir).stderr).toContain('registered linked worktree');
      mkdirSync(join(linked, 'nested'));
      expect(cleanup(join(linked, 'nested')).stderr).toContain('from the project root');
      if (process.platform === 'win32' && /^[a-z]:/iu.test(dir)) {
        const alias = dir.slice(0, 1).toLowerCase() + dir.slice(1);
        expect(cleanup(alias).stderr).toContain('registered linked worktree');
        expect(cleanup(join(alias, 'task')).stderr).toContain('No setup receipt');
      }
      writeFileSync(join(linked, '.env'), 'private');
      writeFileSync(join(linked, 'notes'), 'work');
      expect(cleanup(linked).stderr).toContain('No setup receipt');
      expect(readFileSync(join(linked, '.env'), 'utf8')).toBe('private');
      expect(readFileSync(join(linked, 'notes'), 'utf8')).toBe('work');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
