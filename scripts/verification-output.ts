import { createWriteStream, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { terminateProcess, type selectNodeRuntime } from './dev-runtime.ts';
import { processGroupAlive, watchPosixProcessGroup } from './posix-process-group.ts';
import { redactForCli } from './release/process.ts';
import { spawnManagedProcess } from './windows-job-process.ts';

interface SummaryRecord {
  readonly id: string;
  readonly script: string;
  readonly outcome: string;
}

interface SummaryDetail {
  readonly logPath?: string;
  readonly tail?: string;
  readonly error?: string;
}

export function verificationLogDirectory(cwd: string): string {
  const configured = process.env.DSH_VERIFICATION_LOG_DIR?.trim();
  return configured || join(cwd, '.e2e', 'verification-logs', `${Date.now()}-${process.pid}`);
}

export function createLogCapture(logPath: string | undefined): {
  capture: (chunk: Buffer | string) => void;
  close: () => void;
  tail: () => string;
} {
  let stream: WriteStream | undefined;
  let tail = '';
  if (logPath !== undefined) {
    stream = createWriteStream(logPath, { encoding: 'utf8' });
    stream.on('error', () => {});
  }
  return {
    capture(chunk) {
      const text = redactForCli(String(chunk));
      tail = (tail + text).slice(-8192);
      stream?.write(text);
    },
    close() {
      stream?.end();
    },
    tail() {
      return tail;
    },
  };
}

function tailSummary(tail: string | undefined, fallback: string | undefined): string {
  const lines = (tail ?? '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('$ ') && !line.includes('[ELIFECYCLE]'));
  const interesting = lines.findLast((line) => /error|failed|失败|错误|超过|禁止|违规/iu.test(line)) ?? lines.at(-1);
  const text = (interesting ?? '').replace(/\s+/gu, ' ').trim();
  const candidate = text || (fallback ?? '查看完整日志定位原因');
  return redactForCli(candidate).slice(0, 140);
}

export function printVerificationSummary(
  records: readonly SummaryRecord[],
  exitCode: number,
  changed: boolean,
  durationMs: number,
  dir: string,
  details: ReadonlyMap<string, SummaryDetail>,
): void {
  const passed = records.filter((record) => record.outcome === 'success').length;
  const failed = records.filter((record) => record.outcome === 'failure');
  const cancelled = records.filter((record) => record.outcome === 'cancelled').length;
  const seconds = Math.round(durationMs / 1000);
  if (exitCode === 0 && !changed) {
    console.log(`本地验证通过：${passed}/${records.length} 项成功，耗时 ${seconds}s，工作树未变；报告与日志：${dir}`);
    return;
  }
  const first = failed[0];
  const firstDetail = first ? details.get(first.id) : undefined;
  const extraError = failed.map((record) => details.get(record.id)?.error).find((value): value is string => Boolean(value));
  const detailError = firstDetail?.tail?.includes('Timed out') ? undefined : (firstDetail?.error ?? extraError);
  const reason = first
    ? `失败项 ${first.id}(${first.script})：${extraError ? tailSummary(extraError, extraError) : tailSummary(firstDetail?.tail, detailError)}`
    : '存在被取消的检查';
  const hint = first
    ? `；修法：阅读该项日志末尾报错，修复对应源文件后重跑 pnpm check；日志：${firstDetail?.logPath ?? dir}`
    : `；报告目录：${dir}`;
  const driftNote = changed ? '；Workspace inputs changed（验证期间工作树输入发生变化）' : '';
  console.log(
    `本地验证失败：成功 ${passed}/${records.length}、失败 ${failed.length}、取消 ${cancelled}，耗时 ${seconds}s；${reason}${hint}${driftNote}`,
  );
}

export function shortErrorLine(message: string): string {
  return tailSummary(message, '未知配置错误');
}

export function runVerificationScript(
  script: string,
  cwd: string,
  runtime: ReturnType<typeof selectNodeRuntime>,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  register: (cancel: (reason: string) => void) => void,
  logPath?: string,
): Promise<SpawnResult> {
  const pnpm = process.env.npm_execpath;
  if (!pnpm) return Promise.resolve<SpawnResult>({ outcome: 'failure', code: 1, error: 'Run through pnpm' });
  const scriptMode = /\.[cm]?js$/iu.test(pnpm);
  const command = scriptMode ? runtime.command : pnpm;
  const args = scriptMode ? [pnpm, 'run', script] : ['run', script];
  return new Promise<SpawnResult>((settle) => {
    let child: ChildProcess;
    const log = createLogCapture(logPath);
    try {
      child = spawnManagedProcess(command, args, {
        cwd,
        env,
        stdio: logPath === undefined ? 'inherit' : ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      log.close();
      settle({
        outcome: 'failure',
        code: 1,
        error: error instanceof Error ? error.message : String(error),
        ...(logPath === undefined ? {} : { logPath, tail: log.tail() }),
      });
      return;
    }
    child.stdout?.on('data', log.capture);
    child.stderr?.on('data', log.capture);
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
      log.close();
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (orphanTimer) clearTimeout(orphanTimer);
      groupWatcher.stop();
      settle(logPath === undefined ? result : { ...result, logPath, tail: log.tail() });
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

export interface SpawnResult {
  outcome: 'success' | 'failure' | 'skipped' | 'cancelled';
  code: number;
  error?: string;
  logPath?: string;
  tail?: string;
}
