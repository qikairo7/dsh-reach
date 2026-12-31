import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export interface TelemetryRecord {
  readonly schema?: unknown;
  readonly runId?: unknown;
  readonly kind?: unknown;
  readonly event?: unknown;
  readonly testId?: unknown;
  readonly file?: unknown;
  readonly title?: unknown;
  readonly target?: unknown;
  readonly agent?: unknown;
  readonly repeat?: unknown;
  readonly status?: unknown;
  readonly outcome?: unknown;
  readonly attempt?: unknown;
  readonly attemptStatuses?: unknown;
  readonly durationMs?: unknown;
  readonly queueMs?: unknown;
  readonly at?: unknown;
  readonly revision?: unknown;
}

export interface TestSummary {
  readonly testId: string;
  readonly file?: string;
  readonly title?: string;
  readonly target?: string;
  readonly agent?: string;
  readonly repeat?: number;
  readonly runs: number;
  readonly passed: number;
  readonly failed: number;
  readonly flakyRuns: number;
  readonly other: number;
  readonly flaky: boolean;
  readonly repeatFailures: boolean;
  readonly averageDurationMs?: number;
}

export interface FlakeReport {
  readonly schema: 'dsh-e2e-flake-report-v1';
  readonly input: string;
  readonly records: number;
  readonly runs: number;
  readonly tests: readonly TestSummary[];
  readonly durations: {
    readonly e2eRunMs: ReturnType<typeof summary>;
    readonly verificationMs: ReturnType<typeof summary>;
    readonly verificationQueueMs: ReturnType<typeof summary>;
  };
  readonly lockConflicts: number;
}

function numbers(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function percentile(values: readonly number[], ratio: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[index];
}

function summary(values: readonly number[]) {
  return {
    count: values.length,
    p50: percentile(values, 0.5),
    p90: percentile(values, 0.9),
    p95: percentile(values, 0.95),
    max: values.length > 0 ? values.reduce((largest, value) => (value > largest ? value : largest), -Infinity) : undefined,
  };
}

export function readTelemetry(path: string): TelemetryRecord[] {
  const target = resolve(path);
  if (!existsSync(target)) throw new Error(`未找到遥测文件：${target}`);
  const records: TelemetryRecord[] = [];
  for (const [index, line] of readFileSync(target, 'utf8').split(/\r?\n/u).entries()) {
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`遥测文件第 ${index + 1} 行不是有效 JSON`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`遥测文件第 ${index + 1} 行不是对象`);
    records.push(parsed as TelemetryRecord);
  }
  return records;
}

export function analyzeTelemetry(records: readonly TelemetryRecord[], input = '.e2e/task-telemetry.jsonl'): FlakeReport {
  const runs = new Set<string>();
  const e2eRunMs: number[] = [];
  const verificationMs: number[] = [];
  const verificationQueueMs: number[] = [];
  const lockConflicts = records.filter((record) => record.kind === 'e2e' && record.event === 'lock-conflict').length;
  const byTest = new Map<string, Map<string, Set<string>>>();
  const meta = new Map<string, { file?: string; title?: string; target?: string; agent?: string; repeat?: number; durations: number[] }>();
  for (const record of records) {
    if (
      record.kind === 'e2e' &&
      typeof record.runId === 'string' &&
      record.runId &&
      (record.event === 'start' || record.event === 'finish' || record.event === 'test-finish')
    ) {
      runs.add(record.runId);
    }
    if (record.kind === 'e2e' && record.event === 'finish') {
      const duration = numbers(record.durationMs);
      if (duration !== undefined) e2eRunMs.push(duration);
    }
    if (record.kind === 'verification' && record.event === 'check-finish') {
      const duration = numbers(record.durationMs);
      const queue = numbers(record.queueMs);
      if (duration !== undefined) verificationMs.push(duration);
      if (queue !== undefined) verificationQueueMs.push(queue);
    }
    if (record.kind !== 'e2e' || record.event !== 'test-finish' || typeof record.testId !== 'string' || !record.testId) continue;
    if (typeof record.runId !== 'string' || !record.runId) continue;
    const status = typeof record.status === 'string' ? record.status : typeof record.outcome === 'string' ? record.outcome : 'unknown';
    const target = typeof record.target === 'string' ? record.target : '';
    const agent = typeof record.agent === 'string' ? record.agent : '';
    const repeat = typeof record.repeat === 'number' && Number.isFinite(record.repeat) ? record.repeat : 0;
    const key = `${record.testId}\0${target}\0${agent}\0${repeat}`;
    const runMap = byTest.get(key) ?? new Map<string, Set<string>>();
    const statuses = runMap.get(record.runId) ?? new Set<string>();
    statuses.add(status);
    runMap.set(record.runId, statuses);
    byTest.set(key, runMap);
    const entry = meta.get(key) ?? { durations: [] };
    if (typeof record.file === 'string') entry.file = record.file;
    if (typeof record.title === 'string') entry.title = record.title;
    if (typeof record.target === 'string') entry.target = record.target;
    if (typeof record.agent === 'string') entry.agent = record.agent;
    if (typeof record.repeat === 'number' && Number.isFinite(record.repeat)) entry.repeat = record.repeat;
    const duration = numbers(record.durationMs);
    if (duration !== undefined) entry.durations.push(duration);
    meta.set(key, entry);
  }
  const tests: TestSummary[] = [];
  const passedStatuses = new Set(['passed', 'success']);
  const failedStatuses = new Set(['failed', 'failure', 'timed-out', 'interrupted', 'error']);
  for (const [key, runMap] of byTest) {
    const testId = key.split('\0')[0] ?? key;
    let passed = 0;
    let failed = 0;
    let flakyRuns = 0;
    let other = 0;
    for (const statuses of runMap.values()) {
      const hasPass = [...statuses].some((status) => passedStatuses.has(status));
      const hasFail = [...statuses].some((status) => failedStatuses.has(status));
      const hasFlaky = statuses.has('flaky');
      if (hasFlaky || (hasPass && hasFail)) flakyRuns += 1;
      else if (hasFail) failed += 1;
      else if (hasPass) passed += 1;
      else other += 1;
    }
    const entry = meta.get(key);
    const durations = entry?.durations ?? [];
    tests.push({
      testId,
      ...(entry?.file === undefined ? {} : { file: entry.file }),
      ...(entry?.title === undefined ? {} : { title: entry.title }),
      ...(entry?.target === undefined ? {} : { target: entry.target }),
      ...(entry?.agent === undefined ? {} : { agent: entry.agent }),
      ...(entry?.repeat === undefined ? {} : { repeat: entry.repeat }),
      runs: runMap.size,
      passed,
      failed,
      flakyRuns,
      other,
      flaky: flakyRuns > 0 || (passed > 0 && failed > 0),
      repeatFailures: failed > 1,
      ...(durations.length === 0
        ? {}
        : { averageDurationMs: Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) }),
    });
  }
  tests.sort(
    (left, right) =>
      right.failed - left.failed ||
      Number(right.flaky) - Number(left.flaky) ||
      right.runs - left.runs ||
      left.testId.localeCompare(right.testId),
  );
  return {
    schema: 'dsh-e2e-flake-report-v1',
    input,
    records: records.length,
    runs: runs.size,
    tests,
    durations: { e2eRunMs: summary(e2eRunMs), verificationMs: summary(verificationMs), verificationQueueMs: summary(verificationQueueMs) },
    lockConflicts,
  };
}

