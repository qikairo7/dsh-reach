import { spawnSync } from 'node:child_process';
import { expect, test } from 'e2e';

test.describe('状态转换门禁', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('单独修改轮换、配额或发布恢复策略时要求人工审查', () => {
    for (const file of ['src/keyRotation.ts', 'src/quotaPolicy.ts', 'scripts/release-recovery.ts']) {
      const run = spawnSync(process.execPath, ['scripts/green-zone.ts'], {
        env: { ...process.env, PR_FILES_JSON: JSON.stringify([file]) },
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(run.stdout), file).toMatchObject({ eligible: false, redLinePaths: [file] });
    }
  });
});
