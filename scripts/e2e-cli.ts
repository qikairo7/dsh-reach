import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { packWithCache } from './pack-cache.ts';
import { resolvePnpm } from './verify-live/shared.ts';
import { abortChild } from './process-cancellation.ts';
import { spawnManagedProcess } from './windows-job-process.ts';

const manifest = findPackageJSON('e2e', import.meta.url);
if (!manifest) throw new Error('Install the project dependencies before running e2e');
const { bin } = JSON.parse(readFileSync(manifest, 'utf8')) as { bin: { e2e: string } };
export const e2eCli = resolve(dirname(manifest), bin.e2e);

type RunOptions = {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly signal?: AbortSignal;
};

export async function runChild(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  tag?: string,
  options: RunOptions = {},
): Promise<number> {
  options.signal?.throwIfAborted();
  return new Promise<number>((resolveExit, reject) => {
    const child = spawnManagedProcess(command, args, {
      cwd: options.cwd,
      env,
      stdio: ['ignore', tag === undefined ? 'inherit' : 'pipe', tag === undefined ? 'inherit' : 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    const detachAbort = abortChild(child, options.signal);
    const outTail = { value: '' };
    const errTail = { value: '' };
    const forward = (stream: NodeJS.ReadableStream | null, target: NodeJS.WriteStream, tail: { value: string }) => {
      stream?.on('data', (chunk: Buffer | string) => {
        const lines = (tail.value + String(chunk)).split(/(?<=\n)/u);
        tail.value = lines.pop() ?? '';
        for (const line of lines) target.write(`[${tag}] ${line}`);
      });
    };
    if (tag !== undefined) {
      forward(child.stdout, process.stdout, outTail);
      forward(child.stderr, process.stderr, errTail);
    }
    const flushTails = () => {
      if (tag === undefined) return;
      if (outTail.value) process.stdout.write(`[${tag}] ${outTail.value}\n`);
      if (errTail.value) process.stderr.write(`[${tag}] ${errTail.value}\n`);
    };
    child.once('error', (error) => {
      detachAbort();
      flushTails();
      reject(error);
    });
    child.once('close', (code) => {
      detachAbort();
      flushTails();
      resolveExit(code ?? 1);
    });
  });
}

export async function captureChild(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string,
  signal?: AbortSignal,
): Promise<{ code: number; stdout: string }> {
  signal?.throwIfAborted();
  return new Promise<{ code: number; stdout: string }>((resolveResult, reject) => {
    const child = spawnManagedProcess(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    const detachAbort = abortChild(child, signal);
    let stdout = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.once('error', (error) => {
      detachAbort();
      reject(error);
    });
    child.once('close', (code) => {
      detachAbort();
      resolveResult({ code: code ?? 1, stdout });
    });
  });
}

export async function packPluginOnce(signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const pnpm = await resolvePnpm();
  if (!pnpm) throw new Error('pnpm is required to pack the desktop plugin');
  const packDir = resolve('.e2e/pack');
  mkdirSync(resolve('.e2e'), { recursive: true });
  const result = await packWithCache({
    pnpm,
    logDir: resolve('.e2e'),
    packDir,
    signal,
    log: (message) => process.stdout.write(`${message}\n`),
  });
  signal?.throwIfAborted();
  return result.tarball;
}

export const logicNetworkLogPath = resolve('.e2e/network-logic.jsonl');

export async function runLogicOnlySet(
  args: string[],
  shardWorkers: number,
  outputDir: string,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<number> {
  signal?.throwIfAborted();
  const resolvedOutput = resolve(outputDir);
  rmSync(resolvedOutput, { recursive: true, force: true });
  const cleanedArgs: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '--output' || arg === '--reporter') {
      index += 1;
      continue;
    }
    if (arg.startsWith('--output=') || arg.startsWith('--reporter=')) continue;
    cleanedArgs.push(arg);
  }
  const timingArgs = args.some((arg) => arg === '--timings' || arg.startsWith('--timings='))
    ? []
    : ['--timings', resolve('.e2e/timings/logic.json')];
  const logicArgs = [
    ...cleanedArgs,
    ...timingArgs,
    '--target',
    'logic',
    '--workers',
    String(shardWorkers),
    '--output',
    relative(process.cwd(), resolve(outputDir)).replaceAll('\\', '/') || '.',
    '--reporter',
    'junit',
  ];
  return runChild(process.execPath, [e2eCli, 'run', ...logicArgs], { ...env, DSH_E2E_NETWORK_LOG: logicNetworkLogPath }, 'logic', {
    signal,
  });
}
