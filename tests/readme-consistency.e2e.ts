import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { readmeConsistencyProblems } from '../scripts/check-readme.ts';

const root = resolve(import.meta.dirname, '..');

test.describe('README 与源码一致性', { platforms: ['node'], tags: ['docs', 'smoke'] }, () => {
  test('当前双语 README 与包元信息、来源目录和资源一致', () => {
    expect(readmeConsistencyProblems(root)).toEqual([]);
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
      const problems = readmeConsistencyProblems(work).join('\n');
      expect(problems).toContain('Node.js 要求');
      expect(problems).toContain('来源：anysearch');
      writeFileSync(join(work, 'README.md'), readFileSync(join(work, 'README.md'), 'utf8').replaceAll('0.4.0-alpha.1', '0.9.0'));
      expect(readmeConsistencyProblems(work).join('\n')).toContain('DSH 要求 0.4.0-alpha.1');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
