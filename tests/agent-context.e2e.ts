import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';

test.describe('开发指令与离线评测的边界', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('离线查看逻辑测试命令不依赖 pnpm 或 Corepack 缓存', () => {
    const root = mkdtempSync(join(tmpdir(), 'reach-offline-'));
    try {
      const runner = join(import.meta.dirname, '../scripts/e2e-run.ts');
      const result = spawnSync(process.execPath, [runner, '--target', 'logic', '--help'], {
        cwd: root,
        env: { ...process.env, PNPM_BIN: join(root, 'missing-pnpm'), COREPACK_ENABLE_NETWORK: '0', COREPACK_HOME: root },
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('--target');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
