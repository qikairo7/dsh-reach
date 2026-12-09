#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { rootOf } from './gates-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COMPARE = '--compare';
const STATUS_ARGS = ['status', '--porcelain=v1', '--untracked-files=all'];
const FINGERPRINT = /^([0-9a-f]{12})-([0-9a-f]{16})$/u;

function git(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const reason = String(error.message).split('\n')[0];
    console.error(`audit-snapshot: git ${args.join(' ')} failed in ${root}: ${reason}`);
    process.exit(2);
  }
}

function statusEntries(status) {
  return status
    .replace(/\r\n/gu, '\n')
    .split('\n')
    .filter((line) => line !== '');
}

function snapshotOf(root) {
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  const status = git(root, STATUS_ARGS).replace(/\r\n/gu, '\n');
  const digest = createHash('sha256').update(`${head}\n${status}`).digest('hex');
  return { head, entries: statusEntries(status), fingerprint: `${head.slice(0, 12)}-${digest.slice(0, 16)}` };
}

function printSnapshot(snapshot) {
  console.log(`audit-snapshot: fingerprint ${snapshot.fingerprint}`);
  console.log(`HEAD: ${snapshot.head}`);
  console.log(`status: ${snapshot.entries.length === 0 ? 'clean' : `${snapshot.entries.length} entry(ies)`}`);
  for (const entry of snapshot.entries) console.log(`  ${entry}`);
}

function compareSnapshot(snapshot, expected) {
  const recorded = FINGERPRINT.exec(expected);
  if (recorded === null) {
    console.error(`audit-snapshot: --compare needs a fingerprint printed by this script, got ${expected}`);
    process.exit(2);
  }
  const sameHead = snapshot.head.startsWith(recorded[1]);
  const sameStatus = snapshot.fingerprint.endsWith(`-${recorded[2]}`);
  if (sameHead && sameStatus) {
    console.log(`audit-snapshot: workspace matches the recorded fingerprint ${expected}`);
    return;
  }
  if (!sameHead) console.log(`audit-snapshot: HEAD changed from ${recorded[1]} to ${snapshot.head}`);
  if (!sameStatus) {
    console.log(`audit-snapshot: workspace status changed; ${snapshot.entries.length} entry(ies) now`);
    for (const entry of snapshot.entries) console.log(`  ${entry}`);
  }
  process.exitCode = 1;
}

function main() {
  const argv = process.argv.slice(2);
  const root = rootOf(ROOT, argv);
  const compareAt = argv.indexOf(COMPARE);
  const snapshot = snapshotOf(root);
  if (compareAt < 0) {
    printSnapshot(snapshot);
    return;
  }
  const expected = argv[compareAt + 1];
  if (expected === undefined || expected === '' || expected.startsWith('--')) {
    console.error('audit-snapshot: --compare requires the fingerprint printed earlier');
    process.exitCode = 2;
    return;
  }
  compareSnapshot(snapshot, expected);
}

main();
