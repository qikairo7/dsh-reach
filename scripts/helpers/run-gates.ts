import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const RUNTIME_EXTENSION = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
const OFFLINE_GUARD = pathToFileURL(resolve(ROOT, `e2e/lib/offline-guard${RUNTIME_EXTENSION}`)).href;
const SIBLING_ENTRIES = new Set(['check-build.ts', 'check-doc-guards.ts', 'check-no-comments.ts', 'check-invariants.ts']);
const GATE_ROOTS = ['scripts', 'e2e/contracts'];
const EXCLUDED_GATES = new Set([...SIBLING_ENTRIES].map((name) => `scripts/${name}`));
const DEFAULT_GATE_TIMEOUT_MS = 120_000;
const TREE_KILL_GRACE_MS = 5_000;

export interface GateTally {
  passed: number;
  failed: number;
  skipped: number;
}

export interface GateResult {
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
}

export interface GateRunSummary {
  count: number;
  passed: number;
  skipped: number;
  failures: string[];
}

function runtimeArgs(entry: string): string[] {
  const extension = extname(entry);
  return extension === '.ts' || extension === '.tsx' ? ['--import', import.meta.resolve('tsx')] : [];
}

function runtimeEntry(script: string): string {
  return RUNTIME_EXTENSION === '.js' && script.endsWith('.ts') ? `${script.slice(0, -3)}.js` : script;
}

export async function discoverGates(base = ROOT): Promise<string[]> {
  const gates: string[] = [];
  const seen = new Map<string, string>();
  for (const root of GATE_ROOTS) {
    let entries: Dirent[];
    try {
      entries = await readdir(resolve(base, root), { withFileTypes: true });
    } catch {
      throw new Error(`gate root missing: ${root}`);
    }
    const candidates = entries
      .filter((entry) => entry.isFile() && /^check-.+\.ts$/u.test(entry.name))
      .map((entry) => `${root}/${entry.name}`)
      .filter((path) => !EXCLUDED_GATES.has(path))
      .sort();
    if (candidates.length === 0) throw new Error(`gate root empty: ${root} has no check-*.ts gates`);
    for (const path of candidates) {
      const name = path.slice(root.length + 1);
      if (seen.has(name)) throw new Error(`duplicate gate name ${name}: ${seen.get(name)} and ${path}`);
      seen.set(name, path);
      gates.push(path);
    }
  }
  return gates;
}

const TALLY = /^passed (\d+) \/ failed (\d+) \/ skipped (\d+)$/u;

export function readTally(stdout: string): GateTally | null {
  for (const line of stdout.split(/\r?\n/u).reverse()) {
    const match = TALLY.exec(line);
    if (match !== null) return { passed: Number(match[1]), failed: Number(match[2]), skipped: Number(match[3]) };
  }
  return null;
}

function tallyOutcome(result: GateResult): { tally: GateTally | null; failure: string | null } {
  const tally = readTally(result.stdout);
  if (tally === null) return { tally, failure: `exit ${result.code}, missing tally` };
  if (tally.failed > 0) return { tally, failure: `exit ${result.code}, ${tally.failed} failed` };
  if (tally.passed + tally.skipped === 0) return { tally, failure: `exit ${result.code}, zero executed` };
  return { tally, failure: result.code === 0 ? null : `exit ${result.code}, 0 failed` };
}

function gateNameOf(entry: string): string {
  return String(entry).replace(/^(?:scripts|e2e\/contracts)\//u, '');
}

function gateTimeoutMs(env: NodeJS.ProcessEnv, override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) return Math.floor(override);
  const raw = env.GATE_TIMEOUT_MS;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^[0-9]+$/u.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  return DEFAULT_GATE_TIMEOUT_MS;
}

function killProcessTree(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((settle) => {
    let finished = false;
    const done = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(guard);
      settle();
    };
    const guard = setTimeout(done, TREE_KILL_GRACE_MS);
    if (process.platform === 'win32') {
      if (child.pid === undefined || child.pid <= 0) {
        try {
          child.kill('SIGKILL');
        } catch {}
        done();
        return;
      }
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      const fallback = (): void => {
        try {
          child.kill('SIGKILL');
        } catch {}
        done();
      };
      killer.once('error', fallback);
      killer.once('close', (code) => {
        if (code === 0) done();
        else fallback();
      });
      return;
    }
    if (child.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    }
    try {
      child.kill('SIGKILL');
    } catch {}
    done();
  });
}

