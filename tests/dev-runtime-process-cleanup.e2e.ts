import { spawn, spawnSync, type ChildProcess, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'e2e';

const ROOT = resolve(import.meta.dirname, '..');
const DEV_RUNTIME = join(ROOT, 'scripts/dev-runtime.ts');
const PROBE_ARGS = ['two words', '中文参数', 'quote"slash\\end', '--literal=value'];
const PROBE_INPUT = 'line one\n第二行\n';
const WAIT_TIMEOUT_MS = 5_000;
const CLI_TIMEOUT_MS = 12_000;
const EXIT_WAIT_MS = 7_000;
const FIXTURE_SOURCE = `
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const [mode, ...args] = process.argv.slice(2);

if (mode === 'probe') {
  const chunks = [];
  process.stdin.on('data', (chunk) => chunks.push(chunk));
  process.stdin.on('end', () => {
    process.stdout.write(JSON.stringify({ args: process.argv.slice(2), stdin: Buffer.concat(chunks).toString('utf8') }) + '\\n');
    process.stderr.write('probe-stderr\\n');
    process.exitCode = 23;
  });
} else if (mode === 'root') {
  const [ready, gate, released, expired, timeoutText] = args;
  const child = spawn(process.execPath, [process.argv[1], 'wait', ready, gate, released, expired, timeoutText], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  const deadline = Date.now() + 2_500;
  while (!existsSync(ready) && Date.now() < deadline) await delay(10);
  if (!existsSync(ready)) {
    process.stderr.write('descendant did not become ready\\n');
    process.exitCode = 91;
  } else {
    process.stdout.write('root-started-descendant\\n');
    process.exitCode = 23;
  }
} else if (mode === 'wait') {
  const [ready, gate, released, expired, timeoutText] = args;
  writeFileSync(ready, String(process.pid));
  const deadline = Date.now() + Number(timeoutText);
  while (Date.now() < deadline) {
    if (existsSync(gate)) {
      writeFileSync(released, String(process.pid));
      process.exit(0);
    }
    await delay(10);
  }
  writeFileSync(expired, String(process.pid));
  process.exit(0);
} else {
  process.exitCode = 90;
}
`;

interface ClosedProcess {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolvePause) => setTimeout(resolvePause, milliseconds));
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
}

function readPid(path: string): number | undefined {
  if (!existsSync(path)) return undefined;
  const value = Number(readFileSync(path, 'utf8').trim());
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

async function waitForFile(path: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return true;
    await pause(20);
  }
  return existsSync(path);
}

async function waitForProcessExit(readyPath: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let pid: number | undefined;
  while (Date.now() < deadline) {
    pid ??= readPid(readyPath);
    if (pid !== undefined && !processExists(pid)) return true;
    await pause(20);
  }
  return pid !== undefined && !processExists(pid);
}

function waitForClose(child: ChildProcess): Promise<ClosedProcess> {
  return new Promise((resolveClose) => {
    child.once('close', (code, signal) => resolveClose({ code, signal }));
    child.once('error', () => resolveClose({ code: null, signal: null }));
  });
}

test.describe('开发运行时 CLI 进程生命周期', { platforms: ['node'], tags: ['integration', 'process'] }, () => {
  test('传递参数、stdin、stdout、stderr 与非零退出码', { timeout: 15_000 }, () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-dev-runtime-probe-'));
    try {
      const fixture = join(directory, 'fixture.mjs');
      writeFileSync(fixture, FIXTURE_SOURCE);
      const result = spawnSync(process.execPath, [DEV_RUNTIME, 'node', fixture, 'probe', ...PROBE_ARGS], {
        cwd: ROOT,
        input: PROBE_INPUT,
        encoding: 'utf8',
        timeout: 8_000,
        windowsHide: true,
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(23);
      expect(result.stderr).toBe('probe-stderr\n');
      expect(result.stdout).toBe(JSON.stringify({ args: ['probe', ...PROBE_ARGS], stdin: PROBE_INPUT }) + '\n');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test.runIf(process.platform === 'win32')('Windows 根进程先退后回收 detached 后代并保留外部对照进程', { timeout: 30_000 }, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'dsh-dev-runtime-process-'));
    const fixture = join(directory, 'fixture.mjs');
    writeFileSync(fixture, FIXTURE_SOURCE);
    const controlReady = join(directory, 'control.ready');
    const controlGate = join(directory, 'control.gate');
    const controlReleased = join(directory, 'control.released');
    const controlExpired = join(directory, 'control.expired');
    const descendantReady = join(directory, 'descendant.ready');
    const descendantGate = join(directory, 'descendant.gate');
    const descendantReleased = join(directory, 'descendant.released');
    const descendantExpired = join(directory, 'descendant.expired');
    const control = spawn(
      process.execPath,
      [fixture, 'wait', controlReady, controlGate, controlReleased, controlExpired, String(WAIT_TIMEOUT_MS)],
      { stdio: 'ignore', windowsHide: true },
    );
    const controlClosed = waitForClose(control);
    let controlWasReady = false;
    let result: SpawnSyncReturns<string> | undefined;
    let controlExit: ClosedProcess | undefined;
    let descendantGone = false;
    let controlReleasedSeen = false;
    let controlExpiredSeen = false;
    let descendantReadySeen = false;
    let descendantReleasedSeen = false;
    let descendantExpiredSeen = false;
    try {
      controlWasReady = await waitForFile(controlReady, 3_000);
      result = spawnSync(
        process.execPath,
        [
          DEV_RUNTIME,
          'node',
          fixture,
          'root',
          descendantReady,
          descendantGate,
          descendantReleased,
          descendantExpired,
          String(WAIT_TIMEOUT_MS),
        ],
        { cwd: ROOT, encoding: 'utf8', timeout: CLI_TIMEOUT_MS, windowsHide: true },
      );
    } finally {
      writeFileSync(controlGate, 'release');
      writeFileSync(descendantGate, 'release');
      controlExit = await controlClosed;
      descendantGone = await waitForProcessExit(descendantReady, EXIT_WAIT_MS);
      controlReleasedSeen = existsSync(controlReleased);
      controlExpiredSeen = existsSync(controlExpired);
      descendantReadySeen = existsSync(descendantReady);
      descendantReleasedSeen = existsSync(descendantReleased);
      descendantExpiredSeen = existsSync(descendantExpired);
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
    const completed = result;
    if (completed === undefined) throw new Error('dev-runtime 没有完成调用');
    expect(completed.error, completed.stderr).toBeUndefined();
    expect(completed.status, completed.stderr).toBe(23);
    expect(completed.stdout).toBe('root-started-descendant\n');
    expect(completed.stderr).toBe('');
    expect(controlWasReady).toBe(true);
    expect(controlExit).toEqual({ code: 0, signal: null });
    expect(controlReleasedSeen).toBe(true);
    expect(controlExpiredSeen).toBe(false);
    expect(descendantReadySeen).toBe(true);
    expect(descendantReleasedSeen).toBe(false);
    expect(descendantExpiredSeen).toBe(false);
    expect(descendantGone).toBe(true);
  });
});
