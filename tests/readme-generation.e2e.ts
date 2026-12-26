import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { MAX_KEY_REFS } from '../src/settings.ts';

const root = join(import.meta.dirname, '..');
const cli = join(root, 'scripts/check-readme.ts');

function run(cwd: string, flag: '--write' | '--check') {
  return spawnSync(process.execPath, [cli, flag], { cwd, encoding: 'utf8', timeout: 15000, windowsHide: true });
}

test.describe('README 生成', { platforms: ['node'], tags: ['docs'] }, () => {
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
      expect(zh).toContain('最多配置 ' + MAX_KEY_REFS + ' 个 Key');

      writeFileSync(join(work, 'README.en.md'), en.replace('badge/DSH-', 'badge/DSH-old-'));
      expect(run(work, '--check').status).toBe(1);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
