import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

import { createTempGitRepo, removeTempDir, runOrThrow } from './support/release-helpers.ts';

test.describe('发布计划', { platforms: ['node'], tags: ['smoke', 'release'] }, () => {
  test('沿用标签中的源码版本时按正式标签递增，拒绝篡改包名或越界版本', () => {
    const { dir, headSha } = createTempGitRepo();
    try {
      runOrThrow('git', ['tag', '-a', 'v0.7.0', '-m', 'release', headSha], dir);
      runOrThrow('git', ['commit', '--allow-empty', '-qm', 'fix: correct host compatibility'], dir);
      const sha = runOrThrow('git', ['rev-parse', 'HEAD'], dir).trim();
      const script = resolve(import.meta.dirname, '../scripts/publish-release.ts');
      const plan = () =>
        spawnSync(process.execPath, [script, 'plan', 'latest', sha, 'workflow_dispatch', 'false', 'false'], {
          cwd: dir,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15_000,
        });
      const manifest = join(dir, 'package.json');
      const original = readFileSync(manifest, 'utf8');
      const run = plan();
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain('prev=v0.7.0\nversion=0.7.1\n');
      expect(run.stdout).toContain('action=dry-run');
      expect(readFileSync(manifest, 'utf8')).toBe(original);

      for (const [change, reason] of [
        [{ version: '0.5.9' }, '低于最近稳定 tag'],
        [{ version: '0.7.2' }, '高于计划版本'],
        [{ name: 'other-plugin' }, '包名'],
      ] as const) {
        writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), ...change }));
        const rejected = plan();
        expect(rejected.status).toBe(1);
        expect(rejected.stderr).toContain(reason);
      }
    } finally {
      removeTempDir(dir);
    }
  });
});
