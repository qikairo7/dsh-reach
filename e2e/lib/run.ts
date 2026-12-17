import cases, { casesFor, type CaseEntry, type CaseMode } from './cases.ts';
import { installReplay } from './recorder.ts';

export type CaseEnvSpec = Pick<CaseEntry, 'env' | 'isolatedEnv' | 'singleKey'>;

export interface ReplayCaseResult {
  name: string;
  elapsedMs: number;
  problems: string[];
  error: unknown;
  exchangesUsed: number;
  exchangesTotal: number;
  unused: string[];
  misses: number;
  channelAttempts: number;
}

export function parseArgs(argv: string[]) {
  const filters: string[] = [];
  let strict = true;
  let keepGoing = false;
  for (const arg of argv) {
    if (arg === '--loose') strict = false;
    else if (arg === '--keep-going') keepGoing = true;
    else if (arg.startsWith('--')) throw new Error(`unknown flag: ${arg}`);
    else filters.push(arg);
  }
  return { filters, strict, keepGoing };
}

export function select(filters: readonly string[], mode?: CaseMode): CaseEntry[] {
  const pool = mode === undefined ? cases : casesFor(mode);
  if (filters.length === 0) return pool;
  return pool.filter((entry) => filters.some((filter) => entry.name.includes(filter)));
}

export function resolveCaseEnv(entry: CaseEnvSpec, machineEnv: Readonly<Record<string, string>>, mode: CaseMode): Record<string, string> {
  const own = { ...(entry.env ?? {}) };
  if (entry.isolatedEnv === true || mode === 'replay') return own;
  const env = mode === 'record' ? { ...own, ...machineEnv } : { ...machineEnv, ...own };
  if (entry.singleKey !== undefined) {
    for (const name of Object.keys(env)) if (name.startsWith(`${entry.singleKey}_`)) delete env[name];
  }
  return env;
}

export async function invokeCase(entry: CaseEntry, env: Readonly<Record<string, string>>, mode: CaseMode) {
  const startedAt = Date.now();
  let problems: string[] = [];
  let error: unknown;
  try {
    const { createHarness } = await import('./harness.ts');
    const harness = createHarness({ overrides: entry.settings ?? {}, env });
    problems = await entry.run(harness, { mode });
  } catch (failure) {
    error = failure;
  }
  return { problems, error, elapsedMs: Date.now() - startedAt };
}

export async function runReplayCase(entry: CaseEntry, { strict }: { strict: boolean }): Promise<ReplayCaseResult> {
  const replay = installReplay(entry.name, { strict });
  const privateAccess = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = '0';
  let outcome: Awaited<ReturnType<typeof invokeCase>>;
  try {
    outcome = await invokeCase(entry, resolveCaseEnv(entry, {}, 'replay'), 'replay');
  } finally {
    replay.restore();
    if (privateAccess === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = privateAccess;
  }
  const problems = [...outcome.problems];
  const misses = replay.misses();
  const channelAttempts = replay.channelAttempts();
  const unused = replay.unused();
  for (const miss of misses) {
    problems.push(`${entry.name}: replay missed ${miss.method} ${miss.url}`);
  }
  for (const attempt of channelAttempts) {
    problems.push(
      `${entry.name}: replay called the real channel ${attempt.channel} ${attempt.method} ${attempt.url} instead of a recorded exchange`,
    );
  }
  if (unused.length > 0) {
    problems.push(`${entry.name}: replay left ${unused.length} recorded exchange(s) unused: ${unused.join(', ')}`);
  }
  return {
    name: entry.name,
    elapsedMs: outcome.elapsedMs,
    problems,
    error: outcome.error,
    exchangesUsed: replay.usedCount(),
    exchangesTotal: replay.totalCount(),
    unused,
    misses: misses.length,
    channelAttempts: channelAttempts.length,
  };
}

export function formatLine(result: ReplayCaseResult): string {
  const status = result.error === undefined && result.problems.length === 0 ? 'PASS' : 'FAIL';
  const detail =
    result.error === undefined
      ? `${result.problems.length} problem(s)`
      : result.error instanceof Error
        ? result.error.message
        : String(result.error);
  return `${status} ${result.name} (${result.exchangesUsed}/${result.exchangesTotal} exchanges, ${result.elapsedMs}ms) ${detail}`;
}
