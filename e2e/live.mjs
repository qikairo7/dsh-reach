#!/usr/bin/env node

import { select } from './lib/run.mjs';
import { createHarness, readEnvFile } from './lib/harness.mjs';

function caseEnv(entry, machineEnv) {
  if (entry.isolatedEnv === true) return { ...(entry.env ?? {}) };
  const env = { ...machineEnv, ...(entry.env ?? {}) };
  if (entry.singleKey === undefined) return env;
  for (const name of Object.keys(env)) if (name.startsWith(`${entry.singleKey}_`)) delete env[name];
  return env;
}

const args = process.argv.slice(2);
const withEnv = args.includes('--with-env');
const filters = args.filter((arg) => !arg.startsWith('--'));
const chosen = select(filters, 'live');
if (chosen.length === 0) {
  console.error('e2e live: no case matched the filter');
  process.exitCode = 2;
} else {
  const machineEnv = withEnv ? readEnvFile() : {};
  const loaded = Object.keys(machineEnv).length;
  console.log(`e2e live: ${chosen.length} case(s) against real endpoints, ${withEnv ? `${loaded} machine key(s) loaded` : 'keyless'}`);
  let failed = 0;
  let skipped = 0;
  const rows = [];
  for (const entry of chosen) {
    if (entry.requiresKey !== undefined && (machineEnv[entry.requiresKey] ?? '').length === 0) {
      skipped += 1;
      rows.push({ name: entry.name, state: 'skip', elapsedMs: 0 });
      console.log(`SKIP ${entry.name} (needs ${entry.requiresKey}; run with --with-env)`);
      continue;
    }
    const startedAt = Date.now();
    let problems = [];
    let error;
    try {
      const harness = createHarness({ overrides: entry.settings ?? {}, env: caseEnv(entry, machineEnv) });
      problems = await entry.run(harness);
    } catch (failure) {
      error = failure;
    }
    const ok = error === undefined && problems.length === 0;
    rows.push({ name: entry.name, state: ok ? 'pass' : 'fail', elapsedMs: Date.now() - startedAt });
    if (!ok) {
      failed += 1;
      console.error(`FAIL ${entry.name}: ${error === undefined ? problems.join('; ') : error.message}`);
    } else console.log(`PASS ${entry.name} (${Date.now() - startedAt}ms)`);
  }
  console.table(rows.map((row) => ({ case: row.name, result: row.state, ms: row.elapsedMs })));
  if (skipped > 0) {
    console.log(`e2e live: ${skipped} case(s) skipped for a missing key`);
    if (process.env.CI === 'true' || process.env.CI === '1') {
      console.log('::warning::a keyed case never ran: set the repository secret or this path stays unverified');
    }
  }
  if (failed > 0) process.exitCode = 1;
}
