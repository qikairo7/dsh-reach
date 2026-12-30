import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';

const cli = join(import.meta.dirname, '../scripts/config-reference.ts');
function run(cwd: string, flag: '--write' | '--check') {
  return spawnSync(process.execPath, [cli, flag], { cwd, encoding: 'utf8', timeout: 15000, windowsHide: true });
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
  test('生成双语配置参考，核对默认值与范围，拒绝过期内容且不覆盖手工修改', () => {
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
        const markdown = readFileSync(join(dir, document.file), 'utf8');
        expect(documentedRow(markdown, 'searchMode', document.file).slice(2)).toEqual(['`auto`', '`auto`, `fast`, `quality`']);
        expect(documentedRow(markdown, 'fetchMode', document.file).slice(2)).toEqual(['`fast`', '`fast`, `clean`']);
        expect(documentedRow(markdown, 'requestTimeoutMs', document.file).slice(2)).toEqual(['`30000`', document.timeout]);
        expect(documentedRow(markdown, 'fastMaxFallbacks', document.file).slice(2)).toEqual(['`5`', document.fallbackValues]);
        expect(markdown.split('\n')).toContain(document.fallback);
      }
      const file = join(dir, 'docs/configuration.en.md');
      const stale = readFileSync(file, 'utf8').replace('`30000`', '`12345`');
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
