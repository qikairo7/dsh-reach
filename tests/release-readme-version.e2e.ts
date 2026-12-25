import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');

test.describe('发布版本与 README 展示', { platforms: ['node'], tags: ['release'] }, () => {
  test('prepare-version 在没有开发版本声明时只更新 package.json', () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-reach-readme-version-'));
    try {
      const zh = '# DSH-Reach\n\n[![npm](https://img.shields.io/npm/v/example)](https://www.npmjs.com/package/example)\n';
      const en = '# DSH-Reach\n\n[![npm](https://img.shields.io/npm/v/example)](https://www.npmjs.com/package/example)\n';
      writeFileSync(join(work, 'package.json'), `${JSON.stringify({ name: 'example', version: '0.6.1' }, null, 2)}\n`);
      writeFileSync(join(work, 'README.md'), zh);
      writeFileSync(join(work, 'README.en.md'), en);
      const script = resolve(fileURLToPath(new URL('../scripts/publish-release.ts', import.meta.url)));
      const run = spawnSync(process.execPath, [script, 'prepare-version', '0.7.2'], { cwd: work, encoding: 'utf8' });
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(readFileSync(join(work, 'package.json'), 'utf8')).version).toBe('0.7.2');
      expect(readFileSync(join(work, 'README.md'), 'utf8')).toBe(zh);
      expect(readFileSync(join(work, 'README.en.md'), 'utf8')).toBe(en);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test('当前双语 README 不声明仓库开发版本', () => {
    const zh = readFileSync(join(root, 'README.md'), 'utf8');
    const en = readFileSync(join(root, 'README.en.md'), 'utf8');
    expect(zh).not.toMatch(/当前版本[:：]\s*v?\d+\.\d+\.\d+/u);
    expect(en).not.toMatch(/Current version:\s*v?\d+\.\d+\.\d+/u);
    expect(zh).toContain('https://img.shields.io/npm/v/');
    expect(en).toContain('https://img.shields.io/npm/v/');
  });
});
