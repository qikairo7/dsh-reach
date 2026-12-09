#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OBSERVE_FILE = 'scripts/gates-observe.json';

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

const FAILED_CASE = /^(\S+) FAIL\b/u;

function failedCases(text) {
  const ids = new Set();
  for (const line of text.split(/\r?\n/u)) {
    const match = FAILED_CASE.exec(line);
    if (match !== null) ids.add(match[1]);
  }
  return ids;
}

function gateNameOf(entry) {
  return String(entry).replace(/^scripts\//u, '');
}

function caseEntryOf(entry) {
  const text = String(entry);
  const split = text.indexOf(':');
  if (split < 0) return { gate: null, id: text };
  return { gate: gateNameOf(text.slice(0, split)), id: text.slice(split + 1) };
}

export async function readObserveList() {
  let text;
  try {
    text = await readFile(resolve(ROOT, OBSERVE_FILE), 'utf8');
  } catch {
    return { gates: new Set(), cases: [] };
  }
  const parsed = JSON.parse(text);
  const gates = Array.isArray(parsed.gates) ? parsed.gates.map(gateNameOf) : [];
  const cases = Array.isArray(parsed.cases) ? parsed.cases.map(caseEntryOf) : [];
  return { gates: new Set(gates), cases };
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

function dump(result) {
  for (const stream of [result.stdout, result.stderr]) {
    for (const line of stream.split(/\r?\n/u)) if (line !== '') console.error(`  | ${line}`);
  }
}

function observationOf(name, tally, result, observe) {
  if (tally === null) return null;
  const failed = failedCases(`${result.stdout}\n${result.stderr}`);
  if (failed.size === 0) return null;
  if (observe.gates.has(name)) return `gate entry in ${OBSERVE_FILE}`;
  const unobserved = [...failed].filter(
    (id) => !observe.cases.some((entry) => entry.id === id && (entry.gate === null || entry.gate === name)),
  );
  if (unobserved.length > 0) return null;
  return `case entries ${[...failed].sort().join(', ')} in ${OBSERVE_FILE}`;
}

async function main() {
  const gates = await discoverGates();
  if (gates.length === 0) {
    console.error('no check-*.mjs gates found under scripts/: nothing would be guarded, so this run fails');
    process.exitCode = 1;
    return;
  }
  const observe = await readObserveList();
  const started = process.hrtime.bigint();
  const failures = [];
  let passed = 0;
  let skipped = 0;
  for (const script of gates) {
    const name = script.replace(/^scripts\//u, '');
    const result = await runGate(script);
    const tally = readTally(result.stdout);
    if (result.code === 0 && tally !== null) {
      passed += tally.passed;
      skipped += tally.skipped;
      console.log(report(name, tally, result.ms));
      continue;
    }
    const observation = observationOf(name, tally, result, observe);
    if (observation !== null) {
      if (tally !== null) {
        passed += tally.passed;
        skipped += tally.skipped;
      }
      console.error(`${report(name, tally, result.ms)}  OBSERVE (${observation})`);
      dump(result);
      continue;
    }
    failures.push(`${name}: exit ${result.code}${tally === null ? ', no passed/failed tally' : ''}`);
    console.error(`${report(name, tally, result.ms)}  FAILED`);
    dump(result);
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
