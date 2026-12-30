import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { access, readFile, stat, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { abortChild } from '../../process-cancellation.ts';
import { terminateProcess } from '../../dev-runtime.ts';
import { windowsKillProcessTree } from '../../windows-process-tree.ts';

import { delay, elapsed, errorCode, errorMessage, tailBuffer } from './text.ts';
import { TAIL_BYTES, type ResolvedDsh, type ResolvedPnpm, type RunLoggedResult, type RunOptions, type RunResult } from './types.ts';

const DSH_HOST_PACKAGE = '@deepseek-ai/dsh';
const DSH_HOST_ENTRY_PARTS = [...DSH_HOST_PACKAGE.split('/'), 'lib', 'bin.js'];
const SYSTEM_ENV_KEYS = Object.freeze([
  'SystemDrive',
  'SystemRoot',
  'windir',
  'ComSpec',
  'PATH',
  'PATHEXT',
  'TEMP',
  'TMP',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_IDENTIFIER',
  'PROCESSOR_LEVEL',
  'PROCESSOR_REVISION',
  'NUMBER_OF_PROCESSORS',
  'PSModulePath',
  'DSH_E2E_HOST_NODE_OPTIONS',
  'DSH_E2E_PRESET',
  'DSH_E2E_NETWORK_FIXTURE',
  'DSH_E2E_NETWORK_LOG',
  'DSH_E2E_COV_DIR',
  'DSH_E2E_REPO_ROOT',
  'MOCK_MODEL_PORT',
  'E2E_DSH_API_KEY',
  'NODE_V8_COVERAGE',
]);
const POWERSHELL_ENV_KEYS = Object.freeze(['SystemDrive', 'SystemRoot', 'windir', 'TEMP', 'TMP']);

export async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function pathDirs(): string[] {
  return (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':').filter((entry) => entry !== '');
}

async function findOnPath(names: string[]): Promise<string | undefined> {
  for (const dir of pathDirs()) {
    for (const name of names) {
      const full = join(dir, name);
      try {
        const info = await stat(full);
        if (info.isFile()) return full;
      } catch {
        continue;
      }
    }
  }
  return undefined;
}

export async function resolveDsh(): Promise<ResolvedDsh | undefined> {
  const configured = process.env.DSH_BIN;
  if (configured !== undefined && configured !== '') return { command: configured, prefix: [], source: 'DSH_BIN' };
  const shim = await findOnPath(process.platform === 'win32' ? ['dsh.cmd', 'dsh.ps1', 'dsh'] : ['dsh']);
  if (shim === undefined) return undefined;
  const entry = join(dirname(shim), 'node_modules', ...DSH_HOST_ENTRY_PARTS);
  if (await exists(entry)) return { command: process.execPath, prefix: [entry], source: shim };
  if (process.platform !== 'win32') return { command: shim, prefix: [], source: shim };
  return { command: undefined, prefix: [], source: shim, reason: `${shim} 旁边找不到 node_modules/@deepseek-ai/dsh/lib/bin.js` };
}

export async function resolvePnpm(): Promise<ResolvedPnpm | undefined> {
  const configured = process.env.PNPM_BIN;
  if (configured !== undefined && configured !== '') return { command: configured, prefix: [], source: 'PNPM_BIN' };
  const shim = await findOnPath(process.platform === 'win32' ? ['pnpm.exe', 'pnpm.cmd', 'pnpm.ps1', 'pnpm'] : ['pnpm']);
  if (shim === undefined) return undefined;
  if (shim.endsWith('.exe')) return { command: shim, prefix: [], source: shim };
  const entries = [
    join(dirname(shim), 'node_modules', 'corepack', 'dist', 'pnpm.js'),
    join(dirname(shim), 'node_modules', 'pnpm', 'bin', 'pnpm.mjs'),
    join(dirname(shim), 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
  ];
  for (const entry of entries) {
    if (await exists(entry)) return { command: process.execPath, prefix: [entry], source: shim };
  }
  if (process.platform !== 'win32') return { command: shim, prefix: [], source: shim };
  return undefined;
}

export function runCapture(command: string, args: string[], { cwd, env, timeoutMs, signal }: RunOptions): Promise<RunResult> {
  signal?.throwIfAborted();
  const started = process.hrtime.bigint();
  return new Promise<RunResult>((settle) => {
    const out = tailBuffer(TAIL_BYTES);
    const err = tailBuffer(TAIL_BYTES);
    let timedOut = false;
    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      settle({ code: -1, out: '', err: errorMessage(error), ms: elapsed(started), timedOut: false });
      return;
    }
    const detachAbort = abortChild(child, signal);
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid !== undefined) {
        const cleanup = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15_000,
        });
        if (cleanup.error !== undefined || cleanup.status !== 0) {
          err.push(`PROCESS_CLEANUP_TIMEOUT ${cleanup.error?.message ?? `taskkill exit ${cleanup.status ?? -1}`}`);
          child.kill('SIGKILL');
        }
      } else {
        terminateProcess(child, 'SIGKILL', true);
      }
    }, timeoutMs);
    const done = (code: number) => {
      clearTimeout(timer);
      detachAbort();
      settle({ code, out: out.text(), err: err.text(), ms: elapsed(started), timedOut });
    };
    if (child.stdout === null || child.stderr === null) {
      clearTimeout(timer);
      detachAbort();
      settle({ code: -1, out: out.text(), err: `${err.text()}子进程未提供输出流`, ms: elapsed(started), timedOut });
      return;
    }
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => out.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => err.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      detachAbort();
      settle({ code: -1, out: out.text(), err: `${err.text()}${errorMessage(error)}`, ms: elapsed(started), timedOut });
    });
    child.on('close', (code) => done(code ?? -1));
  });
}

