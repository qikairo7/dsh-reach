import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { standardsProblems } from '../scripts/check-standards.ts';
import { resolveSettings, SETTINGS_SPEC } from '../src/settings.ts';

const cli = join(import.meta.dirname, '../scripts/config-reference.ts');

function run(cwd: string, flag: '--write' | '--check') {
  return spawnSync(process.execPath, [cli, flag], { cwd, encoding: 'utf8', timeout: 15000, windowsHide: true });
}

test.describe('配置参考', { platforms: ['node'], tags: ['docs', 'smoke'] }, () => {
  test('允许版本化文档，继续拒绝已退役的目录', () => {
    const root = mkdtempSync(join(tmpdir(), 'reach-docs-'));
    try {
      mkdirSync(join(root, '.github/workflows'), { recursive: true });
      mkdirSync(join(root, 'docs/reference'), { recursive: true });
      writeFileSync(join(root, 'docs/reference/settings.en.md'), '# Settings\n');
      expect(standardsProblems(root)).toEqual([]);
      for (const path of ['references', 'proofs', 'patches']) {
        mkdirSync(join(root, path));
        writeFileSync(join(root, path, 'settings.md'), '# Settings\n');
        expect(standardsProblems(root).join('\n')).toContain(`${path}/settings.md`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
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
      const zh = readFileSync(join(dir, 'docs/configuration.md'), 'utf8');
      const file = join(dir, 'docs/configuration.en.md');
      const en = readFileSync(file, 'utf8');
      const stale = en.replace(/(`requestTimeoutMs`\s*\|\s*)`\d+`/u, '$1`-1`');
      writeFileSync(file, stale);
      const result = run(dir, '--check');

      const keys = SETTINGS_SPEC.map((spec) => spec.key).sort();
      expect(zh).toMatch(/### 搜索选项\n.*?`searchMode`.*?### 阅读选项\n.*?`fetchMode`.*?### 来源顺序与重试\n.*?`requestTimeoutMs`/su);
      expect(en).toMatch(/### Search options\n.*?### Reading options\n.*?### Source order and retries\n/su);
      for (const markdown of [zh, en]) {
        const fields = [...markdown.matchAll(/^\|[^|]+\|\s*`([^`]+)`/gmu)].map((match) => match[1]);
        expect(fields.sort()).toEqual(keys);
      }
      const timeout = zh.split('\n').find((line) => line.includes('`requestTimeoutMs`'));
      expect(timeout).toContain(`\`${resolveSettings().requestTimeoutMs}\``);
      expect(en).toMatch(/anysearchNetworkMode[^\n]+auto[^\n]+direct[^\n]+host/u);
      expect(stale).not.toBe(en);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('configuration.en.md');
      expect(readFileSync(file, 'utf8')).toBe(stale);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
