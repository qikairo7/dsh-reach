#!/usr/bin/env node

import { rejects } from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createInvariantRegistry, equal, ok, runChecks, same } from '../../scripts/gates-lib.ts';
import { processStartedAt, resolvePnpm } from '../../scripts/verify-live/shared.ts';
import { PROVIDER_IDS } from '../../src/catalog.ts';
import { DEFAULT_SEARCH_ORDERS } from '../../src/roles.ts';
import { ACTIVE_CLOUD_FETCH_PROVIDER_IDS, ACTIVE_FETCH_PROVIDER_IDS, ACTIVE_SEARCH_PROVIDER_IDS } from '../../src/routingPolicy.ts';

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const RUNNER = join(REPOSITORY_ROOT, 'scripts', 'acceptance-run.ts');
const NODE = process.execPath;

interface ProcessResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface LedgerAttempt {
  attempt: number;
  pid: number | null;
  pidStartedAt?: string;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  timedOut: boolean;
  status: string;
  logBasename: string;
}

interface LedgerView {
  claim: string;
  attempts: LedgerAttempt[];
}

function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'string') return undefined;
  return error.code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((settle) => setTimeout(settle, ms));
}

function runProcess(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<ProcessResult> {
  return new Promise<ProcessResult>((settle, reject) => {
    const child = spawn(command, args, {
      cwd: REPOSITORY_ROOT,
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (status) => settle({ status, stdout, stderr }));
  });
}

interface BoundedProcessResult extends ProcessResult {
  timedOut: boolean;
}

type RaceProcessOutcome = { source: 'first'; result: ProcessResult } | { source: 'second'; result: ProcessResult };

function runProcessBounded(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<BoundedProcessResult> {
  return new Promise<BoundedProcessResult>((settle, reject) => {
    const child = spawn(command, args, {
      cwd: REPOSITORY_ROOT,
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (status: number | null, error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(forceTimer);
      if (error !== undefined) {
        reject(error);
        return;
      }
      settle({ status, stdout, stderr, timedOut });
    };
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {}
    }, timeoutMs);
    const forceTimer = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(null);
    }, timeoutMs + 2_000);
    child.once('error', (error) => finish(null, error));
    child.once('close', (status) => finish(status));
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((settle, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(message));
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        settle(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs: number, message: string | (() => string)): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await delay(25);
  }
  ok(await condition(), typeof message === 'function' ? message() : message);
}

type LedgerWaitPhase = 'before-running' | 'identity';

function ledgerWaitDiagnostic(phase: LedgerWaitPhase, attempt: LedgerAttempt | undefined, expectedPid?: number): string {
  const status = attempt?.status;
  const knownStatuses: ReadonlySet<string> = new Set(['running', 'passed', 'failed', 'interrupted']);
  let safeStatus = 'other';
  if (status === undefined) {
    safeStatus = 'missing';
  } else if (knownStatuses.has(status)) {
    safeStatus = status;
  }
  const exitCode = attempt?.exitCode ?? null;
  const diagnostic = `running 记录等待失败：phase=${phase}; status=${safeStatus}; exitCode=${exitCode ?? 'null'}; timedOut=${
    attempt?.timedOut ?? false
  }`;
  return attempt === undefined || expectedPid === undefined ? diagnostic : `${diagnostic}; pidSame=${attempt.pid === expectedPid}`;
}

function ledgerAttemptState(
  attempt: LedgerAttempt | undefined,
  phase: LedgerWaitPhase,
  expectedPid?: number,
): 'waiting' | 'ready' | 'failed' {
  if (attempt === undefined) return 'waiting';
  if (expectedPid !== undefined && attempt.pid !== expectedPid) return 'failed';
  if (attempt.status !== 'running') return 'failed';
  if (attempt.pid === null) return 'waiting';
  if (phase === 'before-running') return 'ready';
  return typeof attempt.pidStartedAt === 'string' && attempt.pidStartedAt !== '' ? 'ready' : 'waiting';
}

async function waitForLedgerAttempt(
  readAttempt: () => Promise<LedgerAttempt | undefined>,
  phase: LedgerWaitPhase,
  timeoutMs: number,
  expectedPid?: number,
): Promise<LedgerAttempt> {
  let latest: LedgerAttempt | undefined;
  const diagnostic = () => ledgerWaitDiagnostic(phase, latest, expectedPid);
  await waitFor(
    async () => {
      latest = await readAttempt();
      const state = ledgerAttemptState(latest, phase, expectedPid);
      if (state === 'failed') throw new Error(diagnostic());
      return state === 'ready';
    },
    timeoutMs,
    diagnostic,
  );
  const attempt = latest;
  ok(attempt !== undefined && ledgerAttemptState(attempt, phase, expectedPid) === 'ready', diagnostic());
  return attempt;
}

function parseProcessPair(value: unknown): { parent: number; grandchild: number } | undefined {
  if (!isRecord(value)) return undefined;
  const { parent, grandchild } = value;
  if (
    typeof parent !== 'number' ||
    !Number.isSafeInteger(parent) ||
    parent <= 0 ||
    typeof grandchild !== 'number' ||
    !Number.isSafeInteger(grandchild) ||
    grandchild <= 0
  ) {
    return undefined;
  }
  return { parent, grandchild };
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) !== 'ESRCH';
  }
}

interface LockCandidateView {
  pid: number;
  pidStartedAt: string;
  token: string;
  createdAt: string;
}

function lockCandidateOf(value: unknown): LockCandidateView | undefined {
  if (!isRecord(value)) return undefined;
  const { pid, pidStartedAt, token, createdAt } = value;
  if (
    typeof pid !== 'number' ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    typeof pidStartedAt !== 'string' ||
    pidStartedAt === '' ||
    typeof token !== 'string' ||
    token === '' ||
    typeof createdAt !== 'string' ||
    createdAt === '' ||
    !Number.isFinite(Date.parse(createdAt))
  ) {
    return undefined;
  }
  return { pid, pidStartedAt, token, createdAt };
}

async function activeLockCandidates(lockDir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(lockDir, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
  const active: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    let raw: string;
    try {
      raw = await readFile(join(lockDir, entry.name), 'utf8');
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const candidate = lockCandidateOf(parsed);
    if (candidate === undefined) continue;
    try {
      const actualStartedAt = await processStartedAt(candidate.pid);
      if (actualStartedAt !== undefined && actualStartedAt === candidate.pidStartedAt) active.push(entry.name);
    } catch {
      active.push(entry.name);
    }
  }
  return active;
}

async function fakePnpmEnvironment(root: string): Promise<NodeJS.ProcessEnv> {
  const shimDir = join(root, 'fake-pnpm');
  const packageBin = join(shimDir, 'node_modules', 'pnpm', 'bin');
  await mkdir(packageBin, { recursive: true });
  await writeFile(join(shimDir, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'), '', 'utf8');
  await writeFile(
    join(packageBin, 'pnpm.cjs'),
    [
      "const fs = require('node:fs');",
      "fs.appendFileSync(process.env.ACCEPTANCE_FAKE_PNPM_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');",
      'const barrier = process.env.ACCEPTANCE_FAKE_PNPM_BARRIER;',
      'if (barrier) {',
      "  const path = require('node:path');",
      '  fs.mkdirSync(barrier, { recursive: true });',
      "  fs.writeFileSync(path.join(barrier, process.pid + '.ready'), '');",
      '  const wait = new Int32Array(new SharedArrayBuffer(4));',
      '  const started = Date.now();',
      '  while (Date.now() - started < 5000) {',
      "    if (fs.readdirSync(barrier).filter((name) => name.endsWith('.ready')).length >= 2) break;",
      '    Atomics.wait(wait, 0, 0, 10);',
      '  }',
      '}',
      "const code = Number(process.env.ACCEPTANCE_FAKE_PNPM_EXIT || '0');",
      "if (code !== 0) { process.stderr.write('preflight failed\\n'); process.exit(code); }",
    ].join('\n'),
    'utf8',
  );
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PNPM_BIN;
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path') delete env[key];
  }
  env.PATH = `${shimDir}${delimiter}${process.env.PATH ?? ''}`;
  env.ACCEPTANCE_FAKE_PNPM_LOG = join(root, 'pnpm-calls.log');
  return env;
}

function ledgerPath(ledgerDir: string, claim: string): string {
  return join(ledgerDir, `${claim}.json`);
}

function parseAttempt(value: unknown): LedgerAttempt {
  ok(isRecord(value), '账本尝试必须是对象');
  const keys = Object.keys(value);
  same(
    keys.filter((key) => key !== 'pidStartedAt'),
    ['attempt', 'pid', 'startedAt', 'endedAt', 'exitCode', 'timedOut', 'status', 'logBasename'],
    'attempt 基础字段集合必须精确匹配',
  );
  ok(keys.length === 8 || keys.length === 9, 'attempt 只允许旧 8 字段或增加 pidStartedAt');
  ok(typeof value.attempt === 'number' && Number.isSafeInteger(value.attempt) && value.attempt > 0, 'attempt 无效');
  ok(value.pid === null || (typeof value.pid === 'number' && Number.isSafeInteger(value.pid) && value.pid > 0), 'pid 无效');
  ok(value.pidStartedAt === undefined || (typeof value.pidStartedAt === 'string' && value.pidStartedAt !== ''), 'pidStartedAt 无效');
  ok(typeof value.startedAt === 'string', 'startedAt 无效');
  ok(value.endedAt === null || typeof value.endedAt === 'string', 'endedAt 无效');
  ok(value.exitCode === null || (typeof value.exitCode === 'number' && Number.isInteger(value.exitCode)), 'exitCode 无效');
  ok(typeof value.timedOut === 'boolean', 'timedOut 无效');
  ok(typeof value.status === 'string', 'status 无效');
  ok(typeof value.logBasename === 'string' && basename(value.logBasename) === value.logBasename, 'logBasename 无效');
  const attempt: LedgerAttempt = {
    attempt: value.attempt,
    pid: value.pid,
    startedAt: value.startedAt,
    endedAt: value.endedAt,
    exitCode: value.exitCode,
    timedOut: value.timedOut,
    status: value.status,
    logBasename: value.logBasename,
  };
  if (typeof value.pidStartedAt === 'string') attempt.pidStartedAt = value.pidStartedAt;
  return attempt;
}

function parseLedger(value: unknown): LedgerView {
  ok(isRecord(value), '账本必须是对象');
  same(Object.keys(value), ['claim', 'attempts'], '账本字段集合必须精确匹配');
  ok(typeof value.claim === 'string', '账本 claim 无效');
  ok(Array.isArray(value.attempts), '账本 attempts 无效');
  return {
    claim: value.claim,
    attempts: value.attempts.map((entry) => parseAttempt(entry)),
  };
}

async function readLedger(ledgerDir: string, claim: string): Promise<LedgerView> {
  const raw = await readFile(ledgerPath(ledgerDir, claim), 'utf8');
  const parsed: unknown = JSON.parse(raw);
  return parseLedger(parsed);
}

async function invoke(
  env: NodeJS.ProcessEnv,
  ledgerDir: string,
  claim: string,
  timeoutMs: number,
  command: string,
  args: readonly string[],
): Promise<ProcessResult> {
  return runProcess(
    NODE,
    [RUNNER, '--ledger', ledgerDir, '--claim', claim, '--timeout-ms', String(timeoutMs), '--', command, ...args],
    env,
  );
}

const registry = createInvariantRegistry();

registry.invariant('acceptance-run-three-attempts', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-three-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'three-attempts';
    const first = await invoke(env, ledgerDir, claim, 5_000, NODE, ['-e', 'process.exit(0)']);
    equal(first.status, 0, '首次通过应返回 0');
    const second = await invoke(env, ledgerDir, claim, 5_000, NODE, ['-e', 'process.exit(7)']);
    equal(second.status, 1, '失败应返回 1');
    const third = await invoke(env, ledgerDir, claim, 5_000, NODE, ['-e', 'process.exit(0)']);
    equal(third.status, 0, '第三次通过应返回 0');
    const before = await readLedger(ledgerDir, claim);
    same(
      before.attempts.map((entry) => entry.status),
      ['passed', 'failed', 'passed'],
      '三次尝试状态应依次保留',
    );
    same(
      before.attempts.map((entry) => entry.attempt),
      [1, 2, 3],
      'attempt 应连续编号',
    );
    equal(before.attempts[1].exitCode, 7, '失败退出码不得改写');
    equal(before.attempts[1].timedOut, false, '普通失败不得标记超时');
    for (const entry of before.attempts) {
      ok(entry.pid !== null && entry.pid > 0, '每次尝试都应记录 PID');
      ok(entry.startedAt !== '' && entry.endedAt !== null, '每次尝试都应记录起止时间');
      equal(entry.logBasename, `${claim}.attempt-${entry.attempt}.log`, '日志 basename 应可预测');
      ok(await exists(join(ledgerDir, entry.logBasename)), '日志文件应存在');
    }
    const callsBefore = await readFile(env.ACCEPTANCE_FAKE_PNPM_LOG ?? '', 'utf8');
    env.ACCEPTANCE_FAKE_PNPM_EXIT = '9';
    const marker = join(work, 'fourth-ran');
    const fourth = await invoke(env, ledgerDir, claim, 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ran')",
      marker,
    ]);
    equal(fourth.status, 2, '第四次启动应返回 2');
    ok(fourth.stderr.includes('blocked'), '第四次启动应报告 blocked');
    equal(await exists(marker), false, '第四次启动不得执行子命令');
    const after = await readLedger(ledgerDir, claim);
    equal(after.attempts.length, 3, '第四次启动不得追加记录');
    const callsAfter = await readFile(env.ACCEPTANCE_FAKE_PNPM_LOG ?? '', 'utf8');
    same(callsAfter, callsBefore, '第四次启动不得运行预检');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-preflight-failure', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-preflight-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'preflight-failure';
    const seeded = await invoke(env, ledgerDir, claim, 5_000, NODE, ['-e', 'process.exit(0)']);
    equal(seeded.status, 0, '种子尝试应通过');
    const marker = join(work, 'must-not-run');
    env.ACCEPTANCE_FAKE_PNPM_EXIT = '9';
    const failed = await invoke(env, ledgerDir, claim, 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ran')",
      marker,
    ]);
    equal(failed.status, 1, '预检失败应返回 1');
    equal(await exists(marker), false, '预检失败不得启动真实命令');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '预检失败不得增加 attempt');
    const calls = await readFile(env.ACCEPTANCE_FAKE_PNPM_LOG ?? '', 'utf8');
    same(calls.trim().split(/\r?\n/u), ['["acceptance:preflight"]', '["acceptance:preflight"]'], '每次启动都应先调用 acceptance:preflight');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-ledger-redaction', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-ledger-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const environmentProbe = ['env', 'probe', '126'].join('-');
    const credentialProbe = ['login', 'probe', '126'].join('-');
    env.ACCEPTANCE_SECRET = environmentProbe;
    const ledgerDir = join(work, 'ledger');
    const claim = 'ledger-redaction';
    const marker = join(work, 'ran');
    const argument = ['argument', 'probe', '126'].join('-');
    const loginUrl = ['https://login.example.test/session?', 'token', '=', credentialProbe].join('');
    const result = await invoke(env, ledgerDir, claim, 5_000, NODE, [
      '-e',
      [
        "require('node:fs').writeFileSync(process.argv[1], 'ran')",
        'console.log(process.argv[2])',
        'console.log(process.env.ACCEPTANCE_SECRET)',
        `console.log(${JSON.stringify(loginUrl)})`,
      ].join(';'),
      marker,
      argument,
    ]);
    equal(result.status, 0, '记录测试命令应通过');
    const raw = await readFile(ledgerPath(ledgerDir, claim), 'utf8');
    equal(raw.includes(argument), false, '账本不得保存命令参数');
    equal(raw.includes(environmentProbe), false, '账本不得保存环境变量');
    equal(raw.includes(loginUrl), false, '账本不得保存登录 URL');
    equal(raw.includes(credentialProbe), false, '账本不得保存凭据');
    const ledger = parseLedger(JSON.parse(raw));
    equal(ledger.attempts.length, 1, '应保留一次尝试');
    equal(ledger.attempts[0].status, 'passed', '命令应记录为通过');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-live-concurrency', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-live-'));
  let first: Promise<ProcessResult> | undefined;
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'live-concurrency';
    const ready = join(work, 'ready');
    first = invoke(env, ledgerDir, claim, 20_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ready'); setInterval(() => {}, 1000)",
      ready,
    ]);
    await waitFor(() => exists(ready), 15_000, '测试子进程必须先就绪');
    const readCurrentAttempt = async (): Promise<LedgerAttempt | undefined> => {
      if (!(await exists(ledgerPath(ledgerDir, claim)))) return undefined;
      return (await readLedger(ledgerDir, claim)).attempts[0];
    };
    const running = await waitForLedgerAttempt(readCurrentAttempt, 'before-running', 2_500);
    const expectedPid = running.pid;
    ok(expectedPid !== null, 'running 记录必须保留有效 PID');
    const identified = await waitForLedgerAttempt(readCurrentAttempt, 'identity', 20_000, expectedPid);
    equal(identified.pid, expectedPid, '身份快照必须保留原 running PID');
    ok(typeof identified.pidStartedAt === 'string' && identified.pidStartedAt !== '', 'running 记录必须保存子进程启动身份');
    ok(identified.pid !== null && identified.pid > 0, '身份快照必须保留有效 PID');
    const observedPid = identified.pid;
    ok(processAlive(observedPid), '核实身份时测试子进程必须仍在运行');
    equal(await processStartedAt(observedPid), identified.pidStartedAt, 'running 记录的启动身份必须与当前子进程一致');
    ok(processAlive(observedPid), '第二次身份查询前测试子进程必须仍在运行');
    equal(await processStartedAt(observedPid), identified.pidStartedAt, '同一存活 PID 的第二次身份查询必须一致');
    const marker = join(work, 'concurrent-ran');
    const second = await invoke(env, ledgerDir, claim, 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ran')",
      marker,
    ]);
    equal(second.status, 2, '存活 running PID 应阻止并发');
    equal(await exists(marker), false, '并发被拒绝时不得启动子命令');
    let killed = false;
    try {
      process.kill(observedPid, 'SIGKILL');
      killed = true;
    } catch {
      killed = false;
    }
    equal(killed, true, '应能终止测试子进程');
    const firstResult = await first;
    equal(firstResult.status, 1, '被终止的子进程应记录为失败');
    const finalLedger = await readLedger(ledgerDir, claim);
    equal(finalLedger.attempts.length, 1, '并发拒绝不得追加 attempt');
    equal(finalLedger.attempts[0].status, 'failed', '被终止的尝试应落为 failed');
  } finally {
    if (first !== undefined) await withTimeout(first, 25_000, '清理时等待首个运行进程').catch(() => undefined);
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-identity-wait-states', async () => {
  const baseAttempt: LedgerAttempt = {
    attempt: 1,
    pid: 41,
    startedAt: '2026-12-22T00:00:00.000Z',
    endedAt: null,
    exitCode: null,
    timedOut: false,
    status: 'running',
    logBasename: 'private-log-basename',
  };
  const writingAttempt: LedgerAttempt = { ...baseAttempt };
  const readyAttempt: LedgerAttempt = { ...baseAttempt, pidStartedAt: 'started-identity' };
  const failedAttempt: LedgerAttempt = { ...baseAttempt, status: 'failed', exitCode: 7 };
  const changedAttempt: LedgerAttempt = { ...baseAttempt, pid: 42 };
  same(ledgerAttemptState(undefined, 'before-running'), 'waiting', '缺少 running 记录时应继续等待');
  same(ledgerAttemptState({ ...baseAttempt, pid: null }, 'before-running'), 'waiting', 'running 记录缺少 PID 时应继续等待');
  same(ledgerAttemptState(failedAttempt, 'before-running'), 'failed', '未观察到 running 前已失败时应立即结束');
  same(ledgerAttemptState(writingAttempt, 'identity', 41), 'waiting', '身份仍在写入时应继续等待');
  same(ledgerAttemptState(readyAttempt, 'identity', 41), 'ready', '身份已写入时应就绪');
  same(ledgerAttemptState(failedAttempt, 'identity', 41), 'failed', '身份阶段提前失败时应立即结束');
  same(ledgerAttemptState(changedAttempt, 'identity', 41), 'failed', '身份阶段换 PID 时应立即结束');

  let readyReads = 0;
  const ready = await waitForLedgerAttempt(
    async () => {
      readyReads += 1;
      return readyAttempt;
    },
    'identity',
    100,
    41,
  );
  equal(readyReads, 1, '身份已就绪应一次读取后返回');
  equal(ready.pidStartedAt, 'started-identity', '应返回已核对的身份快照');

  const expectFailure = async (
    attempt: LedgerAttempt | undefined,
    phase: LedgerWaitPhase,
    expectedMessage: string,
    timeoutMs = 100,
  ): Promise<void> => {
    let reads = 0;
    await rejects(
      waitForLedgerAttempt(
        async () => {
          reads += 1;
          return attempt;
        },
        phase,
        timeoutMs,
        phase === 'identity' ? 41 : undefined,
      ),
      { message: expectedMessage },
    );
    equal(reads, 1, '等待失败应一次读取后立即报告');
  };

  await expectFailure(
    failedAttempt,
    'identity',
    'running 记录等待失败：phase=identity; status=failed; exitCode=7; timedOut=false; pidSame=true',
  );
  await expectFailure(
    changedAttempt,
    'identity',
    'running 记录等待失败：phase=identity; status=running; exitCode=null; timedOut=false; pidSame=false',
  );
  await expectFailure(
    failedAttempt,
    'before-running',
    'running 记录等待失败：phase=before-running; status=failed; exitCode=7; timedOut=false',
  );
  await expectFailure(
    writingAttempt,
    'identity',
    'running 记录等待失败：phase=identity; status=running; exitCode=null; timedOut=false; pidSame=true',
    0,
  );
  await expectFailure(undefined, 'identity', 'running 记录等待失败：phase=identity; status=missing; exitCode=null; timedOut=false', 0);
  await expectFailure(
    { ...failedAttempt, timedOut: true },
    'identity',
    'running 记录等待失败：phase=identity; status=failed; exitCode=7; timedOut=true; pidSame=true',
  );
  await expectFailure(
    { ...baseAttempt, status: 'passed', exitCode: 0 },
    'identity',
    'running 记录等待失败：phase=identity; status=passed; exitCode=0; timedOut=false; pidSame=true',
  );
  await expectFailure(
    { ...baseAttempt, status: 'interrupted', endedAt: '2026-12-22T00:00:01.000Z' },
    'identity',
    'running 记录等待失败：phase=identity; status=interrupted; exitCode=null; timedOut=false; pidSame=true',
  );
  await expectFailure(
    { ...baseAttempt, status: 'private-status' },
    'identity',
    'running 记录等待失败：phase=identity; status=other; exitCode=null; timedOut=false; pidSame=true',
  );
});

