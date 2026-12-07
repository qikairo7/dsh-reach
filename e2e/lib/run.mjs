import cases, { casesFor } from './cases.mjs';
import { installReplay } from './recorder.mjs';

export function parseArgs(argv) {
  const filters = [];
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

export function select(filters, mode) {
  const pool = mode === undefined ? cases : casesFor(mode);
  if (filters.length === 0) return pool;
  return pool.filter((entry) => filters.some((filter) => entry.name.includes(filter)));
}

export async function runReplayCase(entry, { strict }) {
  const replay = installReplay(entry.name, { strict });
  const startedAt = Date.now();
  let problems = [];
  let error;
  try {
    const { createHarness } = await import('./harness.mjs');
    const harness = createHarness({ overrides: entry.settings ?? {}, env: entry.env ?? {} });
    problems = await entry.run(harness);
  } catch (failure) {
    error = failure;
  } finally {
    replay.restore();
  }
  const misses = replay.misses();
  const channelAttempts = replay.channelAttempts();
  for (const miss of misses) {
    problems.push(`${entry.name}: replay missed ${miss.method} ${miss.url}`);
  }
  for (const attempt of channelAttempts) {
    problems.push(
      `${entry.name}: replay called the real channel ${attempt.channel} ${attempt.method} ${attempt.url} instead of a recorded exchange`,
    );
  }
  return {
    name: entry.name,
    describe: entry.describe,
    elapsedMs: Date.now() - startedAt,
    problems,
    error,
    exchangesUsed: replay.usedCount(),
    exchangesTotal: replay.totalCount(),
    unused: replay.unused(),
    misses: misses.length,
    channelAttempts: channelAttempts.length,
  };
}

export function formatLine(result) {
  const status = result.error === undefined && result.problems.length === 0 ? 'PASS' : 'FAIL';
  const detail = result.error === undefined ? `${result.problems.length} problem(s)` : result.error.message;
  return `${status} ${result.name} (${result.exchangesUsed}/${result.exchangesTotal} exchanges, ${result.elapsedMs}ms) ${detail}`;
}
