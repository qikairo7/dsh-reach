import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { availableParallelism, freemem, loadavg, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type TaskTelemetryKind = 'e2e' | 'verification';
export type TaskTelemetryEvent = 'start' | 'finish' | 'lock-conflict' | 'check-start' | 'check-finish' | 'test-finish';

export interface TaskTelemetryRecord {
  readonly schema: 'dsh-task-telemetry-v1';
  readonly runId: string;
  readonly workspaceId: string;
  readonly kind: TaskTelemetryKind;
  readonly event: TaskTelemetryEvent;
  readonly at: string;
  readonly monotonicMs: number;
  readonly revision: string | null;
  readonly dirty: boolean | null;
  readonly checkId?: string;
  readonly outcome?: string;
  readonly queueMs?: number;
  readonly durationMs?: number;
  readonly testId?: string;
  readonly file?: string;
  readonly title?: string;
  readonly target?: string;
  readonly agent?: string;
  readonly repeat?: number;
  readonly attempt?: number;
  readonly attemptStatuses?: readonly string[];
  readonly status?: string;
  readonly resources: {
    readonly platform: NodeJS.Platform;
    readonly loadAverage: readonly number[] | null;
    readonly availableParallelism: number;
    readonly memoryTotalMiB: number;
    readonly memoryFreeMiB: number;
    readonly processCpuMs: number;
    readonly processCpuPercent: number;
  };
}

export interface TaskTelemetrySink {
  readonly runId: string;
  readonly workspaceId: string;
  record(
    event: Omit<TaskTelemetryRecord, 'schema' | 'runId' | 'workspaceId' | 'at' | 'monotonicMs' | 'resources' | 'revision' | 'dirty'> & {
      revision?: string | null;
      dirty?: boolean | null;
    },
  ): void;
}

const startedCpu = process.cpuUsage();
const startedMonotonicMs = Number(process.hrtime.bigint() / 1_000_000n);

export function telemetryEnabled(value = process.env.DSH_TASK_TELEMETRY): boolean {
  return value === '1';
}

function resourceSnapshot() {
  const cpu = process.cpuUsage(startedCpu);
  return {
    platform: process.platform,
    loadAverage: process.platform === 'win32' ? null : loadavg().map((value) => Number(value.toFixed(3))),
    availableParallelism: availableParallelism(),
    memoryTotalMiB: Number((totalmem() / 1024 / 1024).toFixed(1)),
    memoryFreeMiB: Number((freemem() / 1024 / 1024).toFixed(1)),
    processCpuMs: Number(((cpu.user + cpu.system) / 1000).toFixed(1)),
  };
}

function workspaceId(cwd: string): string {
  const configured = process.env.DSH_TASK_WORKSPACE_ID?.trim();
  const identity = configured || realpathSync.native(cwd);
  return createHash('sha256').update(identity).digest('hex').slice(0, 16);
}

function gitRevision(cwd: string): { revision: string | null; dirty: boolean | null } {
  const options = {
    cwd,
    encoding: 'utf8' as const,
    timeout: 15_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'],
  };
  const head = spawnSync('git', ['--no-optional-locks', 'rev-parse', 'HEAD'], options);
  const status = spawnSync('git', ['--no-optional-locks', 'status', '--porcelain'], options);
  const revision = head.stdout.trim();
  return {
    revision: head.status === 0 && /^[a-f0-9]{40}$/u.test(revision) ? revision : null,
    dirty: status.status === 0 ? status.stdout.length > 0 : null,
  };
}

export function createTaskTelemetry(cwd = process.cwd(), enabled = telemetryEnabled()): TaskTelemetrySink | undefined {
  if (!enabled) return undefined;
  let root: string;
  let runId: string;
  let identity: string;
  let revision: ReturnType<typeof gitRevision>;
  try {
    root = resolve(cwd);
    runId = randomUUID();
    identity = workspaceId(root);
    revision = gitRevision(root);
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown';
    console.error(`task telemetry disabled: ${code}`);
    return undefined;
  }
  let failed = false;
  return {
    runId,
    workspaceId: identity,
    record(event) {
      if (failed) return;
      try {
        const at = now();
        const record: TaskTelemetryRecord = {
          schema: 'dsh-task-telemetry-v1',
          runId,
          workspaceId: identity,
          ...event,
          revision: event.revision ?? revision.revision,
          dirty: event.dirty ?? revision.dirty,
          at: new Date().toISOString(),
          monotonicMs: at,
          resources: { ...resourceSnapshot(), processCpuPercent: cpuPercent(at) },
        };
        mkdirSync(join(root, '.e2e'), { recursive: true });
        appendFileSync(join(root, '.e2e', 'task-telemetry.jsonl'), JSON.stringify(record) + '\n', { mode: 0o600 });
      } catch (error) {
        failed = true;
        const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown';
        console.error(`task telemetry disabled: ${code}`);
      }
    },
  };
}

function now(): number {
  return Number(process.hrtime.bigint() / 1_000_000n);
}

function cpuPercent(at: number): number {
  const cpu = process.cpuUsage(startedCpu);
  const elapsed = Math.max(1, at - startedMonotonicMs);
  return Number(Math.min(100, ((cpu.user + cpu.system) / 1000 / elapsed) * 100).toFixed(1));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const telemetry = createTaskTelemetry();
  telemetry?.record({ kind: 'verification', event: 'start' });
  telemetry?.record({ kind: 'verification', event: 'finish', durationMs: 0 });
}
