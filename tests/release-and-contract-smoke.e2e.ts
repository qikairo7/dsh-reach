import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const VERIFY_TARBALL = join(ROOT, 'scripts/verify-tarball.ts');

test.describe('发布冒烟与规则清单契约一致性', { platforms: ['node'], tags: ['smoke', 'release', 'contract'] }, () => {
  test('发布包入口与元数据一致，版本不匹配时拒绝', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-smoke-pkg-'));
    try {
      const pkgDir = join(dir, 'package');
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(
        join(pkgDir, 'package.json'),
        JSON.stringify({ name: '@qikairo7/dsh-reach', version: '1.2.3', main: './dist/index.js', type: 'module' }),
      );
      const r = spawnSync(process.execPath, [VERIFY_TARBALL, pkgDir, '9.9.9'], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
      expect(r.status).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('规则清单文件、AGENTS.md 区块与执行器锚点一致', () => {
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts/check-rules.ts')], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20_000,
      windowsHide: true,
    });
    expect(r.status, r.stderr).toBe(0);
    const manifest = JSON.parse(readFileSync(join(ROOT, 'docs/rule-manifest.json'), 'utf8')) as Array<{ id: string; location: string }>;
    expect(manifest.length).toBeGreaterThanOrEqual(8);
    for (const item of manifest) {
      expect(existsSync(join(ROOT, item.location))).toBe(true);
    }
  });

  test('契约 oxlint 规则真实拦截单元测试框架与内部模块导入', () => {
    mkdirSync(join(ROOT, '.e2e', 'contract-lint'), { recursive: true });
    const dir = mkdtempSync(join(ROOT, '.e2e', 'contract-lint', 'tests-'));
    try {
      const bad = join(dir, 'bad.e2e.ts');
      writeFileSync(
        bad,
        "import { test } from 'node:test';\nimport { foo } from '../src/internal.ts';\ntest('bad', () => { void foo; });\n",
      );
      const oxlintBin = join(ROOT, 'node_modules/oxlint/bin/oxlint');
      const r = spawnSync(process.execPath, [oxlintBin, '--config', join(ROOT, '.oxlintrc.json'), '--no-ignore', bad], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
      });
      expect(r.status, r.stdout + r.stderr).not.toBe(0);
      expect(r.stdout + r.stderr).toContain('no-unit-tests');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