function line(label: string, value: string): string {
  return `${label}: ${value}`;
}

function render(report: FlakeReport, limit: number): string {
  const rows = report.tests.filter((test) => test.failed > 0 || test.flaky).slice(0, limit);
  const output = [
    line('遥测文件', report.input),
    line('记录数', String(report.records)),
    line('运行数', String(report.runs)),
    line('E2E 锁冲突', String(report.lockConflicts)),
    line(
      'E2E 运行耗时 ms',
      `p50=${report.durations.e2eRunMs.p50 ?? '-'} p90=${report.durations.e2eRunMs.p90 ?? '-'} p95=${report.durations.e2eRunMs.p95 ?? '-'} max=${report.durations.e2eRunMs.max ?? '-'}`,
    ),
    line(
      '验证检查耗时 ms',
      `p50=${report.durations.verificationMs.p50 ?? '-'} p90=${report.durations.verificationMs.p90 ?? '-'} p95=${report.durations.verificationMs.p95 ?? '-'} max=${report.durations.verificationMs.max ?? '-'}`,
    ),
    line(
      '验证排队耗时 ms',
      `p50=${report.durations.verificationQueueMs.p50 ?? '-'} p90=${report.durations.verificationQueueMs.p90 ?? '-'} p95=${report.durations.verificationQueueMs.p95 ?? '-'} max=${report.durations.verificationQueueMs.max ?? '-'}`,
    ),
  ];
  if (rows.length === 0) {
    output.push('没有发现重复失败或波动测试。');
    return output.join('\n');
  }
  output.push('重复失败或波动测试：');
  for (const test of rows) {
    const name = test.title ?? test.testId;
    const scope = [test.target, test.agent, test.repeat ? `repeat ${test.repeat}` : undefined].filter(Boolean).join(' / ');
    const target = scope ? ` [${scope}]` : '';
    output.push(
      `- ${name}${target} 失败 ${test.failed}/${test.runs}，通过 ${test.passed}，flaky 轮次 ${test.flakyRuns}，flaky=${test.flaky ? '是' : '否'}，平均 ${test.averageDurationMs ?? '-'} ms`,
    );
  }
  return output.join('\n');
}

function main(): number {
  const { values } = parseArgs({
    options: {
      input: { type: 'string', default: '.e2e/task-telemetry.jsonl' },
      json: { type: 'boolean', default: false },
      limit: { type: 'string', default: '20' },
      'fail-on-flake': { type: 'boolean', default: false },
    },
  });
  const limit = Number(values.limit);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('--limit 必须是正整数');
  const report = analyzeTelemetry(readTelemetry(values.input), values.input);
  console.log(values.json ? JSON.stringify(report, null, 2) : render(report, limit));
  if (values['fail-on-flake'] && report.tests.some((test) => test.flaky || test.repeatFailures)) return 1;
  return 0;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`e2e-flake-report failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
