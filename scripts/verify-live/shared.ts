#!/usr/bin/env node

import { spawn, type ChildProcess } from 'node:child_process';
import { access, lstat, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { isSecretParam, SECRET_PARAM_SOURCE } from '../../e2e/lib/redaction-rules.ts';

export const ARTIFACT_ROOT = join(tmpdir(), 'dsh-reach-verify');
export const BUILD_TIMEOUT_MS = 600_000;
export const RUN_TIMEOUT_MS = 300_000;
export const INVARIANT_TALLY = /^invariant gates: (\d+) scripts, (\d+) passed \/ (\d+) failing \/ (\d+) skipped in (\d+) ms$/u;
export const REPLAY_TALLY = /^e2e replay: (\d+)\/(\d+) passed in (\d+)ms$/u;
export const VERDICT_CODES = Object.freeze({ VERIFIED: 0, 'NOT VERIFIED': 1, INCONCLUSIVE: 2 });
export type Verdict = keyof typeof VERDICT_CODES;
export interface RunResult {
  code: number;
  out: string;
  err: string;
  ms: number;
  timedOut: boolean;
}
export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
}
export interface RunLoggedResult extends RunResult {
  logPath: string;
}
export interface ResolvedDsh {
  command: string | undefined;
  prefix: string[];
  source: string;
  reason?: string;
}
export interface ResolvedPnpm {
  command: string;
  prefix: string[];
  source: string;
}
export const TAIL_LINES = 20;
export const TAIL_BYTES = 64 * 1024;
export const EVIDENCE_BYTES = 32 * 1024;

const QUOTED_VALUE = String.raw`"(?:[^"\\\r\n]|\\.)*(?:"|$)|'(?:[^'\\\r\n]|\\.)*(?:'|$)`;
const SECRET_TEXT = new RegExp(
  String.raw`(?<query>[?&#](?<queryName>(?:${SECRET_PARAM_SOURCE}|(?=[^=&#?\s"'\x60]*%)[^=&#?\s"'\x60]+))=)(?<queryValue>${QUOTED_VALUE}|(?:[a-z][a-z0-9_-]*[ \t]+)?[^&#?\s"'\x60]*)|(?<authorization>(?:proxy-)?authorization[ \t]*[:=][ \t]*)(?:[a-z][a-z0-9_-]*[ \t]+)?(?:${QUOTED_VALUE}|[^\s"',;]+)|(?<bearer>bearer[ \t]+)[A-Za-z0-9._~+/=-]+|(?<assignment>(?:api[-_]?key|apikey|cookie|secret)[ \t]*[:=][ \t]*)(?:${QUOTED_VALUE}|[^\s"',;]+)`,
  'gimu',
);
const CLAIM_NAME = /^[A-Za-z0-9._-]{1,64}$/u;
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
]);

export function elapsed(started: bigint): number {
  return Number((process.hrtime.bigint() - started) / 1_000_000n);
}

export function delay(ms: number): Promise<void> {
  return new Promise<void>((settle) => setTimeout(settle, ms));
}

function tailBuffer(limit: number) {
  let text = '';
  return {
    push(chunk: string) {
      text += chunk;
      if (text.length > limit) text = text.slice(text.length - limit);
    },
    text: () => text,
  };
}

export function tailLines(text: string, count = TAIL_LINES): string {
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== '');
  return lines.slice(Math.max(0, lines.length - count)).join('\n');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'string') return undefined;
  return error.code;
}

