import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { expect, test } from 'e2e';

const root = join(import.meta.dirname, '..');
const cli = join(root, 'scripts/check-readme.ts');

function run(cwd: string, flag: '--write' | '--check') {
  return spawnSync(process.execPath, [cli, flag], { cwd, encoding: 'utf8', timeout: 15000, windowsHide: true });
}

Reflect.get(test, 'describe')('README 生成', { platforms: ['node'], tags: ['docs'] }, () => {
  function staleKeyLimitReference(work: string): () => void {
    const manifestName = '@qikairo7/dsh-reach';
    const install = 'dsh plugin --profile web add ' + manifestName;
    const npmBadge = 'https://img.shields.io/npm/v/' + encodeURIComponent(manifestName);
    const packageLink = 'https://github.com/qikairo7/dsh-reach/blob/main/package.json';
    const preview = './assets/social-preview.png';
    const zhPath = join(work, 'README.md');
    const enPath = join(work, 'README.en.md');
    mkdirSync(join(work, 'assets'));
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name: manifestName, engines: { node: '>=24.0.0', dsh: '>=0.5.0' } }));
    writeFileSync(join(work, 'assets/social-preview.png'), Buffer.from('fixture'));
    writeFileSync(
      zhPath,
      [
        '# DSH-Reach',
        '',
        '[' + npmBadge + '](' + npmBadge + ')',
        '[![Node](https://img.shields.io/badge/Node-%3E%3D24.0.0-2563EB?style=flat-square&labelColor=0F172A)](' + packageLink + ')',
        '[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.5.0-2563EB?style=flat-square&labelColor=0F172A)](' + packageLink + ')',
        '[' + preview + '](' + preview + ')',
        '',
        '## 安装',
        '',
        install,
        '',
        '@deepseek-ai/dsh-tool-web',
        '',
        '- Node.js `>=24.0.0`',
        '- DeepSeek Harness `>=0.5.0`',
        '',
        'AnySearch、Keenable、Exa、Tavily、Firecrawl、TinyFish、Crawl4AI、知乎和 HTTP',
        '',
        '同一服务最多配置 9 个 Key 槽位',
        '',
      ].join('\n'),
    );
    writeFileSync(
      enPath,
      [
        '# DSH-Reach',
        '',
        '[' + npmBadge + '](' + npmBadge + ')',
        '[![Node](https://img.shields.io/badge/Node-%3E%3D24.0.0-2563EB?style=flat-square&labelColor=0F172A)](' + packageLink + ')',
        '[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.5.0-2563EB?style=flat-square&labelColor=0F172A)](' + packageLink + ')',
        '[' + preview + '](' + preview + ')',
        '',
        '## Install',
        '',
        install,
        '',
        '@deepseek-ai/dsh-tool-web',
        '',
        '- Node.js `>=24.0.0`',
        '- DeepSeek Harness `>=0.5.0`',
        '',
        'AnySearch, Keenable, Exa, Tavily, Firecrawl, TinyFish, Crawl4AI, Zhihu, and HTTP',
        '',
        'up to 9 credential slots per provider',
        '',
      ].join('\n'),
    );
    return () => {
      const zh = readFileSync(zhPath, 'utf8');
      const en = readFileSync(enPath, 'utf8');
      assert.match(zh, /同一服务最多配置 \d+ 个 Key 槽位/u);
      assert.ok(!zh.includes('同一服务最多配置 9 个 Key 槽位'));
      assert.match(en, /up to \d+ credential slots per provider/u);
      assert.ok(!en.includes('up to 9 credential slots per provider'));
    };
  }

  Reflect.apply(test, undefined, [
    '过期的 Key 槽位上限会在 --write 时更新中英文 README',
    () => {
      const work = mkdtempSync(join(tmpdir(), 'dsh-readme-key-limit-'));
      try {
        const assertKeyLimit = staleKeyLimitReference(work);
        const staleZh = readFileSync(join(work, 'README.md'), 'utf8');
        const staleEn = readFileSync(join(work, 'README.en.md'), 'utf8');
        assert.ok(staleZh.includes('同一服务最多配置 9 个 Key 槽位'));
        assert.ok(staleEn.includes('up to 9 credential slots per provider'));
        const before = run(work, '--check');
        assert.equal(before.status, 1);
        assert.ok(before.stderr.includes('README.md 缺少 Key 槽位上限'));
        assert.ok(before.stderr.includes('README.en.md 缺少 Key 槽位上限'));

        const written = run(work, '--write');
        assert.equal(written.status, 0, written.stderr);
        assertKeyLimit();
        const after = run(work, '--check');
        assert.equal(after.status, 0, after.stderr);
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
  ]);

  test('manifest 版本漂移在 --write 前拒绝、写入后通过且保留其他文案', () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-readme-generation-'));
    try {
      mkdirSync(join(work, 'assets'));
      const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      writeFileSync(join(work, 'assets/social-preview.png'), readFileSync(join(root, 'assets/social-preview.png')));
      for (const file of ['README.md', 'README.en.md']) {
        const extra = file === 'README.md' ? '\n人工补充段落保持不变。\n' : '\nCustom prose stays unchanged.\n';
        writeFileSync(join(work, file), readFileSync(join(root, file), 'utf8') + extra);
      }
      manifest.engines.node = '>=26.1.0';
      manifest.engines.dsh = '>=0.5.0-rc.1 <0.6.0';
      writeFileSync(join(work, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');

      const before = run(work, '--check');
      expect(before.status).toBe(1);
      expect(before.stderr).toContain('Node.js 要求');
      expect(before.stderr).toContain('DSH 要求');

      const written = run(work, '--write');
      expect(written.status, written.stderr).toBe(0);
      const after = run(work, '--check');
      expect(after.status, after.stderr).toBe(0);

      const zh = readFileSync(join(work, 'README.md'), 'utf8');
      const en = readFileSync(join(work, 'README.en.md'), 'utf8');
      expect(zh).toContain('人工补充段落保持不变。');
      expect(en).toContain('Custom prose stays unchanged.');
      for (const markdown of [zh, en]) {
        expect(markdown).toContain('>=26.1.0');
        expect(markdown).toContain('>=0.5.0-rc.1');
        expect(markdown).toContain('badge/Node-%3E%3D26.1.0-');
        expect(markdown).toContain('badge/DSH-%3E%3D0.5.0--rc.1');
        expect(markdown).not.toContain('0.2.2-rc.5');
      }
      const zhKeyLimit = /同一服务最多配置 (\d+) 个 Key 槽位/u.exec(zh)?.[1];
      const enKeyLimit = /up to (\d+) credential slots per provider/u.exec(en)?.[1];
      expect(zhKeyLimit).toBeDefined();
      expect(Number(zhKeyLimit)).toBeGreaterThan(0);
      expect(enKeyLimit).toBe(zhKeyLimit);

      writeFileSync(join(work, 'README.en.md'), en.replace('badge/DSH-', 'badge/DSH-old-'));
      expect(run(work, '--check').status).toBe(1);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
