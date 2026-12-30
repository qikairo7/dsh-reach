import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';
import { runCli, runNode } from './support/e2e-fixture.ts';

const workspaceScript = resolve(import.meta.dirname, '../scripts/workspace-state.ts');

test('嵌套在父级 Git 仓库中的非仓库目录按自身内容计算摘要', { platforms: ['node'], tags: ['smoke'] }, () => {
  const outer = mkdtempSync(join(tmpdir(), 'workspace-outer-git-'));
  const root = join(outer, 'nested', 'workspace');
  try {
    const gitInit = runCli('git', ['init', '-q', outer], outer);
    expect(gitInit.code, gitInit.stderr).toBe(0);
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, '.git'), { recursive: true });
    writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(root, 'src/app.ts'), 'export const value = 1;\n');
    const baseline = runNode(workspaceScript, ['digest'], root);
    expect(baseline.code, baseline.stderr).toBe(0);
    writeFileSync(join(root, '.env'), 'SYNTHETIC_FLAG=1\n');
    const withEnv = runNode(workspaceScript, ['digest'], root);
    expect(withEnv.stdout.trim()).not.toBe(baseline.stdout.trim());
    writeFileSync(join(root, 'out.txt'), 'one\n');
    const withRootFile = runNode(workspaceScript, ['digest'], root);
    expect(withRootFile.stdout.trim()).not.toBe(withEnv.stdout.trim());
  } finally {
    rmSync(outer, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  }
});
