import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';

const apiKey = 'offline-evaluation-key';

test.describe('离线评测依赖加载', { platforms: ['node'], tags: ['standards', 'agent-eval', 'smoke'] }, () => {
  test('运行时依赖丢失或初始化失败时只报告模块和原因，不泄露原始错误或产生评分报告', () => {
    const parent = join(import.meta.dirname, '../.e2e');
    mkdirSync(parent, { recursive: true });
    const cwd = mkdtempSync(join(parent, 'eval-missing-'));
    try {
      const fixture = join(cwd, 'tests', 'agent-eval');
      cpSync(join(import.meta.dirname, 'agent-eval'), fixture, { recursive: true, filter: (path) => !path.endsWith('runtime.ts') });
      mkdirSync(join(cwd, 'config'), { recursive: true });
      cpSync(join(import.meta.dirname, '../config/evaluation-metadata.ts'), join(cwd, 'config/evaluation-metadata.ts'));
      const label = 'dependency-error';
      const args = [join(fixture, 'cli.ts'), '--case', 'dsh-search-all-disabled-recovery', '--out', cwd, '--label', label];
      const failed = (reason: string) => {
        const run = spawnSync(process.execPath, args, {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 30_000,
          env: {
            SystemRoot: process.env.SystemRoot,
            EVAL_LLM_BASE_URL: 'http://127.0.0.1:1',
            EVAL_LLM_MODEL: 'offline',
            EVAL_LLM_API_KEY: apiKey,
          },
        });
        expect(run.status, run.stderr).toBe(1);
        expect(run.stderr).toContain(`Cannot load evaluation dependencies (runtime.ts, ${reason})`);
        expect(run.stderr + run.stdout).not.toContain(apiKey);
        expect(existsSync(join(cwd, label + '.json'))).toBe(false);
        expect(existsSync(join(cwd, label + '.md'))).toBe(false);
      };
      failed('missing module');
      const faultyRuntime = "setTimeout(() => process.exit(1), 10_000); throw new Error('offline-evaluation-key')";
      expect(faultyRuntime).toContain(apiKey);
      writeFileSync(join(fixture, 'runtime.ts'), faultyRuntime);
      failed('initialization failed');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
