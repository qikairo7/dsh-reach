import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'e2e';

import { aliveMany, killTreeNow } from './windows-process-query.ts';

export const windowsOnly = process.platform === 'win32';
const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const VERIFY_SCRIPT = fileURLToPath(new URL('../../scripts/verify-live.ts', import.meta.url));
export const LIVE_TIMEOUT_MS = 2_500;
let claimCounter = 0;

export interface ProcessPair {
  parent: number;
  descendant: number;
}

export interface TreeIdentity extends ProcessPair {
  port: number;
}

interface LiveFixture {
  root: string;
  marker: string;
  dummyPackage: string;
  claim: string;
  artifact: string;
  run: string;
}

interface VersionFixture extends LiveFixture {
  hostRoot: string;
  versionMarker: string;
}

interface CliResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function isPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isPort(value: unknown): value is number {
  return isPid(value) && value <= 65_535;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isProcessPair(value: unknown): value is ProcessPair {
  return (
    value !== null &&
    typeof value === 'object' &&
    'parent' in value &&
    'descendant' in value &&
    isPid(value.parent) &&
    isPid(value.descendant)
  );
}

function isTreeIdentity(value: unknown): value is TreeIdentity {
  return isProcessPair(value) && 'port' in value && isPort(value.port);
}

export function readProcessPair(marker: string): ProcessPair | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(marker, 'utf8'));
    return isProcessPair(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function readTreeIdentity(marker: string): TreeIdentity | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(marker, 'utf8'));
    return isTreeIdentity(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function alive(pid: number): Promise<boolean> {
  return (await aliveMany([pid])).get(pid) === true;
}

export async function waitGoneMany(pids: readonly number[], timeoutMs = 15_000): Promise<void> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('进程退出等待超时无效');
  await expect
    .poll(async () => [...(await aliveMany(pids)).values()].every((value) => value === false), {
      timeout: timeoutMs,
      message: `进程未在 ${timeoutMs} ms 内退出：${pids.join(', ')}`,
    })
    .toBe(true);
}

export async function waitGone(pid: number): Promise<void> {
  await waitGoneMany([pid]);
}

