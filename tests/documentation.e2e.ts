import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const CHECKER = join(ROOT, 'scripts/check-wiki.ts');
const MIGRATED_WIKI = 'https://github.com/qikairo7/dsh-reach/wiki';

function runCheck(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [CHECKER, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
}

function createDocsFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-docs-'));
  mkdirSync(join(directory, '.github'), { recursive: true });
  mkdirSync(join(directory, 'docs'), { recursive: true });
  for (const file of ['.github/PULL_REQUEST_TEMPLATE.md', 'docs/clash.md', 'docs/safety.md', 'docs/usage.md']) {
    copyFileSync(join(ROOT, file), join(directory, file));
  }
  writeFileSync(join(directory, 'package.json'), '{"name":"@qikairo7/dsh-reach","scripts":{}}\n');
  return directory;
}

test.describe('本地文档与 Wiki 迁移契约', { platforms: ['node'], tags: ['integration', 'governance'] }, () => {
  test('本地文档、链接、主机清单与命令检查通过', () => {
    const result = runCheck(ROOT);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Documentation checked:');
  });

  test('预设主机查询保持可用且排序稳定', () => {
    const result = runCheck(ROOT, '--hosts');
    expect(result.status, result.stderr).toBe(0);
    const hosts = result.stdout.trim().split(/\r?\n/u);
    expect(hosts.length).toBeGreaterThan(0);
    expect(hosts).toEqual([...hosts].sort());
  });

  test('用户文档与协作模板不再依赖已迁移的外部 Wiki', () => {
    const files = [
      'README.md',
      'README.en.md',
      'docs/usage.md',
      'docs/configuration-guide.md',
      'docs/safety.md',
      'docs/decisions.md',
      '.github/SECURITY.md',
      '.github/repo-metadata.md',
    ];
    for (const file of files) expect(readFileSync(join(ROOT, file), 'utf8')).not.toContain(MIGRATED_WIKI);
  });

  test('本地文档门禁拒绝失效本地链接与重新引入的 Wiki 依赖', () => {
    const directory = createDocsFixture();
    try {
      writeFileSync(join(directory, 'README.md'), '# 文档\n\n[缺失页面](./docs/missing.md)\n');
      const broken = runCheck(directory);
      expect(broken.status).toBe(1);
      expect(broken.stderr).toContain('broken local link');
      writeFileSync(join(directory, 'README.md'), '# 文档\n\n[旧页面](https://github.com/qikairo7/dsh-reach/wiki)\n');
      const legacy = runCheck(directory);
      expect(legacy.status).toBe(1);
      expect(legacy.stderr).toContain('still links migrated Wiki');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
