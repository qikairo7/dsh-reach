#!/usr/bin/env node

import { createHash, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { link, mkdir, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { claimOf, processStartedAt, redact, resolvePnpm, runCapture } from './verify-live/shared.ts';

const MAX_ATTEMPTS = 3;
const COMMAND_TIMEOUT_MS = 300_000;
const PREFLIGHT_TIMEOUT_MS = 900_000;
const CLOSE_GRACE_MS = 1_000;
const TERMINATION_COMMAND_TIMEOUT_MS = 5_000;
const OWNER_FILENAME = 'owner';
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXTERNAL_ESM_ENTRY_ENV = 'DSH_REACH_ACCEPTANCE_ESM_ENTRY';
const EXTERNAL_ESM_HOOK = `data:text/javascript,${encodeURIComponent(
  [
    "import { registerHooks } from 'node:module';",
    `const entry = process.env[${JSON.stringify(EXTERNAL_ESM_ENTRY_ENV)}];`,
    "registerHooks({ resolve(specifier, context, nextResolve) { const resolved = nextResolve(specifier, context); return resolved.url === entry ? { ...resolved, format: 'module' } : resolved; } });",
  ].join('\n'),
)}`;

type AttemptStatus = 'running' | 'passed' | 'failed' | 'interrupted';

interface AttemptRecord {
  attempt: number;
  pid: number | null;
  pidStartedAt?: string;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  timedOut: boolean;
  status: AttemptStatus;
  logBasename: string;
}

interface ClaimLedger {
  claim: string;
  attempts: AttemptRecord[];
}

interface ParsedArguments {
  ledger: string;
  claim: string;
  timeoutMs: number;
  command: string;
  args: string[];
}

interface ChildResult {
  exitCode: number;
  timedOut: boolean;
  output: string;
}

interface ChildObservation {
  result: Promise<ChildResult>;
  cancel: () => void;
  snapshot: () => string;
}

type CapturedIdentity = { ok: true; startedAt: string | undefined } | { ok: false; error: unknown };

interface QuietCommandResult {
  code: number | null;
}

interface TerminationResult {
  confirmed: boolean;
  note?: string;
}

interface PreparedLaunch {
  args: string[];
  env: NodeJS.ProcessEnv;
}

class UsageError extends Error {}
class BlockedError extends Error {}

function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'string') return undefined;
  return error.code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAttemptStatus(value: unknown): value is AttemptStatus {
  return value === 'running' || value === 'passed' || value === 'failed' || value === 'interrupted';
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function isNodeCommand(command: string): boolean {
  const name = basename(command).toLowerCase();
  return name === 'node' || name === 'node.exe';
}

function hasTsxImport(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if ((argument === '--import' && args[index + 1] === 'tsx') || argument === '--import=tsx') return true;
  }
  return false;
}

async function prepareLaunch(command: string, args: readonly string[], env: NodeJS.ProcessEnv, cwd: string): Promise<PreparedLaunch> {
  if (!isNodeCommand(command) || !hasTsxImport(args)) return { args: [...args], env };
  const repository = await realpath(REPOSITORY_ROOT);
  for (const argument of args) {
    if (argument.startsWith('-')) continue;
    const extension = extname(argument).toLowerCase();
    if (extension !== '.ts' && extension !== '.tsx') continue;
    const candidate = isAbsolute(argument) ? argument : resolve(cwd, argument);
    let entry: string;
    try {
      entry = await realpath(candidate);
    } catch {
      continue;
    }
    if (isInside(repository, entry)) continue;
    return {
      args: ['--import', EXTERNAL_ESM_HOOK, ...args],
      env: { ...env, [EXTERNAL_ESM_ENTRY_ENV]: pathToFileURL(entry).href },
    };
  }
  return { args: [...args], env };
}

async function canonicalPotentialPath(target: string): Promise<string> {
  const resolved = resolve(target);
  let current = resolved;
  const suffix: string[] = [];
  while (current !== dirname(current)) {
    try {
      return join(await realpath(current), ...suffix.reverse());
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
      suffix.push(basename(current));
      current = dirname(current);
    }
  }
  return resolved;
}

async function assertExternalLedger(target: string): Promise<string> {
  const repository = await realpath(REPOSITORY_ROOT);
  const candidate = await canonicalPotentialPath(target);
  if (isInside(repository, candidate)) {
    throw new UsageError('--ledger 必须位于仓库外');
  }
  return resolve(target);
}

function parseArguments(argv: readonly string[]): ParsedArguments {
  let ledger: string | undefined;
  let rawClaim: string | undefined;
  let rawTimeout: string | undefined;
  let index = 0;
  while (index < argv.length) {
    const argument = argv[index];
    if (argument === '--') {
      index += 1;
      break;
    }
    if (argument === '--ledger' || argument === '--claim' || argument === '--timeout-ms') {
      const value = argv[index + 1];
      if (value === undefined || value === '') throw new UsageError(`${argument} 缺少值`);
      if (argument === '--ledger') {
        if (ledger !== undefined) throw new UsageError('--ledger 只能指定一次');
        ledger = value;
      } else if (argument === '--claim') {
        if (rawClaim !== undefined) throw new UsageError('--claim 只能指定一次');
        rawClaim = value;
      } else {
        if (rawTimeout !== undefined) throw new UsageError('--timeout-ms 只能指定一次');
        rawTimeout = value;
      }
      index += 2;
      continue;
    }
    if (argument.startsWith('-')) throw new UsageError(`不支持的参数：${argument}`);
    break;
  }
  if (ledger === undefined) throw new UsageError('缺少 --ledger');
  if (rawClaim === undefined) throw new UsageError('缺少 --claim');
  if (rawTimeout === undefined) throw new UsageError('缺少 --timeout-ms');
  if (index >= argv.length) throw new UsageError('-- 后缺少可执行文件');
  if (!/^[1-9][0-9]*$/u.test(rawTimeout)) throw new UsageError('--timeout-ms 必须是正整数');
  const timeoutMs = Number(rawTimeout);
  if (!Number.isSafeInteger(timeoutMs)) throw new UsageError('--timeout-ms 超出安全整数范围');
  let claim: string;
  try {
    claim = claimOf(rawClaim, '');
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
  return {
    ledger,
    claim,
    timeoutMs,
    command: argv[index],
    args: argv.slice(index + 1),
  };
}

function parseLedger(value: unknown, claim: string): ClaimLedger {
  if (!isRecord(value) || value.claim !== claim || !Array.isArray(value.attempts)) {
    throw new Error('账本格式无效或主张不匹配');
  }
  const attempts: AttemptRecord[] = [];
  for (const entry of value.attempts) {
    if (!isRecord(entry)) throw new Error('账本尝试记录格式无效');
    const { attempt, pid, pidStartedAt, startedAt, endedAt, exitCode, timedOut, status, logBasename } = entry;
    if (
      typeof attempt !== 'number' ||
      !Number.isSafeInteger(attempt) ||
      attempt <= 0 ||
      (pid !== null && (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0)) ||
      (pidStartedAt !== undefined && (typeof pidStartedAt !== 'string' || pidStartedAt === '' || pidStartedAt.length > 128)) ||
      typeof startedAt !== 'string' ||
      (endedAt !== null && typeof endedAt !== 'string') ||
      (exitCode !== null && (typeof exitCode !== 'number' || !Number.isInteger(exitCode))) ||
      typeof timedOut !== 'boolean' ||
      !isAttemptStatus(status) ||
      typeof logBasename !== 'string' ||
      basename(logBasename) !== logBasename ||
      logBasename === ''
    ) {
      throw new Error('账本尝试记录格式无效');
    }
    const record: AttemptRecord = {
      attempt,
      pid,
      startedAt,
      endedAt,
      exitCode,
      timedOut,
      status,
      logBasename,
    };
    if (typeof pidStartedAt === 'string') record.pidStartedAt = pidStartedAt;
    attempts.push(record);
  }
  return { claim, attempts };
}

async function readLedger(path: string, claim: string): Promise<ClaimLedger> {
  try {
    const raw = await readFile(path, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return parseLedger(parsed, claim);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { claim, attempts: [] };
    throw error;
  }
}

async function unlinkQuietly(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    return;
  }
}

async function writeLedger(path: string, ledger: ClaimLedger): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(ledger, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    await rename(temporary, path);
  } catch (error) {
    await unlinkQuietly(temporary);
    throw error;
  }
}

function processAlive(pid: number | null): boolean {
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) !== 'ESRCH';
  }
}

