import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { runtimeEnvironment, selectNodeRuntime, terminateProcess } from './dev-runtime.ts';
import { processGroupAlive, watchPosixProcessGroup } from './posix-process-group.ts';
import { canStartVerification } from './verification-policy.ts';
import { workspaceDigest } from './workspace-state.ts';
import { createTaskTelemetry, telemetryEnabled } from './task-telemetry.ts';

type Outcome = 'success' | 'failure' | 'skipped' | 'cancelled';
type CheckRecord = Record<string, unknown> & { id: string; outcome: string; script: string };
type CheckFactory = (id: string, outcome: string) => Record<string, unknown> & { id: string; outcome: string };

interface Command {
  id: string;
  script: string;
  index: number;
}

type Task = Command & {
  dependencies: string[];
  writes: string[];
  state: Outcome | 'pending' | 'running';
  submittedAt?: number;
};

interface Config {
  concurrency: number;
  timeoutMs: number;
  dependencies: Map<string, string[]>;
}

interface ActiveTask {
  cancel: (reason: string) => void;
  completion: Promise<void>;
}

const READ_SCRIPTS = new Set([
  'check:ael',
  'check:types',
  'check:standards',
  'check:incremental',
  'check:readme',
  'check:types:tests',
  'check:tla',
  'check:dshq',
  'lint',
  'format:check',
  'check:comments',
  'check:coverage',
  'check:wiki',
]);
const SCRIPT_WRITES = new Map<string, string[]>([
  ['build', ['dist']],
  ['check:coverage', ['.e2e/coverage']],
  ['format:check', ['node_modules/.cache/prettier']],
]);
const DEFAULT_CONCURRENCY = 2;
const MAX_CONCURRENCY = 16;
const DEFAULT_TIMEOUT_MS = 900_000;
const MAX_TIMEOUT_MS = 3_600_000;

function revision(cwd: string): string {
  const value = commandOutput(cwd, ['rev-parse', 'HEAD']);
  if (!/^[a-f0-9]{40}$/u.test(value)) throw new Error('Invalid evidence revision');
  return value;
}

function dirty(cwd: string): boolean {
  return commandOutput(cwd, ['status', '--porcelain']).length > 0;
}

function commandOutput(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 15_000, windowsHide: true }).trim();
}

function integer(value: unknown, label: string, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum)
    throw new Error('Invalid ' + label + ': expected integer ' + minimum + '..' + maximum);
  return value;
}

function parseIntegerEnvironment(value: string, label: string, minimum: number, maximum: number): number {
  if (!/^\d+$/u.test(value)) throw new Error('Invalid ' + label + ': expected integer ' + minimum + '..' + maximum);
  return integer(Number(value), label, minimum, maximum);
}

function parseCommands(commands: string[], check: CheckFactory): Command[] {
  const parsed: Command[] = [];
  const ids = new Set<string>();
  const scripts = new Set<string>();
  for (const [index, pair] of commands.entries()) {
    const parts = pair.split('=');
    if (parts.length !== 2) throw new Error('Invalid local check: ' + pair);
    const [id, script] = parts as [string, string];
    check(id, 'cancelled');
    if (!/^[-a-z:]+$/u.test(script)) throw new Error('Unknown local script: ' + script);
    if (ids.has(id)) throw new Error('Duplicate local check: ' + id);
    if (scripts.has(script)) throw new Error('Duplicate local script: ' + script);
    if (!READ_SCRIPTS.has(script) && script !== 'build') throw new Error('Unknown local script: ' + script);
    if ((id === 'compile') !== (script === 'build')) throw new Error('compile must bind exactly to build');
    if ((id === 'package') !== (script === 'check:dshq')) throw new Error('package must bind exactly to check:dshq');
    ids.add(id);
    scripts.add(script);
    parsed.push({ id, script, index });
  }
  if (parsed.length === 0) throw new Error('No local checks requested');
  return parsed;
}