registry.invariant('acceptance-run-interrupted', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-interrupted-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    await mkdir(ledgerDir, { recursive: true });
    const claim = 'interrupted';
    const dead = spawnSync(NODE, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    ok(typeof dead.pid === 'number' && dead.pid > 0, '应取得已退出进程的 PID');
    const logBasename = `${claim}.attempt-1.log`;
    await writeFile(
      ledgerPath(ledgerDir, claim),
      `${JSON.stringify(
        {
          claim,
          attempts: [
            {
              attempt: 1,
              pid: dead.pid,
              startedAt: new Date(Date.now() - 1_000).toISOString(),
              endedAt: null,
              exitCode: null,
              timedOut: false,
              status: 'running',
              logBasename,
            },
          ],
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    const next = await invoke(env, ledgerDir, claim, 5_000, NODE, ['-e', 'process.exit(0)']);
    equal(next.status, 0, '遗留死亡记录后应允许新尝试');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 2, '新尝试应追加为第二次');
    equal(ledger.attempts[0].status, 'interrupted', '死亡 running PID 应转为 interrupted');
    ok(ledger.attempts[0].endedAt !== null, 'interrupted 记录应补结束时间');
    equal(ledger.attempts[0].exitCode, null, 'interrupted 不应伪造退出码');
    equal(ledger.attempts[1].attempt, 2, '新尝试编号应为 2');
    equal(ledger.attempts[1].status, 'passed', '新尝试应通过');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-identity-recovery', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-identity-'));
  let unrelated: ReturnType<typeof spawn> | undefined;
  let queryTarget: ReturnType<typeof spawn> | undefined;
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    await mkdir(ledgerDir, { recursive: true });
    const startedAt = new Date(Date.now() - 1_000).toISOString();
    const legacyClaim = 'legacy-live-identity';
    const legacyMarker = join(work, 'legacy-ran');
    await writeFile(
      ledgerPath(ledgerDir, legacyClaim),
      `${JSON.stringify(
        {
          claim: legacyClaim,
          attempts: [
            {
              attempt: 1,
              pid: process.pid,
              startedAt,
              endedAt: null,
              exitCode: null,
              timedOut: false,
              status: 'running',
              logBasename: `${legacyClaim}.attempt-1.log`,
            },
          ],
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    const legacyBlocked = await invoke(env, ledgerDir, legacyClaim, 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ran')",
      legacyMarker,
    ]);
    equal(legacyBlocked.status, 2, '旧 running 记录缺少启动身份且 PID 存活时必须保守阻断');
    ok(legacyBlocked.stderr.includes('blocked'), '旧 running 阻断应报告 blocked');
    equal(await exists(legacyMarker), false, '旧 running 阻断不得启动新子命令');
    const legacyLedger = await readLedger(ledgerDir, legacyClaim);
    equal(legacyLedger.attempts.length, 1, '旧 running 阻断不得追加尝试');
    equal(legacyLedger.attempts[0].status, 'running', '旧 running 记录应保持原状态');

    unrelated = spawn(NODE, ['-e', 'setInterval(() => {}, 1000)'], { cwd: REPOSITORY_ROOT, stdio: 'ignore', windowsHide: true });
    ok(unrelated.pid !== undefined && unrelated.pid > 0, '应启动无关存活进程');
    await waitFor(() => processAlive(unrelated?.pid ?? 0), 3_000, '无关进程应保持存活');
    const reuseClaim = 'reused-pid-identity';
    const reuseMarker = join(work, 'reuse-ran');
    await writeFile(
      ledgerPath(ledgerDir, reuseClaim),
      `${JSON.stringify(
        {
          claim: reuseClaim,
          attempts: [
            {
              attempt: 1,
              pid: unrelated.pid,
              pidStartedAt: 'different-start-identity-126',
              startedAt,
              endedAt: null,
              exitCode: null,
              timedOut: false,
              status: 'running',
              logBasename: `${reuseClaim}.attempt-1.log`,
            },
          ],
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    const reuse = await invoke(env, ledgerDir, reuseClaim, 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ran')",
      reuseMarker,
    ]);
    equal(reuse.status, 0, '启动身份不符应视为旧进程退出后的 PID 复用并允许新尝试');
    ok(await exists(reuseMarker), 'PID 复用恢复后应执行新命令');
    equal(processAlive(unrelated.pid), true, 'PID 复用时不得终止无关存活进程');
    const reuseLedger = await readLedger(ledgerDir, reuseClaim);
    equal(reuseLedger.attempts.length, 2, 'PID 复用恢复应追加第二次尝试');
    equal(reuseLedger.attempts[0].status, 'interrupted', 'PID 复用旧记录应转为 interrupted');
    equal(reuseLedger.attempts[0].pidStartedAt, 'different-start-identity-126', 'interrupted 应保留原启动身份');
    equal(reuseLedger.attempts[1].status, 'passed', 'PID 复用后的新尝试应通过');

    queryTarget = spawn(NODE, ['-e', 'setInterval(() => {}, 1000)'], { cwd: REPOSITORY_ROOT, stdio: 'ignore', windowsHide: true });
    ok(queryTarget.pid !== undefined && queryTarget.pid > 0, '应启动身份查询目标进程');
    await waitFor(() => processAlive(queryTarget?.pid ?? 0), 3_000, '身份查询目标进程应保持存活');
    const preload = join(work, 'identity-query-failure.cjs');
    await writeFile(
      preload,
      [
        "const childProcess = require('node:child_process');",
        "const { syncBuiltinESMExports } = require('node:module');",
        'const originalSpawn = childProcess.spawn;',
        'childProcess.spawn = function (command, ...rest) {',
        "  const name = String(command).replaceAll('\\\\', '/').split('/').pop();",
        "  if (name === 'powershell.exe' || name === 'powershell' || name === 'ps') {",
        "    throw new Error('identity query unavailable');",
        '  }',
        '  return originalSpawn.call(this, command, ...rest);',
        '};',
        'syncBuiltinESMExports();',
      ].join('\n'),
      'utf8',
    );
    const queryEnv: NodeJS.ProcessEnv = {
      ...env,
      NODE_OPTIONS: `--require=${preload}`,
      ACCEPTANCE_TEST_FAIL_IDENTITY: '1',
    };
    const queryClaim = 'identity-query-failure';
    const queryMarker = join(work, 'query-ran');
    await writeFile(
      ledgerPath(ledgerDir, queryClaim),
      `${JSON.stringify(
        {
          claim: queryClaim,
          attempts: [
            {
              attempt: 1,
              pid: queryTarget.pid,
              pidStartedAt: 'query-target-identity-126',
              startedAt,
              endedAt: null,
              exitCode: null,
              timedOut: false,
              status: 'running',
              logBasename: `${queryClaim}.attempt-1.log`,
            },
          ],
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    const queryBlocked = await invoke(queryEnv, ledgerDir, queryClaim, 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ran')",
      queryMarker,
    ]);
    equal(queryBlocked.status, 2, '启动身份查询异常时必须阻断');
    ok(queryBlocked.stderr.includes('无法核实'), '身份查询异常应说明无法核实');
    equal(await exists(queryMarker), false, '身份查询异常阻断不得启动新子命令');
    const queryLedger = await readLedger(ledgerDir, queryClaim);
    equal(queryLedger.attempts.length, 1, '身份查询异常阻断不得追加尝试');
    equal(queryLedger.attempts[0].status, 'running', '身份查询异常不得把原记录改为 interrupted');
    equal(processAlive(queryTarget.pid), true, '身份查询异常不得终止目标进程');
  } finally {
    if (unrelated !== undefined && unrelated.pid !== undefined && processAlive(unrelated.pid)) {
      unrelated.kill('SIGKILL');
    }
    if (queryTarget !== undefined && queryTarget.pid !== undefined && processAlive(queryTarget.pid)) {
      queryTarget.kill('SIGKILL');
    }
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-identity-exit-race', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-identity-exit-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'identity-exit-race';
    const targetExited = join(work, 'target-exited');
    const preload = join(work, 'identity-exit-race.cjs');
    const metaScript = [
      "const fs = require('node:fs');",
      'const wait = new Int32Array(new SharedArrayBuffer(4));',
      'const deadline = Date.now() + 5000;',
      `while (!fs.existsSync(${JSON.stringify(targetExited)})) {`,
      '  if (Date.now() > deadline) process.exit(2);',
      '  Atomics.wait(wait, 0, 0, 10);',
      '}',
      'Atomics.wait(wait, 0, 0, 250);',
      "process.stdout.write('fabricated-identity-141');",
    ].join('\n');
    await writeFile(
      preload,
      [
        "const childProcess = require('node:child_process');",
        "const { syncBuiltinESMExports } = require('node:module');",
        'const originalSpawn = childProcess.spawn;',
        'let identityQueries = 0;',
        'childProcess.spawn = function (command, args, options) {',
        "  const name = String(command).replaceAll('\\\\', '/').split('/').pop();",
        "  if (name === 'powershell.exe' || name === 'powershell' || name === 'ps') {",
        '    identityQueries += 1;',
        '    if (identityQueries === 1) return originalSpawn.call(this, command, args, options);',
        `    return originalSpawn.call(this, process.execPath, ['-e', ${JSON.stringify(metaScript)}], options);`,
        '  }',
        '  return originalSpawn.call(this, command, args, options);',
        '};',
        'syncBuiltinESMExports();',
      ].join('\n'),
      'utf8',
    );
    const queryEnv: NodeJS.ProcessEnv = { ...env, NODE_OPTIONS: `--require=${preload}` };
    const result = await invoke(queryEnv, ledgerDir, claim, 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'exited'); setTimeout(() => process.exit(0), 100)",
      targetExited,
    ]);
    equal(result.status, 0, '身份查询期间退出的快捷命令仍应正常结束');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '快捷命令应落一次尝试');
    equal(ledger.attempts[0].status, 'passed', '快捷命令应记录为通过');
    equal(ledger.attempts[0].pidStartedAt, undefined, '身份返回时子进程已退出，查询结果必须丢弃');
    const raw = await readFile(ledgerPath(ledgerDir, claim), 'utf8');
    equal(raw.includes('fabricated-identity-141'), false, '账本不得保存已退出子进程的查询身份');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-identity-capture-failure', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-identity-failure-'));
  let recordedPids: { parent: number; grandchild: number } | undefined;
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'identity-capture-failure';
    const pidsFile = join(work, 'pids.json');
    const preload = join(work, 'identity-capture-failure.cjs');
    const metaScript = [
      "const fs = require('node:fs');",
      'const wait = new Int32Array(new SharedArrayBuffer(4));',
      'const deadline = Date.now() + 5000;',
      `while (!fs.existsSync(${JSON.stringify(pidsFile)})) {`,
      '  if (Date.now() > deadline) process.exit(2);',
      '  Atomics.wait(wait, 0, 0, 10);',
      '}',
      'Atomics.wait(wait, 0, 0, 50);',
      "process.stderr.write('identity query unavailable\\n');",
      'process.exit(1);',
    ].join('\n');
    await writeFile(
      preload,
      [
        "const childProcess = require('node:child_process');",
        "const { syncBuiltinESMExports } = require('node:module');",
        'const originalSpawn = childProcess.spawn;',
        'let identityQueries = 0;',
        'childProcess.spawn = function (command, args, options) {',
        "  const name = String(command).replaceAll('\\\\', '/').split('/').pop();",
        "  if (name === 'powershell.exe' || name === 'powershell' || name === 'ps') {",
        '    identityQueries += 1;',
        '    if (identityQueries === 1) return originalSpawn.call(this, command, args, options);',
        `    return originalSpawn.call(this, process.execPath, ['-e', ${JSON.stringify(metaScript)}], options);`,
        '  }',
        '  return originalSpawn.call(this, command, args, options);',
        '};',
        'syncBuiltinESMExports();',
      ].join('\n'),
      'utf8',
    );
    const queryEnv: NodeJS.ProcessEnv = {
      ...env,
      NODE_OPTIONS: `--require=${preload}`,
      ACCEPTANCE_IDENTITY_SECRET: 'identity-secret-141',
    };
    const script = [
      "const { spawn } = require('node:child_process');",
      "const { writeFileSync } = require('node:fs');",
      "process.stderr.write('secret=' + process.env.ACCEPTANCE_IDENTITY_SECRET + '\\n');",
      "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {",
      "  stdio: ['ignore', 'inherit', 'inherit'],",
      '  windowsHide: true,',
      '});',
      'writeFileSync(process.argv[1], JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));',
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const result = await runProcessBounded(
      NODE,
      [RUNNER, '--ledger', ledgerDir, '--claim', claim, '--timeout-ms', '5000', '--', NODE, '-e', script, pidsFile],
      queryEnv,
      10_000,
    );
    const parsedPids: unknown = JSON.parse(await readFile(pidsFile, 'utf8'));
    recordedPids = parseProcessPair(parsedPids);
    ok(recordedPids !== undefined, '身份失败反例应记录进程 PID');
    equal(result.timedOut, false, '身份查询失败时运行器应有界返回');
    equal(result.status, 1, '身份查询失败应返回失败退出码');
    equal(processAlive(recordedPids.parent), false, '身份查询失败后直接子进程应已终止');
    equal(processAlive(recordedPids.grandchild), false, '身份查询失败后已持有后代应已终止');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '身份查询失败应保留一次尝试');
    equal(ledger.attempts[0].status, 'failed', '身份查询失败必须落为 failed');
    ok(ledger.attempts[0].endedAt !== null, '身份查询失败必须补 endedAt');
    const logPathValue = join(ledgerDir, ledger.attempts[0].logBasename);
    equal(await exists(logPathValue), true, '身份查询失败必须保留日志');
    const log = await readFile(logPathValue, 'utf8');
    ok(log.includes('无法核实子进程'), '身份查询失败日志应保留诊断');
    equal(log.includes('identity-secret-141'), false, '身份查询失败日志不得泄露敏感值');
    ok(log.includes('[redacted]'), '身份查询失败日志应经过既有脱敏');
  } finally {
    const pids: number[] = [];
    if (recordedPids !== undefined) {
      pids.push(recordedPids.parent, recordedPids.grandchild);
    } else {
      try {
        const parsed: unknown = JSON.parse(await readFile(join(work, 'pids.json'), 'utf8'));
        const parsedPids = parseProcessPair(parsed);
        if (parsedPids !== undefined) pids.push(parsedPids.parent, parsedPids.grandchild);
      } catch {}
    }
    for (const pid of pids) {
      if (!processAlive(pid)) continue;
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-timeout', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-timeout-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'timeout';
    const result = await invoke(env, ledgerDir, claim, 300, NODE, ['-e', 'setInterval(() => {}, 1000)']);
    equal(result.status, 1, '超时应返回失败退出码');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '超时应保留一次尝试');
    const attempt = ledger.attempts[0];
    equal(attempt.timedOut, true, '超时必须记录 timedOut');
    equal(attempt.status, 'failed', '超时不得记录为通过');
    ok(attempt.endedAt !== null, '超时记录应有结束时间');
    ok(attempt.pid !== null, '超时记录应有 PID');
    equal(processAlive(attempt.pid), false, '超时子进程应已终止');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-timeout-tree-pipes', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-timeout-tree-'));
  let recordedPids: { parent: number; grandchild: number } | undefined;
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'timeout-tree';
    const pidsFile = join(work, 'pids.json');
    const script = [
      "const { spawn } = require('node:child_process');",
      "const { writeFileSync } = require('node:fs');",
      "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {",
      "  stdio: ['ignore', 'inherit', 'inherit'],",
      "  detached: process.platform === 'win32',",
      '  windowsHide: true,',
      '});',
      'writeFileSync(process.argv[1], JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));',
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const result = await runProcessBounded(
      NODE,
      [RUNNER, '--ledger', ledgerDir, '--claim', claim, '--timeout-ms', '800', '--', NODE, '-e', script, pidsFile],
      env,
      10_000,
    );
    const parsedPids: unknown = JSON.parse(await readFile(pidsFile, 'utf8'));
    recordedPids = parseProcessPair(parsedPids);
    ok(recordedPids !== undefined, '应记录直接子进程与孙进程 PID');
    equal(result.timedOut, false, '孙进程继承 stdio 时运行器仍须在有界时间内返回');
    equal(result.status, 1, '进程树超时应返回失败退出码');
    equal(processAlive(recordedPids.parent), false, '超时后直接子进程应已终止');
    equal(processAlive(recordedPids.grandchild), false, '超时后继承 stdio 的孙进程也应已终止');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '进程树超时应保留一次尝试');
    equal(ledger.attempts[0].timedOut, true, '进程树超时必须记录 timedOut');
    equal(ledger.attempts[0].status, 'failed', '进程树超时不得记录为通过');
  } finally {
    const pids: number[] = [];
    if (recordedPids !== undefined) {
      pids.push(recordedPids.parent, recordedPids.grandchild);
    } else {
      try {
        const parsed: unknown = JSON.parse(await readFile(join(work, 'pids.json'), 'utf8'));
        const parsedPids = parseProcessPair(parsed);
        if (parsedPids !== undefined) pids.push(parsedPids.parent, parsedPids.grandchild);
      } catch {}
    }
    for (const pid of pids) {
      if (!processAlive(pid)) continue;
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-parent-exit-cleanup-unconfirmed', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-parent-exit-'));
  let recordedPids: { parent: number; grandchild: number } | undefined;
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'parent-exit';
    const pidsFile = join(work, 'pids.json');
    const script = [
      "const { spawn } = require('node:child_process');",
      "const { writeFileSync } = require('node:fs');",
      "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {",
      "  stdio: ['ignore', 'inherit', 'inherit'],",
      "  detached: process.platform === 'win32',",
      '  windowsHide: true,',
      '});',
      'writeFileSync(process.argv[1], JSON.stringify({ parent: process.pid, grandchild: grandchild.pid }));',
      'setTimeout(() => process.exit(0), 50);',
    ].join('\n');
    const result = await runProcessBounded(
      NODE,
      [RUNNER, '--ledger', ledgerDir, '--claim', claim, '--timeout-ms', '800', '--', NODE, '-e', script, pidsFile],
      env,
      10_000,
    );
    const parsedPids: unknown = JSON.parse(await readFile(pidsFile, 'utf8'));
    recordedPids = parseProcessPair(parsedPids);
    ok(recordedPids !== undefined, '父先退出反例应记录进程 PID');
    equal(result.timedOut, false, '父先退出且后代持有 stdio 时运行器仍须有界返回');
    equal(result.status, 1, '无法确认后代清理时运行器必须返回失败');
    equal(processAlive(recordedPids.parent), false, '反例中的直接父进程应已退出');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '父先退出应保留一次尝试');
    equal(ledger.attempts[0].timedOut, true, '父先退出且 stdio 未关闭应记录 timedOut');
    equal(ledger.attempts[0].status, 'failed', '父先退出应记录失败');
    ok(ledger.attempts[0].endedAt !== null, '父先退出应补 endedAt');
    const logPathValue = join(ledgerDir, ledger.attempts[0].logBasename);
    equal(await exists(logPathValue), true, '父先退出应保留日志');
    const log = await readFile(logPathValue, 'utf8');
    ok(log.includes('清理未确认'), '无法核实后代清理时日志必须明确报告清理未确认');
    ok(log.includes('verify-live --teardown'), '清理未确认日志必须指向 teardown 收尾');
  } finally {
    const pids: number[] = [];
    if (recordedPids !== undefined) {
      pids.push(recordedPids.parent, recordedPids.grandchild);
    } else {
      try {
        const parsed: unknown = JSON.parse(await readFile(join(work, 'pids.json'), 'utf8'));
        const parsedPids = parseProcessPair(parsed);
        if (parsedPids !== undefined) pids.push(parsedPids.parent, parsedPids.grandchild);
      } catch {}
    }
    for (const pid of pids) {
      if (!processAlive(pid)) continue;
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-public-entry', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-public-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const realPnpm = await resolvePnpm();
    ok(realPnpm !== undefined, '应解析到真实 pnpm');
    const ledgerDir = join(work, 'ledger');
    const claim = 'public-entry';
    const marker = join(work, 'public-ran');
    const result = await runProcess(
      realPnpm.command,
      [
        ...realPnpm.prefix,
        'acceptance:run',
        '--ledger',
        ledgerDir,
        '--claim',
        claim,
        '--timeout-ms',
        '5000',
        '--',
        NODE,
        '-e',
        "require('node:fs').writeFileSync(process.argv[1], 'ran')",
        marker,
      ],
      env,
    );
    equal(result.status, 0, `公开 pnpm 短入口应成功：${result.stderr}`);
    ok(await exists(marker), '公开入口应执行真实子命令');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '公开入口应记录一次尝试');
    equal(ledger.attempts[0].status, 'passed', '公开入口尝试应通过');
    const directMarker = join(work, 'direct-ran');
    const direct = await runProcess(
      NODE,
      [
        RUNNER,
        '--ledger',
        ledgerDir,
        '--claim',
        'public-entry-direct',
        '--timeout-ms',
        '5000',
        NODE,
        '-e',
        "require('node:fs').writeFileSync(process.argv[1], 'ran')",
        directMarker,
      ],
      env,
    );
    equal(direct.status, 0, '不带字面 -- 的非选项命令仍应被接受');
    ok(await exists(directMarker), '无字面 -- 调用应执行真实子命令');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-external-ts-esm', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-external-esm-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'external-ts-esm';
    const fixture = join(work, 'external-entry.ts');
    const marker = join(work, 'esm-marker.json');
    await writeFile(join(work, 'package.json'), JSON.stringify({ private: true }), 'utf8');
    await writeFile(
      fixture,
      [
        "import { writeFile } from 'node:fs/promises';",
        'const answer: number = await Promise.resolve(42);',
        "await writeFile(process.argv[2], JSON.stringify({ answer, url: import.meta.url }), 'utf8');",
        "console.log('external-esm-ran');",
      ].join('\n'),
      'utf8',
    );
    const counterexample = await runProcess(NODE, ['--import', 'tsx', fixture], env);
    equal(counterexample.status, 1, `仓库外 .ts 直接交给 tsx 应保留 CJS 失败反例：${counterexample.stderr}`);
    ok(
      counterexample.stderr.includes('Top-level await is currently not supported with the "cjs" output format'),
      '失败反例应命中 CJS 顶层 await 拒绝',
    );
    equal(await exists(marker), false, 'CJS 失败反例不得执行入口');
    const result = await invoke(env, ledgerDir, claim, 10_000, NODE, ['--import', 'tsx', fixture, marker]);
    equal(result.status, 0, `验收运行器应以 ESM 启动仓库外 .ts：${result.stderr}`);
    const observed: unknown = JSON.parse(await readFile(marker, 'utf8'));
    ok(isRecord(observed), '外部入口执行标记必须是对象');
    equal(observed.answer, 42, '外部入口应完成顶层 await');
    ok(typeof observed.url === 'string' && observed.url.startsWith('file:'), '外部入口应在 ESM 中提供 import.meta.url');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '外部 .ts 回归应记录一次尝试');
    const attempt = ledger.attempts[0];
    ok(attempt !== undefined, '外部 .ts 回归应保存尝试记录');
    equal(attempt.status, 'passed', '外部 .ts 回归尝试应通过');
    const log = await readFile(join(ledgerDir, attempt.logBasename), 'utf8');
    ok(log.includes('external-esm-ran'), '运行器日志应保留外部入口输出');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-orphan-log-recovery', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-orphan-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'orphan-log';
    await mkdir(ledgerDir, { recursive: true });
    const orphanBasename = `${claim}.attempt-1.log`;
    await writeFile(join(ledgerDir, orphanBasename), 'partial output\n', 'utf8');
    const dead = spawnSync(NODE, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    ok(typeof dead.pid === 'number' && dead.pid > 0, '应取得陈旧锁的死亡 PID');
    const lockDir = join(ledgerDir, `${claim}.lock.d`);
    await mkdir(lockDir, { recursive: true });
    await writeFile(
      join(lockDir, 'stale-dead.json'),
      JSON.stringify({
        pid: dead.pid,
        pidStartedAt: 'dead-identity',
        token: 'stale-lock',
        createdAt: new Date(Date.now() - 1_000).toISOString(),
      }),
      'utf8',
    );
    const recovered = await invoke(env, ledgerDir, claim, 5_000, NODE, ['-e', 'process.exit(0)']);
    equal(recovered.status, 0, '孤儿日志与死亡锁应可恢复');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 2, '孤儿日志应补记为一次尝试');
    same(
      ledger.attempts.map((entry) => entry.attempt),
      [1, 2],
      '孤儿日志与恢复尝试应连续编号',
    );
    same(
      ledger.attempts.map((entry) => entry.status),
      ['interrupted', 'passed'],
      '孤儿日志应转为 interrupted',
    );
    equal(ledger.attempts[0].logBasename, orphanBasename, '孤儿日志 basename 应保留');
    equal(ledger.attempts[0].pid, null, '孤儿日志不应伪造 PID');
    equal(ledger.attempts[0].exitCode, null, '孤儿日志不应伪造退出码');
    ok(ledger.attempts[0].endedAt !== null, '孤儿日志应补结束时间');
    same(await activeLockCandidates(lockDir), [], '锁目录不得残留活跃候选');
    const cappedDir = join(work, 'capped');
    await mkdir(cappedDir, { recursive: true });
    for (const attempt of [1, 2, 3]) {
      await writeFile(join(cappedDir, `orphan-limit.attempt-${attempt}.log`), '', 'utf8');
    }
    const marker = join(work, 'capped-ran');
    const capped = await invoke(env, cappedDir, 'orphan-limit', 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ran')",
      marker,
    ]);
    equal(capped.status, 2, '三个孤儿日志应计入三次上限');
    equal(await exists(marker), false, '孤儿日志触顶后不得启动子命令');
    const cappedLedger = await readLedger(cappedDir, 'orphan-limit');
    same(
      cappedLedger.attempts.map((entry) => entry.status),
      ['interrupted', 'interrupted', 'interrupted'],
      '三个孤儿日志都应补记为 interrupted',
    );
    same(
      cappedLedger.attempts.map((entry) => entry.attempt),
      [1, 2, 3],
      '孤儿日志编号应保留',
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-simultaneous', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-simultaneous-'));
  try {
    const env = await fakePnpmEnvironment(work);
    env.ACCEPTANCE_FAKE_PNPM_BARRIER = join(work, 'barrier');
    const ledgerDir = join(work, 'ledger');
    const claim = 'simultaneous';
    const launches = join(work, 'launches.txt');
    const script = `require('node:fs').appendFileSync(process.argv[1], process.pid + '\\n'); setTimeout(() => {}, 500)`;
    const [first, second] = await Promise.all([
      invoke(env, ledgerDir, claim, 10_000, NODE, ['-e', script, launches]),
      invoke(env, ledgerDir, claim, 10_000, NODE, ['-e', script, launches]),
    ]);
    ok(first.status !== null && second.status !== null, '两个并发进程都应正常退出');
    const statuses = [first.status, second.status].sort((left, right) => left - right);
    same(statuses, [0, 2], '并发启动应恰好一成一阻');
    const lines = (await readFile(launches, 'utf8'))
      .trim()
      .split(/\r?\n/u)
      .filter((line) => line !== '');
    equal(lines.length, 1, '并发启动只允许一个真实子进程');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '并发启动应只记录一次尝试');
    equal(ledger.attempts[0].status, 'passed', '获准的并发尝试应通过');
    same(await activeLockCandidates(join(ledgerDir, `${claim}.lock.d`)), [], '正常结束后锁目录不得有活跃候选');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-delayed-atomic-election', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-delayed-election-'));
  let pausedCandidate: Promise<ProcessResult> | undefined;
  let pausedLedger: Promise<ProcessResult> | undefined;
  let candidateRelease: string | undefined;
  let ledgerRelease: string | undefined;
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'delayed-election';
    const preload = join(work, 'pause-election.cjs');
    await writeFile(
      preload,
      [
        "const fs = require('node:fs');",
        "const fsPromises = require('node:fs/promises');",
        "const { syncBuiltinESMExports } = require('node:module');",
        'const originalRename = fsPromises.rename;',
        'const kind = process.env.ACCEPTANCE_TEST_PAUSE_KIND;',
        "const claim = process.env.ACCEPTANCE_TEST_CLAIM || '';",
        "const normalize = (value) => String(value).replaceAll('\\\\', '/');",
        'fsPromises.rename = async function (from, to) {',
        '  if (kind) {',
        '    const target = normalize(to);',
        "    const shouldPause = kind === 'candidate'",
        "      ? target.endsWith('.json') && target.includes('/' + claim + '.lock.d/')",
        "      : target.endsWith('/' + claim + '.json');",
        '    if (shouldPause) {',
        "      fs.writeFileSync(process.env.ACCEPTANCE_TEST_PAUSE_MARKER, 'paused');",
        '      const wait = new Int32Array(new SharedArrayBuffer(4));',
        '      while (!fs.existsSync(process.env.ACCEPTANCE_TEST_RELEASE_MARKER)) {',
        '        Atomics.wait(wait, 0, 0, 10);',
        '      }',
        '    }',
        '  }',
        '  return originalRename(from, to);',
        '};',
        'syncBuiltinESMExports();',
      ].join('\n'),
      'utf8',
    );
    const candidatePaused = join(work, 'candidate-paused');
    candidateRelease = join(work, 'candidate-release');
    const ledgerPaused = join(work, 'ledger-paused');
    ledgerRelease = join(work, 'ledger-release');
    const firstEnv: NodeJS.ProcessEnv = {
      ...env,
      NODE_OPTIONS: `--require=${preload}`,
      ACCEPTANCE_TEST_PAUSE_KIND: 'candidate',
      ACCEPTANCE_TEST_CLAIM: claim,
      ACCEPTANCE_TEST_PAUSE_MARKER: candidatePaused,
      ACCEPTANCE_TEST_RELEASE_MARKER: candidateRelease,
    };
    const secondEnv: NodeJS.ProcessEnv = {
      ...env,
      NODE_OPTIONS: `--require=${preload}`,
      ACCEPTANCE_TEST_PAUSE_KIND: 'ledger',
      ACCEPTANCE_TEST_CLAIM: claim,
      ACCEPTANCE_TEST_PAUSE_MARKER: ledgerPaused,
      ACCEPTANCE_TEST_RELEASE_MARKER: ledgerRelease,
    };
    const launches = join(work, 'launches.txt');
    const script = `require('node:fs').appendFileSync(process.argv[1], process.pid + '\\n'); setTimeout(() => {}, 1_200)`;
    pausedCandidate = invoke(firstEnv, ledgerDir, claim, 10_000, NODE, ['-e', script, launches]);
    await waitFor(() => exists(candidatePaused), 5_000, '较早候选应在发布前暂停');
    pausedLedger = invoke(secondEnv, ledgerDir, claim, 10_000, NODE, ['-e', script, launches]);
    await waitFor(
      async () => {
        if (!(await exists(ledgerPaused)) || !(await exists(launches))) return false;
        return (await readFile(launches, 'utf8')).trim() !== '';
      },
      5_000,
      '获准候选应在写入 running 账本前暂停且子进程已 started',
    );
    await writeFile(candidateRelease, 'go', 'utf8');
    const delayedResult = await withTimeout(pausedCandidate, 5_000, '延迟候选未在有界时间内返回');
    await writeFile(ledgerRelease, 'go', 'utf8');
    const electedResult = await withTimeout(pausedLedger, 7_000, '获准候选未在有界时间内返回');
    equal(delayedResult.status, 2, '延迟出现的更早候选不得抢占已取得的原子 owner');
    equal(electedResult.status, 0, '已取得原子 owner 的候选应正常完成');
    const lines = (await readFile(launches, 'utf8'))
      .trim()
      .split(/\r?\n/u)
      .filter((line) => line !== '');
    equal(lines.length, 1, '延迟候选竞争期间只允许一个真实子进程');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '延迟候选竞争应只记录一次尝试');
    equal(ledger.attempts[0].status, 'passed', '唯一获准尝试应通过');
    same(await activeLockCandidates(join(ledgerDir, `${claim}.lock.d`)), [], '结束时锁目录不得残留活跃候选');
  } finally {
    if (candidateRelease !== undefined) await writeFile(candidateRelease, 'go', 'utf8').catch(() => undefined);
    if (ledgerRelease !== undefined) await writeFile(ledgerRelease, 'go', 'utf8').catch(() => undefined);
    if (pausedCandidate !== undefined) await pausedCandidate.catch(() => undefined);
    if (pausedLedger !== undefined) await pausedLedger.catch(() => undefined);
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-owner-authoritative', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-owner-authority-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'owner-authority';
    const lockDir = join(ledgerDir, `${claim}.lock.d`);
    await mkdir(lockDir, { recursive: true });
    const legacyIdentity = await processStartedAt(process.pid);
    ok(legacyIdentity !== undefined && legacyIdentity !== '', '应取得旧候选的启动身份');
    await writeFile(
      join(lockDir, 'legacy-earlier.json'),
      JSON.stringify({
        pid: process.pid,
        pidStartedAt: legacyIdentity,
        token: 'legacy-earlier',
        createdAt: new Date(Date.now() - 1_000).toISOString(),
      }),
      'utf8',
    );
    const marker = join(work, 'owner-ran');
    const result = await invoke(env, ledgerDir, claim, 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ran')",
      marker,
    ]);
    equal(result.status, 0, '取得原子 owner 后不得被旧时间戳候选二次否决');
    ok(await exists(marker), '原子 owner 唯一权威时受权命令应执行');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '原子 owner 唯一权威时只记录一次尝试');
    equal(ledger.attempts[0].status, 'passed', '原子 owner 唯一权威时尝试应通过');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-reclaim-marker-recovery', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-reclaim-marker-'));
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'reclaim-marker';
    const lockDir = join(ledgerDir, `${claim}.lock.d`);
    await mkdir(lockDir, { recursive: true });
    const dead = spawnSync(NODE, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    ok(typeof dead.pid === 'number' && dead.pid > 0, '应取得死亡 owner 的 PID');
    const ownerToken = 'dead-owner-token';
    const createdAt = new Date(Date.now() - 1_000).toISOString();
    await writeFile(
      join(lockDir, 'owner'),
      JSON.stringify({ pid: dead.pid, pidStartedAt: 'dead-owner-identity', token: ownerToken, createdAt }),
      'utf8',
    );
    const reclaimSuffix = createHash('sha256').update(ownerToken).digest('hex');
    const staleReclaim = join(lockDir, `.reclaim-${reclaimSuffix}`);
    await writeFile(
      staleReclaim,
      JSON.stringify({
        pid: dead.pid,
        pidStartedAt: 'dead-reclaim-identity',
        token: 'dead-reclaim-token',
        createdAt,
      }),
      'utf8',
    );
    const marker = join(work, 'recovered-ran');
    const recovered = await invoke(env, ledgerDir, claim, 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ran')",
      marker,
    ]);
    equal(recovered.status, 0, '死亡 reclaim marker 应可恢复并取得 owner');
    ok(await exists(marker), 'reclaim marker 恢复后命令应执行');
    equal(await exists(staleReclaim), false, '回收完成后不得残留旧 reclaim marker');
    const recoveredLedger = await readLedger(ledgerDir, claim);
    equal(recoveredLedger.attempts[0]?.status, 'passed', 'reclaim marker 恢复后尝试应通过');

    const activeDir = join(work, 'active-ledger');
    const activeClaim = 'active-reclaim-marker';
    const activeLockDir = join(activeDir, `${activeClaim}.lock.d`);
    await mkdir(activeLockDir, { recursive: true });
    const activeOwnerToken = 'active-dead-owner-token';
    await writeFile(
      join(activeLockDir, 'owner'),
      JSON.stringify({
        pid: dead.pid,
        pidStartedAt: 'dead-owner-identity',
        token: activeOwnerToken,
        createdAt,
      }),
      'utf8',
    );
    const activeIdentity = await processStartedAt(process.pid);
    ok(activeIdentity !== undefined && activeIdentity !== '', '应取得活动 reclaim marker 的启动身份');
    const activeReclaim = join(activeLockDir, `.reclaim-${createHash('sha256').update(activeOwnerToken).digest('hex')}`);
    await writeFile(
      activeReclaim,
      JSON.stringify({
        pid: process.pid,
        pidStartedAt: activeIdentity,
        token: 'active-reclaim-token',
        createdAt: new Date().toISOString(),
      }),
      'utf8',
    );
    const activeMarker = join(work, 'active-ran');
    const active = await invoke(env, activeDir, activeClaim, 5_000, NODE, [
      '-e',
      "require('node:fs').writeFileSync(process.argv[1], 'ran')",
      activeMarker,
    ]);
    equal(active.status, 2, '活动 reclaim marker 应阻断并发回收');
    equal(await exists(activeMarker), false, '活动 reclaim marker 阻断时不得执行命令');
    equal(await exists(activeReclaim), true, '活动 reclaim marker 不得被误删');
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-concurrent-reclaim', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-concurrent-reclaim-'));
  let unrelated: ReturnType<typeof spawn> | undefined;
  let pendingFirst: Promise<ProcessResult> | undefined;
  let pendingSecond: Promise<ProcessResult> | undefined;
  const releaseFiles: string[] = [];
  try {
    const env = await fakePnpmEnvironment(work);
    const ledgerDir = join(work, 'ledger');
    const claim = 'concurrent-reclaim';
    const lockDir = join(ledgerDir, `${claim}.lock.d`);
    await mkdir(lockDir, { recursive: true });
    unrelated = spawn(NODE, ['-e', 'setInterval(() => {}, 1000)'], { cwd: REPOSITORY_ROOT, stdio: 'ignore', windowsHide: true });
    const unrelatedPid = unrelated.pid;
    ok(unrelatedPid !== undefined && unrelatedPid > 0, '应启动用于构造 PID 复用的无关存活进程');
    await waitFor(() => processAlive(unrelatedPid), 3_000, '无关进程应保持存活');
    const ownerToken = 'stale-owner';
    const reclaimToken = 'stale-reclaim';
    const createdAt = new Date(Date.now() - 1_000).toISOString();
    await writeFile(
      join(lockDir, 'owner'),
      JSON.stringify({ pid: unrelatedPid, pidStartedAt: 'stale-owner-identity-141', token: ownerToken, createdAt }),
      'utf8',
    );
    const reclaimPath = join(lockDir, `.reclaim-${createHash('sha256').update(ownerToken).digest('hex')}`);
    await writeFile(
      reclaimPath,
      JSON.stringify({ pid: unrelatedPid, pidStartedAt: 'stale-reclaim-identity-141', token: reclaimToken, createdAt }),
      'utf8',
    );
    const preload = join(work, 'pause-identity-query.cjs');
    await writeFile(
      preload,
      [
        "const childProcess = require('node:child_process');",
        "const fs = require('node:fs');",
        "const { syncBuiltinESMExports } = require('node:module');",
        'const originalSpawn = childProcess.spawn;',
        'let identityQueries = 0;',
        "const targetPid = Number(process.env.ACCEPTANCE_TEST_TARGET_PID || '0');",
        "const pauses = new Set(String(process.env.ACCEPTANCE_TEST_PAUSE_QUERIES || '').split(',').filter((part) => part !== '').map(Number));",
        "const pausePrefix = process.env.ACCEPTANCE_TEST_PAUSE_PREFIX || '';",
        'childProcess.spawn = function (command, args, options) {',
        "  const name = String(command).replaceAll('\\\\', '/').split('/').pop();",
        '  const spawnArgs = Array.isArray(args) ? args.map(String) : [];',
        "  if (name === 'powershell.exe' || name === 'powershell' || name === 'ps') {",
        "    const text = spawnArgs.join(' ');",
        '    let queriedPid = 0;',
        '    const match = /Get-Process -Id (\\d+)/u.exec(text);',
        '    if (match !== null) queriedPid = Number(match[1]);',
        "    else if (name === 'ps') {",
        "      const index = spawnArgs.indexOf('-p');",
        '      if (index >= 0) queriedPid = Number(spawnArgs[index + 1]);',
        '    }',
        '    if (queriedPid === targetPid && targetPid > 0) {',
        '      identityQueries += 1;',
        '      if (pauses.has(identityQueries)) {',
        "        fs.writeFileSync(`${pausePrefix}-${identityQueries}.paused`, 'paused');",
        '        const wait = new Int32Array(new SharedArrayBuffer(4));',
        '        const deadline = Date.now() + 30000;',
        '        while (!fs.existsSync(`${pausePrefix}-${identityQueries}.release`)) {',
        "          if (Date.now() > deadline) throw new Error('identity query pause timed out');",
        '          Atomics.wait(wait, 0, 0, 10);',
        '        }',
        '      }',
        '    }',
        '  }',
        '  return originalSpawn.call(this, command, args, options);',
        '};',
        'syncBuiltinESMExports();',
      ].join('\n'),
      'utf8',
    );
    const pauseRoot = join(work, 'pause');
    await mkdir(pauseRoot, { recursive: true });
    const firstPrefix = join(pauseRoot, 'first');
    const secondPrefix = join(pauseRoot, 'second');
    releaseFiles.push(`${firstPrefix}-2.release`, `${firstPrefix}-4.release`, `${secondPrefix}-2.release`);
    const pauseEnv = (prefix: string, queries: string): NodeJS.ProcessEnv => ({
      ...env,
      NODE_OPTIONS: `--require=${preload}`,
      ACCEPTANCE_TEST_TARGET_PID: String(unrelatedPid),
      ACCEPTANCE_TEST_PAUSE_QUERIES: queries,
      ACCEPTANCE_TEST_PAUSE_PREFIX: prefix,
    });
    const launches = join(work, 'launches.txt');
    const script = `require('node:fs').appendFileSync(process.argv[1], process.pid + '\\n'); setTimeout(() => {}, 150)`;
    pendingFirst = invoke(pauseEnv(firstPrefix, '2,4'), ledgerDir, claim, 10_000, NODE, ['-e', script, launches]);
    pendingSecond = invoke(pauseEnv(secondPrefix, '2'), ledgerDir, claim, 10_000, NODE, ['-e', script, launches]);
    await waitFor(() => exists(`${firstPrefix}-2.paused`), 15_000, '第一个恢复者应在陈旧 reclaim marker 身份查询处暂停');
    await waitFor(() => exists(`${secondPrefix}-2.paused`), 15_000, '第二个恢复者应在陈旧 reclaim marker 身份查询处暂停');
    await writeFile(`${firstPrefix}-2.release`, 'go', 'utf8');
    await waitFor(() => exists(`${firstPrefix}-4.paused`), 15_000, '第一个恢复者应在持有活动 reclaim marker 后暂停');
    const activeMarkerRaw: unknown = JSON.parse(await readFile(reclaimPath, 'utf8'));
    const activeMarker = lockCandidateOf(activeMarkerRaw);
    ok(activeMarker !== undefined, '第一个恢复者应发布活动 reclaim marker');
    equal(activeMarker.token !== reclaimToken, true, '活动 reclaim marker 应属于第一个恢复者');
    const ownerBeforeSecondRaw: unknown = JSON.parse(await readFile(join(lockDir, 'owner'), 'utf8'));
    const ownerBeforeSecond = lockCandidateOf(ownerBeforeSecondRaw);
    ok(ownerBeforeSecond !== undefined, '回收完成前应保留陈旧 owner');
    equal(ownerBeforeSecond.token, ownerToken, '陈旧 owner 的 token 在回收前不得改变');
    await writeFile(`${secondPrefix}-2.release`, 'go', 'utf8');
    const secondResult = await withTimeout(pendingSecond, 20_000, '第二个恢复者应在有界时间内返回');
    pendingSecond = undefined;
    equal(secondResult.status, 2, '活动 reclaim marker 存在时后到恢复者必须退出 2');
    ok(secondResult.stderr.includes('blocked'), '后到恢复者应报告 blocked');
    const markerAfterSecondRaw: unknown = JSON.parse(await readFile(reclaimPath, 'utf8'));
    const markerAfterSecond = lockCandidateOf(markerAfterSecondRaw);
    ok(markerAfterSecond !== undefined, '后到恢复者不得删除活动 reclaim marker');
    equal(markerAfterSecond.token, activeMarker.token, '后到恢复者不得替换活动 reclaim marker');
    const ownerAfterSecondRaw: unknown = JSON.parse(await readFile(join(lockDir, 'owner'), 'utf8'));
    const ownerAfterSecond = lockCandidateOf(ownerAfterSecondRaw);
    ok(ownerAfterSecond !== undefined, '后到恢复者不得改写或删除 owner');
    equal(ownerAfterSecond.token, ownerToken, '后到恢复者不得删除他人仍待回收的 owner');
    equal(await exists(launches), false, '后到恢复者被阻断前不得启动子进程');
    await writeFile(`${firstPrefix}-4.release`, 'go', 'utf8');
    const firstResult = await withTimeout(pendingFirst, 20_000, '获准恢复者应在有界时间内返回');
    pendingFirst = undefined;
    equal(firstResult.status, 0, `获准恢复者应正常完成：${firstResult.stderr}`);
    const lines = (await readFile(launches, 'utf8'))
      .trim()
      .split(/\r?\n/u)
      .filter((line) => line !== '');
    equal(lines.length, 1, '并发回收交错期间只允许一个真实子进程');
    const ledger = await readLedger(ledgerDir, claim);
    equal(ledger.attempts.length, 1, '并发回收交错应只记录一次尝试');
    equal(ledger.attempts[0].status, 'passed', '唯一获准尝试应通过');
    same(await activeLockCandidates(lockDir), [], '结束时锁目录不得残留活跃候选');
    same((await readdir(lockDir)).sort(), [], '结束时锁目录不得残留隔离文件');
    equal(processAlive(unrelatedPid), true, '恢复过程不得终止无关存活进程');
  } finally {
    for (const release of releaseFiles) {
      await writeFile(release, 'go', 'utf8').catch(() => undefined);
    }
    if (pendingFirst !== undefined) await withTimeout(pendingFirst, 10_000, '清理时等待第一个恢复者').catch(() => undefined);
    if (pendingSecond !== undefined) await withTimeout(pendingSecond, 10_000, '清理时等待第二个恢复者').catch(() => undefined);
    if (unrelated !== undefined && unrelated.pid !== undefined && processAlive(unrelated.pid)) {
      unrelated.kill('SIGKILL');
    }
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-dead-candidate-election', async () => {
  const work = await mkdtemp(join(tmpdir(), 'dsh-acceptance-dead-election-'));
  try {
    const env = await fakePnpmEnvironment(work);
    for (let round = 0; round < 3; round += 1) {
      const roundRoot = join(work, `round-${round}`);
      await mkdir(roundRoot, { recursive: true });
      const roundEnv: NodeJS.ProcessEnv = {
        ...env,
        ACCEPTANCE_FAKE_PNPM_BARRIER: join(roundRoot, 'barrier'),
      };
      const ledgerDir = join(roundRoot, 'ledger');
      const claim = `dead-election-${round}`;
      const lockDir = join(ledgerDir, `${claim}.lock.d`);
      await mkdir(lockDir, { recursive: true });
      const dead = spawnSync(NODE, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
      ok(typeof dead.pid === 'number' && dead.pid > 0, '应取得死亡候选的 PID');
      await writeFile(
        join(lockDir, 'stale-dead.json'),
        JSON.stringify({
          pid: dead.pid,
          pidStartedAt: 'dead-identity',
          token: 'stale-dead',
          createdAt: new Date(Date.now() - 1_000).toISOString(),
        }),
        'utf8',
      );
      const launches = join(roundRoot, 'launches.txt');
      const release = join(roundRoot, 'release');
      const durations = join(roundRoot, 'durations.txt');
      const script = [
        "const fs = require('node:fs');",
        'const started = Date.now();',
        "fs.appendFileSync(process.argv[1], process.pid + '\\n');",
        'const wait = new Int32Array(new SharedArrayBuffer(4));',
        'while (!fs.existsSync(process.argv[2]) && Date.now() - started < 18000) {',
        '  Atomics.wait(wait, 0, 0, 10);',
        '}',
        "fs.appendFileSync(process.argv[3], Date.now() - started + '\\n');",
        'if (!fs.existsSync(process.argv[2])) process.exit(3);',
      ].join(' ');
      const first = invoke(roundEnv, ledgerDir, claim, 20_000, NODE, ['-e', script, launches, release, durations]);
      const second = invoke(roundEnv, ledgerDir, claim, 20_000, NODE, ['-e', script, launches, release, durations]);
      try {
        const observed = await withTimeout(
          Promise.race<RaceProcessOutcome>([
            first.then((result): RaceProcessOutcome => ({ source: 'first', result })),
            second.then((result): RaceProcessOutcome => ({ source: 'second', result })),
          ]),
          26_000,
          '双进程选举观察必须明确有界',
        );
        ok(observed.result.status === 2, `被拒绝候选必须先于赢家正常结束：${observed.result.stderr}`);
        await waitFor(
          async () => {
            if (!(await exists(launches))) return false;
            return (await readFile(launches, 'utf8')).trim() !== '';
          },
          20_000,
          '获准候选的真实子进程必须先写入启动记录',
        );
        await delay(700);
        await writeFile(release, 'go', 'utf8');
        const winner = observed.source === 'first' ? second : first;
        const winnerResult = await withTimeout(winner, 15_000, '获准候选被释放后应在有界时间内结束');
        const loserResult = observed.result;
        const loserStatus = loserResult.status;
        const winnerStatus = winnerResult.status;
        ok(loserStatus !== null && winnerStatus !== null, '双进程都应正常退出');
        same(
          [loserStatus, winnerStatus].sort((left, right) => left - right),
          [0, 2],
          '死亡候选存在时应恰好一成一阻',
        );
        const lines = (await readFile(launches, 'utf8'))
          .trim()
          .split(/\r?\n/u)
          .filter((line) => line !== '');
        equal(lines.length, 1, '死亡候选清理时仍只允许一个真实子进程');
        const durationsText = (await readFile(durations, 'utf8'))
          .trim()
          .split(/\r?\n/u)
          .filter((line) => line !== '');
        equal(durationsText.length, 1, '获准候选应记录一次确定等待时长');
        ok(Number(durationsText[0]) > 500, '获准候选必须在被拒候选之后存活超过原固定驻留时间');
        const ledger = await readLedger(ledgerDir, claim);
        equal(ledger.attempts.length, 1, '双进程启动应只记录一次尝试');
        equal(ledger.attempts[0].status, 'passed', '获准尝试应通过');
        same(await activeLockCandidates(lockDir), [], '锁目录不得残留活跃候选');
      } finally {
        await writeFile(release, 'go', 'utf8').catch(() => undefined);
        await Promise.all([
          withTimeout(first, 25_000, '清理时等待第一个候选').catch(() => undefined),
          withTimeout(second, 25_000, '清理时等待第二个候选').catch(() => undefined),
        ]);
      }
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

registry.invariant('acceptance-run-provider-order', () => {
  const known: ReadonlySet<string> = new Set<string>(PROVIDER_IDS);
  const checkOrder = (capability: string, order: readonly string[], allowed: ReadonlySet<string>): void => {
    ok(order.length > 0, `${capability} 默认顺序不能为空`);
    for (const id of order) {
      ok(allowed.has(id), `${capability} 顺序包含未知 provider id：${id}`);
    }
  };
  checkOrder('chineseSearchOrder', DEFAULT_SEARCH_ORDERS.chineseSearchOrder, known);
  checkOrder('defaultSearchOrder', DEFAULT_SEARCH_ORDERS.defaultSearchOrder, known);
  checkOrder('fetchOrder', DEFAULT_SEARCH_ORDERS.fetchOrder, known);
  checkOrder('cleanFetchOrder', DEFAULT_SEARCH_ORDERS.cleanFetchOrder, known);
  checkOrder('search', ACTIVE_SEARCH_PROVIDER_IDS, known);
  checkOrder('fetch', ACTIVE_FETCH_PROVIDER_IDS, known);
  checkOrder('cloud-fetch', ACTIVE_CLOUD_FETCH_PROVIDER_IDS, known);
  let rejectedUnknown = false;
  try {
    checkOrder('counterexample', [...ACTIVE_SEARCH_PROVIDER_IDS, 'unknown-provider-126'], known);
  } catch (error) {
    rejectedUnknown = error instanceof Error && error.message.includes('unknown-provider-126');
  }
  ok(rejectedUnknown, '未知 provider id 必须触发失败');
});

await runChecks(registry.asEntries(), { failure: 'full', failStream: 'error' });