export async function runLogged(
  command: string,
  args: string[],
  { cwd, env, logPath, timeoutMs, signal }: RunOptions & { logPath: string },
): Promise<RunLoggedResult> {
  const result = await runCapture(command, args, { cwd, env, timeoutMs, signal });
  const body = [`$ ${basename(command)} ${args.join(' ')}`, `exit ${result.code}`, '', result.out, result.err].join('\n');
  await writeFile(logPath, `${body.trimEnd()}\n`, 'utf8');
  return { ...result, logPath };
}

function systemEnv(keys: readonly string[] = SYSTEM_ENV_KEYS): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export function buildEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.TYPESAFE_AI_API_KEY;
  delete env.MAGPIE_API_KEY;
  return env;
}

export function envFor(home: string, profile: string): NodeJS.ProcessEnv {
  const temp = join(home, 'tmp');
  const appData = join(home, 'AppData');
  return {
    ...systemEnv(),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(appData, 'Roaming'),
    LOCALAPPDATA: join(appData, 'Local'),
    TEMP: temp,
    TMP: temp,
    DSH_HOME: home,
    DSH_PROFILE: profile,
    DSH_PROFILE_DIR: join(home, 'profiles', profile),
    DSH_TELEMETRY_DISABLED: '1',
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
  };
}

