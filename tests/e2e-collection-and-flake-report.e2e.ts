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
      const run = (pairs: unknown[]) => runNode(collectionScript, ['--input', write('collection.json', pairs)], fixture.root);
      expect(run([{ file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic' }]).code).toBe(0);
      const duplicate = run([
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic', agent: 'default' },
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic', agent: 'default' },
      ]);
      expect(duplicate.code).toBe(1);
      expect(duplicate.stderr).toContain('重复收集测试');
      const agents = run([
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic', agent: 'default' },
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic', agent: 'second' },
      ]);
      expect(agents.code, agents.stderr).toBe(0);
      const dual = run([
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic' },
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'desktop' },
      ]);
      expect(dual.code).toBe(1);
      expect(dual.stderr).toContain('platforms');
      const skipped = run([
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'logic', disposition: 'skip' },
        { file: 'tests/a.e2e.ts', titlePath: ['组', '用例'], target: 'desktop', disposition: 'skip' },
      ]);
      expect(skipped.code, skipped.stderr).toBe(0);
      mkdirSync(join(fixture.root, 'tests'), { recursive: true });
      writeFileSync(join(fixture.root, 'tests/explicit.e2e.ts'), "test('同时运行', { platforms: ['node', 'web'] }, async () => {});\n");
      const explicit = run([
        { file: 'tests/explicit.e2e.ts', titlePath: ['同时运行'], target: 'logic', source: { line: 1 } },
        { file: 'tests/explicit.e2e.ts', titlePath: ['同时运行'], target: 'desktop', source: { line: 1 } },
      ]);
      expect(explicit.code, explicit.stderr).toBe(0);
    } finally {
      fixture.dispose();
    }
  });

  test('从遥测汇总 flaky、超时、多目标、多 agent 与耗时分位', () => {
    const fixture = makeFixture();
    try {
      const telemetry = join(fixture.root, 'memory.jsonl');
      const finish = (runId: string, testId: string, status: string, durationMs: number, extra: Record<string, unknown> = {}) => ({
        runId,
        kind: 'e2e',
        event: 'test-finish',
        testId,
        file: `tests/${testId}.e2e.ts`,
        title: testId,
        target: 'logic',
        agent: 'default',
        status,
        durationMs,
        ...extra,
      });
      const records = [
        { runId: 'r1', kind: 'e2e', event: 'start' },
        finish('r1', 't1', 'passed', 100),
        finish('r1', 't2', 'passed', 200),
        finish('r1', 't3', 'flaky', 600, { attemptStatuses: ['failed', 'passed'] }),
        finish('r1', 't4', 'timed-out', 500),
        finish('r1', 't5', 'timed-out', 500),
        finish('r1', 't6', 'passed', 100, { agent: 'a' }),
        finish('r1', 't7', 'failed', 100),
        { runId: 'r1', kind: 'e2e', event: 'finish', durationMs: 1000 },
        { runId: 'r1', kind: 'verification', event: 'check-finish', checkId: 'types', durationMs: 400, queueMs: 50, outcome: 'success' },
        { runId: 'r2', kind: 'e2e', event: 'start' },
        finish('r2', 't1', 'failed', 300),
        finish('r2', 't2', 'passed', 400),
        finish('r2', 't4', 'passed', 100),
        finish('r2', 't6', 'passed', 100, { agent: 'a' }),
        finish('r2', 't6', 'failed', 300, { agent: 'b' }),
        finish('r2', 't7', 'failed', 300),
        { runId: 'r2', kind: 'e2e', event: 'finish', durationMs: 2000 },
        { runId: 'r3', kind: 'e2e', event: 'lock-conflict' },
      ];
      writeFileSync(telemetry, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
      const result = runNode(reportScript, ['--input', telemetry, '--json'], fixture.root);
      expect(result.code, result.stderr).toBe(0);
      const report = JSON.parse(result.stdout) as {
        runs: number;
        tests: Array<{
          testId: string;
          target?: string;
          agent?: string;
          passed: number;
          failed: number;
          flakyRuns: number;
          flaky: boolean;
          repeatFailures: boolean;
        }>;
        durations: { e2eRunMs: { p50?: number }; verificationQueueMs: { p50?: number } };
      };
      expect(report.runs).toBe(2);
      const byId = (id: string) => report.tests.filter((entry) => entry.testId === id);
      expect(byId('t1')[0]).toMatchObject({ passed: 1, failed: 1, flaky: true, flakyRuns: 0, repeatFailures: false });
      expect(byId('t2')[0]).toMatchObject({ passed: 2, failed: 0, flaky: false });
      expect(byId('t3')[0]).toMatchObject({ passed: 0, failed: 0, flakyRuns: 1, flaky: true });
      expect(byId('t4')[0]).toMatchObject({ passed: 1, failed: 1, flaky: true });
      expect(byId('t5')[0]).toMatchObject({ passed: 0, failed: 1, flaky: false });
      const multiAgent = byId('t6');
      expect(multiAgent).toHaveLength(2);
      expect(multiAgent.find((entry) => entry.agent === 'a')).toMatchObject({ passed: 2, failed: 0 });
      expect(multiAgent.find((entry) => entry.agent === 'b')).toMatchObject({ passed: 0, failed: 1 });
      expect(byId('t7')[0]).toMatchObject({ failed: 2, repeatFailures: true });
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
          { runId: 'r1', kind: 'e2e', event: 'start' },
          { runId: 'r1', kind: 'e2e', event: 'test-finish', testId: 't1', status: 'passed' },
          { runId: 'r2', kind: 'e2e', event: 'start' },
          { runId: 'r2', kind: 'e2e', event: 'test-finish', testId: 't1', status: 'flaky' },
        ]
          .map((record) => JSON.stringify(record))
          .join('\n') + '\n',
      );
      const json = runNode(reportScript, ['--input', telemetry, '--json'], fixture.root);
      expect(json.code, json.stderr).toBe(0);
      expect(JSON.parse(json.stdout).tests[0]).toMatchObject({ testId: 't1', passed: 1, flakyRuns: 1, flaky: true });
      const failed = runNode(reportScript, ['--input', telemetry, '--fail-on-flake'], fixture.root);
      expect(failed.code).toBe(1);
      expect(failed.stdout).toContain('flaky=是');
    } finally {
      fixture.dispose();
    }
  });
});
