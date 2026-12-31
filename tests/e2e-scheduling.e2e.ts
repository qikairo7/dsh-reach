import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'e2e';
import {
  e2eCli,
  expectFailure,
  identity,
  makeFixture,
  pairFixture,
  planFromResult,
  planPairs,
  readJson,
  runNode,
  scheduleScript,
  type CliResult,
  type ReportRow,
  type RunReport,
  type Selection,
} from './support/e2e-fixture.ts';

function planCli(selectionPath: string, historyPath: string, workers: string, cwd: string): CliResult {
  return runNode(scheduleScript, ['plan', selectionPath, historyPath, workers], cwd);
}

function writeOversizedHistory(path: string, results: unknown[]): void {
  const descriptor = openSync(path, 'w');
  try {
    writeSync(descriptor, JSON.stringify({ run: { results } }));
    const padding = Buffer.alloc(1024 * 1024, 0x20);
    for (let index = 0; index < 33; index += 1) writeSync(descriptor, padding);
  } finally {
    closeSync(descriptor);
  }
}

function writeSchedulingTests(root: string): void {
  mkdirSync(join(root, 'tests'), { recursive: true });
  writeFileSync(
    join(root, 'tests/schedule-a.e2e.ts'),
    "import { test, expect } from 'e2e';\n" +
      "test.describe('调度探针', { platforms: ['node'], tags: ['smoke'] }, () => {\n" +
      "  test('独立项', async () => { expect(true).toBe(true); });\n" +
      '});\n' +
      "test.describe('串行组', { platforms: ['node'], tags: ['smoke'], serial: true }, () => {\n" +
      "  test('串行一', async () => { expect(true).toBe(true); });\n" +
      "  test('串行二', async () => { expect(true).toBe(true); });\n" +
      '});\n',
  );
  for (const name of ['schedule-b', 'schedule-c']) {
    writeFileSync(
      join(root, `tests/${name}.e2e.ts`),
      "import { test, expect } from 'e2e';\n" +
        "test.describe('调度探针', { platforms: ['node'], tags: ['smoke'] }, () => {\n" +
        "  test('同名项', async () => { expect(true).toBe(true); });\n" +
        '});\n',
    );
  }
}

