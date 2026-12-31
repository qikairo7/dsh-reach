import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { workspaceDigest } from './workspace-state.ts';
import { canReleaseLease } from './verification-policy.ts';
import { createTaskTelemetry, telemetryEnabled, type TaskTelemetrySink } from './task-telemetry.ts';

const RESERVED_E2E_PATH =
  /^\.e2e\/(?:coverage(?:-client)?|timings|cache|pack(?:-cache(?:\.lock)?)?|shards|merged|logic-output|logs|runner\.lock|network(?:-w\d+|-logic)?\.jsonl|dsh-session(?:-w\d+)?\.json|environment\.jsonl)(?:\/|$)/u;
const OUTPUT_ENTRIES = new Set([
  'ai-trace.json',
  'ctrf.json',
  'evidence',
  'junit.xml',
  'report-with-reruns.json',
  'report.html',
  'report.json',
  'report.raw.json',
  'results',
  'schedule.json',
  'sessions',
  'summary.md',
  'timings.json',
  'verification.json',
  'videos',
]);
const TEMP_VERIFICATION = /^\.verification-\d+-[0-9a-f-]+\.tmp$/u;
let telemetry: TaskTelemetrySink | undefined;

function recordTelemetry(event: Parameters<TaskTelemetrySink['record']>[0]): void {
  telemetry ??= createTaskTelemetry(process.cwd(), telemetryEnabled());
  telemetry?.record(event);
}

export function acquireRun(outputRoot = resolve('.e2e')) {
  const startedAt = Date.now();
  mkdirSync(outputRoot, { recursive: true });
  const path = join(outputRoot, 'runner.lock');
  const token = randomUUID();
  const record = JSON.stringify({ pid: process.pid, token });
  let held = false;
  for (let attempt = 0; attempt < 2 && !held; attempt += 1) {
    try {
      const descriptor = openSync(path, 'wx', 0o600);
      try {
        writeFileSync(descriptor, record);
        held = true;
      } finally {
        closeSync(descriptor);
      }
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
      recordTelemetry({ kind: 'e2e', event: 'lock-conflict' });
      const current = readFileSync(path, 'utf8');
      const owner: unknown = JSON.parse(current);
      const ownerPid = owner && typeof owner === 'object' && 'pid' in owner ? owner.pid : undefined;
      if (typeof ownerPid !== 'number' || !Number.isSafeInteger(ownerPid) || ownerPid <= 0 || ownerPid > 0xffffffff)
        throw new Error('E2E runner lock is invalid; inspect .e2e/runner.lock before removing it');
      try {
        process.kill(ownerPid, 0);
      } catch (queryError) {
        if (queryError instanceof Error && 'code' in queryError && queryError.code === 'ESRCH') {
          throw new Error('Stale E2E runner.lock from a dead process; verify the recorded PID and remove only that lock before retrying');
        }
        throw queryError;
      }
      throw new Error(`Another E2E run owns this worktree (PID ${ownerPid}); use a separate worktree or wait`);
    }
  }
  if (!held) throw new Error('Unable to acquire the E2E runner lock');
  recordTelemetry({ kind: 'e2e', event: 'start', queueMs: Date.now() - startedAt });
  const release = () => {
    if (!held) return;
    try {
      let current: string;
      try {
        current = readFileSync(path, 'utf8');
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
        throw error;
      }
      if (!canReleaseLease(current, record)) return;
      rmSync(path, { force: true });
      recordTelemetry({ kind: 'e2e', event: 'finish', durationMs: Date.now() - startedAt });
    } catch (error) {
      try {
        console.error(`Unable to release the E2E runner lock: ${error instanceof Error ? error.message : String(error)}`);
      } catch {}
      if (!process.exitCode) process.exitCode = 1;
    } finally {
      held = false;
      process.off('exit', release);
    }
  };
  process.once('exit', release);
  return { id: token, release };
}

