import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const cli = join(root, 'scripts/check-readme.ts');

function check(cwd: string) {
  return spawnSync(process.execPath, [cli, '--check'], {
    cwd,
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  });
}

test.describe('README 与源码一致性', { platforms: ['node'], tags: ['docs', 'smoke'] }, () => {
  test('当前双语 README 与包元信息、来源目录和资源一致', () => {
    const result = check(root);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('check-readme: passed');
    expect(result.stderr).toBe('');
  });

  test('Node.js 要求和来源漂移会被拒绝', () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-readme-consistency-'));
    try {
      mkdirSync(join(work, 'assets'));
      writeFileSync(join(work, 'package.json'), readFileSync(join(root, 'package.json')));
      writeFileSync(join(work, 'assets/social-preview.png'), readFileSync(join(root, 'assets/social-preview.png')));
      for (const file of ['README.md', 'README.en.md']) writeFileSync(join(work, file), readFileSync(join(root, file)));
      const manifest = JSON.parse(readFileSync(join(work, 'package.json'), 'utf8'));
      manifest.engines.node = '>=26.0.0';
      writeFileSync(join(work, 'package.json'), JSON.stringify(manifest));
      const markdown = readFileSync(join(work, 'README.md'), 'utf8').replaceAll('AnySearch', 'RemovedProvider');
      writeFileSync(join(work, 'README.md'), markdown);
      const rejected = check(work);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain('Node.js 要求');
      expect(rejected.stderr).toContain('来源：anysearch');
      writeFileSync(join(work, 'README.md'), readFileSync(join(work, 'README.md'), 'utf8').replaceAll('0.4.0-alpha.1', '0.9.0'));
      const dshRejected = check(work);
      expect(dshRejected.status).toBe(1);
      expect(dshRejected.stderr).toContain('DSH 要求 0.4.0-alpha.1');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