export function runGate(script: string, env: NodeJS.ProcessEnv = process.env, timeoutOverride?: number): Promise<GateResult> {
  const started = process.hrtime.bigint();
  const entry = resolve(ROOT, runtimeEntry(script));
  const timeoutMs = gateTimeoutMs(env, timeoutOverride);
  return new Promise((settle) => {
    let settled = false;
    let timedOut = false;
    let treeKill: Promise<void> | undefined;
    let stdout = '';
    let stderr = '';
    const stopTree = (): Promise<void> => {
      treeKill ??= killProcessTree(child);
      return treeKill;
    };
    const finish = (code: number, extra?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const base = extra === undefined ? stderr : `${stderr}${extra}`;
      const timeoutNote = timedOut ? `gate timed out after ${timeoutMs}ms\n` : '';
      const withTimeout =
        timeoutNote === '' ? base : base === '' || base.endsWith('\n') ? `${base}${timeoutNote}` : `${base}\n${timeoutNote}`;
      settle({ code, stdout, stderr: withTimeout, ms: elapsed(started) });
    };
    const child = spawn(process.execPath, [...runtimeArgs(entry), '--import', OFFLINE_GUARD, entry], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    const timer = setTimeout(() => {
      timedOut = true;
      void stopTree().then(() => {
        if (settled) return;
        child.stdout.destroy();
        child.stderr.destroy();
        finish(1);
      });
    }, timeoutMs);
    child.on('error', (error) => finish(-1, `${error.message}\n`));
    child.on('close', (code) => {
      if (!timedOut) {
        finish(code ?? -1);
        return;
      }
      void stopTree().then(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code === null || code === 0 ? 1 : code);
      });
    });
  });
}

function elapsed(started: bigint): number {
  return Number((process.hrtime.bigint() - started) / 1_000_000n);
}

function gateJobs(env: NodeJS.ProcessEnv, total: number): number {
  const raw = env.GATE_JOBS;
  if (typeof raw === 'string' && /^[0-9]+$/u.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (Number.isSafeInteger(parsed) && parsed > 0) return Math.min(Math.max(1, parsed), total);
  }
  return Math.min(4, total);
}

function report(name: string, tally: GateTally | null, ms: number): string {
  const counts = tally === null ? 'no tally' : `passed ${tally.passed} / failed ${tally.failed} / skipped ${tally.skipped}`;
  return `${name.padEnd(28)} ${counts.padEnd(34)} ${String(ms).padStart(6)} ms`;
}

function dump(result: GateResult): void {
  for (const stream of [result.stdout, result.stderr]) {
    for (const line of stream.split(/\r?\n/u)) if (line !== '') console.error(`  | ${line}`);
  }
}

export async function runGates(env: NodeJS.ProcessEnv = process.env): Promise<GateRunSummary> {
  const gates = await discoverGates(ROOT);
  if (gates.length === 0) {
    throw new Error('no check-*.ts gates found under scripts/ and e2e/contracts/');
  }
  const failures: string[] = [];
  let passed = 0;
  let skipped = 0;
  const results = new Array<GateResult>(gates.length);
  let next = 0;
  async function worker() {
    while (next < gates.length) {
      const index = next;
      next += 1;
      results[index] = await runGate(gates[index], env);
    }
  }
  await Promise.all(Array.from({ length: gateJobs(env, gates.length) }, () => worker()));
  for (const [index, result] of results.entries()) {
    const name = gateNameOf(gates[index]);
    const { tally, failure } = tallyOutcome(result);
    const line = report(name, tally, result.ms);
    if (failure !== null) {
      console.error(`${line}  FAILED`);
      dump(result);
      failures.push(`${name}: ${failure}`);
      continue;
    }
    assert(tally !== null);
    console.log(line);
    passed += tally.passed;
    skipped += tally.skipped;
  }
  return { count: gates.length, passed, skipped, failures };
}
