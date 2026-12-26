import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';

test.describe('文档阅读版', { platforms: ['node'], tags: ['docs', 'smoke'] }, () => {
  test('离线打开中英文文档，能切换语言、定位设置分类且不加载外部资源', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'reach-preview-'));
    try {
      const run = spawnSync(process.execPath, [join(import.meta.dirname, '../scripts/docs-preview.ts')], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(run.status, run.stderr).toBe(0);
      const read = (file: string) => readFileSync(join(cwd, 'tmp/docs-preview', file), 'utf8');
      const zh = read('docs/configuration.html');
      const en = read('docs/configuration.en.html');
      expect(zh).toContain('lang="zh-CN"');
      expect(en).toContain('lang="en"');
      expect(zh).toContain('href="./configuration.en.html"');
      expect(en).toContain('href="./configuration.html"');
      expect(zh).toContain('id="搜索选项"');
      expect(en).toContain('id="search-options"');
      for (const page of [zh, en, read('README.html'), read('README.en.html'), read('CONTRIBUTING.html')]) {
        expect(page).not.toMatch(/<script\b|<(?:img|link)\b[^>]*\b(?:src|href)="(?:https?:)?\/\/|@import\b/iu);
        expect(page).toContain('<h1');
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
