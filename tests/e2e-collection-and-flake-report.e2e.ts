import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import { makeFixture, runNode } from './support/e2e-fixture.ts';

const collectionScript = join(import.meta.dirname, '../scripts/check-e2e-collection.ts');
const reportScript = join(import.meta.dirname, '../scripts/e2e-flake-report.ts');

test.describe('E2E 收集与 flake 报告', { platforms: ['node'], tags: ['standards', 'smoke'] }, () => {
  test('拒绝重复收集项与未声明 platforms 的双目标测试', () => {
    const fixture = makeFixture();
    try {
      const write = (name: string, pairs: unknown[]) => {
        const path = join(fixture.root, name);
        writeFileSync(path, JSON.stringify({ pairs }));
        return path;
      };
      const valid = write('valid.json', [{ file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic' }]);
      const validRun = runNode(collectionScript, ['--input', valid], fixture.root);
      expect(validRun.code, validRun.stderr).toBe(0);
      expect(validRun.stdout).toContain('passed (1 collected)');
      const duplicate = write('duplicate.json', [
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic' },
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic' },
      ]);
      const duplicateRun = runNode(collectionScript, ['--input', duplicate], fixture.root);
      expect(duplicateRun.code).toBe(1);
      expect(duplicateRun.stderr).toContain('重复收集测试');
      const dual = write('dual.json', [
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic' },
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'desktop' },
      ]);
      const dualRun = runNode(collectionScript, ['--input', dual], fixture.root);
      expect(dualRun.code).toBe(1);
      expect(dualRun.stderr).toContain('platforms');
    } finally {
      fixture.dispose();
    }
  });

  test('从遥测汇总 flaky、重复失败与耗时分位', () => {
    const fixture = makeFixture();
    try {
      const telemetry = join(fixture.root, 'memory.jsonl');
      writeFileSync(
        telemetry,
        [
          { runId: 'r1', kind: 'e2e', event: 'start' },
          {
            runId: 'r1',
            kind: 'e2e',
            event: 'test-finish',
            testId: 't1',
            file: 'tests/a.e2e.ts',
            title: 'A',
            target: 'logic',
            status: 'passed',
            durationMs: 100,
          },
          {
            runId: 'r1',
            kind: 'e2e',
            event: 'test-finish',
            testId: 't2',
            file: 'tests/b.e2e.ts',
            title: 'B',
            target: 'logic',
            status: 'passed',
            durationMs: 200,
          },
          { runId: 'r1', kind: 'e2e', event: 'finish', durationMs: 1000 },
          { runId: 'r1', kind: 'verification', event: 'check-finish', checkId: 'types', durationMs: 400, queueMs: 50, outcome: 'success' },
          { runId: 'r2', kind: 'e2e', event: 'start' },
          {
            runId: 'r2',
            kind: 'e2e',
            event: 'test-finish',
            testId: 't1',
            file: 'tests/a.e2e.ts',
            title: 'A',
            target: 'logic',
            status: 'failed',
            durationMs: 300,
          },
          {
            runId: 'r2',
            kind: 'e2e',
            event: 'test-finish',
            testId: 't2',
            file: 'tests/b.e2e.ts',
            title: 'B',
            target: 'logic',
            status: 'failed',
            durationMs: 400,
          },
          { runId: 'r2', kind: 'e2e', event: 'finish', durationMs: 2000 },
        ]
          .map((record) => JSON.stringify(record))
          .join('\n') + '\n',
      );
      const result = runNode(reportScript, ['--input', telemetry, '--json'], fixture.root);
      expect(result.code, result.stderr).toBe(0);
      const report = JSON.parse(result.stdout) as {
        runs: number;
        tests: Array<{ testId: string; passed: number; failed: number; flaky: boolean; repeatFailures: boolean }>;
        durations: { e2eRunMs: { p50?: number }; verificationQueueMs: { p50?: number } };
      };
      expect(report.runs).toBe(2);
      expect(report.tests.find((entry) => entry.testId === 't1')).toMatchObject({
        passed: 1,
        failed: 1,
        flaky: true,
        repeatFailures: false,
      });
      expect(report.tests.find((entry) => entry.testId === 't2')).toMatchObject({ passed: 1, failed: 1, flaky: true });
      expect(report.durations.e2eRunMs.p50).toBe(1000);
      expect(report.durations.verificationQueueMs.p50).toBe(50);
    } finally {
      fixture.dispose();
    }
  });

  test('CLI 输出 JSON 并在 --fail-on-flake 时返回非零', () => {
    const fixture = makeFixture();
    try {
      mkdirSync(join(fixture.root, '.e2e'), { recursive: true });
      const telemetry = join(fixture.root, '.e2e/task-telemetry.jsonl');
      writeFileSync(
        telemetry,
        [
          { runId: 'r1', kind: 'e2e', event: 'test-finish', testId: 't1', status: 'passed' },
          { runId: 'r2', kind: 'e2e', event: 'test-finish', testId: 't1', status: 'failed' },
        ]
          .map((record) => JSON.stringify(record))
          .join('\n') + '\n',
      );
      const json = runNode(reportScript, ['--input', telemetry, '--json'], fixture.root);
      expect(json.code, json.stderr).toBe(0);
      expect(JSON.parse(json.stdout).tests[0]).toMatchObject({ testId: 't1', passed: 1, failed: 1, flaky: true });
      const failed = runNode(reportScript, ['--input', telemetry, '--fail-on-flake'], fixture.root);
      expect(failed.code).toBe(1);
      expect(failed.stdout).toContain('flaky=是');
    } finally {
      fixture.dispose();
    }
  });
});
