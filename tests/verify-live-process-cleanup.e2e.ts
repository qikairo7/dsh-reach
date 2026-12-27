import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, test } from 'e2e';

import { processStartedAt, runCapture, stopProcess } from '../scripts/verify-live/shared.ts';

const windowsOnly = process.platform === 'win32';
const VERIFY_SCRIPT = fileURLToPath(new URL('../scripts/verify-live.ts', import.meta.url));

interface TreeIdentity {
  parent: number;
  descendant: number;
}

function isPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

const execFileAsync = promisify(execFile);

async function alive(pid: number): Promise<boolean> {
  const { stdout } = await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference='Stop'; [bool](Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction Stop)`,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
  );
  const output = stdout.trim();
  if (output !== 'True' && output !== 'False') throw new Error('Windows CIM 进程查询返回无效结果');
  return output === 'True';
}

async function waitGone(pid: number): Promise<void> {
  await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false);
}

function isTreeIdentity(value: unknown): value is TreeIdentity {
  return (
    value !== null &&
    typeof value === 'object' &&
    'parent' in value &&
    'descendant' in value &&
    isPid(value.parent) &&
    isPid(value.descendant)
  );
}

function readTreeIdentity(marker: string): TreeIdentity | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(marker, 'utf8'));
    return isTreeIdentity(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

async function cleanupTree(tree: Partial<TreeIdentity> | undefined, root: string): Promise<void> {
  const candidates = [tree?.descendant, tree?.parent].filter(isPid);
  await rm(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
  for (const pid of candidates) await waitGone(pid);
}

function writeWrapper(root: string): string {
  const wrapper = join(root, 'wrapper.cjs');
  writeFileSync(
    wrapper,
    `const { spawn } = require('node:child_process');
const { existsSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');
const dir = dirname(process.argv[2]);
const childScript = "const fs = require('node:fs'); const dir = process.argv[1]; setInterval(() => { if (!fs.existsSync(dir)) process.exit(0); }, 100);";
const child = spawn(process.execPath, ['-e', childScript, dir], { detached: true, stdio: 'ignore' });
child.unref();
writeFileSync(process.argv[2], JSON.stringify({ parent: process.pid, descendant: child.pid }));
if (process.argv[3]) require('node:http').createServer((_request, response) => response.end('ok')).listen(Number(process.argv[3]), '127.0.0.1');
setInterval(() => { if (!existsSync(dir)) process.exit(0); }, 100);
`,
  );
  return wrapper;
}

async function spawnTree(root: string, marker = join(root, 'tree.json'), port?: number): Promise<TreeIdentity> {
  const wrapper = writeWrapper(root);
  const child = spawn(process.execPath, [wrapper, marker, ...(port === undefined ? [] : [String(port)])], {
    stdio: 'ignore',
    windowsHide: true,
  });
  const spawnedPid = child.pid;
  let tracked: Partial<TreeIdentity> = spawnedPid === undefined ? {} : { parent: spawnedPid };
  child.unref();
  try {
    if (spawnedPid === undefined) throw new Error('wrapper did not start');
    await expect
      .poll(
        () => {
          const identity = readTreeIdentity(marker);
          if (identity?.parent !== spawnedPid) return false;
          tracked = identity;
          return true;
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    const identity = readTreeIdentity(marker);
    if (identity?.parent !== spawnedPid) throw new Error('wrapper marker did not match the spawned process');
    return identity;
  } catch (error) {
    await cleanupTree(tracked, root);
    throw error;
  }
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
      let tree: TreeIdentity | undefined;
      try {
        const spawned = await spawnTree(root);
        tree = spawned;
        const result = await stopProcess(spawned.parent, '0');
        expect(result.stopped).toBe(false);
        expect(await alive(spawned.parent)).toBe(true);
        expect(await alive(spawned.descendant)).toBe(true);
      } finally {
        await cleanupTree(tree, root);
      }
    });

    test('processStartedAt excludes unrelated parent variables from the Windows identity query', async () => {
      const probe = new URL('../scripts/verify-live/shared.ts', import.meta.url).href;
      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `import { processStartedAt } from ${JSON.stringify(probe)}; console.log(await processStartedAt(process.pid));`,
        ],
        {
          env: {
            SystemRoot: process.env['SystemRoot'],
            TEMP: tmpdir(),
            TMP: tmpdir(),
            NODE_DEBUG: 'child_process',
            DSH_REACH_SENTINEL: 'unrelated-environment-marker',
          },
          encoding: 'utf8',
          windowsHide: true,
          timeout: 25_000,
        },
      );
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toMatch(/^\d+$/u);
      expect(result.stderr.includes('envPairs')).toBe(true);
      expect(result.stderr.includes('SystemRoot=')).toBe(true);
      expect(result.stderr.includes('unrelated-environment-marker')).toBe(false);
    });

    test('runCapture timeout terminates the command and its descendants', async () => {
      const root = mkdtempSync(join(tmpdir(), 'verify-live-process-tree-'));
      const marker = join(root, 'captured.json');
      let tree: TreeIdentity | undefined;
      try {
        const wrapper = writeWrapper(root);
        const result = await runCapture(process.execPath, [wrapper, marker], {
          cwd: tmpdir(),
          env: process.env,
          timeoutMs: 2_000,
        });
        const captured = readTreeIdentity(marker);
        tree = captured;
        expect(result.timedOut).toBe(true);
        expect(result.err).not.toContain('PROCESS_CLEANUP_TIMEOUT');
        expect(captured).toBeDefined();
        if (captured === undefined) throw new Error('timeout wrapper did not write its process identity');
        await waitGone(captured.parent);
        await waitGone(captured.descendant);
      } finally {
        await cleanupTree(tree, root);
      }
    });

    test('stopProcess verifies disappearance through CIM and kills the whole process tree', async () => {
      const root = mkdtempSync(join(tmpdir(), 'verify-live-stop-tree-'));
      let tree: TreeIdentity | undefined;
      try {
        const spawned = await spawnTree(root);
        tree = spawned;
        const startedAt = await processStartedAt(spawned.parent);
        expect(startedAt).toBeDefined();
        if (startedAt === undefined) throw new Error('process start time was not found');
        const reference = spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `(Get-CimInstance Win32_Process -Filter 'ProcessId=${spawned.parent}' -ErrorAction Stop).CreationDate.ToUniversalTime().Ticks`,
          ],
          { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
        );
        expect(reference.status).toBe(0);
        expect(startedAt).toBe(reference.stdout.trim());
        const result = await stopProcess(spawned.parent, startedAt);
        expect(result.stopped).toBe(true);
        await waitGone(spawned.parent);
        await waitGone(spawned.descendant);
      } finally {
        await cleanupTree(tree, root);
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
      let tree: TreeIdentity | undefined;
      try {
        const spawned = await spawnTree(root, join(root, 'teardown.json'), port);
        tree = spawned;
        mkdirSync(run, { recursive: true });
        await expect.poll(() => portOpen(port), { timeout: 15_000 }).toBe(true);
        const startedAt = await processStartedAt(spawned.parent);
        expect(startedAt).toBeDefined();
        if (startedAt === undefined) throw new Error('process start time was not found');
        writeFileSync(
          sessionPath,
          JSON.stringify({
            claim,
            artifactDir: artifact,
            tempDir: run,
            homeDir: home,
            profileDir: profile,
            pid: spawned.parent,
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
        await waitGone(spawned.parent);
        await waitGone(spawned.descendant);
        expect(existsSync(run)).toBe(false);
        expect(existsSync(artifact)).toBe(false);
        await expect.poll(() => portOpen(port), { timeout: 15_000 }).toBe(false);
      } finally {
        await cleanupTree(tree, root);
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
