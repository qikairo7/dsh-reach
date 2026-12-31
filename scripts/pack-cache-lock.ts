import { randomUUID } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { lstat, open, readFile, rm } from 'node:fs/promises';

import { delay, processStartedAt } from './verify-live/shared.ts';

const LOCK_READ_ATTEMPTS = 20;

type LockOwner = { version: 1; pid: number; token: string; created: number; birth: string };
type LockVerdict = { state: 'live' | 'dead' | 'unverified'; detail: string };

export type Lock = { path: string; token: string };

function processAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function lockOwner(value: unknown): LockOwner | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const owner = value as Partial<LockOwner>;
  if (
    owner.version !== 1 ||
    typeof owner.pid !== 'number' ||
    !Number.isSafeInteger(owner.pid) ||
    owner.pid <= 0 ||
    typeof owner.token !== 'string' ||
    owner.token === '' ||
    typeof owner.created !== 'number' ||
    !Number.isFinite(owner.created) ||
    typeof owner.birth !== 'string' ||
    owner.birth === ''
  )
    return undefined;
  return owner as LockOwner;
}

async function readLock(path: string): Promise<LockOwner | undefined> {
  try {
    return lockOwner(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return undefined;
  }
}

async function lockPresent(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (signal === undefined) return delay(ms);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function staleLockState(path: string, owner: LockOwner): Promise<'released' | 'replaced' | 'unreadable' | 'stale'> {
  const current = await readLock(path);
  if (current === undefined) return (await lockPresent(path)) ? 'unreadable' : 'released';
  return current.token === owner.token ? 'stale' : 'replaced';
}

async function ownerVerdict(owner: LockOwner, ownBirth: string): Promise<LockVerdict> {
  if (owner.pid === process.pid) {
    if (owner.birth !== ownBirth) return { state: 'dead', detail: `PID ${owner.pid} 与当前进程相同但启动时间不同` };
    return { state: 'live', detail: `PID ${owner.pid}（当前进程）` };
  }
  let started: string | undefined;
  try {
    started = await processStartedAt(owner.pid);
  } catch (error) {
    if (!processAlive(owner.pid)) return { state: 'dead', detail: `PID ${owner.pid} 已不存在` };
    const reason = error instanceof Error ? error.message : String(error);
    return { state: 'unverified', detail: `PID ${owner.pid} 仍存在但无法核实启动时间：${reason}` };
  }
  if (started === undefined) return { state: 'dead', detail: `PID ${owner.pid} 已不存在` };
  if (started !== owner.birth) return { state: 'dead', detail: `PID ${owner.pid} 已被其他进程复用` };
  return { state: 'live', detail: `PID ${owner.pid}` };
}

export async function acquireLock(path: string, deadline: number, log: (message: string) => void, signal?: AbortSignal): Promise<Lock> {
  signal?.throwIfAborted();
  const token = randomUUID();
  const birth = await processStartedAt(process.pid);
  signal?.throwIfAborted();
  if (birth === undefined) throw new Error('无法确认当前打包进程身份');
  const owner: LockOwner = { version: 1, pid: process.pid, token, created: Date.now(), birth };
  let waited = false;
  let activeToken: string | undefined;
  let verdict: LockVerdict | undefined;
  let invalidAttempts = 0;
  for (;;) {
    signal?.throwIfAborted();
    let handle: FileHandle | undefined;
    try {
      handle = await open(path, 'wx');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (handle !== undefined) {
      try {
        signal?.throwIfAborted();
        await handle.writeFile(JSON.stringify(owner), 'utf8');
        await handle.close();
      } catch (error) {
        await handle.close().catch(() => undefined);
        await releaseLock({ path, token });
        throw error;
      }
      if (signal?.aborted) {
        await releaseLock({ path, token });
        signal.throwIfAborted();
      }
      return { path, token };
    }
    const current = await readLock(path);
    signal?.throwIfAborted();
    if (current === undefined) {
      if (!(await lockPresent(path))) {
        activeToken = undefined;
        verdict = undefined;
        invalidAttempts = 0;
        if (Date.now() >= deadline) throw new Error(`打包缓存锁等待超时：${path}；锁文件反复消失或不可读，未自动抢占`);
        await wait(50, signal);
        continue;
      }
      invalidAttempts += 1;
      if (invalidAttempts >= LOCK_READ_ATTEMPTS)
        throw new Error(`打包缓存锁无法解析：${path}；未自动抢占，请确认无并发打包后手动删除该锁文件`);
      await wait(50, signal);
      continue;
    }
    invalidAttempts = 0;
    if (current.token !== activeToken) {
      activeToken = current.token;
      verdict = await ownerVerdict(current, birth);
      signal?.throwIfAborted();
    }
    const exited = current.pid !== process.pid && !processAlive(current.pid);
    if (verdict?.state === 'dead' || exited) {
      const detail = verdict?.state === 'dead' ? verdict.detail : `PID ${current.pid} 已不存在`;
      const state = await staleLockState(path, current);
      signal?.throwIfAborted();
      if (state === 'released' || state === 'replaced') {
        activeToken = undefined;
        verdict = undefined;
        invalidAttempts = 0;
        await wait(50, signal);
        continue;
      }
      if (state === 'unreadable') {
        invalidAttempts += 1;
        activeToken = undefined;
        verdict = undefined;
        if (invalidAttempts >= LOCK_READ_ATTEMPTS)
          throw new Error(`打包缓存锁状态无法核实：${path}；为避免误删未自动抢占，请确认无并发打包后手动删除该锁文件`);
        await wait(50, signal);
        continue;
      }
      throw new Error(`打包缓存锁持有者已失效（${detail}）：${path}；为避免误删未自动抢占，请确认无并发打包后手动删除该锁文件`);
    }
    if (!waited) {
      waited = true;
      log(`[pack-cache] 等待并发打包（持有者 PID ${current.pid}）：${path}`);
    }
    if (Date.now() >= deadline)
      throw new Error(
        `打包缓存锁等待超时：${path}；持有者 PID ${current.pid}（${verdict?.detail ?? '状态未核实'}，创建于 ${new Date(current.created).toISOString()}），未自动抢占；确认无并发打包后可手动删除该锁文件`,
      );
    await wait(100, signal);
  }
}

export async function releaseLock(lock: Lock): Promise<void> {
  const current = await readLock(lock.path);
  if (current?.token !== lock.token) return;
  const latest = await readLock(lock.path);
  if (latest?.token === lock.token) await rm(lock.path, { force: true });
}