async function listAttemptLogs(ledgerDir: string, claim: string): Promise<Map<number, string>> {
  const logs = new Map<number, string>();
  let entries;
  try {
    entries = await readdir(ledgerDir, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return logs;
    throw error;
  }
  const prefix = `${claim}.attempt-`;
  const suffix = '.log';
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (!name.startsWith(prefix) || !name.endsWith(suffix)) continue;
    const raw = name.slice(prefix.length, name.length - suffix.length);
    if (!/^[1-9][0-9]*$/u.test(raw)) continue;
    const attempt = Number(raw);
    if (!Number.isSafeInteger(attempt)) continue;
    logs.set(attempt, name);
  }
  return logs;
}

function attemptsExhausted(numbers: readonly number[]): boolean {
  return numbers.length >= MAX_ATTEMPTS || (numbers.length > 0 && Math.max(...numbers) >= MAX_ATTEMPTS);
}

function reconcileOrphanLogs(ledger: ClaimLedger, logs: ReadonlyMap<number, string>): boolean {
  const existing = new Set(ledger.attempts.map((record) => record.attempt));
  const now = new Date().toISOString();
  let changed = false;
  for (const [attempt, logBasename] of logs) {
    if (existing.has(attempt)) continue;
    ledger.attempts.push({
      attempt,
      pid: null,
      startedAt: now,
      endedAt: now,
      exitCode: null,
      timedOut: false,
      status: 'interrupted',
      logBasename,
    });
    changed = true;
  }
  if (changed) ledger.attempts.sort((left, right) => left.attempt - right.attempt);
  return changed;
}

