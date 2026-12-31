import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';

const root = join(import.meta.dirname, '..');
const cli = join(root, 'scripts/check-readme.ts');

function run(cwd: string, flag: '--write' | '--check') {
  return spawnSync(process.execPath, [cli, flag], { cwd, encoding: 'utf8', timeout: 15_000, windowsHide: true });
}

function withReadmes(check: (work: string) => void) {
  const work = mkdtempSync(join(tmpdir(), 'dsh-readme-generation-'));
  try {
    mkdirSync(join(work, 'assets'));
    for (const file of ['package.json', 'assets/social-preview.png', 'README.md', 'README.en.md']) {
      writeFileSync(join(work, file), readFileSync(join(root, file)));
    }
    check(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function regenerate(work: string, problems: string[]) {
  const before = run(work, '--check');
  expect(before.status).toBe(1);
  for (const problem of problems) expect(before.stderr).toContain(problem);
  const written = run(work, '--write');
  expect(written.status, written.stderr).toBe(0);
  const after = run(work, '--check');
  expect(after.status, after.stderr).toBe(0);
}

test.describe('README 生成', { platforms: ['node'], tags: ['docs'] }, () => {
  test('过期的 Key 槽位上限会在 --write 时更新中英文 README', () => {
    withReadmes((work) => {
      const documents = [
        ['README.md', /同一服务最多配置 \d+ 个 Key 槽位/u],
        ['README.en.md', /up to \d+ credential slots per provider/u],
      ] as const;
      const references = documents.map(([file, pattern]) => {
        const path = join(work, file);
        const original = readFileSync(path, 'utf8');
        const current = pattern.exec(original)?.[0];
        if (!current) throw new Error(file + ' 缺少槽位说明');
        const stale = current.replace(/\d+/u, (value) => String(Number(value) + 1));
        writeFileSync(path, original.replace(current, stale));
        return { file, path, current, stale };
      });
      regenerate(
        work,
        references.map(({ file }) => file + ' 缺少 Key 槽位上限'),
      );
      for (const { path, current, stale } of references) {
        const updated = readFileSync(path, 'utf8');
        expect(updated).toContain(current);
        expect(updated).not.toContain(stale);
      }
    });
  });

  test('manifest 版本漂移在 --write 前拒绝、写入后通过且保留其他文案', () => {
    withReadmes((work) => {
      const manifest = JSON.parse(readFileSync(join(work, 'package.json'), 'utf8'));
      for (const file of ['README.md', 'README.en.md']) {
        const extra = file === 'README.md' ? '\n人工补充段落保持不变。\n' : '\nCustom prose stays unchanged.\n';
        writeFileSync(join(work, file), readFileSync(join(work, file), 'utf8') + extra);
      }
      manifest.engines.node = '>=26.1.0';
      manifest.engines.dsh = '>=0.5.0-rc.1 <0.6.0';
      writeFileSync(join(work, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');

      regenerate(work, ['Node.js 要求', 'DSH 要求']);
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
      expect(Number(zhKeyLimit)).toBeGreaterThan(0);
      expect(enKeyLimit).toBe(zhKeyLimit);

      writeFileSync(join(work, 'README.en.md'), en.replace('badge/DSH-', 'badge/DSH-old-'));
      expect(run(work, '--check').status).toBe(1);
    });
  });
});
