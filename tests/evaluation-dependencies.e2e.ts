import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { apiKey, evaluationEnv, runCli, withModel } from './support/evaluation-cli.ts';

test.describe('离线评测依赖加载', { platforms: ['node'], tags: ['standards', 'agent-eval', 'smoke'] }, () => {
  test('运行时依赖丢失或初始化失败时只报告模块和原因，不泄露原始错误或产生评分报告', { tags: ['good'] }, async () => {
    const parent = join(import.meta.dirname, '../.e2e');
    mkdirSync(parent, { recursive: true });
    const cwd = mkdtempSync(join(parent, 'eval-missing-'));
    try {
      mkdirSync(join(cwd, 'tests'), { recursive: true });
      const fixture = join(cwd, 'tests', 'agent-eval');
      cpSync(join(import.meta.dirname, 'agent-eval'), fixture, { recursive: true, filter: (path) => !path.endsWith('runtime.ts') });
      mkdirSync(join(cwd, 'config'), { recursive: true });
      cpSync(join(import.meta.dirname, '../config/evaluation-metadata.ts'), join(cwd, 'config/evaluation-metadata.ts'));
      const label = 'dependency-error';
      const outDir = join(cwd, 'report-output');
      const args = ['--case', 'dsh-search-all-disabled-recovery', '--out', outDir, '--label', label];
      await withModel(
        () => ({ error: '评测依赖异常时不应发起模型请求' }),
        async (baseURL, requests) => {
          async function failed(module: string, reason: string) {
            const env = { ...evaluationEnv(baseURL), GIT_CEILING_DIRECTORIES: parent };
            const run = await runCli(join(fixture, 'cli.ts'), args, cwd, env, 30_000);
            expect(run.code, run.stderr).toBe(1);
            expect(run.stderr).toContain(`Cannot load evaluation dependencies (${module}, ${reason})`);
            expect(run.logs).not.toContain(apiKey);
            expect(run.logs).not.toContain(cwd);
            expect(run.logs).not.toContain(baseURL);
            expect(requests).toEqual([]);
            expect(existsSync(join(outDir, label + '.json'))).toBe(false);
            expect(existsSync(join(outDir, label + '.md'))).toBe(false);
            expect(existsSync(outDir)).toBe(false);
          }
          await failed('runtime.ts', 'missing module');
          const faultyRuntime = "setTimeout(() => process.exit(1), 10_000); throw new Error(process.env.EVAL_LLM_API_KEY ?? '')";
          writeFileSync(join(fixture, 'runtime.ts'), faultyRuntime);
          await failed('runtime.ts', 'initialization failed');
          rmSync(join(fixture, 'report.ts'));
          await failed('report.ts', 'missing module');
          rmSync(join(cwd, 'config', 'evaluation-metadata.ts'));
          await failed('evaluation-metadata.ts', 'missing module');
        },
      );
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