function parseConfig(commands: Command[]): Config {
  const selected = new Set(commands.map((command) => command.id));
  const source = process.env.DSH_VERIFICATION_CONFIG?.trim();
  let raw: Record<string, unknown> = {};
  if (source) {
    const value: unknown = JSON.parse(source);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid DSH_VERIFICATION_CONFIG');
    raw = value as Record<string, unknown>;
    for (const key of Object.keys(raw)) {
      if (!['concurrency', 'timeoutMs', 'dependencies'].includes(key)) throw new Error('Unknown verification config field: ' + key);
    }
  }
  const environmentConcurrency = process.env.DSH_VERIFICATION_CONCURRENCY?.trim();
  if (environmentConcurrency && raw.concurrency !== undefined) throw new Error('Define verification concurrency in only one place');
  const concurrency = environmentConcurrency
    ? parseIntegerEnvironment(environmentConcurrency, 'concurrency', 1, MAX_CONCURRENCY)
    : integer(raw.concurrency ?? DEFAULT_CONCURRENCY, 'concurrency', 1, MAX_CONCURRENCY);
  const timeoutMs = integer(raw.timeoutMs ?? DEFAULT_TIMEOUT_MS, 'timeoutMs', 1, MAX_TIMEOUT_MS);
  const dependencies = new Map<string, string[]>();
  if (raw.dependencies !== undefined) {
    if (!raw.dependencies || typeof raw.dependencies !== 'object' || Array.isArray(raw.dependencies))
      throw new Error('dependencies must be an object');
    for (const [id, value] of Object.entries(raw.dependencies)) {
      if (!selected.has(id)) throw new Error('Dependency owner is not selected: ' + id);
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
        throw new Error('Dependencies for ' + id + ' must be strings');
      const list = value as string[];
      if (new Set(list).size !== list.length) throw new Error('Duplicate dependency for ' + id);
      for (const dependency of list) {
        if (dependency === id) throw new Error('Self dependency: ' + id);
        if (!selected.has(dependency)) throw new Error('Dependency is not selected: ' + dependency);
      }
      dependencies.set(id, list);
    }
  }
  if (selected.has('compile')) {
    const ordering = commands.map((command) => command.id).filter((id) => id !== 'compile' && id !== 'package');
    dependencies.set('compile', [...new Set([...(dependencies.get('compile') ?? []), ...ordering])]);
  }
  if (selected.has('package')) {
    if (!selected.has('compile')) throw new Error('package requires compile');
    dependencies.set('package', [...new Set([...(dependencies.get('package') ?? []), 'compile'])]);
  }
  return { concurrency, timeoutMs, dependencies };
}

function reachable(graph: Map<string, string[]>, from: string, target: string): boolean {
  const queue = [...(graph.get(from) ?? [])];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || seen.has(current)) continue;
    if (current === target) return true;
    seen.add(current);
    queue.push(...(graph.get(current) ?? []));
  }
  return false;
}

function sharedWrite(left: readonly string[], right: readonly string[]): boolean {
  const overlaps = (first: string, second: string) => first === second || first.startsWith(second + '/') || second.startsWith(first + '/');
  return left.some((first) => right.some((second) => overlaps(first.replace(/\/+$/u, ''), second.replace(/\/+$/u, ''))));
}

function buildTasks(commands: Command[], config: Config): Task[] {
  const tasks: Task[] = commands.map((command) => ({
    ...command,
    dependencies: config.dependencies.get(command.id) ?? [],
    writes: SCRIPT_WRITES.get(command.script) ?? [],
    state: 'pending',
  }));
  const graph = new Map(tasks.map((task) => [task.id, task.dependencies]));
  for (const task of tasks) {
    if (task.dependencies.some((dependency) => reachable(graph, dependency, task.id)))
      throw new Error('Dependency cycle involving ' + task.id);
  }
  for (const [index, task] of tasks.entries()) {
    for (const other of tasks.slice(index + 1)) {
      if (sharedWrite(task.writes, other.writes) && !reachable(graph, task.id, other.id) && !reachable(graph, other.id, task.id))
        throw new Error('Unordered shared write between ' + task.id + ' and ' + other.id);
    }
  }
  return tasks;
}

interface SpawnResult {
  outcome: Outcome;
  code: number;
  error?: string;
}

