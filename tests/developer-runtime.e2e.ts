import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const runtimeScript = resolve(root, 'scripts/dev-runtime.ts');
const worktreeScript = resolve(root, 'scripts/worktree.ts');
const required = readFileSync(join(root, '.node-version'), 'utf8').trim();
const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
const repoManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { packageManager: string };
const processMarker = runtimeScript;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

async function waitForAlive(pid: number): Promise<void> {
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(true);
}

async function waitForExited(pid: number): Promise<void> {
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
}

async function readyPids(path: string): Promise<{ parent: number; descendant: number }> {
  let value: { parent: number; descendant: number } | undefined;
  await expect
    .poll(
      () => {
        try {
          const parsed = JSON.parse(readFileSync(path, 'utf8')) as { parent?: unknown; descendant?: unknown };
          if (typeof parsed.parent === 'number' && typeof parsed.descendant === 'number') {
            value = { parent: parsed.parent, descendant: parsed.descendant };
            return true;
          }
        } catch {}
        return false;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  if (value === undefined) throw new Error('Missing ready fixture');
  return value;
}

function stopFixtureChild(child: ChildProcess | undefined): void {
  if (child === undefined || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000, windowsHide: true });
    child.kill('SIGKILL');
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

function baseEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    USERPROFILE: process.env.USERPROFILE,
    HOME: process.env.HOME,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    APPDATA: process.env.APPDATA,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    ...extra,
  };
}

function canonical(value: string): string {
  const resolved = realpathSync.native(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function fixture() {
  mkdirSync(join(root, 'tmp'), { recursive: true });
  const dir = mkdtempSync(join(root, 'tmp', 'developer-runtime-'));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  copyFileSync(join(root, '.node-version'), join(dir, '.node-version'));
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'runtime-fixture',
      type: 'module',
      packageManager: repoManifest.packageManager,
      scripts: { fixture: 'node scripts/record.mjs runtime.jsonl' },
    }),
  );
  const nodeSource =
    "import { appendFileSync } from 'node:fs';\n" +
    "const row = { execPath: process.execPath, version: process.version, path: process.env.PATH ?? '', cwd: process.cwd(), marker: process.env.FIXTURE_MARKER ?? null };\n" +
    "appendFileSync(process.argv[2], JSON.stringify(row) + '\\n');\n";
  writeFileSync(join(dir, 'scripts/record.mjs'), nodeSource);
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    spawnSync(process.execPath, args, {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
      windowsHide: true,
      env: baseEnv(env),
    });
  return { dir, run, log: join(dir, 'runtime.jsonl') };
}

function rows(log: string) {
  return readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as { execPath: string; version: string; path: string; cwd: string; marker: string | null });
}

function expectRuntimePath(row: { execPath: string; path: string }): void {
  const first = row.path.split(delimiter)[0] ?? '';
  const expected = join(first, nodeName);
  const left = process.platform === 'win32' ? row.execPath.toLowerCase() : row.execPath;
  const right = process.platform === 'win32' ? expected.toLowerCase() : expected;
  expect(left).toBe(right);
}

function expectRuntimeOnPath(row: { execPath: string; path: string }): void {
  const found = row.path.split(delimiter).some((entry) => {
    const candidate = join(entry, nodeName);
    return existsSync(candidate) && canonical(candidate) === canonical(row.execPath);
  });
  expect(found).toBe(true);
}

function fakeAel(directory: string): void {
  const target = join(directory, process.platform === 'win32' ? 'ael.exe' : 'ael');
  if (process.platform === 'win32') {
    try {
      linkSync(process.execPath, target);
    } catch {
      copyFileSync(process.execPath, target);
    }
  } else {
    writeFileSync(target, '#!/bin/sh\necho 0.3.0\n');
    chmodSync(target, 0o755);
  }
}

