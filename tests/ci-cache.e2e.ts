import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

test.describe('CI 依赖缓存', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('拓扑检查拒绝两个 Linux 工作流同时写入同一份 pnpm 缓存', () => {
    const root = resolve(import.meta.dirname, '..');
    mkdirSync(join(root, 'tmp'), { recursive: true });
    const copy = mkdtempSync(join(root, 'tmp', 'ci-cache-'));
    try {
      for (const entry of ['src', 'config', '.github/workflows', 'scripts/topology.ts', 'package.json']) {
        cpSync(join(root, entry), join(copy, entry), { recursive: true });
      }
      const check = () =>
        spawnSync(process.execPath, ['scripts/topology.ts', '--check'], {
          cwd: copy,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 30_000,
        });
      const baseline = check();
      expect(baseline.status, baseline.stderr).toBe(0);
      const workflows = join(copy, '.github/workflows');
      cpSync(join(workflows, 'check.yml'), join(workflows, 'second-check.yml'));
      const conflict = check();
      expect(conflict.status).toBe(1);
      expect(conflict.stderr).toContain('pnpm-cache-conflict');
      expect(conflict.stderr).toContain('check.yml');
      expect(conflict.stderr).toContain('second-check.yml');
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