const redactText = (text: string): string =>
  text.replace(SECRET_TEXT, (match: string, ...args: unknown[]) => {
    const groups = args.at(-1);
    if (typeof groups !== 'object' || groups === null) return match;
    const query = 'query' in groups && typeof groups.query === 'string' ? groups.query : undefined;
    const queryName = 'queryName' in groups && typeof groups.queryName === 'string' ? groups.queryName : undefined;
    const queryValue = 'queryValue' in groups && typeof groups.queryValue === 'string' ? groups.queryValue : undefined;
    if (query !== undefined && queryName !== undefined && queryValue !== undefined) {
      if (isSecretParam(queryName)) return `${query}[redacted]`;
      return `${query}${redactText(queryValue)}`;
    }
    const authorization = 'authorization' in groups && typeof groups.authorization === 'string' ? groups.authorization : undefined;
    const bearer = 'bearer' in groups && typeof groups.bearer === 'string' ? groups.bearer : undefined;
    const assignment = 'assignment' in groups && typeof groups.assignment === 'string' ? groups.assignment : undefined;
    const prefix = authorization ?? bearer ?? assignment;
    return prefix === undefined ? match : `${prefix}[redacted]`;
  });

export function redact(text: string, loginUrl?: string): string {
  const source = loginUrl === undefined || loginUrl === '' ? text : text.split(loginUrl).join('[登录链接]');
  return redactText(source);
}

export function lastMatch(text: string, pattern: RegExp): RegExpExecArray | null {
  const lines = text.split(/\r?\n/u);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = pattern.exec(lines[index]);
    if (match !== null) return match;
  }
  return null;
}

export function evidenceLine(metric: string, baseline: string, treatment: string, delta: string, threshold: string): string {
  return `${metric}：基线 ${baseline}；处理 ${treatment}；差值 ${delta}；阈值 ${threshold}`;
}

export function claimOf(raw: string | undefined, fallback: string): string {
  const claim = raw === undefined || raw === '' ? fallback : String(raw);
  if (!CLAIM_NAME.test(claim) || claim === '.' || claim === '..' || claim.endsWith('.')) {
    throw new Error(`主张名只能用字母、数字、点、下划线与连字符，且不能是点路径：${claim}`);
  }
  return claim;
}

export function artifactDirOf(claim: string): string {
  return join(ARTIFACT_ROOT, claimOf(claim, ''));
}

export async function assertOwnedArtifactPath(target: string): Promise<string> {
  const root = resolve(ARTIFACT_ROOT);
  const resolved = resolve(target);
  const rel = relative(root, resolved);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`拒绝访问 ${target}：它不在 ${ARTIFACT_ROOT} 的 claim 内`);
  }
  let current = root;
  for (const part of [null, ...rel.split(sep).filter((segment) => segment !== '')]) {
    if (part !== null) current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new Error(`拒绝访问 ${current}：检测到符号链接或目录联接`);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') break;
      throw error;
    }
  }
  return resolved;
}

export async function resolveClaimSessionPath(sessionPath: string): Promise<{ claim: string; sessionPath: string }> {
  const resolved = await assertOwnedArtifactPath(sessionPath);
  const rel = relative(resolve(ARTIFACT_ROOT), resolved);
  const parts = rel.split(sep);
  if (parts.length !== 2 || parts[1] !== 'session.json') throw new Error('会话文件不是主张目录下的 session.json');
  return { claim: claimOf(parts[0], ''), sessionPath: resolved };
}

export async function removeQuietly(target: string): Promise<void> {
  await rm(await assertOwnedArtifactPath(target), { recursive: true, force: true });
}

export async function pruneArtifactRoot(): Promise<void> {
  const root = resolve(ARTIFACT_ROOT);
  const info = await lstat(root).catch(() => null);
  if (info === null || info.isSymbolicLink()) return;
  const entries = await readdir(root).catch(() => null);
  if (entries?.length === 0) await rmdir(root).catch(() => undefined);
}

export function finish(verdict: Verdict, details?: string[]): void {
  for (const line of details ?? []) console.log(line);
  console.log(verdict);
  process.exitCode = VERDICT_CODES[verdict];
}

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
  const entry = join(dirname(shim), 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  if (await exists(entry)) return { command: process.execPath, prefix: [entry], source: shim };
  if (process.platform !== 'win32') return { command: shim, prefix: [], source: shim };
  return { command: undefined, prefix: [], source: shim, reason: `${shim} 旁边找不到 node_modules/@deepseek-ai/dsh/lib/bin.js` };
}

