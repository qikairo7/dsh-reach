import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

import { createTempGitRepo, removeTempDir, runOrThrow } from './support/release-helpers.ts';

const script = resolve(import.meta.dirname, '../scripts/publish-release.ts');

function stableRepo(): string {
  const { dir } = createTempGitRepo('release-version-sync-');
  writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n## v0.6.0 - 2026-12-24\n');
  return dir;
}

function check(dir: string) {
  return spawnSync(process.execPath, [script, 'check-baseline'], { cwd: dir, encoding: 'utf8', windowsHide: true });
}

test.describe('发布版本同步', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('核对工作树清单与 CHANGELOG，忽略预发布标签', () => {
    const dir = stableRepo();
    try {
      const initial = readFileSync(join(dir, 'package.json'), 'utf8');
      const baseline = check(dir);
      expect(baseline.status, baseline.stderr).toBe(0);
      expect(baseline.stdout).toContain('v0.6.0');
      runOrThrow('git', ['tag', 'v0.7.0-rc.1'], dir);
      expect(check(dir).status).toBe(0);
      const path = join(dir, 'package.json');
      const manifest: unknown = JSON.parse(initial);
      if (!manifest || typeof manifest !== 'object') throw new Error('缺少清单');
      writeFileSync(path, JSON.stringify({ ...manifest, version: '0.6.1' }, null, 2) + '\n');
      const drift = check(dir);
      expect(drift.status).toBe(1);
      expect(drift.stderr).toContain('package.json version 0.6.1');
      expect(readFileSync(path, 'utf8')).toContain('0.6.1');
    } finally {
      removeTempDir(dir);
    }
  });

  test('不读取历史标签文件，拒绝工作树 CHANGELOG 漂移', () => {
    const dir = stableRepo();
    try {
      runOrThrow('git', ['tag', 'v0.7.0'], dir);
      const path = join(dir, 'package.json');
      writeFileSync(path, readFileSync(path, 'utf8').replace('0.6.0', '0.7.0'));
      writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n## v0.7.0 - 2026-12-26\n');
      const historical = check(dir);
      expect(historical.status, historical.stderr).toBe(0);
      writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n## v0.7.0-rc.1 - 2026-12-26\n\n## v0.6.0 - 2026-12-24\n');
      const prereleaseHeading = check(dir);
      expect(prereleaseHeading.status).toBe(1);
      expect(prereleaseHeading.stderr).toContain('首个稳定标题为 v0.6.0');
      writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n');
      expect(check(dir).stderr).toContain('缺少首个稳定版本标题');
      writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n## v0.7.0 - 2026-12-26\n');
      runOrThrow('git', ['checkout', '-q', '-b', 'unmerged'], dir);
      runOrThrow('git', ['commit', '--allow-empty', '-q', '-m', 'fix(release): unmerged release'], dir);
      runOrThrow('git', ['tag', 'v0.8.0'], dir);
      runOrThrow('git', ['checkout', '-q', 'main'], dir);
      const unreachable = check(dir);
      expect(unreachable.status, unreachable.stderr).toBe(0);
      expect(unreachable.stdout).toContain('v0.7.0');
    } finally {
      removeTempDir(dir);
    }
  });

  test('没有可达正式标签时拒绝猜测版本', () => {
    const dir = stableRepo();
    try {
      runOrThrow('git', ['checkout', '-q', '--orphan', 'unreleased'], dir);
      runOrThrow('git', ['commit', '-q', '-m', 'chore: independent root'], dir);
      const missing = check(dir);
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('没有从 HEAD 可达的稳定版本标签');
    } finally {
      removeTempDir(dir);
    }
  });
});