export function validateRunOutput(value: string, cwd = process.cwd()): string {
  if (!value.trim()) throw new Error('E2E output path must not be empty');
  const path = resolve(cwd, value);
  let ancestor = path;
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor);
    if (parent === ancestor) throw new Error('Cannot resolve E2E output path');
    ancestor = parent;
  }
  const canonical = resolve(realpathSync.native(ancestor), relative(ancestor, path));
  const root = realpathSync.native(cwd);
  const within = relative(root, canonical).replaceAll('\\', '/');
  const comparable = process.platform === 'win32' ? within.toLowerCase() : within;
  const containsRoot = relative(canonical, root);
  if (!containsRoot || (!containsRoot.startsWith('..') && !isAbsolute(containsRoot)))
    throw new Error('Unsafe E2E output path: workspace roots and their ancestors are forbidden');
  const inside = comparable !== '..' && !comparable.startsWith('../') && !isAbsolute(comparable);
  if (!inside || !comparable.startsWith('.e2e/') || RESERVED_E2E_PATH.test(comparable))
    throw new Error('Unsafe E2E output path: use .e2e/run or another report directory under the workspace .e2e');
  if (existsSync(canonical)) {
    if (!lstatSync(canonical).isDirectory()) throw new Error('E2E output path must be a directory');
    const entries = readdirSync(canonical);
    if (entries.length > 0) {
      const unknown = entries.filter((entry) => !OUTPUT_ENTRIES.has(entry) && !TEMP_VERIFICATION.test(entry));
      const owned = hasWrapperMarker(canonical) || (inside && hasLegacyNativeReport(canonical));
      if (!owned || unknown.length > 0) throw new Error('E2E output directory is not empty and is not owned by this wrapper');
    }
  }
  return canonical;
}

function hasWrapperMarker(output: string): boolean {
  try {
    const metadata: unknown = JSON.parse(readFileSync(join(output, 'verification.json'), 'utf8'));
    return (
      !!metadata && typeof metadata === 'object' && !Array.isArray(metadata) && 'schema' in metadata && metadata.schema === 'dsh-e2e-run-v1'
    );
  } catch {
    return false;
  }
}

function hasLegacyNativeReport(output: string): boolean {
  try {
    const document: unknown = JSON.parse(readFileSync(join(output, 'report.json'), 'utf8'));
    if (!document || typeof document !== 'object' || Array.isArray(document)) return false;
    const { schemaVersion, run } = document as { schemaVersion?: unknown; run?: unknown };
    if (schemaVersion !== 'report-1' || !run || typeof run !== 'object' || Array.isArray(run)) return false;
    const { id, results } = run as { id?: unknown; results?: unknown };
    return typeof id === 'string' && id.length > 0 && Array.isArray(results);
  } catch {
    return false;
  }
}