function runScript(
  script: string,
  cwd: string,
  runtime: ReturnType<typeof selectNodeRuntime>,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  register: (cancel: (reason: string) => void) => void,
): Promise<SpawnResult> {
  const pnpm = process.env.npm_execpath;
  if (!pnpm) return Promise.resolve<SpawnResult>({ outcome: 'failure', code: 1, error: 'Run through pnpm' });
  const scriptMode = /\.[cm]?js$/iu.test(pnpm);
  const command = scriptMode ? runtime.command : pnpm;
  const args = scriptMode ? [pnpm, 'run', script] : ['run', script];
  return new Promise<SpawnResult>((settle) => {
    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        stdio: 'inherit',
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      settle({ outcome: 'failure', code: 1, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    let ended = false;
    let cancelled = false;
    let timedOut = false;
    let spawnError: Error | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let orphanTimer: NodeJS.Timeout | undefined;
    let childExited = false;
    let childClosed = false;
    const finish = (result: SpawnResult) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (orphanTimer) clearTimeout(orphanTimer);
      groupWatcher.stop();
      settle(result);
    };
    const settleFromExit = () => {
      const code = child.exitCode;
      const signal = child.signalCode;
      if (timedOut) finish({ outcome: 'failure', code: code && code > 0 ? code : 1, error: 'Timed out after ' + timeoutMs + 'ms' });
      else if (cancelled) finish({ outcome: 'cancelled', code: 1 });
      else if (spawnError) finish({ outcome: 'failure', code: 1, error: spawnError.message });
      else if (code === 0) finish({ outcome: 'success', code: 0 });
      else finish({ outcome: 'failure', code: code && code > 0 ? code : signal ? 1 : 1 });
    };
    const checkGroup = () => {
      if (!ended && childExited && childClosed && !processGroupAlive(child)) settleFromExit();
    };
    const groupWatcher = watchPosixProcessGroup(child, checkGroup);
    const cancel = (reason: string) => {
      if (ended || cancelled) return;
      cancelled = true;
      if (reason === 'timeout') timedOut = true;
      if (orphanTimer) clearTimeout(orphanTimer);
      orphanTimer = undefined;
      terminateProcess(child, 'SIGTERM', true);
      killTimer = setTimeout(() => {
        terminateProcess(child, 'SIGKILL', true);
        checkGroup();
      }, 3_000);
    };
    register(cancel);
    const timer = setTimeout(() => cancel('timeout'), timeoutMs);
    child.once('error', (error) => {
      spawnError = error;
      if (child.pid === undefined) finish({ outcome: 'failure', code: 1, error: error.message });
      else cancel('error');
    });
    child.once('exit', () => {
      childExited = true;
      if (ended || cancelled || orphanTimer !== undefined) return checkGroup();
      orphanTimer = setTimeout(() => {
        orphanTimer = undefined;
        if (!ended && processGroupAlive(child)) terminateProcess(child, 'SIGKILL', true);
        checkGroup();
      }, 2_000);
      checkGroup();
    });
    child.once('close', () => {
      childClosed = true;
      if (childExited) checkGroup();
    });
  });
}

async function runGraph(
  tasks: Task[],
  config: Config,
  cwd: string,
  runtime: ReturnType<typeof selectNodeRuntime>,
  env: NodeJS.ProcessEnv,
  check: CheckFactory,
  telemetry: ReturnType<typeof createTaskTelemetry>,
): Promise<{ records: CheckRecord[]; exitCode: number }> {
  const submittedAt = Date.now();
  for (const task of tasks) task.submittedAt ??= submittedAt;
  const records = new Array<CheckRecord | undefined>(tasks.length);
  const active = new Map<string, ActiveTask>();
  let stopped = false;
  let exitCode = 0;
  const stop = (reason: string, code: number) => {
    if (stopped) return;
    stopped = true;
    if (exitCode === 0) exitCode = code;
    for (const task of active.values()) task.cancel(reason);
  };
  const signalHandlers = new Map<NodeJS.Signals, () => void>();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const handler = () => stop('signal', signal === 'SIGINT' ? 130 : 143);
    signalHandlers.set(signal, handler);
    process.on(signal, handler);
  }
  const cancelPending = () => {
    for (const task of tasks) {
      if (task.state !== 'pending') continue;
      task.state = 'cancelled';
      telemetry?.record({
        kind: 'verification',
        event: 'check-finish',
        checkId: task.id,
        outcome: 'cancelled',
        queueMs: Date.now() - (task.submittedAt ?? submittedAt),
      });
      records[task.index] = { ...check(task.id, 'cancelled'), script: task.script };
    }
  };
  try {
    for (;;) {
      if (stopped) cancelPending();
      for (const task of tasks) {
        if (task.state !== 'pending') continue;
        if (
          task.dependencies.some((id) => {
            const dependency = tasks.find((item) => item.id === id);
            return dependency?.state === 'failure' || dependency?.state === 'cancelled';
          })
        ) {
          task.state = 'cancelled';
          telemetry?.record({
            kind: 'verification',
            event: 'check-finish',
            checkId: task.id,
            outcome: 'cancelled',
            queueMs: Date.now() - (task.submittedAt ?? submittedAt),
          });
          records[task.index] = { ...check(task.id, 'cancelled'), script: task.script };
        }
      }
      for (const task of tasks) {
        if (task.state !== 'pending') continue;
        const isReady = task.dependencies.every((id) => tasks.find((item) => item.id === id)?.state === 'success');
        if (!canStartVerification(isReady, stopped, active.size, config.concurrency)) {
          if (isReady) break;
          continue;
        }
        const activeWrites = tasks.filter((item) => active.has(item.id)).flatMap((item) => item.writes);
        if (sharedWrite(task.writes, activeWrites)) throw new Error('Concurrent shared write detected for ' + task.id);
        task.state = 'running';
        task.submittedAt ??= submittedAt;
        const queueMs = Date.now() - task.submittedAt;
        const startedAt = Date.now();
        telemetry?.record({ kind: 'verification', event: 'check-start', checkId: task.id, queueMs });
        let resolveCompletion = () => {};
        const completion = new Promise<void>((settle) => {
          resolveCompletion = settle;
        });
        let cancelCurrent = (_reason: string) => {};
        active.set(task.id, { cancel: (reason) => cancelCurrent(reason), completion });
        const complete = (result: SpawnResult) => {
          const durationMs = Date.now() - startedAt;
          task.state = result.outcome;
          telemetry?.record({
            kind: 'verification',
            event: 'check-finish',
            checkId: task.id,
            outcome: result.outcome,
            queueMs,
            durationMs,
          });
          records[task.index] = { ...check(task.id, result.outcome), script: task.script };
          active.delete(task.id);
          if (result.outcome === 'failure') {
            if (result.error) console.error('verification local ' + task.id + ': ' + result.error);
            stop('failure', result.code > 0 ? result.code : 1);
          }
          resolveCompletion();
        };
        runScript(task.script, cwd, runtime, env, config.timeoutMs, (cancel) => {
          cancelCurrent = cancel;
        }).then(complete, (error: unknown) => {
          complete({ outcome: 'failure', code: 1, error: error instanceof Error ? error.message : String(error) });
        });
      }
      if (active.size === 0) {
        if (stopped) cancelPending();
        if (tasks.some((task) => task.state === 'pending')) {
          if (!stopped) throw new Error('Unable to schedule local verification checks');
          cancelPending();
        }
        if (tasks.some((task) => task.state === 'running')) await Promise.all([...active.values()].map((task) => task.completion));
        else break;
      } else {
        await Promise.race([...active.values()].map((task) => task.completion));
      }
    }
    const completed = records.filter((record): record is CheckRecord => record !== undefined);
    if (completed.length !== tasks.length) throw new Error('Incomplete local verification records');
    return { records: completed, exitCode };
  } finally {
    for (const [signal, handler] of signalHandlers) process.off(signal, handler);
    if (active.size > 0) {
      for (const task of active.values()) task.cancel('cleanup');
      await Promise.all([...active.values()].map((task) => task.completion));
    }
  }
}

