#!/usr/bin/env node

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGates } from './helpers/run-gates.mjs';

export { discoverGates, readTally } from './helpers/run-gates.mjs';

async function main() {
  globalThis.fetch = () => {
    throw new Error('check-invariants.mjs must not reach the network');
  };
  const start = performance.now();
  const { count, passed, skipped, failures } = await runGates(process.env);
  const ms = Math.round(performance.now() - start);
  console.log(`invariant gates: ${count} scripts, ${passed} passed / ${failures.length} failing / ${skipped} skipped in ${ms} ms`);
  if (failures.length > 0) process.exitCode = 1;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
