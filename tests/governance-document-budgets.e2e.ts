import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const FIXTURE_FILES = ['scripts/check-standards.ts', 'scripts/rule-docs.ts', 'scripts/source-boundary.ts'] as const;
const REVIEW = '# 审查边界\n\n什么时候读本文：审查代码变更时阅读本文。\n规则\n';

function createFixture(): string {
  mkdirSync(join(ROOT, '.e2e'), { recursive: true });
  const dir = mkdtempSync(join(ROOT, '.e2e', 'document-budgets-'));
  for (const file of FIXTURE_FILES) {
    const target = join(dir, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(ROOT, file), target);
  }
  mkdirSync(join(dir, '.github/workflows'), { recursive: true });
  mkdirSync(join(dir, 'tests'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(dir, 'e2e.config.ts'), "export default { tests: ['tests/smoke.e2e.ts'] };\n");
  writeFileSync(join(dir, 'tests/smoke.e2e.ts'), 'export {};\n');
  writeFileSync(join(dir, 'REVIEW.md'), REVIEW);
  const init = spawnSync('git', ['init', '--quiet'], { cwd: dir, encoding: 'utf8', timeout: 20_000, windowsHide: true });
  if (init.error) throw init.error;
  expect(init.status, init.stderr).toBe(0);
  return dir;
}

function runStandards(dir: string) {
  return spawnSync(process.execPath, [join(dir, 'scripts/check-standards.ts')], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
}

function withFixture(run: (dir: string) => void): void {
  const dir = createFixture();
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test.describe('文档治理预算', { platforms: ['node'], tags: ['contract', 'standards'] }, () => {
  test('根 AGENTS.md 按 UTF-8 字节执行 6144 字节边界', () => {
    withFixture((dir) => {
      const exact = '规'.repeat(2048);
      expect(Buffer.byteLength(exact, 'utf8')).toBe(6144);
      writeFileSync(join(dir, 'AGENTS.md'), exact);
      const accepted = runStandards(dir);
      expect(accepted.status, accepted.stderr).toBe(0);
      expect(accepted.stdout).toContain('check-standards: passed');

      const over = exact + 'a';
      expect(over.length).toBeLessThan(6144);
      writeFileSync(join(dir, 'AGENTS.md'), over);
      const rejected = runStandards(dir);
      expect(rejected.status, rejected.stderr).toBe(1);
      expect(rejected.stderr).toContain('AGENTS.md 超过 6144 字节上限（实际 6145 字节）');
    });
  });

  test('根 AGENTS.md 接受 80 行并拒绝第 81 行', () => {
    withFixture((dir) => {
      writeFileSync(join(dir, 'AGENTS.md'), '规则\n'.repeat(80));
      const accepted = runStandards(dir);
      expect(accepted.status, accepted.stderr).toBe(0);

      writeFileSync(join(dir, 'AGENTS.md'), '规则\n'.repeat(81));
      const rejected = runStandards(dir);
      expect(rejected.status, rejected.stderr).toBe(1);
      expect(rejected.stderr).toContain('AGENTS.md 超过 80 行上限（实际 81 行）');
    });
  });

  test('模块 AGENTS.md 保留 50 行上限并拒绝第 51 行', () => {
    withFixture((dir) => {
      writeFileSync(join(dir, 'scripts/AGENTS.md'), '规则\n'.repeat(50));
      const accepted = runStandards(dir);
      expect(accepted.status, accepted.stderr).toBe(0);

      writeFileSync(join(dir, 'scripts/AGENTS.md'), '规则\n'.repeat(51));
      const rejected = runStandards(dir);
      expect(rejected.status, rejected.stderr).toBe(1);
      expect(rejected.stderr).toContain('scripts/AGENTS.md 超过 50 行上限（实际 51 行）');
    });
  });
});