export function portOpen(port: number): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0) return Promise.resolve(false);
  return new Promise<boolean>((settle) => {
    const socket = connect({ port, host: '127.0.0.1' });
    const done = (open: boolean) => {
      socket.destroy();
      settle(open);
    };
    socket.setTimeout(1_000);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export async function processStartedAt(pid: unknown): Promise<string | undefined> {
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) throw new Error('没有有效进程号');
  const windows = process.platform === 'win32';
  const root = process.env['SystemRoot'];
  if (windows && (!root || !isAbsolute(root))) throw new Error('缺少 Windows 系统目录');
  const command = windows ? join(root ?? '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'ps';
  const args = windows
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$ErrorActionPreference = 'Stop'; try { $process = [System.Diagnostics.Process]::GetProcessById(${pid}) } catch [System.ArgumentException] { exit 0 }; try { $ticks = $process.StartTime.ToUniversalTime().Ticks; $ticks - ($ticks % 10) } finally { $process.Dispose() }`,
      ]
    : ['-p', String(pid), '-o', 'lstart='];
  const env = windows ? systemEnv(POWERSHELL_ENV_KEYS) : { ...systemEnv(), LC_ALL: 'C', LANG: 'C', TZ: 'UTC' };
  const result = await runCapture(command, args, { cwd: process.cwd(), env, timeoutMs: windows ? 15_000 : 5_000 });
  if (windows && result.timedOut) throw new Error('Windows 进程身份查询超时');
  if (windows && result.code === 0 && result.out.trim() === '') return undefined;
  if (!windows) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (errorCode(error) === 'ESRCH') return undefined;
      throw new Error('无法核实进程状态');
    }
  }
  const startedAt = result.out.trim().replace(/\s+/gu, ' ');
  if (result.timedOut || result.code !== 0 || startedAt === '') {
    const detail = windows ? result.err.match(/FullyQualifiedErrorId\s*:\s*([A-Za-z0-9_.-]{1,80})/u)?.[1] : undefined;
    throw new Error(`无法核实进程身份（${basename(command)} 退出码 ${result.code}${detail ? `，${detail}` : ''}）`);
  }
  return startedAt;
}

function killWindowsTree(pid: number): { killed: boolean; note: string } {
  const rootAlive = (() => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  })();
  try {
    windowsKillProcessTree(pid, rootAlive);
    return { killed: true, note: '已回收进程树' };
  } catch (error) {
    return { killed: false, note: `进程树回收失败：${errorMessage(error)}` };
  }
}

export async function stopProcess(pid: unknown, expectedStartedAt: string): Promise<{ stopped: boolean; note: string }> {
  if (
    typeof pid !== 'number' ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    typeof expectedStartedAt !== 'string' ||
    expectedStartedAt === '' ||
    expectedStartedAt.length > 128
  ) {
    return { stopped: false, note: '缺少可核实的进程启动时间，拒绝发送信号' };
  }
  const windows = process.platform === 'win32';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let current;
    try {
      current = await processStartedAt(pid);
    } catch (error) {
      return { stopped: false, note: errorMessage(error) };
    }
    if (current === undefined) return { stopped: true, note: attempt === 0 ? '进程号已不存在' : '已停止' };
    if (current !== expectedStartedAt) {
      return attempt === 0
        ? { stopped: false, note: '进程启动时间不符，拒绝发送信号' }
        : { stopped: true, note: '原进程已退出，进程号已被复用' };
    }
    if (windows) {
      const killed = killWindowsTree(pid);
      if (!killed.killed) {
        let after: string | undefined;
        try {
          after = await processStartedAt(pid);
        } catch (error) {
          return { stopped: false, note: errorMessage(error) };
        }
        if (after === undefined) return { stopped: true, note: '进程号已不存在' };
        return { stopped: false, note: killed.note };
      }
    } else {
      const signal = attempt === 0 ? 'SIGTERM' : 'SIGKILL';
      try {
        process.kill(pid, signal);
      } catch {
        return { stopped: false, note: `发不出 ${signal}` };
      }
    }
    for (let wait = 0; wait < 40; wait += 1) {
      let current: boolean;
      if (windows) {
        try {
          current = (await processStartedAt(pid)) !== undefined;
        } catch (error) {
          return { stopped: false, note: errorMessage(error) };
        }
      } else {
        try {
          process.kill(pid, 0);
          current = true;
        } catch (error) {
          if (errorCode(error) === 'ESRCH') current = false;
          else return { stopped: false, note: '无法核实进程状态' };
        }
      }
      if (!current) return { stopped: true, note: attempt === 0 ? '已停止' : '已强制停止' };
      await delay(200);
    }
  }
  return { stopped: false, note: `进程 ${pid} 还在` };
}

export async function readSession(sessionPath: string): Promise<unknown> {
  const text = await readFile(sessionPath, 'utf8');
  const parsed: unknown = JSON.parse(text);
  return parsed;
}