export function removeArtifact(artifact: string): void {
  rmSync(artifact, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
}

export async function cleanupProcesses(
  trees: Array<Partial<ProcessPair> | undefined>,
  roots: string | readonly string[],
  artifact: string,
): Promise<void> {
  const directories = typeof roots === 'string' ? [roots] : roots;
  const candidates = [...new Set(trees.flatMap((tree) => [tree?.descendant, tree?.parent]).filter(isPid))];
  try {
    for (const directory of directories) await rm(directory, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
    for (const pid of candidates) killTreeNow(pid);
    await waitGoneMany(candidates);
  } finally {
    removeArtifact(artifact);
  }
}

function readPackageName(): string {
  const manifest: unknown = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'));
  if (
    typeof manifest !== 'object' ||
    manifest === null ||
    !('name' in manifest) ||
    typeof manifest.name !== 'string' ||
    manifest.name === ''
  ) {
    throw new Error('package.json name missing');
  }
  return manifest.name;
}

function writeFakePlugin(run: string, packageName: string): void {
  const script = [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    'const profileDir = process.env.DSH_PROFILE_DIR;',
    'if (!profileDir) process.exit(2);',
    'const packageName = ' + JSON.stringify(packageName) + ';',
    "const packageDir = path.join(profileDir, 'node_modules', ...packageName.split('/'));",
    'fs.mkdirSync(packageDir, { recursive: true });',
    "fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: packageName, version: '0.0.0-test' }));",
  ].join('\n');
  writeFileSync(join(run, 'plugin.js'), script);
}

function writeFakeWeb(run: string, marker: string, watchDir: string, announce: boolean): void {
  const script = [
    "const { spawn } = require('node:child_process');",
    "const fs = require('node:fs');",
    "const http = require('node:http');",
    'const args = process.argv.slice(2);',
    "const portIndex = args.indexOf('--port');",
    'const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 0;',
    'const watchDir = ' + JSON.stringify(watchDir) + ';',
    'const marker = ' + JSON.stringify(marker) + ';',
    'const announce = ' + (announce ? 'true' : 'false') + ';',
    'const childScript = "const fs = require(\'node:fs\'); const dir = process.argv[1]; setInterval(() => { if (!fs.existsSync(dir)) process.exit(0); }, 100);";',
    "const descendant = spawn(process.execPath, ['-e', childScript, watchDir], { detached: true, stdio: 'ignore', windowsHide: true });",
    'if (descendant.pid === undefined) process.exit(3);',
    'descendant.unref();',
    "const server = http.createServer((_request, response) => response.end('ok'));",
    "server.listen(port, '127.0.0.1', () => {",
    '  const address = server.address();',
    "  if (address === null || typeof address === 'string') process.exit(4);",
    '  fs.writeFileSync(marker, JSON.stringify({ parent: process.pid, descendant: descendant.pid, port: address.port }));',
    "  if (announce) console.log('dsh web: http://127.0.0.1:' + String(address.port));",
    '});',
    'setInterval(() => { if (!fs.existsSync(watchDir)) process.exit(0); }, 100);',
  ].join('\n');
  writeFileSync(join(run, 'web.js'), script);
}

function writeFakeHost(
  hostRoot: string,
  packageName: string,
  watchDir: string,
  webMarker: string,
  versionMarker: string,
  announce: boolean,
): void {
  const packageRoot = join(hostRoot, 'node_modules', '@deepseek-ai', 'dsh');
  const libDir = join(packageRoot, 'lib');
  mkdirSync(libDir, { recursive: true });
  writeFileSync(join(hostRoot, 'dsh.cmd'), '@echo off\r\n');
  writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.0.0-test' }));
  const script = [
    "const { spawn } = require('node:child_process');",
    "const fs = require('node:fs');",
    "const http = require('node:http');",
    "const path = require('node:path');",
    'const args = process.argv.slice(2);',
    'const watchDir = ' + JSON.stringify(watchDir) + ';',
    'const webMarker = ' + JSON.stringify(webMarker) + ';',
    'const versionMarker = ' + JSON.stringify(versionMarker) + ';',
    'const announce = ' + (announce ? 'true' : 'false') + ';',
    'const packageName = ' + JSON.stringify(packageName) + ';',
    "if (args[0] === 'plugin') {",
    '  const profileDir = process.env.DSH_PROFILE_DIR;',
    '  if (!profileDir) process.exit(2);',
    "  const packageDir = path.join(profileDir, 'node_modules', ...packageName.split('/'));",
    '  fs.mkdirSync(packageDir, { recursive: true });',
    "  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: packageName, version: '0.0.0-test' }));",
    '  process.exit(0);',
    '}',
    'const childScript = "const fs = require(\'node:fs\'); const dir = process.argv[1]; setInterval(() => { if (!fs.existsSync(dir)) process.exit(0); }, 100);";',
    "const descendant = spawn(process.execPath, ['-e', childScript, watchDir], { detached: true, stdio: 'ignore', windowsHide: true });",
    'if (descendant.pid === undefined) process.exit(3);',
    'descendant.unref();',
    "if (args[0] === 'web') {",
    "  const portIndex = args.indexOf('--port');",
    '  const port = portIndex >= 0 ? Number(args[portIndex + 1]) : 0;',
    "  const server = http.createServer((_request, response) => response.end('ok'));",
    "  server.listen(port, '127.0.0.1', () => {",
    '    const address = server.address();',
    "    if (address === null || typeof address === 'string') process.exit(4);",
    '    fs.writeFileSync(webMarker, JSON.stringify({ parent: process.pid, descendant: descendant.pid, port: address.port }));',
    "    if (announce) console.log('dsh web: http://127.0.0.1:' + String(address.port));",
    '  });',
    '  setInterval(() => { if (!fs.existsSync(watchDir)) process.exit(0); }, 100);',
    '}',
    "else if (args[0] === '--version') {",
    '  fs.writeFileSync(versionMarker, JSON.stringify({ parent: process.pid, descendant: descendant.pid }));',
    '  setInterval(() => { if (!fs.existsSync(watchDir)) process.exit(0); }, 100);',
    '}',
    'else process.exit(5);',
  ].join('\n');
  writeFileSync(join(libDir, 'bin.js'), script);
}

export function nextClaim(prefix: string): string {
  claimCounter += 1;
  return prefix + '-' + String(process.pid) + '-' + String(Date.now()) + '-' + String(claimCounter);
}

export function prepareLiveFixture(announce: boolean): LiveFixture {
  const root = mkdtempSync(join(tmpdir(), 'verify-live-cli-'));
  const marker = join(root, 'tree.json');
  const claim = nextClaim('verify-live');
  const artifact = join(tmpdir(), 'dsh-reach-verify', claim);
  const run = join(artifact, 'run');
  mkdirSync(run, { recursive: true });
  const packageName = readPackageName();
  writeFakePlugin(run, packageName);
  writeFakeWeb(run, marker, root, announce);
  const dummyPackage = join(root, 'fixture.tgz');
  writeFileSync(dummyPackage, 'fixture');
  return { root, marker, dummyPackage, claim, artifact, run };
}

export function prepareVersionFixture(announce: boolean): VersionFixture {
  const root = mkdtempSync(join(tmpdir(), 'verify-live-version-'));
  const marker = join(root, 'web.json');
  const versionMarker = join(root, 'version.json');
  const hostRoot = join(root, 'host');
  const claim = nextClaim('verify-live-version');
  const artifact = join(tmpdir(), 'dsh-reach-verify', claim);
  const run = join(artifact, 'run');
  mkdirSync(run, { recursive: true });
  writeFakeHost(hostRoot, readPackageName(), root, marker, versionMarker, announce);
  const dummyPackage = join(root, 'fixture.tgz');
  writeFileSync(dummyPackage, 'fixture');
  return { root, marker, versionMarker, hostRoot, dummyPackage, claim, artifact, run };
}

export function liveArgs(fixture: LiveFixture, timeoutMs: number): string[] {
  return ['--live', '--package', fixture.dummyPackage, '--port', '0', '--claim', fixture.claim, '--timeout', String(timeoutMs)];
}

export function liveEnv(): NodeJS.ProcessEnv {
  return { ...process.env, DSH_BIN: process.execPath };
}

export function fakeHostEnv(fixture: VersionFixture): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: fixture.hostRoot + ';' + (process.env.PATH ?? '') };
  delete env.DSH_BIN;
  return env;
}