async function runningRecordBlockedReason(record: AttemptRecord, claim: string): Promise<string | undefined> {
  if (record.pid === null) return undefined;
  if (record.pidStartedAt === undefined) {
    return processAlive(record.pid) ? `${claim} 仍有运行中的进程 ${record.pid}（缺少启动身份）` : undefined;
  }
  let actualStartedAt: string | undefined;
  try {
    actualStartedAt = await processStartedAt(record.pid);
  } catch (error) {
    return `无法核实 ${claim} 的运行中进程 ${record.pid} 启动身份：${errorMessage(error)}`;
  }
  if (actualStartedAt === undefined || actualStartedAt !== record.pidStartedAt) return undefined;
  return `${claim} 仍有运行中的进程 ${record.pid}`;
}

async function readOnlyBlockedReason(ledgerDir: string, ledgerPath: string, claim: string): Promise<string | undefined> {
  const ledger = await readLedger(ledgerPath, claim);
  for (const record of ledger.attempts) {
    if (record.status !== 'running') continue;
    const reason = await runningRecordBlockedReason(record, claim);
    if (reason !== undefined) return reason;
  }
  if (attemptsExhausted(ledger.attempts.map((record) => record.attempt))) {
    return `${claim} 已达到 ${MAX_ATTEMPTS} 次尝试上限`;
  }
  return undefined;
}

interface ClaimLockCandidate {
  pid: number;
  pidStartedAt: string;
  token: string;
  createdAt: string;
}

interface ClaimLock {
  release: () => Promise<void>;
  verify: () => Promise<void>;
}

function isClaimLockCandidate(value: unknown): value is ClaimLockCandidate {
  return (
    isRecord(value) &&
    typeof value.pid === 'number' &&
    Number.isSafeInteger(value.pid) &&
    value.pid > 0 &&
    typeof value.pidStartedAt === 'string' &&
    value.pidStartedAt !== '' &&
    typeof value.token === 'string' &&
    value.token !== '' &&
    typeof value.createdAt === 'string' &&
    value.createdAt !== '' &&
    Number.isFinite(Date.parse(value.createdAt))
  );
}

