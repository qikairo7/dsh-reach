import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const VERIFY_TARBALL = join(ROOT, 'scripts/verify-tarball.ts');
const OXLINT_BIN = join(ROOT, 'node_modules/oxlint/bin/oxlint');
const OXLINT_CONFIG = join(ROOT, '.oxlintrc.json');
const TYPE_AWARE_OXLINT_CONFIG = join(ROOT, 'config/oxlint-type-aware.json');
const RULE_FIXTURE_FILES = [
  'scripts/check-rules.ts',
  'config/rule-manifest.ts',
  'config/oxlint-contracts.mjs',
  '.oxlintrc.json',
  'scripts/check-standards.ts',
  'tests/security-boundaries.e2e.ts',
  'tests/session-and-state.e2e.ts',
] as const;
const REVIEW_FIXTURE_FILES = ['scripts/check-standards.ts', 'scripts/rule-docs.ts', 'scripts/source-boundary.ts'] as const;

function runOxlint(file: string, config = OXLINT_CONFIG) {
  return spawnSync(process.execPath, [OXLINT_BIN, '--config', config, '--no-ignore', '--format', 'json', file], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 20_000,
    windowsHide: true,
  });
}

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

function createReviewFixture(review: string) {
  mkdirSync(join(ROOT, '.e2e'), { recursive: true });
  const dir = mkdtempSync(join(ROOT, '.e2e', 'review-policy-'));
  for (const file of REVIEW_FIXTURE_FILES) {
    const target = join(dir, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(ROOT, file), target);
  }
  mkdirSync(join(dir, '.github/workflows'), { recursive: true });
  mkdirSync(join(dir, 'tests'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(dir, 'e2e.config.ts'), "export default { tests: ['tests/smoke.e2e.ts'] };\n");
  writeFileSync(join(dir, 'tests/smoke.e2e.ts'), 'export {};\n');
  writeFileSync(join(dir, 'REVIEW.md'), review);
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

  test('独立审查规则覆盖可信基准、反查、证据与授权边界且不超过 60 行', () => {
    const source = readFileSync(join(ROOT, 'REVIEW.md'), 'utf8');
    const lines = source.split(/\r?\n/u).length - Number(/\r?\n$/u.test(source));
    expect(lines).toBeLessThanOrEqual(60);
    for (const required of [
      '可信基准提交',
      '决策｜备选｜单向门或双向门',
      '从 diff 反查阈值',
      '默认',
      '静默降级',
      '权限边界',
      '保障丢失',
      '行为复核',
      '安全复核',
      'OCR 覆盖不完整',
      'HTTP 429',
      'R3 变更须人工授权',
      '没有自动独立审查',
      'pull_request',
      'workflow_run',
      '核对精确 SHA',
      '不能作为授权',
    ]) {
      expect(source).toContain(required);
    }
  });

  test('文档检查接受 60 行 REVIEW.md 并拒绝第 61 行', () => {
    const prefix = '# 审查边界\n\n什么时候读本文：审查代码变更时阅读本文。\n';
    const accepted = createReviewFixture(prefix + '规则\n'.repeat(57));
    try {
      const result = runStandards(accepted);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('check-standards: passed');
    } finally {
      rmSync(accepted, { recursive: true, force: true });
    }
    const rejected = createReviewFixture(prefix + '规则\n'.repeat(58));
    try {
      const result = runStandards(rejected);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('REVIEW.md 超过 60 行上限（实际 61 行）');
    } finally {
      rmSync(rejected, { recursive: true, force: true });
    }
  });

  test('文档规则白名单接受 docs/AGENTS.md 并拒绝未登记的嵌套规则', () => {
    const dir = createReviewFixture('# 审查边界\n\n什么时候读本文：审查代码变更时阅读本文。\n规则\n');
    try {
      mkdirSync(join(dir, 'docs'), { recursive: true });
      writeFileSync(join(dir, 'docs/AGENTS.md'), '# 文档规则\n\n修改 docs/ 时阅读本文。\n');
      const accepted = runStandards(dir);
      expect(accepted.status, accepted.stderr).toBe(0);
      mkdirSync(join(dir, 'docs/nested'), { recursive: true });
      writeFileSync(join(dir, 'docs/nested/AGENTS.md'), '# 嵌套规则\n');
      const rejected = runStandards(dir);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain('仅允许根、docs/、src/、src/client/、scripts/ 下的 AGENTS.md');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('oxlint 精确拦截契约违规与四类冗余写法', () => {
    mkdirSync(join(ROOT, '.e2e'), { recursive: true });
    const dir = mkdtempSync(join(ROOT, '.e2e', 'tests-'));
    try {
      const bad = join(dir, 'bad.e2e.ts');
      writeFileSync(
        bad,
        "import { test } from 'node:test';\nimport { foo } from '../src/internal.ts';\ntest('bad', () => { void foo; });\nexport const label = 'a' + 'b';\nexport const normalize = (flag: boolean): boolean => flag ? true : false;\nexport function choose(first: boolean, second: boolean): number {\n  if (first) return 1;\n  else {\n    if (second) return 2;\n  }\n  return 0;\n}\nexport function identity<T extends unknown>(value: T): T { return value; }\n",
      );
      const r = runOxlint(bad);
      expect(r.status, r.stdout + r.stderr).toBe(1);
      const diagnostics = (JSON.parse(r.stdout) as { diagnostics: Array<{ code: string }> }).diagnostics.map((item) => item.code);
      expect(diagnostics.sort()).toEqual([
        'dsh-contract(no-unit-tests)',
        'dsh-contract(no-unit-tests)',
        'eslint(no-lonely-if)',
        'eslint(no-unneeded-ternary)',
        'eslint(no-useless-concat)',
        'typescript(no-unnecessary-type-constraint)',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('oxlint 拦截审批回执与旧自动绿区合并器回流', () => {
    mkdirSync(join(ROOT, '.e2e'), { recursive: true });
    const dir = mkdtempSync(join(ROOT, '.e2e', 'bureaucracy-'));
    try {
      const scriptDir = join(dir, 'scripts');
      mkdirSync(scriptDir, { recursive: true });
      const bad = join(scriptDir, 'bad.ts');
      writeFileSync(
        bad,
        "import { gate } from './green-zone.ts';\nimport { verify } from './verifyReceipt.ts';\nexport const value = [gate, verify];\n",
      );
      const r = runOxlint(bad);
      expect(r.status, r.stdout + r.stderr).toBe(1);
      const diagnostics = (JSON.parse(r.stdout) as { diagnostics: Array<{ code: string }> }).diagnostics.map((item) => item.code);
      expect(diagnostics.filter((code) => code === 'dsh-contract(no-approval-bureaucracy)')).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('oxlint 放行四类冗余写法的正常对照', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ai-redundancy-'));
    try {
      const control = join(dir, 'normal-control.ts');
      writeFileSync(
        control,
        "export const label = 'ab';\nexport const normalize = (flag: boolean): boolean => Boolean(flag);\nexport function choose(first: boolean, second: boolean): number {\n  if (first) return 1;\n  if (second) return 2;\n  return 0;\n}\nexport function identity<T>(value: T): T { return value; }\n",
      );
      const r = runOxlint(control);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect((JSON.parse(r.stdout) as { diagnostics: unknown[] }).diagnostics).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('oxlint 类型感知规则精确拦截非穷尽联合与四类冗余写法', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ai-redundancy-type-aware-'));
    try {
      const bad = join(dir, 'bad.ts');
      writeFileSync(
        bad,
        [
          "type Mode = 'read' | 'write';",
          'export function choose(mode: Mode): string {',
          '  switch (mode) {',
          "    case 'read':",
          "      return 'read';",
          '  }',
          "  return 'other';",
          '}',
          'interface Box<T = string> { value: T }',
          "export const boxed: Box<string> = { value: 'x' };",
          'namespace Labels {',
          '  export type Label = string;',
          "  export const qualified: Labels.Label = 'x';",
          '}',
          "export const wrapped = `${'literal'}`;",
          "export const prefixed = `prefix-${'literal'}`;",
          'function notify(): void {}',
          'export function ignoreVoid(): void {',
          '  void notify();',
          '}',
        ].join('\n'),
      );
      const r = runOxlint(bad, TYPE_AWARE_OXLINT_CONFIG);
      expect(r.status, r.stdout + r.stderr).toBe(1);
      const diagnostics = (JSON.parse(r.stdout) as { diagnostics: Array<{ code: string }> }).diagnostics.map((item) => item.code);
      expect(diagnostics.sort()).toEqual([
        'typescript(no-meaningless-void-operator)',
        'typescript(no-unnecessary-qualifier)',
        'typescript(no-unnecessary-template-expression)',
        'typescript(no-unnecessary-template-expression)',
        'typescript(no-unnecessary-type-arguments)',
        'typescript(switch-exhaustiveness-check)',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('oxlint 类型感知规则放行穷尽分支、默认分支与正常写法', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-ai-redundancy-type-aware-control-'));
    try {
      const control = join(dir, 'normal-control.ts');
      writeFileSync(
        control,
        [
          "type Mode = 'read' | 'write';",
          'export function exhaustive(mode: Mode): string {',
          '  switch (mode) {',
          "    case 'read':",
          "      return 'read';",
          "    case 'write':",
          "      return 'write';",
          '  }',
          '}',
          'export function withDefault(mode: Mode): string {',
          '  switch (mode) {',
          "    case 'read':",
          "      return 'read';",
          '    default:',
          "      return 'other';",
          '  }',
          '}',
          'interface Box<T = string> { value: T }',
          "export const boxed: Box = { value: 'x' };",
          'namespace Labels {',
          '  export type Label = string;',
          "  export const plain: Label = 'x';",
          '}',
          "export const literal = 'value';",
          'export const formatted = `prefix-${literal}`;',
          'export function ignorePromise(): void {',
          '  void Promise.resolve();',
          '}',
        ].join('\n'),
      );
      const r = runOxlint(control, TYPE_AWARE_OXLINT_CONFIG);
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect((JSON.parse(r.stdout) as { diagnostics: unknown[] }).diagnostics).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