export async function verifyLocal(commands: string[], check: CheckFactory): Promise<void> {
  const cwd = process.cwd();
  const startedAt = Date.now();
  if (!process.env.npm_execpath) throw new Error('Run through pnpm');
  const startedRevision = revision(cwd);
  const startedDirty = dirty(cwd);
  const startedDigest = workspaceDigest(cwd);
  const parsed = parseCommands(commands, check);
  let config: Config;
  let tasks: Task[];
  let runtime: ReturnType<typeof selectNodeRuntime>;
  let env: NodeJS.ProcessEnv;
  try {
    config = parseConfig(parsed);
    tasks = buildTasks(parsed, config);
    runtime = selectNodeRuntime(cwd);
    env = runtimeEnvironment(runtime);
  } catch (error) {
    const records = parsed.map((command) => ({ ...check(command.id, 'cancelled'), script: command.script }));
    const finishedDigest = workspaceDigest(cwd);
    console.log(
      'verification-local-v1 ' +
        JSON.stringify({
          version: 1,
          verifierSha: startedRevision,
          subjectSha: startedRevision,
          dirty: startedDirty || dirty(cwd),
          changed: revision(cwd) !== startedRevision || finishedDigest !== startedDigest,
          inputDigest: { started: startedDigest, finished: finishedDigest },
          checks: records,
        }),
    );
    throw error;
  }
  const telemetry = createTaskTelemetry(cwd, telemetryEnabled());
  telemetry?.record({ kind: 'verification', event: 'start' });
  let result: Awaited<ReturnType<typeof runGraph>>;
  try {
    result = await runGraph(tasks, config, cwd, runtime, env, check, telemetry);
  } catch (error) {
    telemetry?.record({ kind: 'verification', event: 'finish', outcome: 'failure', durationMs: Date.now() - startedAt });
    throw error;
  }
  const finishedRevision = revision(cwd);
  const finishedDirty = dirty(cwd);
  const finishedDigest = workspaceDigest(cwd);
  const changed = finishedRevision !== startedRevision || finishedDigest !== startedDigest;
  if (result.exitCode !== 0) process.exitCode = result.exitCode;
  else if (changed) process.exitCode = 1;
  console.log(
    'verification-local-v1 ' +
      JSON.stringify({
        version: 1,
        verifierSha: startedRevision,
        subjectSha: startedRevision,
        dirty: startedDirty || finishedDirty,
        changed,
        inputDigest: { started: startedDigest, finished: finishedDigest },
        checks: result.records,
      }),
  );
  if (changed) console.error('Workspace inputs changed during verification');
  telemetry?.record({
    kind: 'verification',
    event: 'finish',
    outcome: result.exitCode === 0 && !changed ? 'success' : 'failure',
    durationMs: Date.now() - startedAt,
  });
}
