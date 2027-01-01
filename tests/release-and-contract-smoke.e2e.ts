import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const VERIFY_TARBALL = join(ROOT, 'scripts/verify-tarball.ts');
const RULE_FIXTURE_FILES = [
  'scripts/check-rules.ts',
  'config/rule-manifest.ts',
  'config/oxlint-contracts.mjs',
  '.oxlintrc.json',
  'scripts/check-standards.ts',
  'tests/security-boundaries.e2e.ts',
  'tests/session-and-state.e2e.ts',
] as const;

function createRuleFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-rule-manifest-'));
  for (const file of RULE_FIXTURE_FILES) {
    const target = join(dir, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(ROOT, file), target);
  }
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs/rule-manifest.json'), '[]\n');
  writeFileSync(join(dir, 'AGENTS.md'), '# 自定义路由地图\n\n不得由规则生成器改写。\n');
  return dir;
}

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

  test('规则清单文件与执行器锚点一致', () => {
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts/check-rules.ts')], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20_000,
      windowsHide: true,
    });
    expect(r.status, r.stderr).toBe(0);
    const manifest = JSON.parse(readFileSync(join(ROOT, 'docs/rule-manifest.json'), 'utf8')) as Array<{ id: string; location: string }>;
    expect(manifest.length).toBeGreaterThanOrEqual(8);
    expect(manifest).toHaveLength(9);
    for (const item of manifest) {
      expect(existsSync(join(ROOT, item.location))).toBe(true);
    }
  });

  test('规则清单 --write 只更新 JSON，不改写 AGENTS.md', () => {
    const dir = createRuleFixture();
    try {
      const agentsPath = join(dir, 'AGENTS.md');
      const before = readFileSync(agentsPath, 'utf8');
      const r = spawnSync(process.execPath, [join(dir, 'scripts/check-rules.ts'), '--write'], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
      });
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(agentsPath, 'utf8')).toBe(before);
      const manifest = JSON.parse(readFileSync(join(dir, 'docs/rule-manifest.json'), 'utf8')) as unknown[];
      expect(manifest).toHaveLength(9);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('规则清单拒绝 JSON 漂移与执行器锚点缺失', () => {
    const dir = createRuleFixture();
    try {
      const script = join(dir, 'scripts/check-rules.ts');
      const jsonPath = join(dir, 'docs/rule-manifest.json');
      const write = spawnSync(process.execPath, [script, '--write'], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
      });
      expect(write.status, write.stderr).toBe(0);
      const validJson = readFileSync(jsonPath, 'utf8');

      writeFileSync(jsonPath, '[]\n');
      const drift = spawnSync(process.execPath, [script], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
      });
      expect(drift.status).not.toBe(0);
      expect(drift.stderr).toContain('docs/rule-manifest.json 与 config/rule-manifest.ts 不一致');

      writeFileSync(jsonPath, validJson);
      const executorPath = join(dir, 'config/oxlint-contracts.mjs');
      writeFileSync(executorPath, readFileSync(executorPath, 'utf8').replaceAll('no-unit-tests', 'renamed-rule-anchor'));
      const missingAnchor = spawnSync(process.execPath, [script], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
      });
      expect(missingAnchor.status).not.toBe(0);
      expect(missingAnchor.stderr).toContain('no-unit-tests');
      expect(missingAnchor.stderr).toContain('不存在');
    } finally {
      rmSync(dir, { recursive: true, force: true });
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
