#!/usr/bin/env node

import cases from './lib/cases.mjs';
import { createHarness, readEnvFile } from './lib/harness.mjs';

const filters = process.argv.slice(2);
const chosen = filters.length === 0 ? cases : cases.filter((entry) => filters.some((filter) => entry.name.includes(filter)));
if (chosen.length === 0) {
  console.error('e2e live: no case matched the filter');
  process.exitCode = 2;
} else {
  const env = readEnvFile();
  console.log(`e2e live: ${chosen.length} case(s) against real endpoints`);
  let failed = 0;
  const rows = [];
  for (const entry of chosen) {
    const startedAt = Date.now();
    let problems = [];
    let error;
    try {
      const harness = createHarness({ overrides: entry.settings ?? {}, env });
      problems = await entry.run(harness);
    } catch (failure) {
      error = failure;
    }
    const ok = error === undefined && problems.length === 0;
    rows.push({ name: entry.name, ok, elapsedMs: Date.now() - startedAt, problems, error });
    if (!ok) {
      failed += 1;
      console.error(`FAIL ${entry.name}: ${error === undefined ? problems.join('; ') : error.message}`);
    } else console.log(`PASS ${entry.name} (${Date.now() - startedAt}ms)`);
  }
  console.table(rows.map((row) => ({ case: row.name, result: row.ok ? 'pass' : 'fail', ms: row.elapsedMs })));
  if (failed > 0) process.exitCode = 1;
}