export function runCli(args: string[], env: NodeJS.ProcessEnv, timeoutMs = 45_000): Promise<CliResult> {
  return new Promise<CliResult>((resolvePromise, reject) => {
    const child = spawn(process.execPath, [VERIFY_SCRIPT, ...args], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      clearTimeout(timer);
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      } catch {}
      reject(new Error('verify-live CLI timeout'));
    }, timeoutMs);
    if (child.stdout === null || child.stderr === null) {
      clearTimeout(timer);
      reject(new Error('verify-live CLI stdio unavailable'));
      return;
    }
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      resolvePromise({ status, signal, stdout, stderr });
    });
  });
}

export function writeSession(claim: string, pid: number, port: number): { artifact: string; run: string; sessionPath: string } {
  const artifact = join(tmpdir(), 'dsh-reach-verify', claim);
  const run = join(artifact, 'run');
  const home = join(run, 'home');
  const profileDir = join(home, 'profiles', 'web');
  mkdirSync(run, { recursive: true });
  const sessionPath = join(artifact, 'session.json');
  writeFileSync(
    sessionPath,
    JSON.stringify({
      claim,
      artifactDir: artifact,
      tempDir: run,
      homeDir: home,
      profileDir,
      pid,
      port,
    }),
  );
  return { artifact, run, sessionPath };
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolvePromise);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('无法分配临时端口');
  await new Promise<void>((resolvePromise, reject) => {
    server.close((error) => (error ? reject(error) : resolvePromise()));
  });
  return address.port;
}

export function portOpen(port: number): Promise<boolean> {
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
