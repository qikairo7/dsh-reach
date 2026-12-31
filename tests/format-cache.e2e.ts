import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { cleanEnvironment } from './support/e2e-fixture.ts';

const sourceRoot = resolve(import.meta.dirname, '..');
const prettierVersion = '3.10.3';

function inFixture(run: (root: string, check: (...args: string[]) => SpawnSyncReturns<string>) => void, env: NodeJS.ProcessEnv = {}): void {
  const root = mkdtempSync(join(tmpdir(), 'dsh-format-cache-'));
  try {
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, 'node_modules'));
    copyFileSync(join(sourceRoot, 'scripts/format-check.ts'), join(root, 'scripts/format-check.ts'));
    symlinkSync(
      realpathSync(join(sourceRoot, 'node_modules/prettier')),
      join(root, 'node_modules/prettier'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    writePackage(root, { semi: true });
    writeFileSync(join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\npackages:\n  prettier@" + prettierVersion + ': {}\n');
    const check = (...args: string[]) =>
      spawnSync(process.execPath, [join(root, 'scripts/format-check.ts'), ...args], {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30_000,
        env: cleanEnvironment(env),
      });
    run(root, check);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
}

function writePackage(root: string, prettier: Record<string, unknown>, version = prettierVersion): void {
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'format-cache-fixture',
      private: true,
      type: 'module',
      devDependencies: { prettier: version },
      prettier,
    }),
  );
}

function pluginSource(output: string): string {
  return (
    'export default {\n' +
    'languages: [{ name: "Fixture", parsers: ["fixture-parser"], extensions: [".fixture"] }],\n' +
    'parsers: { "fixture-parser": { parse: text => ({ value: text.trim() }), astFormat: "fixture-ast", locStart: () => 0, locEnd: node => node.value.length } },\n' +
    'printers: { "fixture-ast": { print: () => ' +
    JSON.stringify(output + '\n') +
    ' } },\n' +
    '};\n'
  );
}