export async function resolvePnpm(): Promise<ResolvedPnpm | undefined> {
  const configured = process.env.PNPM_BIN;
  if (configured !== undefined && configured !== '') return { command: configured, prefix: [], source: 'PNPM_BIN' };
  const shim = await findOnPath(process.platform === 'win32' ? ['pnpm.cmd', 'pnpm.ps1', 'pnpm'] : ['pnpm']);
  if (shim === undefined) return undefined;
  const entries = [
    join(dirname(shim), 'node_modules', 'corepack', 'dist', 'pnpm.js'),
    join(dirname(shim), 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
  ];
  for (const entry of entries) {
    if (await exists(entry)) return { command: process.execPath, prefix: [entry], source: shim };
  }
  if (process.platform !== 'win32') return { command: shim, prefix: [], source: shim };
  return undefined;
}

export function runCapture(command: string, args: string[], { cwd, env, timeoutMs }: RunOptions): Promise<RunResult> {
  const started = process.hrtime.bigint();
  return new Promise<RunResult>((settle) => {
    const out = tailBuffer(TAIL_BYTES);
    const err = tailBuffer(TAIL_BYTES);
    let timedOut = false;
    let child: ChildProcess;
    try {
      child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      settle({ code: -1, out: '', err: errorMessage(error), ms: elapsed(started), timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const done = (code: number) => {
      clearTimeout(timer);
      settle({ code, out: out.text(), err: err.text(), ms: elapsed(started), timedOut });
    };
    if (child.stdout === null || child.stderr === null) {
      clearTimeout(timer);
      settle({ code: -1, out: out.text(), err: `${err.text()}子进程未提供输出流`, ms: elapsed(started), timedOut });
      return;
    }
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => out.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => err.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      settle({ code: -1, out: out.text(), err: `${err.text()}${errorMessage(error)}`, ms: elapsed(started), timedOut });
    });
    child.on('close', (code) => done(code ?? -1));
  });
}

export async function runLogged(
  command: string,
  args: string[],
  { cwd, env, logPath, timeoutMs }: RunOptions & { logPath: string },
): Promise<RunLoggedResult> {
  const result = await runCapture(command, args, { cwd, env, timeoutMs });
  const body = [`$ ${basename(command)} ${args.join(' ')}`, `exit ${result.code}`, '', result.out, result.err].join('\n');
  await writeFile(logPath, `${body.trimEnd()}\n`, 'utf8');
  return { ...result, logPath };
}

function systemEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SYSTEM_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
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
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (errorCode(error) === 'ESRCH') return undefined;
    throw new Error('无法核实进程状态');
  }
  const windows = process.platform === 'win32';
  const command = windows ? 'powershell.exe' : 'ps';
  const args = windows
    ? ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`]
    : ['-p', String(pid), '-o', 'lstart='];
  const env = windows ? systemEnv() : { ...systemEnv(), LC_ALL: 'C', LANG: 'C', TZ: 'UTC' };
  const result = await runCapture(command, args, { cwd: process.cwd(), env, timeoutMs: windows ? 15_000 : 5_000 });
  const startedAt = result.out.trim().replace(/\s+/gu, ' ');
  if (result.timedOut || result.code !== 0 || startedAt === '') {
    throw new Error(`无法核实进程身份（${command} 退出码 ${result.code}）`);
  }
  return startedAt;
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
    const signal = attempt === 0 ? 'SIGTERM' : 'SIGKILL';
    try {
      process.kill(pid, signal);
    } catch {
      return { stopped: false, note: `发不出 ${signal}` };
    }
    for (let wait = 0; wait < 40; wait += 1) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if (errorCode(error) === 'ESRCH') return { stopped: true, note: '已停止' };
        return { stopped: false, note: '无法核实进程状态' };
      }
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
