import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OFFLINE_GUARD = pathToFileURL(resolve(ROOT, 'e2e/lib/offline-guard.mjs')).href;
const SIBLING_ENTRIES = new Set(['check-build.mjs', 'check-doc-guards.mjs', 'check-no-comments.mjs', 'check-invariants.mjs']);
const GATE_ROOTS = ['scripts', 'e2e/contracts'];
const EXCLUDED_GATES = new Set([...SIBLING_ENTRIES].map((name) => `scripts/${name}`));

export async function discoverGates(base = ROOT) {
  const gates = [];
  const seen = new Map();
  for (const root of GATE_ROOTS) {
    let entries;
    try {
      entries = await readdir(resolve(base, root), { withFileTypes: true });
    } catch {
      throw new Error(`gate root missing: ${root}`);
    }
    const candidates = entries
      .filter((entry) => entry.isFile() && /^check-.+\.mjs$/u.test(entry.name))
      .map((entry) => `${root}/${entry.name}`)
      .filter((path) => !EXCLUDED_GATES.has(path))
      .sort();
    if (candidates.length === 0) throw new Error(`gate root empty: ${root} has no check-*.mjs gates`);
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

export function readTally(stdout) {
  for (const line of stdout.split(/\r?\n/u).reverse()) {
    const match = TALLY.exec(line);
    if (match !== null) return { passed: Number(match[1]), failed: Number(match[2]), skipped: Number(match[3]) };
  }
  return null;
}

function tallyOutcome(result) {
  const tally = readTally(result.stdout);
  if (tally === null) return { tally, failure: `exit ${result.code}, missing tally` };
  if (tally.failed > 0) return { tally, failure: `exit ${result.code}, ${tally.failed} failed` };
  if (tally.passed + tally.skipped === 0) return { tally, failure: `exit ${result.code}, zero executed` };
  return { tally, failure: result.code === 0 ? null : `exit ${result.code}, 0 failed` };
}

function gateNameOf(entry) {
  return String(entry).replace(/^(?:scripts|e2e\/contracts)\//u, '');
}

export function runGate(script, env) {
  const started = process.hrtime.bigint();
  return new Promise((settle) => {
    const child = spawn(process.execPath, ['--import', OFFLINE_GUARD, resolve(ROOT, script)], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('error', (error) => settle({ code: -1, stdout, stderr: `${stderr}${error.message}\n`, ms: elapsed(started) }));
    child.on('close', (code) => settle({ code: code ?? -1, stdout, stderr, ms: elapsed(started) }));
  });
}

function elapsed(started) {
  return Number((process.hrtime.bigint() - started) / 1_000_000n);
}

function report(name, tally, ms) {
  const counts = tally === null ? 'no tally' : `passed ${tally.passed} / failed ${tally.failed} / skipped ${tally.skipped}`;
  return `${name.padEnd(28)} ${counts.padEnd(34)} ${String(ms).padStart(6)} ms`;
}

function dump(result) {
  for (const stream of [result.stdout, result.stderr]) {
    for (const line of stream.split(/\r?\n/u)) if (line !== '') console.error(`  | ${line}`);
  }
}

export async function runGates(env) {
  const gates = await discoverGates(ROOT);
  if (gates.length === 0) {
    throw new Error('no check-*.mjs gates found under scripts/ and e2e/contracts/');
  }
  const failures = [];
  let passed = 0;
  let skipped = 0;
  const results = new Array(gates.length);
  let next = 0;
  async function worker() {
    while (next < gates.length) {
      const index = next;
      next += 1;
      results[index] = await runGate(gates[index], env);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, gates.length) }, () => worker()));
  for (const [index, result] of results.entries()) {
    const name = gateNameOf(gates[index]);
    const { tally, failure } = tallyOutcome(result);
    const line = report(name, tally, result.ms);
    if (failure === null) {
      console.log(line);
    } else {
      console.error(`${line}  FAILED`);
      dump(result);
      failures.push(`${name}: ${failure}`);
      continue;
    }
    passed += tally.passed;
    skipped += tally.skipped;
  }
  return { count: gates.length, passed, skipped, failures };
}
