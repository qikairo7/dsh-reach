import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const greenZoneCli = join(root, 'scripts/green-zone.ts');
const checkTlaCli = join(root, 'scripts/check-tla.ts');

function inTempDir(prefix: string, run: (work: string) => void): void {
  const work = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test.describe('TLA-ts 门禁', { platforms: ['node'], tags: ['tla', 'smoke'] }, () => {
  test('单独修改验证脚本、模型或请求策略时，green-zone 要求增强审查', () => {
    inTempDir('dsh-green-zone-tla-', (work) => {
      const files = join(work, 'files.json');
      for (const path of ['scripts/check-tla.ts', 'scripts/tla/attempts.tla.ts', 'src/attemptPolicy.ts']) {
        writeFileSync(files, JSON.stringify([path]));
        const run = spawnSync(process.execPath, [greenZoneCli, files], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
        expect(run.status, run.stderr).toBe(0);
        const decision = JSON.parse(run.stdout);
        expect(decision.eligible, path).toBe(false);
        expect(decision.redLinePaths).toEqual([path]);
      }
    });
  });

  test('没有回退来源却允许快速搜索两次时，check-tla 退出并报告反例', { tags: ['good'] }, () => {
    inTempDir('dsh-check-tla-', (work) => {
      const model = 'scripts/tla/attempts.tla.ts';
      mkdirSync(dirname(join(work, model)), { recursive: true });
      copyFileSync(join(root, model), join(work, model));
      mkdirSync(join(work, 'src'));
      const policy = readFileSync(join(root, 'src/attemptPolicy.ts'), 'utf8');
      const broken = policy.replace(/(export function fastSearchLimit[^{]+\{)[^}]+\}/u, '$1 return 2; }');
      expect(broken).not.toBe(policy);
      writeFileSync(join(work, 'src/attemptPolicy.ts'), broken);
      const run = spawnSync(process.execPath, [checkTlaCli], { cwd: work, encoding: 'utf8', timeout: 120_000, windowsHide: true });
      expect(run.status, run.stderr).toBe(1);
      expect(run.stdout).toContain('configuredLimit');
      expect(run.stdout).toContain('startSearch(0)');
    });
  });
});