async function readOwnerCandidate(ownerPath: string): Promise<ClaimLockCandidate | 'missing' | 'invalid'> {
  let raw: string;
  try {
    raw = await readFile(ownerPath, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return 'missing';
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 'invalid';
  }
  return isClaimLockCandidate(parsed) ? parsed : 'invalid';
}

async function restoreQuarantinedCandidate(quarantinePath: string, originalPath: string): Promise<void> {
  try {
    await link(quarantinePath, originalPath);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
    return;
  }
  await unlinkQuietly(quarantinePath);
}

async function removeCandidateIfTokenMatches(path: string, expectedToken: string): Promise<'removed' | 'missing' | 'changed'> {
  const quarantinePath = join(dirname(path), `.${basename(path)}.${randomUUID()}.quarantine`);
  try {
    await rename(path, quarantinePath);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return 'missing';
    throw error;
  }
  const moved = await readOwnerCandidate(quarantinePath);
  if (moved !== 'missing' && moved !== 'invalid' && moved.token === expectedToken) {
    await unlinkQuietly(quarantinePath);
    return 'removed';
  }
  await restoreQuarantinedCandidate(quarantinePath, path);
  return 'changed';
}

async function removeOwnedOwner(ownerPath: string, token: string): Promise<void> {
  const current = await readOwnerCandidate(ownerPath);
  if (current === 'missing' || current === 'invalid' || current.token !== token) return;
  await removeCandidateIfTokenMatches(ownerPath, token);
}

async function acquireReclaimMarker(path: string, candidate: ClaimLockCandidate): Promise<boolean> {
  const temporary = join(dirname(path), `.${candidate.token}.${randomUUID()}.reclaim.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(candidate), { encoding: 'utf8', flag: 'wx' });
    await link(temporary, path);
    return true;
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
  } finally {
    await unlinkQuietly(temporary);
  }
  const existing = await readOwnerCandidate(path);
  if (existing === 'missing') return false;
  if (existing === 'invalid') throw new BlockedError('同一主张的 reclaim marker 无效');
  let actualStartedAt: string | undefined;
  try {
    actualStartedAt = await processStartedAt(existing.pid);
  } catch (error) {
    throw new BlockedError(`无法核实 reclaim marker：${errorMessage(error)}`);
  }
  if (actualStartedAt !== undefined && actualStartedAt === existing.pidStartedAt) {
    throw new BlockedError(`同一主张的 reclaim marker 仍由进程 ${existing.pid} 持有`);
  }
  await removeCandidateIfTokenMatches(path, existing.token);
  return false;
}

async function acquireClaimLock(lockDir: string): Promise<ClaimLock> {
  let pidStartedAt: string;
  try {
    const startedAt = await processStartedAt(process.pid);
    if (startedAt === undefined) throw new Error('当前进程不存在');
    pidStartedAt = startedAt;
  } catch (error) {
    throw new BlockedError(`无法核实当前进程身份：${errorMessage(error)}`);
  }
  const token = randomUUID();
  const candidate: ClaimLockCandidate = {
    pid: process.pid,
    pidStartedAt,
    token,
    createdAt: new Date().toISOString(),
  };
  await mkdir(lockDir, { recursive: true });
  const candidatePath = join(lockDir, `${token}.json`);
  const temporaryPath = join(lockDir, `.${token}.tmp`);
  try {
    await writeFile(temporaryPath, JSON.stringify(candidate), { encoding: 'utf8', flag: 'wx' });
    await rename(temporaryPath, candidatePath);
  } catch (error) {
    await unlinkQuietly(temporaryPath);
    throw error;
  }
  const ownerPath = join(lockDir, OWNER_FILENAME);
  let ownerAcquired = false;
  try {
    for (let attempt = 0; attempt < 20 && !ownerAcquired; attempt += 1) {
      try {
        await link(candidatePath, ownerPath);
        ownerAcquired = true;
        break;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
      }
      const current = await readOwnerCandidate(ownerPath);
      if (current === 'missing') continue;
      if (current === 'invalid') throw new BlockedError('同一主张的验收 owner 无效');
      if (current.token === token && current.pid === process.pid && current.pidStartedAt === pidStartedAt) {
        ownerAcquired = true;
        break;
      }
      let actualStartedAt: string | undefined;
      try {
        actualStartedAt = await processStartedAt(current.pid);
      } catch (error) {
        throw new BlockedError(`无法核实验收 owner：${errorMessage(error)}`);
      }
      if (actualStartedAt !== undefined && actualStartedAt === current.pidStartedAt) {
        throw new BlockedError(`同一主张已有运行中的验收锁 ${current.pid}`);
      }
      const reclaimToken = createHash('sha256').update(current.token).digest('hex');
      const reclaimPath = join(lockDir, `.reclaim-${reclaimToken}`);
      const reclaimCandidate: ClaimLockCandidate = {
        pid: process.pid,
        pidStartedAt,
        token,
        createdAt: new Date().toISOString(),
      };
      if (!(await acquireReclaimMarker(reclaimPath, reclaimCandidate))) continue;
      try {
        const recheck = await readOwnerCandidate(ownerPath);
        if (recheck === 'missing') continue;
        if (recheck === 'invalid') throw new BlockedError('同一主张的验收 owner 无效');
        if (recheck.token !== current.token) continue;
        let recheckStartedAt: string | undefined;
        try {
          recheckStartedAt = await processStartedAt(recheck.pid);
        } catch (error) {
          throw new BlockedError(`无法核实验收 owner：${errorMessage(error)}`);
        }
        if (recheckStartedAt !== undefined && recheckStartedAt === recheck.pidStartedAt) {
          throw new BlockedError(`同一主张已有运行中的验收锁 ${recheck.pid}`);
        }
        const beforeRemoval = await readOwnerCandidate(ownerPath);
        if (beforeRemoval === 'missing') continue;
        if (beforeRemoval === 'invalid') throw new BlockedError('同一主张的验收 owner 无效');
        if (beforeRemoval.token !== current.token) continue;
        if ((await removeCandidateIfTokenMatches(ownerPath, current.token)) !== 'removed') continue;
      } finally {
        await removeOwnedOwner(reclaimPath, token);
      }
    }
    if (!ownerAcquired) throw new BlockedError('无法取得同一主张的原子验收锁');
  } catch (error) {
    await unlinkQuietly(candidatePath);
    throw error;
  }
  const release = async (): Promise<void> => {
    await removeOwnedOwner(ownerPath, token);
    await unlinkQuietly(candidatePath);
  };
  const verify = async (): Promise<void> => {
    const current = await readOwnerCandidate(ownerPath);
    if (
      current !== 'missing' &&
      current !== 'invalid' &&
      current.token === token &&
      current.pid === process.pid &&
      current.pidStartedAt === pidStartedAt
    ) {
      return;
    }
    await release();
    throw new BlockedError('原子验收 owner 已失效');
  };
  return { release, verify };
}

function childActive(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

async function captureProcessIdentity(child: ChildProcess, pid: number | null): Promise<CapturedIdentity> {
  if (pid === null || !childActive(child)) return { ok: true, startedAt: undefined };
  try {
    const startedAt = await processStartedAt(pid);
    return childActive(child) ? { ok: true, startedAt } : { ok: true, startedAt: undefined };
  } catch (error) {
    return childActive(child) ? { ok: false, error } : { ok: true, startedAt: undefined };
  }
}

function runQuietCommand(command: string, args: readonly string[], timeoutMs: number): Promise<QuietCommandResult> {
  return new Promise<QuietCommandResult>((settle) => {
    let child: ChildProcess;
    try {
      child = spawn(command, args, { shell: false, stdio: 'ignore', windowsHide: true });
    } catch {
      settle({ code: null });
      return;
    }
    let finished = false;
    const finish = (code: number | null): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      settle({ code });
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      finish(null);
    }, timeoutMs);
    child.once('error', () => finish(null));
    child.once('close', (code) => finish(code));
  });
}

async function terminateProcessTree(pid: number, expectedStartedAt: string): Promise<TerminationResult> {
  let currentStartedAt: string | undefined;
  try {
    currentStartedAt = await processStartedAt(pid);
  } catch (error) {
    return { confirmed: false, note: `清理未确认：无法再次核实直接子进程 ${pid}：${errorMessage(error)}` };
  }
  if (currentStartedAt === undefined || currentStartedAt !== expectedStartedAt) {
    return {
      confirmed: false,
      note: `清理未确认：直接子进程 ${pid} 已退出或身份不符，未终止后代进程；请使用 verify-live --teardown 收尾`,
    };
  }
  if (process.platform === 'win32') {
    const result = await runQuietCommand('taskkill.exe', ['/PID', String(pid), '/T', '/F'], TERMINATION_COMMAND_TIMEOUT_MS);
    if (result.code === 0) return { confirmed: true };
    return {
      confirmed: false,
      note: `清理未确认：taskkill.exe 退出码 ${result.code ?? 'unknown'}；请使用 verify-live --teardown 收尾`,
    };
  }
  try {
    process.kill(-pid, 'SIGKILL');
    return { confirmed: true };
  } catch (error) {
    if (errorCode(error) === 'ESRCH') return { confirmed: true };
    try {
      process.kill(pid, 'SIGKILL');
      return { confirmed: true };
    } catch (fallbackError) {
      return { confirmed: false, note: `清理未确认：${errorMessage(fallbackError)}` };
    }
  }
}

function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (!childActive(child)) return Promise.resolve();
  return new Promise<void>((settle) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle();
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once('exit', finish);
    child.once('close', finish);
  });
}

async function cleanupChild(child: ChildProcess, pid: number | null, expectedStartedAt: string | undefined): Promise<string | undefined> {
  let note: string | undefined;
  if (pid !== null && expectedStartedAt !== undefined) {
    try {
      const result = await terminateProcessTree(pid, expectedStartedAt);
      if (!result.confirmed) note = result.note;
    } catch (error) {
      note = `清理未确认：${errorMessage(error)}`;
    }
  } else if (childActive(child)) {
    if (process.platform === 'win32') {
      try {
        child.kill('SIGKILL');
      } catch {}
    } else if (pid !== null) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {}
      }
    } else {
      try {
        child.kill('SIGKILL');
      } catch {}
    }
    note = '清理未确认：身份不可用，仅按已持有句柄或进程组终止；未按未核实 PID 查询进程树，请使用 verify-live --teardown 收尾';
  }
  await waitForChildExit(child, CLOSE_GRACE_MS);
  if (childActive(child)) {
    try {
      child.kill('SIGKILL');
    } catch {}
  }
  child.stdout?.destroy();
  child.stderr?.destroy();
  return note;
}

function observeChild(
  child: ChildProcess,
  timeoutMs: number,
  pid: number | null,
  identityPromise: Promise<CapturedIdentity>,
): ChildObservation {
  let cancel = (): void => undefined;
  let snapshot = (): string => '';
  const result = new Promise<ChildResult>((settle) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let closeFallback: NodeJS.Timeout | undefined;
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    snapshot = () => [stdout, stderr].filter((part) => part !== '').join('\n');
    const done = (exitCode: number, error?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (closeFallback !== undefined) clearTimeout(closeFallback);
      const details = error === undefined ? stderr : `${stderr}${stderr === '' || stderr.endsWith('\n') ? '' : '\n'}${error}\n`;
      const output = [stdout, details].filter((part) => part !== '').join('\n');
      settle({ exitCode, timedOut, output });
    };
    cancel = () => done(-1);
    const timer = setTimeout(() => {
      timedOut = true;
      const terminate = async (): Promise<void> => {
        const captured = await identityPromise;
        try {
          if (captured.ok) {
            if (captured.startedAt !== undefined && pid !== null) {
              const termination = await terminateProcessTree(pid, captured.startedAt);
              if (!termination.confirmed && termination.note !== undefined) {
                stderr += `${stderr === '' || stderr.endsWith('\n') ? '' : '\n'}${termination.note}\n`;
              }
            } else {
              stderr += `${stderr === '' || stderr.endsWith('\n') ? '' : '\n'}清理未确认：直接子进程身份未保留或已退出，未终止后代进程；请使用 verify-live --teardown 收尾\n`;
            }
          } else {
            stderr += `${stderr === '' || stderr.endsWith('\n') ? '' : '\n'}清理未确认：${errorMessage(captured.error)}；请使用 verify-live --teardown 收尾\n`;
          }
        } catch (error) {
          stderr += `${stderr === '' || stderr.endsWith('\n') ? '' : '\n'}清理未确认：${errorMessage(error)}；请使用 verify-live --teardown 收尾\n`;
        }
        if (settled) return;
        closeFallback = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          done(child.exitCode ?? -1);
        }, CLOSE_GRACE_MS);
      };
      void terminate();
    }, timeoutMs);
    child.once('error', (error) => done(-1, errorMessage(error)));
    child.once('close', (code) => done(code ?? -1));
  });
  return { result, cancel, snapshot };
}

async function runPnpm(args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number) {
  const pnpm = await resolvePnpm();
  if (pnpm === undefined) throw new Error('找不到可用的 pnpm');
  return runCapture(pnpm.command, [...pnpm.prefix, ...args], {
    cwd: REPOSITORY_ROOT,
    env,
    timeoutMs,
  });
}

function forwardOutput(result: { out: string; err: string }): void {
  if (result.out !== '') process.stdout.write(result.out);
  if (result.err !== '') process.stderr.write(result.err);
}

async function preflight(): Promise<number> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    COREPACK_ENABLE_NETWORK: '0',
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
  };
  const commands: readonly (readonly string[])[] = [
    ['check:tools'],
    [
      'exec',
      'oxlint',
      '--deny-warnings',
      'scripts/acceptance-run.ts',
      'e2e/contracts/check-acceptance-run.ts',
      'e2e/ui-settings.ts',
      'e2e/ui-settings-behavior.ts',
    ],
    ['exec', 'tsx', 'e2e/contracts/check-acceptance-run.ts'],
  ];
  for (const command of commands) {
    const result = await runPnpm(command, env, COMMAND_TIMEOUT_MS);
    forwardOutput(result);
    if (result.timedOut) {
      process.stderr.write(`acceptance preflight timed out: pnpm ${command.join(' ')}\n`);
      return 1;
    }
    if (result.code !== 0) return 1;
  }
  return 0;
}

async function acceptancePreflight(): Promise<number> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    COREPACK_ENABLE_NETWORK: '0',
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
  };
  const result = await runPnpm(['acceptance:preflight'], env, PREFLIGHT_TIMEOUT_MS);
  forwardOutput(result);
  if (result.timedOut) {
    process.stderr.write('acceptance preflight timed out\n');
    return 1;
  }
  return result.code === 0 ? 0 : 1;
}

async function main(): Promise<number> {
  let parsed: ParsedArguments;
  let ledgerDir: string;
  try {
    parsed = parseArguments(process.argv.slice(2));
    ledgerDir = await assertExternalLedger(parsed.ledger);
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`);
    return 2;
  }
  const ledgerPath = join(ledgerDir, `${parsed.claim}.json`);
  try {
    const reason = await readOnlyBlockedReason(ledgerDir, ledgerPath, parsed.claim);
    if (reason !== undefined) {
      process.stderr.write(`blocked: ${reason}\n`);
      return 2;
    }
  } catch (error) {
    process.stderr.write(`${errorMessage(error)}\n`);
    return 2;
  }
  if ((await acceptancePreflight()) !== 0) return 1;
  await mkdir(ledgerDir, { recursive: true });
  const canonicalLedgerDir = await realpath(ledgerDir);
  if (isInside(await realpath(REPOSITORY_ROOT), canonicalLedgerDir)) {
    process.stderr.write('--ledger 必须位于仓库外\n');
    return 2;
  }
  let lock: ClaimLock;
  try {
    lock = await acquireClaimLock(join(ledgerDir, `${parsed.claim}.lock.d`));
  } catch (error) {
    if (error instanceof BlockedError) {
      process.stderr.write(`blocked: ${errorMessage(error)}\n`);
      return 2;
    }
    throw error;
  }
  try {
    let ledger: ClaimLedger;
    try {
      ledger = await readLedger(ledgerPath, parsed.claim);
    } catch (error) {
      process.stderr.write(`${errorMessage(error)}\n`);
      return 2;
    }
    let ledgerChanged = false;
    for (const record of ledger.attempts) {
      if (record.status !== 'running') continue;
      const blocked = await runningRecordBlockedReason(record, parsed.claim);
      if (blocked !== undefined) {
        process.stderr.write(`blocked: ${blocked}\n`);
        return 2;
      }
      record.status = 'interrupted';
      record.endedAt = new Date().toISOString();
      record.exitCode = null;
      record.timedOut = false;
      ledgerChanged = true;
    }
    const logs = await listAttemptLogs(ledgerDir, parsed.claim);
    if (reconcileOrphanLogs(ledger, logs)) ledgerChanged = true;
    if (ledgerChanged) await writeLedger(ledgerPath, ledger);
    if (attemptsExhausted(ledger.attempts.map((record) => record.attempt))) {
      process.stderr.write(`blocked: ${parsed.claim} 已达到 ${MAX_ATTEMPTS} 次尝试上限\n`);
      return 2;
    }
    const attempt = Math.max(0, ...ledger.attempts.map((record) => record.attempt)) + 1;
    const logBasename = `${parsed.claim}.attempt-${attempt}.log`;
    const logPath = join(ledgerDir, logBasename);
    try {
      await lock.verify();
    } catch (error) {
      if (error instanceof BlockedError) {
        process.stderr.write(`blocked: ${errorMessage(error)}\n`);
        return 2;
      }
      throw error;
    }
    let logOwned = false;
    let child: ChildProcess | undefined;
    let childPid: number | null = null;
    let childPidStartedAt: string | undefined;
    let observation: ChildObservation | undefined;
    let record: AttemptRecord | undefined;
    try {
      await writeFile(logPath, '', { encoding: 'utf8', flag: 'wx' });
      logOwned = true;
      const currentRecord: AttemptRecord = {
        attempt,
        pid: null,
        startedAt: new Date().toISOString(),
        endedAt: null,
        exitCode: null,
        timedOut: false,
        status: 'running',
        logBasename,
      };
      record = currentRecord;
      try {
        const cwd = process.cwd();
        const launch = await prepareLaunch(parsed.command, parsed.args, process.env, cwd);
        child = spawn(parsed.command, launch.args, {
          cwd,
          env: launch.env,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
          windowsHide: true,
        });
      } catch (error) {
        currentRecord.endedAt = new Date().toISOString();
        currentRecord.exitCode = -1;
        currentRecord.status = 'failed';
        ledger.attempts.push(currentRecord);
        await writeFile(logPath, `${redact(errorMessage(error))}\n`, 'utf8');
        await writeLedger(ledgerPath, ledger);
        logOwned = false;
        process.stderr.write(`${parsed.claim} attempt ${attempt} failed: ${errorMessage(error)}\n`);
        return 1;
      }
      childPid = child.pid ?? null;
      const identityPromise = captureProcessIdentity(child, childPid);
      const currentObservation = observeChild(child, parsed.timeoutMs, childPid, identityPromise);
      observation = currentObservation;
      currentRecord.pid = childPid;
      ledger.attempts.push(currentRecord);
      await writeLedger(ledgerPath, ledger);
      const captured = await identityPromise;
      if (!captured.ok) {
        currentObservation.cancel();
        const cleanupNote = await cleanupChild(child, childPid, undefined);
        const diagnostic = [
          `无法核实子进程 ${childPid ?? 'unknown'} 启动身份：${errorMessage(captured.error)}`,
          currentObservation.snapshot(),
          cleanupNote,
        ]
          .filter((part) => part !== undefined && part !== '')
          .join('\n');
        currentRecord.endedAt = new Date().toISOString();
        currentRecord.exitCode = -1;
        currentRecord.status = 'failed';
        await writeFile(logPath, `${redact(diagnostic)}\n`, 'utf8');
        await writeLedger(ledgerPath, ledger);
        logOwned = false;
        process.stderr.write(`${parsed.claim} attempt ${attempt} failed: ${redact(errorMessage(captured.error))}\n`);
        return 1;
      }
      childPidStartedAt = captured.startedAt;
      if (childPidStartedAt !== undefined) {
        currentRecord.pidStartedAt = childPidStartedAt;
        await writeLedger(ledgerPath, ledger);
      }
      const result = await observation.result;
      currentRecord.endedAt = new Date().toISOString();
      currentRecord.exitCode = result.exitCode;
      currentRecord.timedOut = result.timedOut;
      currentRecord.status = result.exitCode === 0 && !result.timedOut ? 'passed' : 'failed';
      const sanitized = redact(result.output);
      await writeFile(logPath, sanitized === '' || sanitized.endsWith('\n') ? sanitized : `${sanitized}\n`, 'utf8');
      await writeLedger(ledgerPath, ledger);
      logOwned = false;
      process.stdout.write(
        `${parsed.claim} attempt ${attempt}: ${currentRecord.status}${result.timedOut ? ' (timed out)' : ''} (exit ${result.exitCode})\n`,
      );
      return currentRecord.status === 'passed' ? 0 : 1;
    } catch (error) {
      const partialOutput = observation?.snapshot() ?? '';
      if (observation !== undefined) observation.cancel();
      const cleanupNote = child === undefined ? undefined : await cleanupChild(child, childPid, childPidStartedAt);
      if (record !== undefined) {
        record.endedAt = new Date().toISOString();
        record.exitCode = -1;
        record.status = 'failed';
        const diagnostic = [partialOutput, errorMessage(error), cleanupNote].filter((part) => part !== undefined && part !== '').join('\n');
        try {
          await writeFile(logPath, `${redact(diagnostic)}\n`, 'utf8');
          await writeLedger(ledgerPath, ledger);
          logOwned = false;
        } catch {}
      }
      if (logOwned) await unlinkQuietly(logPath);
      process.stderr.write(`${parsed.claim} attempt ${attempt} failed: ${redact(errorMessage(error))}\n`);
      return 1;
    }
  } finally {
    await lock.release().catch(() => undefined);
  }
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const entry = process.argv[2] === '--preflight' ? preflight : main;
  entry().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${errorMessage(error)}\n`);
      process.exitCode = 1;
    },
  );
}
