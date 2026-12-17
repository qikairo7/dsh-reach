#!/usr/bin/env node

import './lib/offline-guard.ts';
import { fork, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { formatLine, parseArgs, runReplayCase, select } from './lib/run.ts';
import { verifyReplayGuard } from './lib/recorder.ts';
import type { CaseEntry } from './lib/cases.ts';

const CASE_TIMEOUT_MS = 60_000;
const active = new Set<ChildProcess>();
let interrupted: string | undefined;

interface ReplayChildResult {
  ok: boolean;
  text: string;
}

interface ReplayCounts {
  passed: number;
  executed: number;
  selected: number;
}

interface ReplayOptions {
  filters: string[];
  strict: boolean;
  keepGoing: boolean;
  jobs: number;
}

function isReplayChildResult(value: unknown): value is ReplayChildResult {
  return (
    value !== null &&
    typeof value === 'object' &&
    'ok' in value &&
    typeof value.ok === 'boolean' &&
    'text' in value &&
    typeof value.text === 'string'
  );
}

function interrupt(signal: string, code: number): void {
  interrupted = signal;
  process.exitCode = code;
  for (const child of active) child.kill('SIGKILL');
}

function replayOptions(argv: string[]) {
  const args: string[] = [];
  let jobs = Math.min(4, availableParallelism());
  for (const arg of argv) {
    if (!arg.startsWith('--jobs=')) args.push(arg);
    else {
      const value = arg.slice('--jobs='.length);
      if (!/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value))) throw new RangeError('--jobs must be a positive integer');
      jobs = Number(value);
    }
  }
  return { ...parseArgs(args), jobs };
}

async function runChild(name: string, strict: boolean): Promise<void> {
  const root = process.cwd();
  process.once('disconnect', () => {
    if (root === tmpdir() && /^dsh-replay-[a-z0-9]{6}$/iu.test(basename(root))) {
      process.chdir(dirname(root));
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
    process.exit(1);
  });
  process.channel?.unref();
  const entry = select([], 'replay').find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`unknown replay case: ${name}`);
  const result = await runReplayCase(entry, { strict });
  const { error, problems } = result;
  const lines = [formatLine(result)];
  if (error !== undefined) {
    lines.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
    if (error !== null && (typeof error === 'object' || typeof error === 'function') && 'request' in error) {
      const request = error.request;
      if (request !== null && (typeof request === 'object' || typeof request === 'function')) {
        lines.push(
          `  request: ${String(Reflect.get(request, 'method'))} ${String(Reflect.get(request, 'url'))}`,
          `  key: ${String(Reflect.get(request, 'key'))}`,
        );
      }
    }
  } else for (const problem of problems) lines.push(`  - ${problem}`);
  if (process.send === undefined) throw new Error('replay child requires an IPC channel');
  process.send({ ok: error === undefined && problems.length === 0, text: lines.join('\n') });
}

function replayExecArgv() {
  if (import.meta.url.endsWith('.js')) return [];
  return ['--import', process.env.E2E_TSX_LOADER ?? import.meta.resolve('tsx')];
}

async function isolatedCase(name: string, strict: boolean): Promise<ReplayChildResult> {
  const root = mkdtempSync(join(tmpdir(), 'dsh-replay-'));
  try {
    const env: NodeJS.ProcessEnv = {
      HOME: root,
      USERPROFILE: root,
      TMPDIR: root,
      TEMP: root,
      TMP: root,
      APPDATA: root,
      LOCALAPPDATA: root,
    };
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    return await new Promise<ReplayChildResult>((resolve, reject) => {
      const child = fork(new URL(import.meta.url), ['--replay-child', name, strict ? 'strict' : 'loose'], {
        cwd: root,
        env,
        execArgv: replayExecArgv(),
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        windowsHide: true,
      });
      active.add(child);
      let result: ReplayChildResult | undefined;
      let failure: Error | undefined;
      let stderr = '';
      const timer = setTimeout(() => {
        failure = new Error(`replay child timed out after ${CASE_TIMEOUT_MS}ms`);
        child.kill('SIGKILL');
      }, CASE_TIMEOUT_MS);
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
      child.once('message', (message) => {
        if (isReplayChildResult(message)) result = message;
      });
      child.once('error', (error) => {
        failure ??= error;
      });
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        active.delete(child);
        if (failure !== undefined) reject(failure);
        else if (interrupted) reject(new Error(`replay interrupted by ${interrupted}`));
        else if (code === 0 && result !== undefined) resolve(result);
        else reject(new Error(`replay child exited ${signal ?? code} ${stderr.trim()}`));
      });
    });
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function replay(chosen: readonly CaseEntry[], { jobs, strict, keepGoing }: ReplayOptions, counts: ReplayCounts): Promise<void> {
  try {
    const refused = await verifyReplayGuard();
    console.log(`PASS replay-guard (${refused} real channel(s) refused during replay)`);
  } catch (error) {
    console.error(`FAIL replay-guard: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
  if (!strict) {
    console.log('e2e replay: --loose keeps every channel offline; a missed exchange is reported as a problem instead of aborting the run');
  }
  for (let start = 0; !interrupted && start < chosen.length; start += jobs) {
    const batch = chosen.slice(start, start + jobs);
    const rows = await Promise.allSettled(batch.map(({ name }) => isolatedCase(name, strict)));
    for (const [index, row] of rows.entries()) {
      counts.executed++;
      if (row.status === 'fulfilled' && row.value.ok) {
        counts.passed++;
        console.log(row.value.text);
      } else {
        if (!interrupted) process.exitCode = 1;
        console.error(
          row.status === 'rejected'
            ? `FAIL ${batch[index].name}: ${row.reason instanceof Error ? row.reason.message : String(row.reason)}`
            : row.value.text,
        );
      }
    }
    if (!keepGoing && counts.passed < counts.executed) break;
  }
}

async function main() {
  process.on('SIGINT', () => interrupt('SIGINT', 130));
  process.on('SIGTERM', () => interrupt('SIGTERM', 143));
  process.on('SIGHUP', () => interrupt('SIGHUP', 129));
  const counts = { passed: 0, executed: 0, selected: 0 };
  try {
    const options = replayOptions(process.argv.slice(2));
    const chosen = select(options.filters, 'replay');
    counts.selected = chosen.length;
    if (!chosen.length) {
      console.error('e2e: no replayable case matched the filter');
      process.exitCode = 2;
      return;
    }
    await replay(chosen, options, counts);
    console.log(`e2e replay: ${counts.passed}/${counts.executed} passed in ${Math.round(performance.now())}ms`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = error instanceof RangeError ? 2 : 1;
  } finally {
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `e2e_counts=${counts.passed}/${counts.executed}/${counts.selected}\n`);
    }
  }
}

if (process.send && process.argv[2] === '--replay-child') await runChild(process.argv[3], process.argv[4] === 'strict');
else await main();
