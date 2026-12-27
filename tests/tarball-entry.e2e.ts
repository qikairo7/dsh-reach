import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'e2e';

const PACKAGE_NAME = '@qikairo7/dsh-reach';
const VERSION = '9.8.7';
const VERIFIER = fileURLToPath(new URL('../scripts/verify-tarball.ts', import.meta.url));

interface FixtureOptions {
  readonly version?: string;
  readonly entry?: string;
  readonly name?: string;
  readonly dependency?: boolean;
}

function createPackage(options: FixtureOptions = {}): { root: string; packageDir: string } {
  const tempRoot = resolve('tmp');
  mkdirSync(tempRoot, { recursive: true });
  const root = mkdtempSync(join(tempRoot, 'tarball-entry-'));
  const packageDir = join(root, 'package');
  mkdirSync(join(packageDir, 'dist'), { recursive: true });
  const projectManifest = { name: 'tarball-entry-fixture', private: true, type: 'module' };
  writeFileSync(join(root, 'package.json'), `${JSON.stringify(projectManifest, null, 2)}\n`);
  writeFileSync(
    join(packageDir, 'package.json'),
    `${JSON.stringify({ name: options.name ?? PACKAGE_NAME, version: options.version ?? VERSION, type: 'module' }, null, 2)}\n`,
  );
  writeFileSync(
    join(packageDir, 'dist', 'index.js'),
    options.entry ??
      (options.dependency === true
        ? `import { fixture } from 'fixture-dependency';\nexport const name = fixture;\nexport const inject = ['web', 'credentials'];\nexport function apply() {}\n`
        : `export const name = 'web-search-router';\nexport const inject = ['web', 'credentials'];\nexport function apply() {}\n`),
  );
  if (options.dependency === true) {
    const dependencyDir = join(root, 'node_modules', 'fixture-dependency');
    mkdirSync(dependencyDir, { recursive: true });
    writeFileSync(
      join(dependencyDir, 'package.json'),
      `${JSON.stringify({ name: 'fixture-dependency', type: 'module', exports: './index.js' }, null, 2)}\n`,
    );
    writeFileSync(join(dependencyDir, 'index.js'), `export const fixture = 'web-search-router';\n`);
  }
  return { root, packageDir };
}

function runVerifier(packageDir: string) {
  return spawnSync(process.execPath, [VERIFIER, packageDir, VERSION], { encoding: 'utf8' });
}

test.describe('发布 tarball 入口验收', { platforms: ['node'], tags: ['release', 'smoke'] }, () => {
  test('实际入口可加载且包身份与发布版本一致时通过', () => {
    const fixture = createPackage();
    try {
      const result = runVerifier(fixture.packageDir);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('语法有效但缺少 apply 导出时拒绝', () => {
    const fixture = createPackage({ entry: `export const name = 'web-search-router';\nexport const inject = ['web'];\n` });
    try {
      const result = runVerifier(fixture.packageDir);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('dist/index.js 没有导出插件入口 apply');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('版本陈旧或包名不符时拒绝', () => {
    const cases = [
      { expected: 'tarball 版本必须为', options: { version: '0.0.0' } },
      { expected: 'tarball 包名必须为', options: { name: 'another-package', version: VERSION } },
    ];
    for (const testCase of cases) {
      const fixture = createPackage(testCase.options);
      try {
        const result = runVerifier(fixture.packageDir);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(testCase.expected);
      } finally {
        rmSync(fixture.root, { recursive: true, force: true });
      }
    }
  });

  test('入口存在无法解析的导入时报告加载失败', () => {
    const fixture = createPackage({ entry: `import './missing.js';\nexport const name = 'web-search-router';\n` });
    try {
      const result = runVerifier(fixture.packageDir);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('dist/index.js 导入失败');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('项目下解包时可解析同项目 node_modules 依赖', () => {
    const fixture = createPackage({ dependency: true });
    try {
      const result = runVerifier(fixture.packageDir);
      expect(result.status).toBe(0);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
