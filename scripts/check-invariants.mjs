#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

globalThis.fetch = () => {
  throw new Error('check-invariants.mjs must not reach the network');
};

const SIBLING_ENTRIES = new Set([
  'check-build.mjs',
  'check-no-comments.mjs',
  'check-syntax.mjs',
  'check-invariants.mjs',
  'check-order-sync.mjs',
]);

export async function discoverGates() {
  let names;
  try {
    names = await readdir(resolve(ROOT, 'scripts'));
  } catch {
    names = [];
  }
  return names
    .filter((name) => /^check-.+\.mjs$/u.test(name) && !SIBLING_ENTRIES.has(name))
    .sort()
    .map((name) => `scripts/${name}`);
}

const TALLY = /^passed (\d+) \/ failed (\d+) \/ skipped (\d+)$/u;

export function readTally(stdout) {
  for (const line of stdout.split(/\r?\n/u).reverse()) {
    const match = TALLY.exec(line);
    if (match !== null) return { passed: Number(match[1]), failed: Number(match[2]), skipped: Number(match[3]) };
  }
  return null;
}

function runGate(script) {
  const started = process.hrtime.bigint();
  return new Promise((settle) => {
    const child = spawn(process.execPath, [resolve(ROOT, script)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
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

async function main() {
  const gates = await discoverGates();
  if (gates.length === 0) {
    console.error('no check-*.mjs gates found under scripts/: nothing would be guarded, so this run fails');
    process.exitCode = 1;
    return;
  }
  const started = process.hrtime.bigint();
  const failures = [];
  let passed = 0;
  let skipped = 0;
  for (const script of gates) {
    const name = script.replace(/^scripts\//u, '');
    const result = await runGate(script);
    const tally = readTally(result.stdout);
    if (result.code !== 0 || tally === null) {
      failures.push(`${name}: exit ${result.code}${tally === null ? ', no passed/failed tally' : ''}`);
      console.error(`${report(name, tally, result.ms)}  FAILED`);
      for (const stream of [result.stdout, result.stderr]) {
        for (const line of stream.split(/\r?\n/u)) if (line !== '') console.error(`  | ${line}`);
      }
      continue;
    }
    passed += tally.passed;
    skipped += tally.skipped;
    console.log(report(name, tally, result.ms));
  }
  const ms = elapsed(started);
  console.log(`invariant gates: ${gates.length} scripts, ${passed} passed / ${failures.length} failing / ${skipped} skipped in ${ms} ms`);
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL: ${failure}`);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