test.describe('开发运行时', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('公开 CLI 在 POSIX 升级进程树并在 Windows 注入事件时走强制终止，早退出不等待升级', async () => {
    test.setTimeout(30_000);
    const { dir } = fixture();
    const wrappers: ChildProcess[] = [];
    const descendants: number[] = [];
    try {
      const preload = join(dir, 'cancel-preload.mjs');
      writeFileSync(
        preload,
        "import { existsSync } from 'node:fs';\n" +
          "import { resolve } from 'node:path';\n" +
          'if (process.argv[1] !== undefined && resolve(process.argv[1]) === ' +
          JSON.stringify(processMarker) +
          ') {\n' +
          '  const timer = setInterval(() => {\n' +
          '    if (!existsSync(process.env.FIXTURE_CANCEL)) return;\n' +
          '    clearInterval(timer);\n' +
          "    process.emit('SIGTERM');\n" +
          "    process.emit('SIGTERM');\n" +
          '  }, 10);\n' +
          '  timer.unref();\n' +
          '}\n',
      );
      const childScript =
        "import { appendFileSync } from 'node:fs';\n" +
        "import { spawn } from 'node:child_process';\n" +
        "import { writeFileSync } from 'node:fs';\n" +
        'const [mode, ready, received, parentPid] = process.argv.slice(2);\n' +
        "process.on('SIGTERM', () => appendFileSync(received, 'SIGTERM\\n'));\n" +
        "if (mode === 'descendant') {\n" +
        '  writeFileSync(ready, JSON.stringify({ parent: Number(parentPid), descendant: process.pid }));\n' +
        '  setInterval(() => {}, 1000);\n' +
        "} else if (mode === 'early') {\n" +
        "  process.on('SIGTERM', () => process.exit(0));\n" +
        '  writeFileSync(ready, JSON.stringify({ parent: process.pid, descendant: 0 }));\n' +
        '  setInterval(() => {}, 1000);\n' +
        '} else {\n' +
        "  spawn(process.execPath, [import.meta.filename, 'descendant', ready, received, String(process.pid)], { stdio: 'inherit' });\n" +
        "  if (process.platform === 'win32') setInterval(() => {}, 1000);\n" +
        '  else process.exit(0);\n' +
        '}\n';
      writeFileSync(join(dir, 'scripts', 'signal-child.mjs'), childScript);
      const start = (mode: string) => {
        const ready = join(dir, mode + '.ready');
        const received = join(dir, mode + '.signals');
        const cancel = join(dir, mode + '.cancel');
        const env = baseEnv({ FIXTURE_CANCEL: cancel });
        if (process.platform === 'win32') env.NODE_OPTIONS = '--import ' + pathToFileURL(preload).href;
        const child = spawn(process.execPath, [runtimeScript, 'node', join(dir, 'scripts', 'signal-child.mjs'), mode, ready, received], {
          cwd: dir,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          detached: true,
        });
        wrappers.push(child);
        return { child, ready, received, cancel };
      };
      const completion = (child: ChildProcess) => {
        let stderr = '';
        child.stderr?.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
        const code = new Promise<number | null>((resolveExit, reject) => {
          child.once('error', reject);
          child.once('close', resolveExit);
        });
        return { code, stderr: () => stderr };
      };
      const ignored = start('ignore');
      const ignoredDone = completion(ignored.child);
      const ignoredPids = await readyPids(ignored.ready);
      descendants.push(ignoredPids.descendant);
      await waitForAlive(ignoredPids.descendant);
      if (process.platform !== 'win32') await waitForExited(ignoredPids.parent);
      const ignoredStarted = Date.now();
      if (process.platform === 'win32') writeFileSync(ignored.cancel, 'cancel');
      else {
        expect(ignored.child.kill('SIGTERM')).toBe(true);
        await expect.poll(() => existsSync(ignored.received), { timeout: 5_000 }).toBe(true);
        expect(ignored.child.kill('SIGTERM')).toBe(true);
      }
      expect(await ignoredDone.code, ignoredDone.stderr()).toBe(143);
      await waitForExited(ignoredPids.descendant);
      if (process.platform !== 'win32') {
        expect(Date.now() - ignoredStarted).toBeGreaterThanOrEqual(2_800);
        expect(readFileSync(ignored.received, 'utf8')).toBe('SIGTERM\n');
      }

      const early = start('early');
      const earlyDone = completion(early.child);
      const earlyPids = await readyPids(early.ready);
      await waitForAlive(earlyPids.parent);
      const earlyStarted = Date.now();
      if (process.platform === 'win32') writeFileSync(early.cancel, 'cancel');
      else expect(early.child.kill('SIGTERM')).toBe(true);
      expect(await earlyDone.code, earlyDone.stderr()).toBe(143);
      if (process.platform !== 'win32') {
        expect(Date.now() - earlyStarted).toBeLessThan(2_500);
        expect(readFileSync(early.received, 'utf8')).toBe('SIGTERM\n');
      }
    } finally {
      for (const pid of descendants) if (alive(pid)) process.kill(pid, 'SIGKILL');
      for (const child of wrappers) stopFixtureChild(child);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('help 与缺失、歧义、错误版本及无效 DSH_NODE_BIN 均在运行脚本前失败', () => {
    const { dir, run } = fixture();
    try {
      const help = run([runtimeScript, '--help'], { PATH: '' });
      expect(help.status, help.stderr).toBe(0);
      expect(help.stdout).toContain('Usage:');
      const empty = run([runtimeScript], { PATH: '' });
      expect(empty.status).toBe(1);
      expect(empty.stdout).toContain('Usage:');
      writeFileSync(join(dir, '.node-version'), '');
      expect(run([runtimeScript, 'node', '-v'], { PATH: '' }).stderr).toContain('one exact version');
      writeFileSync(join(dir, '.node-version'), required + '\n25.0.0\n');
      expect(run([runtimeScript, 'node', '-v'], { PATH: '' }).stderr).toContain('one exact version');
      writeFileSync(join(dir, '.node-version'), '24.x\n');
      expect(run([runtimeScript, 'node', '-v'], { PATH: '' }).stderr).toContain('exact Node.js version');
      rmSync(join(dir, '.node-version'));
      expect(run([runtimeScript, 'node', '-v'], { PATH: '' }).stderr).toContain('Missing .node-version');
      writeFileSync(join(dir, '.node-version'), required + '\n');
      const wrong = run([runtimeScript, 'node', '-v'], { DSH_NODE_BIN: join(dir, 'missing-node') });
      expect(wrong.status).not.toBe(0);
      expect(wrong.stderr).toContain('DSH_NODE_BIN is not Node.js ' + required);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('匹配的已安装 Node 运行命令，路径只在子进程前移且保持其他环境', () => {
    const { dir, run, log } = fixture();
    try {
      const originalPath = process.env.PATH ?? '';
      const result = run([runtimeScript, 'node', join(dir, 'scripts/record.mjs'), log], { PATH: originalPath, FIXTURE_MARKER: 'kept' });
      expect(result.status, result.stderr).toBe(0);
      const [row] = rows(log);
      expect(row?.version).toBe('v' + required);
      expect(row).toBeDefined();
      if (row) {
        expectRuntimePath(row);
        expect(row.path.endsWith(originalPath)).toBe(true);
        expect(row.marker).toBe('kept');
        expect(canonical(row.cwd)).toBe(canonical(dir));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('pnpm shim 不调用 cmd，经匹配 Node 执行脚本并记录版本与可执行路径', () => {
    const { dir, run, log } = fixture();
    try {
      const result = run([runtimeScript, 'pnpm', 'run', 'fixture'], { PATH: process.env.PATH });
      expect(result.status, result.stderr).toBe(0);
      const [row] = rows(log);
      expect(row).toBeDefined();
      if (row) {
        expect(row.version).toBe('v' + required);
        expectRuntimeOnPath(row);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Windows cmd 与 ps1 shim 缺少 JavaScript 入口时明确拒绝且不执行', () => {
    if (process.platform !== 'win32') return;
    const { dir, run } = fixture();
    const bin = mkdtempSync(join(tmpdir(), 'dsh-shim-'));
    try {
      const marker = join(dir, 'invoked.txt');
      const shim = join(bin, 'unsafe.cmd');
      writeFileSync(shim, '@echo off\r\necho unsafe > "' + marker + '"\r\n');
      const byPath = run([runtimeScript, 'unsafe'], { PATH: bin + delimiter + (process.env.PATH ?? '') });
      expect(byPath.status).not.toBe(0);
      expect(byPath.stderr).toContain('refusing to invoke a cmd shim');
      expect(existsSync(marker)).toBe(false);
      const explicit = run([runtimeScript, shim], { PATH: process.env.PATH });
      expect(explicit.status).not.toBe(0);
      expect(explicit.stderr).toContain('refusing to invoke a cmd shim');
      const script = join(bin, 'unsafe.ps1');
      writeFileSync(script, '');
      const powershell = run([runtimeScript, script], { PATH: process.env.PATH });
      expect(powershell.status).not.toBe(0);
      expect(powershell.stderr).toContain('refusing to invoke a cmd shim');
      expect(existsSync(marker)).toBe(false);
      const configuredShim = run([runtimeScript, 'pnpm', '--version'], { PNPM_BIN: shim, PATH: process.env.PATH });
      expect(configuredShim.status).not.toBe(0);
      expect(configuredShim.stderr).toContain('refusing to invoke a cmd shim');
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });

  test('dev:run 在 Windows 上直接经匹配 Node 执行项目本地 bin 脚本而不经过 cmd', () => {
    if (process.platform !== 'win32') return;
    const result = spawnSync(process.execPath, [runtimeScript, 'tsc', '--version'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      env: baseEnv(),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toMatch(/^Version \d+\.\d+\.\d+/u);
  });

  test('公开 pnpm dev:doctor 入口强制精确 Node 版本并报告 pnpm 与本地工具', () => {
    const { dir, run } = fixture();
    const bin = mkdtempSync(join(tmpdir(), 'dsh-ael-'));
    try {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          name: 'doctor-fixture',
          version: '1.0.0',
          packageManager: repoManifest.packageManager,
          engines: { node: '^22.19.0 || >=24.0.0' },
          scripts: { 'dev:doctor': 'node "' + worktreeScript.replaceAll('\\', '/') + '" doctor' },
        }),
      );
      mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
      for (const tool of ['tsc', 'tla', 'e2e', 'oxlint']) writeFileSync(join(dir, 'node_modules', '.bin', tool), '');
      const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, env: baseEnv() });
      expect(git('init', '-q').status).toBe(0);
      fakeAel(bin);
      const path = bin + delimiter + (process.env.PATH ?? '');
      const doctor = run([runtimeScript, 'pnpm', '--silent', 'dev:doctor'], { PATH: path });
      expect(doctor.status, doctor.stderr).toBe(0);
      const report = JSON.parse(doctor.stdout.trim()) as {
        node: string;
        expectedNode: string;
        nodePath: string;
        packageManager: string;
        ael: string;
        jevInProcess: boolean;
      };
      expect(report.node).toBe('v' + required);
      expect(report.expectedNode).toBe(required);
      expect(existsSync(report.nodePath)).toBe(true);
      expect(report.packageManager).toBe(repoManifest.packageManager);
      expect(report.ael).not.toBe('');
      expect(report.jevInProcess).toBe(false);
      const nested = spawnSync(process.execPath, [worktreeScript, 'doctor'], {
        cwd: join(dir, 'scripts'),
        encoding: 'utf8',
        windowsHide: true,
        env: baseEnv({ PATH: path }),
      });
      expect(nested.status).not.toBe(0);
      expect(nested.stderr).toContain('Run setup, cleanup or doctor from the project root.');
      writeFileSync(join(dir, '.node-version'), '99.99.99\n');
      const missing = run([worktreeScript, 'doctor'], { PATH: path });
      expect(missing.status).not.toBe(0);
      expect(missing.stderr).toContain('No installed Node.js 99.99.99');
      rmSync(join(dir, '.node-version'));
      const absent = run([worktreeScript, 'doctor'], { PATH: path });
      expect(absent.status).not.toBe(0);
      expect(absent.stderr).toContain('Missing .node-version');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
