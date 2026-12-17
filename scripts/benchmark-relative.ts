#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compare, measure } from './helpers/performance-probes.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const RUNTIME_EXTENSION = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
const RUNTIME_ARGS = RUNTIME_EXTENSION === '.ts' ? ['--import', import.meta.resolve('tsx')] : [];
const OFFLINE_GUARD_URL = pathToFileURL(resolve(ROOT, `e2e/lib/offline-guard${RUNTIME_EXTENSION}`)).href;
const HASH_SEED = 42;
const CHILD_NODE_ARGS = [`--hash-seed=${HASH_SEED}`, ...RUNTIME_ARGS, '--import', OFFLINE_GUARD_URL, SCRIPT_PATH, '--worker'];
const TARGET_FILES = ['src/intent.ts', 'src/errors.ts', 'src/text.ts', 'src/roles.ts', 'src/technical.ts'];
const RUN_ORDER = ['base', 'head', 'head', 'base', 'base', 'head', 'head', 'base'];
const PROCESS_TIMEOUT_MS = 10_000;
const MAX_OUTPUT = 4 * 1024 * 1024;
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
const ENV_KEYS = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
]);
const CHILD_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key, value]) => value !== undefined && ENV_KEYS.has(key.toUpperCase())),
);

function git(args: string[], options: { encoding: null }): Buffer;
function git(args: string[], options?: Record<string, unknown>): string;
function git(args: string[], options: Record<string, unknown> = {}): string | Buffer {
  return execFileSync('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: GIT_ENV,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    ...options,
  }) as string | Buffer;
}

async function worker() {
  const [{ classifyIntent }, { classifyFailure }, { detectLanguage }] = await Promise.all([
    import(pathToFileURL(resolve('src/intent.ts')).href),
    import(pathToFileURL(resolve('src/errors.ts')).href),
    import(pathToFileURL(resolve('src/text.ts')).href),
  ]);
  process.stdout.write(JSON.stringify(measure({ classifyIntent, classifyFailure, detectLanguage }, { relative: true })));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--base' || args[1].length === 0) {
    throw new Error('用法：pnpm bench:relative --base <本地 Git ref>');
  }
  const baseSha = git(['rev-parse', '--verify', '--end-of-options', `${args[1]}^{commit}`]).trim();
  const headSha = git(['rev-parse', 'HEAD']).trim();
  const dirty = git(['status', '--porcelain']).trim().length > 0;
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-bench-relative-'));
  try {
    writeFileSync(join(tempDir, 'package.json'), '{"type":"module"}\n');
    const sides: Array<[string, Array<[string, Buffer]>]> = [
      ['base', TARGET_FILES.map((path): [string, Buffer] => [path, git(['show', `${baseSha}:${path}`], { encoding: null })])],
      ['head', TARGET_FILES.map((path): [string, Buffer] => [path, readFileSync(resolve(ROOT, path))])],
    ];
    for (const [side, files] of sides) {
      for (const [path, content] of files) {
        const target = join(tempDir, side, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content);
      }
    }
    const baseRuns: unknown[] = [];
    const headRuns: unknown[] = [];
    for (const side of RUN_ORDER) {
      const stdout = execFileSync(process.execPath, CHILD_NODE_ARGS, {
        cwd: join(tempDir, side),
        env: CHILD_ENV,
        encoding: 'utf8',
        timeout: PROCESS_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_OUTPUT,
        windowsHide: true,
      });
      (side === 'base' ? baseRuns : headRuns).push(JSON.parse(stdout));
    }
    const results = compare(baseRuns, headRuns);
    const report = {
      node: process.version,
      platform: process.platform,
      hashSeed: HASH_SEED,
      baseSha,
      candidate: { kind: 'worktree', headSha, dirty },
      order: RUN_ORDER,
      raw: { base: baseRuns, head: headRuns },
      results,
    };
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (results.some((row) => row.status === 'floor')) process.exitCode = 1;
  } finally {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

try {
  if (process.argv[2] === '--worker') await worker();
  else await main();
} catch (error) {
  process.stderr.write(`bench:relative: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