test.describe('E2E 耗时调度与原生合并', { platforms: ['node'], tags: ['standards', 'smoke'] }, () => {
  test('历史耗时按 LPT 均衡分片', () => {
    const specs = [
      ['重一', 9000],
      ['重二', 5000],
      ['中一', 4000],
      ['中二', 3000],
      ['轻一', 2000],
      ['轻二', 1000],
    ] as const;
    const pairs = specs.map(([title]) => pairFixture('tests/lpt.e2e.ts', title));
    const history = pairs.map((pair, index) => ({ pair, duration: specs[index]?.[1] ?? 0 }));
    const plan = planFromResult(planPairs(pairs, 2, history));
    expect(plan.shards).toHaveLength(2);
    expect(plan.shards.map((shard) => shard.estimatedMs)).toEqual([12000, 12000]);
    expect(plan.shards[0]?.pairs.map((pair) => pair.titlePath?.[0])).toEqual(['重一', '中二']);
    expect(plan.shards[1]?.pairs.map((pair) => pair.titlePath?.[0])).toEqual(['重二', '中一', '轻一', '轻二']);
    expect(
      plan.shards
        .flatMap((shard) => shard.pairs)
        .map(identity)
        .sort(),
    ).toEqual(pairs.map(identity).sort());
    expect(plan.id).toMatch(/^[a-f0-9]{64}$/u);
  });

  test('相同标题路径与 serialId 组保持同片', () => {
    const shared = [pairFixture('tests/a.e2e.ts', '共享标题'), pairFixture('tests/b.e2e.ts', '共享标题')] as const;
    const other = pairFixture('tests/c.e2e.ts', '独立标题');
    const plan = planFromResult(
      planPairs([...shared, other], 2, [
        { pair: shared[0], duration: 400 },
        { pair: shared[1], duration: 400 },
        { pair: other, duration: 500 },
      ]),
    );
    expect(plan.shards).toHaveLength(2);
    const sharedShard = plan.shards.find((shard) => shard.pairs.some((pair) => identity(pair) === identity(shared[0])));
    expect(sharedShard?.estimatedMs).toBe(800);
    expect(sharedShard?.pairs.map(identity)).toEqual(expect.arrayContaining(shared.map(identity)));
    expect(sharedShard?.pairs.map(identity)).not.toContain(identity(other));

    const serial = [
      pairFixture('tests/serial.e2e.ts', '串行一', { serialId: 'serial-group' }),
      pairFixture('tests/serial.e2e.ts', '串行二', { serialId: 'serial-group' }),
    ] as const;
    const singleton = pairFixture('tests/singleton.e2e.ts', '单例');
    const serialPlan = planFromResult(
      planPairs([...serial, singleton], 2, [
        { pair: serial[0], duration: 600 },
        { pair: serial[1], duration: 600 },
        { pair: singleton, duration: 700 },
      ]),
    );
    expect(serialPlan.shards).toHaveLength(2);
    const serialShard = serialPlan.shards.find((shard) => shard.pairs.some((pair) => pair.serialId === 'serial-group'));
    expect(serialShard?.estimatedMs).toBe(1200);
    expect(serialShard?.pairs.map(identity)).toEqual(expect.arrayContaining(serial.map(identity)));
    expect(serialShard?.pairs.map(identity)).not.toContain(identity(singleton));
  });

  test('plan CLI 拒绝重复 identity、非法 workers 与错误参数', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-schedule-reject-'));
    try {
      const selection = join(directory, 'selection.json');
      const history = join(directory, 'history.json');
      const valid = pairFixture('tests/valid.e2e.ts', '有效');
      writeFileSync(history, JSON.stringify({ run: { results: [] } }));
      writeFileSync(selection, JSON.stringify({ pairs: [valid] }));
      for (const workers of ['0', '65']) {
        expectFailure(planCli(selection, history, workers, directory), 'Invalid shard worker count');
      }
      for (const workers of ['-1', '1.5', 'abc']) {
        expectFailure(planCli(selection, history, workers, directory), 'Usage: e2e-schedule.ts plan');
      }
      expectFailure(runNode(scheduleScript, ['plan', selection, history], directory), 'Usage: e2e-schedule.ts plan');
      expectFailure(runNode(scheduleScript, ['plan', selection, history, '2', 'extra'], directory), 'Usage: e2e-schedule.ts plan');
      writeFileSync(selection, JSON.stringify({ pairs: [valid, valid] }));
      expectFailure(planCli(selection, history, '2', directory), 'Duplicate shard selection identity');
      for (const pair of [
        null,
        {},
        { ...valid, file: 7 },
        { ...valid, titlePath: 'bad' },
        { ...valid, titlePath: [''] },
        { ...valid, serialId: [] },
      ]) {
        writeFileSync(selection, JSON.stringify({ pairs: [pair] }));
        expectFailure(planCli(selection, history, '2', directory), 'Incomplete shard selection identity');
      }
      writeFileSync(selection, JSON.stringify({ pairs: 'bad' }));
      expectFailure(planCli(selection, history, '2', directory), 'Selection document must contain pairs');
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    }
  });

  test('损坏或超大历史文件回退到默认估算', () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-schedule-history-'));
    try {
      const pairs = [pairFixture('tests/fallback.e2e.ts', '回退')] as const;
      const selection = join(directory, 'selection.json');
      writeFileSync(selection, JSON.stringify({ pairs }));
      const invalidJson = join(directory, 'invalid.json');
      writeFileSync(invalidJson, '{"run":');
      const invalidShape = join(directory, 'shape.json');
      writeFileSync(invalidShape, JSON.stringify({ run: { results: 'bad' } }));
      const oversized = join(directory, 'oversized.json');
      writeOversizedHistory(oversized, [{ ...pairs[0], selected: true, kind: 'test', attempts: [{ durationMs: 9000 }] }]);
      for (const historyPath of [invalidJson, invalidShape, oversized]) {
        const plan = planFromResult(planCli(selection, historyPath, '1', directory));
        expect(plan.shards).toHaveLength(1);
        expect(plan.shards[0]?.estimatedMs).toBe(1000);
        expect(plan.shards[0]?.pairs.map(identity)).toEqual(pairs.map(identity));
      }
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    }
  });

  test('真实分片报告经 record 与 merge-reports 后每项仅执行一次', () => {
    const fixture = makeFixture();
    try {
      writeSchedulingTests(fixture.root);
      const listResult = runNode(e2eCli, ['list', '--target', 'logic', '--reporter', 'json'], fixture.root);
      expect(listResult.code, listResult.stderr).toBe(0);
      const listed = JSON.parse(listResult.stdout) as { pairs?: Selection[] };
      const pairs = (listed.pairs ?? []).filter((pair) => pair.kind === 'test' && pair.target === 'logic' && pair.disposition === 'run');
      expect(pairs).toHaveLength(5);
      const serialPairs = pairs.filter((pair) => pair.titlePath?.[0] === '串行组');
      expect(serialPairs).toHaveLength(2);
      const [serialA, serialB] = serialPairs;
      if (!serialA || !serialB) throw new Error('missing serial test fixtures');
      expect(serialA.serialId).toBeTruthy();
      expect(serialA.serialId).toBe(serialB.serialId);
      const sameTitlePairs = pairs.filter((pair) => pair.titlePath?.[1] === '同名项');
      expect(sameTitlePairs).toHaveLength(2);
      const [sameTitleA, sameTitleB] = sameTitlePairs;
      if (!sameTitleA || !sameTitleB) throw new Error('missing same-title test fixtures');
      expect(sameTitleA.file).not.toBe(sameTitleB.file);
      expect(sameTitleA.titlePath).toEqual(sameTitleB.titlePath);

      const scheduleDir = join(fixture.root, '.e2e/schedule');
      mkdirSync(scheduleDir, { recursive: true });
      const selectionPath = join(scheduleDir, 'selection.json');
      const historyPath = join(scheduleDir, 'history.json');
      const planPath = join(scheduleDir, 'plan.json');
      writeFileSync(selectionPath, JSON.stringify({ pairs }));
      const durationFor = (pair: Selection) => {
        if (pair.titlePath?.[0] === '串行组') return 600;
        if (pair.titlePath?.[1] === '同名项') return 500;
        return 700;
      };
      writeFileSync(
        historyPath,
        JSON.stringify({
          run: {
            results: pairs.map((pair) => ({
              ...pair,
              selected: true,
              attempts: [{ durationMs: durationFor(pair) }],
            })),
          },
        }),
      );
      const plan = planFromResult(planCli(selectionPath, historyPath, '2', fixture.root));
      expect(plan.shards).toHaveLength(2);
      expect(
        plan.shards
          .flatMap((shard) => shard.pairs)
          .map(identity)
          .sort(),
      ).toEqual(pairs.map(identity).sort());
      writeFileSync(planPath, JSON.stringify(plan));
      const shardOf = (key: string) => plan.shards.findIndex((shard) => shard.pairs.some((pair) => identity(pair) === key));
      const serialShard = shardOf(identity(serialA));
      expect(serialShard).toBeGreaterThanOrEqual(0);
      expect(shardOf(identity(serialB))).toBe(serialShard);
      const sameTitleShard = shardOf(identity(sameTitleA));
      expect(sameTitleShard).toBeGreaterThanOrEqual(0);
      expect(shardOf(identity(sameTitleB))).toBe(sameTitleShard);

      const shardDirs: string[] = [];
      for (const [index, shard] of plan.shards.entries()) {
        const output = join(fixture.root, `.e2e/shards/s${index + 1}`);
        shardDirs.push(output);
        const runResult = runNode(
          e2eCli,
          [
            'run',
            ...new Set(shard.pairs.map((pair) => pair.file ?? '')),
            '--grep',
            '^(?:' + shard.pairs.map((pair) => pair.titlePath?.join(' ')).join('|') + ')$',
            '--target',
            'logic',
            '--workers',
            '1',
            '--pass-with-no-tests',
            '--output',
            output,
            '--reporter',
            'json',
          ],
          fixture.root,
          {},
          60_000,
        );
        expect(runResult.code, runResult.stderr).toBe(0);
        const rawText = readFileSync(join(output, 'report.json'), 'utf8');
        const raw = JSON.parse(rawText) as RunReport;
        expect(raw.run.shard).toBeUndefined();
        const actual = (raw.run.results ?? [])
          .filter((row) => row.kind === 'test' && row.selected)
          .map(identity)
          .sort();
        expect(actual).toEqual(shard.pairs.map(identity).sort());
        if (index === 0) {
          const tampered = join(scheduleDir, 'plan-tampered.json');
          for (const invalid of [
            null,
            {},
            { ...plan, shards: {} },
            { ...plan, shards: [null] },
            { ...plan, shards: [{ pairs: [null], estimatedMs: 1 }] },
          ]) {
            writeFileSync(tampered, JSON.stringify(invalid));
            expectFailure(runNode(scheduleScript, ['record', output, tampered, String(index)], fixture.root), 'Invalid shard assignment');
            expect(readFileSync(join(output, 'report.json'), 'utf8')).toBe(rawText);
            expect(existsSync(join(output, 'report.raw.json'))).toBe(false);
          }
          writeFileSync(tampered, JSON.stringify({ ...plan, id: '0'.repeat(64) }));
          expectFailure(runNode(scheduleScript, ['record', output, tampered, String(index)], fixture.root), 'Invalid shard plan identity');
          const otherIndex = plan.shards.findIndex((_, position) => position !== index);
          expectFailure(
            runNode(scheduleScript, ['record', output, planPath, String(otherIndex)], fixture.root),
            'Duration-scheduled shard differs from preflight selection',
          );
          expectFailure(
            runNode(scheduleScript, ['record', output, planPath, String(plan.shards.length)], fixture.root),
            'Invalid shard assignment',
          );
          expect(existsSync(join(output, 'report.raw.json'))).toBe(false);
          expect(existsSync(join(output, 'schedule.json'))).toBe(false);
          expect(readJson<RunReport>(join(output, 'report.json')).run.shard).toBeUndefined();
        }
        const recordResult = runNode(scheduleScript, ['record', output, planPath, String(index)], fixture.root);
        expect(recordResult.code, recordResult.stderr).toBe(0);
        expect(readFileSync(join(output, 'report.raw.json'), 'utf8')).toBe(rawText);
        const recorded = readJson<RunReport>(join(output, 'report.json'));
        expect(recorded.run.shard).toEqual({ index: index + 1, total: plan.shards.length });
        expect(readJson<{ id: string; index: number }>(join(output, 'schedule.json'))).toMatchObject({
          id: plan.id,
          index: index + 1,
        });
        const foreign = new Set(plan.shards.filter((_, position) => position !== index).flatMap((item) => item.pairs.map(identity)));
        for (const row of recorded.run.results ?? []) {
          if (row.kind !== 'test' || !foreign.has(identity(row))) continue;
          expect(row.selected).toBe(false);
          expect(row.skip).toMatchObject({ otherShard: true });
        }
        expectFailure(runNode(scheduleScript, ['record', output, planPath, String(index)], fixture.root), 'Unexpected raw shard report');
      }

      const mergedDir = join(fixture.root, '.e2e/merged');
      const mergeResult = runNode(
        e2eCli,
        ['merge-reports', ...shardDirs, '--output', mergedDir, '--reporter', 'json,junit'],
        fixture.root,
        {},
        60_000,
      );
      expect(mergeResult.code, mergeResult.stderr).toBe(0);
      expect(existsSync(join(mergedDir, 'junit.xml'))).toBe(true);
      const merged = readJson<{
        run: {
          status?: string;
          summary?: Record<string, unknown>;
          merge?: { shards?: unknown[] };
          results?: Array<ReportRow & { shard?: number }>;
          serialGroups?: Array<{ serialId?: string; memberTestIds?: string[]; attempts?: unknown[] }>;
        };
      }>(join(mergedDir, 'report.json'));
      expect(merged.run.status).toBe('passed');
      expect(merged.run.summary).toMatchObject({ selected: pairs.length, passed: pairs.length, failed: 0 });
      expect(merged.run.merge?.shards).toHaveLength(plan.shards.length);
      const selected = (merged.run.results ?? []).filter((row) => row.kind === 'test' && row.selected);
      expect(selected).toHaveLength(pairs.length);
      expect(selected.map(identity).sort()).toEqual(pairs.map(identity).sort());
      expect(new Set(selected.map((row) => row.shard)).size).toBe(plan.shards.length);
      for (const row of selected) {
        expect(row.status).toBe('passed');
        expect(row.attempts).toHaveLength(row.serialGroupId === undefined ? 1 : 0);
      }
      expect(merged.run.serialGroups).toHaveLength(1);
      expect(merged.run.serialGroups?.[0]?.serialId).toBe(serialPairs[0]?.serialId);
      expect(merged.run.serialGroups?.[0]?.memberTestIds).toHaveLength(serialPairs.length);
      expect(merged.run.serialGroups?.[0]?.attempts).toHaveLength(1);
    } finally {
      fixture.dispose();
    }
  });
});
