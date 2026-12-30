import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { join, resolve } from 'node:path';
import { dirname } from 'node:path';
import { buildEnvironment, resolvePnpm } from './verify-live/shared.ts';

const manifest = findPackageJSON('e2e', import.meta.url);
if (!manifest) throw new Error('Install the project dependencies before running e2e');
const { bin } = JSON.parse(readFileSync(manifest, 'utf8')) as { bin: { e2e: string } };
export const e2eCli = resolve(dirname(manifest), bin.e2e);

type RunOptions = {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
};

export async function runChild(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  tag?: string,
  options: RunOptions = {},
): Promise<number> {
  return new Promise<number>((resolveExit, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env,
      stdio: ['ignore', tag === undefined ? 'inherit' : 'pipe', tag === undefined ? 'inherit' : 'pipe'],
      windowsHide: true,
    });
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
      flushTails();
      reject(error);
    });
    child.once('close', (code) => {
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
): Promise<{ code: number; stdout: string }> {
  return new Promise<{ code: number; stdout: string }>((resolveResult, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    let stdout = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.once('error', reject);
    child.once('close', (code) => resolveResult({ code: code ?? 1, stdout }));
  });
}

export async function packPluginOnce(): Promise<string> {
  const pnpm = await resolvePnpm();
  if (!pnpm) throw new Error('pnpm is required to pack the desktop plugin');
  const packDir = resolve('.e2e/pack');
  rmSync(packDir, { recursive: true, force: true });
  mkdirSync(packDir, { recursive: true });
  const code = await runChild(pnpm.command, [...pnpm.prefix, 'pack', '--pack-destination', packDir], buildEnvironment());
  const tarball = readdirSync(packDir).find((name) => name.endsWith('.tgz'));
  if (code !== 0 || tarball === undefined) throw new Error(`pnpm pack failed with exit code ${code}`);
  return join(packDir, tarball);
}

export const logicNetworkLogPath = resolve('.e2e/network-logic.jsonl');

export async function runLogicOnlySet(
  args: string[],
  shardWorkers: number,
  outputDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  rmSync(outputDir, { recursive: true, force: true });
  const timings =
    shardWorkers > 1 && !args.some((arg) => arg === '--timings' || arg.startsWith('--timings='))
      ? ['--timings', '.e2e/logic-timings.json']
      : [];
  const logicArgs = [
    ...args,
    ...timings,
    '--target',
    'logic',
    '--workers',
    String(shardWorkers),
    '--output',
    outputDir,
    '--reporter',
    'junit',
  ];
  return runChild(process.execPath, [e2eCli, 'run', ...logicArgs], { ...env, DSH_E2E_NETWORK_LOG: logicNetworkLogPath }, 'logic');
}