test.describe('Prettier 内容缓存 CLI', { platforms: ['node'], tags: ['smoke', 'standards'] }, () => {
  test('实验 CLI 使用其支持的缓存参数并保留格式检查', () => {
    inFixture(
      (root, check) => {
        writeFileSync(join(root, 'input.ts'), 'const value = 1;\n');
        const first = check('input.ts');
        expect(first.status, first.stderr).toBe(0);
        const warm = check('input.ts');
        expect(warm.status, warm.stderr).toBe(0);
        expect(warm.stdout).toContain('content cache');
        writeFileSync(join(root, 'input.ts'), 'const value  =1;\n');
        const changed = check('input.ts');
        expect(changed.status).toBe(1);
        expect(changed.stderr + changed.stdout).toContain('input.ts');
      },
      { PRETTIER_EXPERIMENTAL_CLI: '1' },
    );
  });

  test('冷检查与热检查均成功，同大小同修改时间的内容变化仍被拒绝', () => {
    inFixture((root, check) => {
      const input = join(root, 'input.ts');
      const formatted = 'const value = 1;\n';
      const invalid = 'const value  =1;\n';
      expect(Buffer.byteLength(invalid)).toBe(Buffer.byteLength(formatted));
      writeFileSync(input, formatted);
      const first = check('input.ts');
      expect(first.status, first.stderr).toBe(0);
      expect(first.error).toBeUndefined();
      const cache = join(root, 'node_modules/.cache/prettier/.prettier-cache');
      expect(existsSync(cache)).toBe(true);
      expect(statSync(cache).size).toBeGreaterThan(0);
      const warm = check('input.ts');
      expect(warm.status, warm.stderr).toBe(0);
      expect(warm.stdout).toContain('content cache');
      const before = statSync(input);
      writeFileSync(input, invalid);
      utimesSync(input, before.atime, before.mtime);
      const changed = check('input.ts');
      expect(changed.status, changed.stderr).toBe(1);
      expect(changed.stderr + changed.stdout).toContain('input.ts');
      expect(readFileSync(input, 'utf8')).toBe(invalid);
    });
  });

  test('格式配置变化使先前成功的缓存失效', () => {
    inFixture((root, check) => {
      writeFileSync(join(root, 'input.ts'), 'const value = 1;\n');
      expect(check('input.ts').status).toBe(0);
      expect(check('input.ts').status).toBe(0);
      writePackage(root, { semi: false });
      const changed = check('input.ts');
      expect(changed.status, changed.stderr).toBe(1);
      expect(changed.stderr + changed.stdout).toContain('input.ts');
      expect(readFileSync(join(root, 'input.ts'), 'utf8')).toBe('const value = 1;\n');
    });
  });

  test('根插件存在时禁用缓存且插件变化仍被拒绝', () => {
    inFixture((root, check) => {
      writePackage(root, { plugins: ['./fixture-plugin.mjs'] });
      const plugin = join(root, 'fixture-plugin.mjs');
      writeFileSync(plugin, pluginSource('alpha'));
      writeFileSync(join(root, 'input.fixture'), 'alpha\n');
      const first = check('input.fixture');
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toContain('cache disabled');
      expect(existsSync(join(root, 'node_modules/.cache/prettier/.prettier-cache'))).toBe(false);
      const warm = check('input.fixture');
      expect(warm.status, warm.stderr).toBe(0);
      expect(warm.stdout).toContain('cache disabled');
      writeFileSync(plugin, pluginSource('beta'));
      const changed = check('input.fixture');
      expect(changed.status, changed.stderr).toBe(1);
      expect(changed.stderr + changed.stdout).toContain('input.fixture');
      expect(readFileSync(join(root, 'input.fixture'), 'utf8')).toBe('alpha\n');
    });
  });

  test('根插件依赖 helper 单独变化时禁用缓存并拒绝旧结果', () => {
    inFixture((root, check) => {
      writePackage(root, { plugins: ['./fixture-plugin.mjs'] });
      const plugin = join(root, 'fixture-plugin.mjs');
      const helper = join(root, 'fixture-helper.mjs');
      writeFileSync(helper, 'export const output = () => "alpha\\n";\n');
      writeFileSync(
        plugin,
        'import { output } from "./fixture-helper.mjs";\n' +
          'export default {\n' +
          'languages: [{ name: "Fixture", parsers: ["fixture-parser"], extensions: [".fixture"] }],\n' +
          'parsers: { "fixture-parser": { parse: text => ({ value: text.trim() }), astFormat: "fixture-ast", locStart: () => 0, locEnd: node => node.value.length } },\n' +
          'printers: { "fixture-ast": { print: () => output() } },\n' +
          '};\n',
      );
      writeFileSync(join(root, 'input.fixture'), 'alpha\n');
      expect(check('input.fixture').status).toBe(0);
      expect(check('input.fixture').status).toBe(0);
      writeFileSync(helper, 'export const output = () => "beta\\n";\n');
      const changed = check('input.fixture');
      expect(changed.status, changed.stderr).toBe(1);
      expect(changed.stderr + changed.stdout).toContain('input.fixture');
      expect(readFileSync(join(root, 'input.fixture'), 'utf8')).toBe('alpha\n');
    });
  });

  test('CLI 插件与子目录插件变化在禁用缓存后仍被拒绝', () => {
    inFixture((root, check) => {
      writePackage(root, {});
      const plugin = join(root, 'fixture-plugin.mjs');
      writeFileSync(plugin, pluginSource('alpha'));
      writeFileSync(join(root, 'input.fixture'), 'alpha\n');
      const cli = check('--plugin', './fixture-plugin.mjs', 'input.fixture');
      expect(cli.status, cli.stderr).toBe(1);
      expect(cli.stderr).toContain('read-only options');
      expect(readFileSync(join(root, 'input.fixture'), 'utf8')).toBe('alpha\n');
      writeFileSync(plugin, pluginSource('beta'));
      const rejectedCli = check('--plugin', './fixture-plugin.mjs', 'input.fixture');
      expect(rejectedCli.status, rejectedCli.stderr).toBe(1);
      expect(rejectedCli.stderr).toContain('read-only options');
      expect(readFileSync(join(root, 'input.fixture'), 'utf8')).toBe('alpha\n');
      mkdirSync(join(root, 'sub'));
      writeFileSync(join(root, 'sub/.prettierrc.json'), JSON.stringify({ plugins: ['../fixture-plugin.mjs'] }));
      writeFileSync(join(root, 'sub/input.fixture'), 'beta\n');
      const first = check('sub/input.fixture');
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toContain('cache disabled');
      expect(existsSync(join(root, 'node_modules/.cache/prettier/.prettier-cache'))).toBe(false);
      writeFileSync(plugin, pluginSource('gamma'));
      const changed = check('sub/input.fixture');
      expect(changed.status, changed.stderr).toBe(1);
      expect(changed.stderr + changed.stdout).toContain('sub/input.fixture');
      expect(readFileSync(join(root, 'sub/input.fixture'), 'utf8')).toBe('beta\n');
    });
  });

  test('可写参数与组合短参数在检查前失败且保持输入字节不变', () => {
    inFixture((root, check) => {
      const input = join(root, 'input.ts');
      const invalid = 'const value=1';
      writeFileSync(input, invalid);
      for (const args of [
        ['--write', 'input.ts'],
        ['--write=true', 'input.ts'],
        ['-w', 'input.ts'],
        ['-uw', 'input.ts'],
        ['-wu', 'input.ts'],
        ['-vw', 'input.ts'],
        ['--semi', '--write', 'input.ts'],
        ['--ignore-path', '--write', 'input.ts'],
        ['--parser', '-w', 'input.ts'],
        ['--config', './custom.json', 'input.ts'],
        ['--plugin', './plugin.mjs', 'input.ts'],
      ]) {
        const result = check(...args);
        expect(result.status, args.join(' ')).not.toBe(0);
        expect(result.error).toBeUndefined();
        expect(result.stderr).toContain('read-only options');
        expect(readFileSync(input, 'utf8')).toBe(invalid);
      }
    });
  });

  test('默认 . 扫描 tmp 嵌套插件配置时禁用缓存并拒绝依赖变化', () => {
    inFixture((root, check) => {
      writePackage(root, {});
      writeFileSync(
        join(root, '.prettierignore'),
        'scripts/\nnode_modules/\npackage.json\npnpm-lock.yaml\ntmp/plugin.mjs\ntmp/helper.mjs\ntmp/sub/.prettierrc.json\n',
      );
      mkdirSync(join(root, 'tmp/sub'), { recursive: true });
      writeFileSync(join(root, 'tmp/sub/.prettierrc.json'), JSON.stringify({ plugins: ['../plugin.mjs'] }));
      writeFileSync(join(root, 'tmp/helper.mjs'), 'export const output = () => "alpha\\n";\n');
      writeFileSync(
        join(root, 'tmp/plugin.mjs'),
        'import { output } from "./helper.mjs";\n' +
          'export default {\n' +
          'languages: [{ name: "Fixture", parsers: ["fixture-parser"], extensions: [".fixture"] }],\n' +
          'parsers: { "fixture-parser": { parse: text => ({ value: text.trim() }), astFormat: "fixture-ast", locStart: () => 0, locEnd: node => node.value.length } },\n' +
          'printers: { "fixture-ast": { print: () => output() } },\n' +
          '};\n',
      );
      writeFileSync(join(root, 'tmp/sub/input.fixture'), 'alpha\n');
      const first = check('.');
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toContain('cache disabled');
      expect(existsSync(join(root, 'node_modules/.cache/prettier/.prettier-cache'))).toBe(false);
      writeFileSync(join(root, 'tmp/helper.mjs'), 'export const output = () => "beta\\n";\n');
      const changed = check('.');
      expect(changed.status, changed.stderr).toBe(1);
      expect(changed.stderr + changed.stdout).toContain('tmp/sub/input.fixture');
      expect(readFileSync(join(root, 'tmp/sub/input.fixture'), 'utf8')).toBe('alpha\n');
    });
  });

  test('自定义 ignore-path 禁用缓存', () => {
    inFixture((root, check) => {
      writeFileSync(join(root, '.custom-ignore'), '');
      writeFileSync(join(root, 'input.ts'), 'const value = 1;\n');
      const result = check('--ignore-path', '.custom-ignore', 'input.ts');
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('cache disabled');
      expect(existsSync(join(root, 'node_modules/.cache/prettier/.prettier-cache'))).toBe(false);
    });
  });

  test('默认 ignore 目录不触发嵌套配置缓存禁用', () => {
    inFixture((root, check) => {
      writePackage(root, {});
      writeFileSync(join(root, '.prettierignore'), 'tmp/\nscripts/\npackage.json\npnpm-lock.yaml\n');
      mkdirSync(join(root, 'tmp/sub'), { recursive: true });
      writeFileSync(join(root, 'tmp/sub/.prettierrc.json'), '{}');
      writeFileSync(join(root, 'input.ts'), 'const value = 1;\n');
      const first = check('.');
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toContain('content cache');
      const warm = check('.');
      expect(warm.status, warm.stderr).toBe(0);
      expect(warm.stdout).toContain('content cache');
    });
  });

  test('版本不一致与写入参数在检查前失败，不改写输入', () => {
    inFixture((root, check) => {
      const input = join(root, 'input.ts');
      const invalid = 'const value=1';
      writeFileSync(input, invalid);
      const write = check('--write', 'input.ts');
      expect(write.status).not.toBe(0);
      expect(write.stderr).toContain('read-only options');
      expect(readFileSync(input, 'utf8')).toBe(invalid);
      writePackage(root, { semi: true }, '0.0.0');
      const version = check('input.ts');
      expect(version.status).not.toBe(0);
      expect(version.stderr).toContain('Expected Prettier ' + prettierVersion);
      expect(readFileSync(input, 'utf8')).toBe(invalid);
    });
  });
});
