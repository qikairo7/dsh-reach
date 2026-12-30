import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { makeFixture, runNode, runWrapper } from './support/e2e-fixture.ts';

const script = join(import.meta.dirname, '../scripts/task-telemetry.ts');

interface TelemetryRecord {
  schema: string;
  runId: string;
  workspaceId: string;
  kind: string;
  event: string;
  at: string;
  monotonicMs: number;
  revision: string | null;
  dirty: boolean | null;
  checkId?: string;
  outcome?: string;
  queueMs?: number;
  durationMs?: number;
  resources: { availableParallelism: number; memoryFreeMiB: number; processCpuPercent: number };
}

function readRecords(root: string): TelemetryRecord[] {
  const path = join(root, '.e2e/task-telemetry.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as TelemetryRecord);
}

function assertRecord(record: TelemetryRecord, revision: string): void {
  expect(record.schema).toBe('dsh-task-telemetry-v1');
  expect(record.runId).toMatch(/^[0-9a-f-]{36}$/u);
  expect(record.workspaceId).toMatch(/^[0-9a-f]{16}$/u);
  expect(Number.isFinite(Date.parse(record.at))).toBe(true);
  expect(Number.isFinite(record.monotonicMs)).toBe(true);
  expect(record.revision).toBe(revision);
  expect(record.dirty).toBe(true);
  expect(record.resources.availableParallelism).toBeGreaterThan(0);
  expect(record.resources.memoryFreeMiB).toBeGreaterThanOrEqual(0);
  expect(record.resources.processCpuPercent).toBeGreaterThanOrEqual(0);
  expect(record.resources.processCpuPercent).toBeLessThanOrEqual(100);
}

test.describe('重型任务遥测', { platforms: ['node'], tags: ['standards', 'smoke'] }, () => {
  test('关闭时不创建文件，启用后记录匿名工作树与检查等待', () => {
    const fixture = makeFixture();
    try {
      const disabled = runNode(script, [], fixture.root, { DSH_TASK_TELEMETRY: '0' });
      expect(disabled.code, disabled.stderr).toBe(0);
      expect(existsSync(join(fixture.root, '.e2e/task-telemetry.jsonl'))).toBe(false);
      const enabled = runNode(script, [], fixture.root, { DSH_TASK_TELEMETRY: '1' });
      expect(enabled.code, enabled.stderr).toBe(0);
      const records = readRecords(fixture.root);
      expect(records.map((record) => record.event)).toEqual(['start', 'finish']);
      for (const record of records) {
        assertRecord(record, fixture.revision);
        expect(record.kind).toBe('verification');
      }
      const text = JSON.stringify(records);
      expect(text).not.toContain(fixture.root);
      expect(text).not.toContain('workspaceId":' + fixture.root);
      expect(text).not.toContain('process.env');
    } finally {
      fixture.dispose();
    }
  });

  test('本地验证记录每项检查的排队、结果与取消', () => {
    const fixture = makeFixture();
    try {
      const manifest = JSON.parse(readFileSync(join(fixture.root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
      manifest.scripts = {
        'check:ael': 'node -e "setTimeout(() => {}, 120)"',
        'check:types': 'node -e "setTimeout(() => {}, 20)"',
        'build': 'node -e "process.exit(0)"',
      };
      writeFileSync(join(fixture.root, 'package.json'), JSON.stringify(manifest));
      writeFileSync(
        join(fixture.root, 'fake-pnpm.mjs'),
        "import { readFileSync } from 'node:fs';\n" +
          "import { spawnSync } from 'node:child_process';\n" +
          "const manifest = JSON.parse(readFileSync('package.json', 'utf8'));\n" +
          'const script = manifest.scripts[process.argv[3]];\n' +
          'if (!script) process.exit(1);\n' +
          "const result = spawnSync(script, { shell: true, stdio: 'inherit' });\n" +
          'process.exit(result.status ?? 1);\n',
      );
      const run = runNode(
        join(import.meta.dirname, '../scripts/verification.ts'),
        ['local', 'contracts=check:ael', 'types=check:types', 'compile=build'],
        fixture.root,
        {
          DSH_TASK_TELEMETRY: '1',
          DSH_VERIFICATION_CONCURRENCY: '1',
          npm_execpath: join(fixture.root, 'fake-pnpm.mjs'),
        },
      );
      expect(run.code, run.stderr).toBe(0);
      const records = readRecords(fixture.root);
      expect(records).toHaveLength(8);
      expect(records.every((record) => record.runId === records[0]?.runId)).toBe(true);
      expect(records[0]?.event).toBe('start');
      expect(records.at(-1)?.event).toBe('finish');
      expect(records.filter((record) => record.event === 'check-start').map((record) => record.checkId)).toEqual([
        'contracts',
        'types',
        'compile',
      ]);
      expect(
        records
          .filter((record) => record.event === 'check-finish')
          .map((record) => record.checkId)
          .sort(),
      ).toEqual(['compile', 'contracts', 'types']);
      for (const record of records) assertRecord(record, fixture.revision);
      const waiting = records.find((record) => record.event === 'check-start' && record.checkId === 'types');
      expect(waiting?.queueMs).toBeGreaterThan(50);
      expect(records.find((record) => record.event === 'check-finish' && record.checkId === 'compile')?.outcome).toBe('success');
    } finally {
      fixture.dispose();
    }
  });

  test('失败和未启动检查保留结果，遥测写入故障不改变验证', () => {
    const fixture = makeFixture();
    try {
      const manifest = JSON.parse(readFileSync(join(fixture.root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
      manifest.scripts = {
        'check:types': 'node -e "process.exit(7)"',
        'check:tla': 'node -e "process.exit(0)"',
        'build': 'node -e "process.exit(0)"',
      };
      writeFileSync(join(fixture.root, 'package.json'), JSON.stringify(manifest));
      writeFileSync(
        join(fixture.root, 'fake-pnpm.mjs'),
        "import { readFileSync } from 'node:fs';\n" +
          "import { spawnSync } from 'node:child_process';\n" +
          "const manifest = JSON.parse(readFileSync('package.json', 'utf8'));\n" +
          "const result = spawnSync(manifest.scripts[process.argv[3]], { shell: true, stdio: 'inherit' });\n" +
          'process.exit(result.status ?? 1);\n',
      );
      const args = ['local', 'types=check:types', 'models=check:tla', 'compile=build'];
      const env = { DSH_TASK_TELEMETRY: '1', DSH_VERIFICATION_CONCURRENCY: '1', npm_execpath: join(fixture.root, 'fake-pnpm.mjs') };
      const failed = runNode(join(import.meta.dirname, '../scripts/verification.ts'), args, fixture.root, env);
      expect(failed.code, failed.stderr).toBe(7);
      const records = readRecords(fixture.root);
      expect(records.filter((record) => record.event === 'check-finish').map((record) => [record.checkId, record.outcome])).toEqual([
        ['types', 'failure'],
        ['models', 'cancelled'],
        ['compile', 'cancelled'],
      ]);
      for (const cancelled of records.filter((record) => record.outcome === 'cancelled')) {
        expect(cancelled.queueMs).toBeGreaterThanOrEqual(0);
      }
      expect(records.at(-1)).toMatchObject({ event: 'finish', outcome: 'failure' });
      rmSync(join(fixture.root, '.e2e/task-telemetry.jsonl'));
      mkdirSync(join(fixture.root, '.e2e/task-telemetry.jsonl'), { recursive: true });
      const degraded = runNode(join(import.meta.dirname, '../scripts/verification.ts'), args, fixture.root, env);
      expect(degraded.code, degraded.stderr).toBe(7);
      expect(degraded.stderr).toContain('task telemetry disabled:');
      expect(lstatSync(join(fixture.root, '.e2e/task-telemetry.jsonl')).isDirectory()).toBe(true);
    } finally {
      fixture.dispose();
    }
  });

  test('工作树输入漂移时遥测结果与失败门禁一致', () => {
    const fixture = makeFixture();
    try {
      writeFileSync(
        join(fixture.root, 'fake-pnpm.mjs'),
        "import { readFileSync } from 'node:fs';\n" +
          "import { spawnSync } from 'node:child_process';\n" +
          "const manifest = JSON.parse(readFileSync('package.json', 'utf8'));\n" +
          "const result = spawnSync(manifest.scripts[process.argv[3]], { shell: true, stdio: 'inherit' });\n" +
          'process.exit(result.status ?? 1);\n',
      );
      const manifest = JSON.parse(readFileSync(join(fixture.root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
      manifest.scripts = { 'check:ael': 'node scripts/mutate.mjs' };
      writeFileSync(join(fixture.root, 'package.json'), JSON.stringify(manifest));
      writeFileSync(
        join(fixture.root, 'scripts/mutate.mjs'),
        "import { writeFileSync } from 'node:fs';\nwriteFileSync('during-check.txt', 'changed');\n",
      );
      const run = runNode(join(import.meta.dirname, '../scripts/verification.ts'), ['local', 'contracts=check:ael'], fixture.root, {
        DSH_TASK_TELEMETRY: '1',
        npm_execpath: join(fixture.root, 'fake-pnpm.mjs'),
      });
      expect(run.code, run.stderr).toBe(1);
      expect(run.stderr).toContain('Workspace inputs changed during verification');
      const finish = readRecords(fixture.root).at(-1);
      expect(finish).toMatchObject({ kind: 'verification', event: 'finish', outcome: 'failure' });
    } finally {
      fixture.dispose();
    }
  });

  test('E2E 锁冲突被记录且不改变互斥结果', async () => {
    const fixture = makeFixture();
    try {
      mkdirSync(join(fixture.root, '.e2e'), { recursive: true });
      writeFileSync(join(fixture.root, '.e2e/runner.lock'), JSON.stringify({ pid: process.pid, token: 'fixture-owner' }));
      const rejected = runWrapper(fixture.root, join(fixture.reportRoot, 'telemetry-lock'), ['--fast'], {
        DSH_TASK_TELEMETRY: '1',
      });
      expect(rejected.code).not.toBe(0);
      expect(rejected.stderr).toContain('Another E2E run owns this worktree');
      const records = readRecords(fixture.root);
      expect(records).toHaveLength(1);
      const record = records[0];
      if (!record) throw new Error('missing lock conflict telemetry');
      assertRecord(record, fixture.revision);
      expect(records[0]).toMatchObject({ kind: 'e2e', event: 'lock-conflict' });
      expect(records[0]?.queueMs).toBeUndefined();
    } finally {
      fixture.dispose();
    }
  });
});
