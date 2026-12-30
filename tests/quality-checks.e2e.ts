import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const script = resolve(import.meta.dirname, '../scripts/verification.ts');
const root = resolve(import.meta.dirname, '..');
function run(cwd: string, mode: 'audit' | 'report', env: Record<string, string>) {
  return spawnSync(process.execPath, [script, mode], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      GITHUB_REPOSITORY: 'example/repository',
      GITHUB_RUN_ID: '123',
      GITHUB_RUN_ATTEMPT: '2',
      GITHUB_WORKFLOW_SHA: 'b'.repeat(40),
      ...env,
    },
  });
}

test.describe('并行工程检查', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('并行质量检查只在全部分项通过后接受成功结果', () => {
    const report = (result: string) =>
      run('.', 'report', {
        GITHUB_JOB: 'check',
        CHECK_RESULTS: 'quality=success tests=success build=success standards=success format=success models=success ' + result,
      });
    const complete = report('contracts=success vet=success');
    expect(complete.status, complete.stderr).toBe(0);
    for (const incomplete of ['vet=success', 'contracts=success', 'contracts=failure vet=skipped', 'contracts=success vet=failure']) {
      const rejected = report(incomplete);
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toContain('Missing parallel check results');
      expect(rejected.stdout).toBe('');
    }
  });

  test('审查所需的 AEL 步骤改名或不再执行原命令时拒绝工作流', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-ael-steps-'));
    try {
      const file = '.github/workflows/check.yml';
      const workflow = readFileSync(resolve(import.meta.dirname, '..', file), 'utf8');
      mkdirSync(join(root, '.github/workflows'), { recursive: true });
      for (const original of [
        'Check AEL contracts',
        'Vet AEL specification',
        'ael check --allow-spec-edit --no-daemon',
        'ael vet --no-daemon',
      ]) {
        const changed = workflow.replace(original, 'removed');
        expect(changed).not.toBe(workflow);
        writeFileSync(join(root, file), changed);
        const result = run(root, 'audit', {});
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Missing AEL review step');
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('缺失全部策略文件时，按资源限制调度并记录每个模型的失败，拒绝不完整回执', () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-check-models-'));
    try {
      cpSync(join(root, 'scripts/tla'), join(work, 'scripts/tla'), { recursive: true });
      writeFileSync(join(work, 'scripts/tla/helper.ts'), 'export const helper = 0;');
      writeFileSync(
        join(work, 'resources.mjs'),
        `import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync, writeFileSync } from 'node:fs';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
if (isMainThread) {
  os.availableParallelism = () => Number(process.env.CORES);
  process.availableMemory = () => Number(process.env.MEMORY);
  syncBuiltinESMExports();
} else {
  const first = workerData[0].split('/').at(-1);
  writeFileSync('lane-' + first, JSON.stringify(workerData));
  const marker = 'injected-' + process.env.FAULT;
  if (process.env.FAULT && workerData.includes('scripts/tla/attempts.tla.ts') && !existsSync(marker)) {
    writeFileSync(marker, first, { flag: 'wx' });
    if (process.env.FAULT === 'partial') parentPort.postMessage({fileName: workerData[0], status: 'verified', counterexamples: 0});
    process.exit(process.env.FAULT === 'crash' ? 7 : 0);
  }
}`,
      );
      const files = readdirSync(join(work, 'scripts/tla'), { recursive: true, encoding: 'utf8' });
      const models = files.filter((file) => file.endsWith('.tla.ts'));
      expect(models.length).toBeGreaterThan(0);
      const memory = 4 * 1024 ** 3;
      for (const [cores, bytes, cap, fault, expected] of [
        [4, memory, 2, '', 2],
        [3, memory, 2, '', 1],
        [4, memory - 1, 2, '', 1],
        [4, memory, 1, '', 1],
        [4, memory, 2, 'crash', 3],
        [4, memory, 2, 'empty', 3],
        [4, memory, 2, 'partial', 3],
      ] as const) {
        const run = spawnSync(
          process.execPath,
          ['--import', pathToFileURL(join(work, 'resources.mjs')).href, join(root, 'scripts/check-models.ts')],
          {
            cwd: work,
            env: {
              SystemRoot: process.env.SystemRoot,
              TMPDIR: work,
              TEMP: work,
              TMP: work,
              CORES: String(cores),
              MEMORY: String(bytes),
              DSH_VERIFICATION_CONCURRENCY: String(cap),
              FAULT: fault,
            },
            encoding: 'utf8',
            timeout: 30_000,
            windowsHide: true,
          },
        );
        expect(run.status, run.stdout + run.stderr).toBe(1);
        expect(run.stderr).toBe('');
        expect(run.stdout.trim().split('\n')).toHaveLength(1);
        expect(run.stdout).toContain('TLA-ts FAIL failed=' + models.length + '/' + models.length + ' ');
        const lanes = readdirSync(work).filter((file) => file.startsWith('lane-'));
        expect(lanes).toHaveLength(expected);
        for (const lane of lanes) rmSync(join(work, lane));
        const log = run.stdout.match(/dsh-tla-[\da-f-]+\.log/u)?.[0];
        if (!log) throw new Error('Missing failure report');
        const details = readFileSync(join(work, log), 'utf8');
        expect(details.length).toBeLessThanOrEqual(8192);
        for (const name of models) expect(details).toContain('scripts/tla/' + name.replaceAll('\\', '/') + ':');
        expect(details).not.toContain('helper.ts');
        if (fault === 'crash') expect(details).toContain('Worker failed with exit 7');
        if (fault === 'empty') expect(details).toContain('Worker exited without complete evidence');
        if (fault === 'partial') expect(details).toContain('Incomplete model evidence');
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
