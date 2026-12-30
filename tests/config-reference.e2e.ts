import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';

const cli = join(import.meta.dirname, '../scripts/config-reference.ts');
function run(cwd: string, flag: '--write' | '--check') {
  return spawnSync(process.execPath, [cli, flag], { cwd, encoding: 'utf8', timeout: 15000, windowsHide: true });
}

function runStandards(root: string) {
  return spawnSync(process.execPath, [join(root, 'scripts/check-standards.ts')], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
}

function documentedRow(markdown: string, key: string, file: string) {
  const line = markdown.split('\n').find((candidate) => candidate.startsWith('|') && candidate.includes(`\`${key}\``));
  if (line === undefined) throw new Error(`${file} 缺少 ${key} 配置行`);
  return line
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());
}

test.describe('配置参考', { platforms: ['node'], tags: ['docs', 'smoke'] }, () => {
  test('允许版本化文档，继续拒绝已退役的目录', () => {
    const root = mkdtempSync(join(tmpdir(), 'reach-docs-'));
    try {
      symlinkSync(
        join(import.meta.dirname, '../node_modules'),
        join(root, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      mkdirSync(join(root, 'scripts'), { recursive: true });
      for (const file of ['check-standards.ts', 'green-zone.ts', 'source-boundary.ts'])
        copyFileSync(join(import.meta.dirname, '../scripts', file), join(root, 'scripts', file));
      mkdirSync(join(root, '.github/workflows'), { recursive: true });
      writeFileSync(join(root, 'package.json'), '{"type":"module"}');
      writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
      writeFileSync(join(root, 'e2e.config.ts'), "export default { tests: 'tests/**/*.e2e.ts' };");
      mkdirSync(join(root, 'tests'), { recursive: true });
      writeFileSync(join(root, 'tests/entry.e2e.ts'), 'export {};');
      mkdirSync(join(root, 'docs/reference'), { recursive: true });
      writeFileSync(join(root, 'docs/reference/settings.en.md'), '# Settings\n');
      const initialized = spawnSync('git', ['init', '--quiet'], { cwd: root, encoding: 'utf8', windowsHide: true });
      if (initialized.error || initialized.status !== 0) throw initialized.error ?? new Error(initialized.stderr);
      const staged = spawnSync(
        'git',
        [
          'add',
          '--',
          '.gitignore',
          'scripts/check-standards.ts',
          '.github/workflows',
          'docs/reference/settings.en.md',
          'e2e.config.ts',
          'package.json',
          'tests/entry.e2e.ts',
        ],
        { cwd: root, encoding: 'utf8', windowsHide: true },
      );
      if (staged.error || staged.status !== 0) throw staged.error ?? new Error(staged.stderr);
      const allowed = runStandards(root);
      expect(allowed.status, allowed.stderr).toBe(0);
      expect(allowed.stdout).toContain('check-standards: passed');
      for (const path of ['references', 'proofs', 'patches']) {
        mkdirSync(join(root, path));
        writeFileSync(join(root, path, 'settings.md'), '# Settings\n');
        const rejectedPath = path + '/settings.md';
        const stagedRejectedPath = spawnSync('git', ['add', '-f', '--', rejectedPath], {
          cwd: root,
          encoding: 'utf8',
          windowsHide: true,
        });
        if (stagedRejectedPath.error || stagedRejectedPath.status !== 0) {
          throw stagedRejectedPath.error ?? new Error(stagedRejectedPath.stderr);
        }
        const rejected = runStandards(root);
        expect(rejected.status).toBe(1);
        expect(rejected.stderr).toContain(`${path}/settings.md`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('双语发布文档明确搜索、抓取、超时与快速回退契约', () => {
    const documents = [
      {
        file: 'docs/configuration.md',
        timeout: '整数 ≥ 1',
        fallbackValues: '整数 0–5',
        fallback: '`fastMaxFallbacks` — 快速模式下，0 表示不回退，1～5 都表示最多再试一个来源。',
      },
      {
        file: 'docs/configuration.en.md',
        timeout: 'Integer ≥ 1',
        fallbackValues: 'Integer 0–5',
        fallback: '`fastMaxFallbacks` — In Fast mode, 0 disables fallback. Values from 1 to 5 allow one more provider at most.',
      },
    ];
    for (const document of documents) {
      const markdown = readFileSync(join(import.meta.dirname, '..', document.file), 'utf8');
      expect(documentedRow(markdown, 'searchMode', document.file).slice(2)).toEqual(['`auto`', '`auto`, `fast`, `quality`']);
      expect(documentedRow(markdown, 'fetchMode', document.file).slice(2)).toEqual(['`fast`', '`fast`, `clean`']);
      expect(documentedRow(markdown, 'requestTimeoutMs', document.file).slice(2)).toEqual(['`30000`', document.timeout]);
      expect(documentedRow(markdown, 'fastMaxFallbacks', document.file).slice(2)).toEqual(['`5`', document.fallbackValues]);
      expect(markdown.split('\n')).toContain(document.fallback);
    }
  });

  test('从空目录生成双语参考，检查时拒绝过期的默认值且不覆盖手工修改', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reach-config-reference-'));
    try {
      const missing = run(dir, '--check');
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('docs/configuration.md');
      expect(missing.stderr).toContain('docs/configuration.en.md');
      expect(existsSync(join(dir, 'docs'))).toBe(false);
      const generated = run(dir, '--write');
      expect(generated.status, generated.stderr).toBe(0);
      const current = run(dir, '--check');
      expect(current.status, current.stderr).toBe(0);
      const file = join(dir, 'docs/configuration.en.md');
      const stale = readFileSync(file, 'utf8') + '\nManual edit.\n';
      writeFileSync(file, stale);
      const result = run(dir, '--check');

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('configuration.en.md');
      expect(readFileSync(file, 'utf8')).toBe(stale);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
