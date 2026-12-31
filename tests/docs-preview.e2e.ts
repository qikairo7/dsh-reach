import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';

test.describe('文档阅读版', { platforms: ['node'], tags: ['docs', 'smoke'] }, () => {
  test('浏览器标题只使用首个一级标题的文本，保留特殊字符并转义标签', { tags: ['good'] }, () => {
    const scratch = join(import.meta.dirname, '../tmp');
    mkdirSync(scratch, { recursive: true });
    const cwd = mkdtempSync(join(scratch, 'reach-title-'));
    try {
      for (const dir of ['scripts', 'docs', '.github']) mkdirSync(join(cwd, dir));
      copyFileSync(join(import.meta.dirname, '../scripts/docs-preview.ts'), join(cwd, 'scripts/docs-preview.ts'));
      for (const file of ['README.en.md', 'CHANGELOG.md', '.github/SECURITY.md', 'docs/typography.css']) writeFileSync(join(cwd, file), '');
      writeFileSync(
        join(cwd, 'CONTRIBUTING.md'),
        '### 贡献指南\n\n#### 开发环境\n\n##### <a name="旧版：依赖-v2"></a>依赖\n\n<a name="bad" onclick="run()"></a>正文\n',
      );
      writeFileSync(join(cwd, 'README.md'), '# **参数** <name> & 范围\n\n# 其他\n');
      const run = spawnSync(process.execPath, ['scripts/docs-preview.ts'], { cwd, encoding: 'utf8', timeout: 15000 });
      expect(run.status, run.stderr).toBe(0);
      const guide = readFileSync(join(cwd, 'tmp/docs-preview/CONTRIBUTING.html'), 'utf8');
      expect(guide).toContain('<title>贡献指南</title>');
      expect(guide).toContain('<h1 id="贡献指南">');
      expect(guide).toContain('<h2 id="开发环境">');
      expect(guide).toContain('<h3 id="依赖">');
      expect(guide).toContain('id="旧版：依赖-v2"');
      expect(guide).not.toMatch(/onclick|\bbad\b/u);
      expect(readFileSync(join(cwd, 'tmp/docs-preview/README.html'), 'utf8')).toContain('<title>参数 &lt;name&gt; &amp; 范围</title>');
      expect(readFileSync(join(cwd, 'tmp/docs-preview/README.en.html'), 'utf8')).toContain('<title>DSH-Reach</title>');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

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
      const guide = read('CONTRIBUTING.html');
      expect(guide).toContain('<title>参与贡献</title>');
      expect(guide).toContain('id="验证方式e2e-一选到底"');
      expect(guide).toContain('id="验证方式：e2e-一选到底"');
      const zh = read('docs/configuration.html');
      const en = read('docs/configuration.en.html');
      expect(zh).toContain('lang="zh-CN"');
      expect(en).toContain('lang="en"');
      expect(zh).toContain('href="./configuration.en.html"');
      expect(en).toContain('href="./configuration.html"');
      expect(zh).toContain('id="搜索选项"');
      expect(en).toContain('id="search-options"');
      for (const page of [zh, en, read('README.html'), read('README.en.html'), guide]) {
        expect(page).not.toMatch(/<script\b|<(?:img|link)\b[^>]*\b(?:src|href)="(?:https?:)?\/\/|@import\b/iu);
        expect(page).toContain('<h1');
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