function readRun(output: string): Record<string, unknown> | undefined {
  try {
    const document: unknown = JSON.parse(readFileSync(join(output, 'report.json'), 'utf8'));
    if (!document || typeof document !== 'object' || !('run' in document) || !document.run || typeof document.run !== 'object')
      return undefined;
    return document.run as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function runDocument(output: string): (Record<string, unknown> & { run: Record<string, unknown> }) | undefined {
  try {
    const document = JSON.parse(readFileSync(join(output, 'report.json'), 'utf8')) as { run?: unknown };
    if (!document.run || typeof document.run !== 'object' || Array.isArray(document.run)) return undefined;
    return document as Record<string, unknown> & { run: Record<string, unknown> };
  } catch {
    return undefined;
  }
}

function invalidateVerification(output: string): void {
  const target = join(output, 'verification.json');
  try {
    const info = lstatSync(target);
    if (info.isFile() || info.isSymbolicLink()) rmSync(target, { force: true });
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
  }
}

function writeVerification(output: string, document: Record<string, unknown>): void {
  mkdirSync(output, { recursive: true });
  const target = join(output, 'verification.json');
  const temporary = join(output, `.verification-${process.pid}-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, JSON.stringify(document, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporary, target);
  } catch (error) {
    try {
      if (existsSync(temporary)) rmSync(temporary, { force: true });
    } catch {}
    throw error;
  }
}

function recordTestResults(report: Record<string, unknown> | undefined): void {
  if (!report || !Array.isArray(report.results)) return;
  const groups = new Map<string, Record<string, unknown>>();
  for (const group of Array.isArray(report.serialGroups) ? report.serialGroups : []) {
    if (!group || typeof group !== 'object') continue;
    const item = group as Record<string, unknown>;
    if (typeof item.id === 'string') groups.set(item.id, item);
  }
  for (const result of report.results) {
    if (!result || typeof result !== 'object') continue;
    const item = result as Record<string, unknown>;
    if (typeof item.testId !== 'string') continue;
    if (item.selected === false) continue;
    const group = typeof item.serialGroupId === 'string' ? groups.get(item.serialGroupId) : undefined;
    const status = group && typeof group.status === 'string' ? group.status : item.status;
    if (typeof status !== 'string') continue;
    const attempts = Array.isArray(group?.attempts) ? group.attempts : Array.isArray(item.attempts) ? item.attempts : [];
    const attemptStatuses = attempts
      .map((entry: unknown) => (entry && typeof entry === 'object' ? (entry as Record<string, unknown>).status : undefined))
      .filter((entry): entry is string => typeof entry === 'string');
    const durationMs = attempts.reduce<number>((sum, entry: unknown) => {
      if (!entry || typeof entry !== 'object') return sum;
      const value = (entry as Record<string, unknown>).durationMs;
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? sum + value : sum;
    }, 0);
    const source = group ?? item;
    const titlePath =
      Array.isArray(source.titlePath) && source.titlePath.every((value: unknown) => typeof value === 'string')
        ? source.titlePath.join(' > ')
        : undefined;
    recordTelemetry({
      kind: 'e2e',
      event: 'test-finish',
      testId: item.testId,
      outcome: status,
      status,
      ...(typeof source.file === 'string' ? { file: source.file } : {}),
      ...(titlePath === undefined ? {} : { title: titlePath }),
      ...(typeof source.targetId === 'string' ? { target: source.targetId } : {}),
      ...(typeof source.agent === 'string' ? { agent: source.agent } : {}),
      ...(typeof source.repeat === 'number' ? { repeat: source.repeat } : {}),
      attempt: attempts.length,
      ...(attemptStatuses.length > 0 ? { attemptStatuses } : {}),
      ...(attempts.length > 0 ? { durationMs } : {}),
    });
  }
}

export function beginRun(id: string, coverage: boolean, output = resolve('.e2e/run'), coverageGate = coverage) {
  mkdirSync(output, { recursive: true });
  invalidateVerification(output);
  const base = {
    schema: 'dsh-e2e-run-v1',
    id,
    coverage,
    coverageGate,
    startedAt: new Date().toISOString(),
  };
  writeVerification(output, { ...base, state: 'running', unchanged: false, exitCode: null });
  const previous = readRun(output)?.id;
  const start = {
    ...base,
    ...(typeof previous === 'string' ? { previousReportId: previous } : {}),
    inputDigest: workspaceDigest(process.cwd(), [output]),
  };
  writeVerification(output, { ...start, state: 'running', unchanged: false, exitCode: null });
  return start;
}

export function completeRun(start: ReturnType<typeof beginRun>, output: string, exitCode: number, coverageDir?: string) {
  const inputAfter = workspaceDigest(process.cwd(), [output]);
  const unchanged = inputAfter === start.inputDigest;
  const finalCode = unchanged ? exitCode : 1;
  const finishedAt = new Date().toISOString();
  const finishedMs = Date.parse(finishedAt);
  const startMs = Date.parse(start.startedAt);
  let reportId: string | undefined;
  const document = runDocument(output);
  const report = document?.run;
  const reportStart = typeof report?.startedAt === 'string' ? Date.parse(report.startedAt) : Number.NaN;
  const reportFinish = typeof report?.finishedAt === 'string' ? Date.parse(report.finishedAt) : Number.NaN;
  if (
    typeof report?.id === 'string' &&
    report.id !== '' &&
    report.id !== start.previousReportId &&
    Number.isFinite(startMs) &&
    Number.isFinite(finishedMs) &&
    reportStart >= startMs &&
    reportFinish >= reportStart &&
    reportFinish <= finishedMs
  ) {
    report.extensions = {
      ...((report.extensions as Record<string, unknown> | undefined) ?? {}),
      'dsh-reach.wrapper-id': start.id,
    };
    if (document !== undefined) writeFileSync(join(output, 'report.json'), JSON.stringify(document, null, 2) + '\n');
    reportId = report.id;
  }
  let coverageDigest: string | undefined;
  if (coverageDir !== undefined && existsSync(join(coverageDir, 'summary.json'))) {
    coverageDigest = createHash('sha256')
      .update(readFileSync(join(coverageDir, 'summary.json')))
      .digest('hex');
  }
  writeVerification(output, {
    ...start,
    ...(reportId === undefined ? {} : { reportId }),
    ...(coverageDigest === undefined ? {} : { coverageDigest }),
    finishedAt,
    inputAfter,
    unchanged,
    exitCode: finalCode,
  });
  if (unchanged) recordTestResults(report);
  if (!unchanged) console.error('E2E inputs changed during execution; the result is not valid for the current worktree');
  return finalCode;
}
