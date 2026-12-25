import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'e2e';

import { processStartedAt, runCapture, stopProcess } from '../scripts/verify-live/shared.ts';

const windowsOnly = process.platform === 'win32';
const VERIFY_SCRIPT = fileURLToPath(new URL('../scripts/verify-live.ts', import.meta.url));

async function alive(pid: number): Promise<boolean> {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `[bool](Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction SilentlyContinue)`,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
  );
  expect(result.status).toBe(0);
  return result.stdout.trim() === 'True';
}

async function waitGone(pid: number): Promise<void> {
  await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false);
}

async function spawnTree(
  root: string,
  marker = join(root, `${process.pid}-${Date.now()}.pid`),
  port?: number,
): Promise<{ parent: number; descendant: number }> {
  const wrapper = join(root, 'wrapper.cjs');
  writeFileSync(
    wrapper,
    `const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
child.unref();
writeFileSync(process.argv[2], String(child.pid));
if (process.argv[3]) require('node:http').createServer((_request, response) => response.end('ok')).listen(Number(process.argv[3]), '127.0.0.1');
setInterval(() => {}, 1000);
`,
  );
  const child = spawn(process.execPath, [wrapper, marker, ...(port === undefined ? [] : [String(port)])], {
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  if (child.pid === undefined) throw new Error('wrapper did not start');
  let descendant: number | undefined;
  await expect
    .poll(
      () => {
        try {
          descendant = Number(readFileSync(marker, 'utf8'));
          return Number.isSafeInteger(descendant) && descendant > 0;
        } catch {
          return false;
        }
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return { parent: child.pid, descendant: descendant! };
}

test.describe(
  'Windows verify-live process cleanup',
  {
    platforms: ['node'],
    tags: ['smoke', 'release'],
    ...(windowsOnly ? {} : { skip: 'Windows process-tree semantics' }),
  },
  () => {
    test('stopProcess refuses to kill a PID with a mismatched identity', async () => {
      const root = mkdtempSync(join(tmpdir(), 'verify-live-stop-identity-'));
      const tree = await spawnTree(root);
      try {
        const result = await stopProcess(tree.parent, '0');
        expect(result.stopped).toBe(false);
        expect(await alive(tree.parent)).toBe(true);
        expect(await alive(tree.descendant)).toBe(true);
      } finally {
        spawnSync('taskkill.exe', ['/PID', String(tree.parent), '/T', '/F'], { windowsHide: true });
        spawnSync('taskkill.exe', ['/PID', String(tree.descendant), '/T', '/F'], { windowsHide: true });
        rmSync(root, { recursive: true, force: true });
      }
    });

    test('runCapture timeout terminates the command and its descendants', async () => {
      const root = mkdtempSync(join(tmpdir(), 'verify-live-process-tree-'));
      const marker = join(root, 'captured.pid');
      await spawnTree(root, marker);
      try {
        const result = await runCapture(process.execPath, [join(root, 'wrapper.cjs'), marker], {
          cwd: root,
          env: process.env,
          timeoutMs: 500,
        });
        const descendant = Number(readFileSync(marker, 'utf8'));
        expect(result.timedOut).toBe(true);
        expect(result.err).not.toContain('PROCESS_CLEANUP_TIMEOUT');
        await waitGone(descendant);
      } finally {
        const descendant = Number(readFileSync(marker, 'utf8'));
        spawnSync('taskkill.exe', ['/PID', String(descendant), '/T', '/F'], { windowsHide: true });
        rmSync(root, { recursive: true, force: true });
      }
    });

    test('stopProcess verifies disappearance through CIM and kills the whole process tree', async () => {
      const root = mkdtempSync(join(tmpdir(), 'verify-live-stop-tree-'));
      const tree = await spawnTree(root);
      try {
        const startedAt = await processStartedAt(tree.parent);
        expect(startedAt).toBeDefined();
        const result = await stopProcess(tree.parent, startedAt!);
        expect(result.stopped).toBe(true);
        await waitGone(tree.parent);
        await waitGone(tree.descendant);
      } finally {
        spawnSync('taskkill.exe', ['/PID', String(tree.parent), '/T', '/F'], { windowsHide: true });
        spawnSync('taskkill.exe', ['/PID', String(tree.descendant), '/T', '/F'], { windowsHide: true });
        rmSync(root, { recursive: true, force: true });
      }
    });

    test('verify-live teardown kills the process tree, releases the port, and removes its directories', async () => {
      const root = mkdtempSync(join(tmpdir(), 'verify-live-teardown-tree-'));
      const claim = `cleanup-${process.pid}-${Date.now()}`;
      const artifact = resolve(tmpdir(), 'dsh-reach-verify', claim);
      const run = join(artifact, 'run');
      const home = join(run, 'home');
      const profile = join(home, 'profiles', 'web');
      const port = 20_000 + (process.pid % 20_000);
      const sessionPath = join(artifact, 'session.json');
      const tree = await spawnTree(root, join(root, 'teardown.pid'), port);
      mkdirSync(run, { recursive: true });
      try {
        await expect.poll(() => portOpen(port), { timeout: 15_000 }).toBe(true);
        const startedAt = await processStartedAt(tree.parent);
        expect(startedAt).toBeDefined();
        writeFileSync(
          sessionPath,
          JSON.stringify({
            claim,
            artifactDir: artifact,
            tempDir: run,
            homeDir: home,
            profileDir: profile,
            pid: tree.parent,
            pidStartedAt: startedAt,
            port,
          }),
        );
        const result = spawnSync(process.execPath, [VERIFY_SCRIPT, '--teardown', sessionPath], {
          encoding: 'utf8',
          timeout: 45_000,
          windowsHide: true,
        });
        expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
        expect(result.stdout).toContain('VERIFIED');
        await waitGone(tree.parent);
        await waitGone(tree.descendant);
        expect(existsSync(run)).toBe(false);
        expect(existsSync(artifact)).toBe(false);
        await expect.poll(() => portOpen(port), { timeout: 15_000 }).toBe(false);
      } finally {
        spawnSync('taskkill.exe', ['/PID', String(tree.parent), '/T', '/F'], { windowsHide: true });
        spawnSync('taskkill.exe', ['/PID', String(tree.descendant), '/T', '/F'], { windowsHide: true });
        rmSync(root, { recursive: true, force: true });
        rmSync(artifact, { recursive: true, force: true });
      }
    });
  },
);

function portOpen(port: number): Promise<boolean> {
  return new Promise<boolean>((settle) => {
    const socket = connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      settle(true);
    });
    socket.once('error', () => settle(false));
    socket.setTimeout(1_000, () => {
      socket.destroy();
      settle(false);
    });
  });
}
