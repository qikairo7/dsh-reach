#!/usr/bin/env node

import { select } from './lib/run.mjs';
import { createHarness, readEnvFile } from './lib/harness.mjs';
import { installRecorder } from './lib/recorder.mjs';

const filters = process.argv.slice(2);
const chosen = select(filters, 'replay');
if (chosen.length === 0) {
  console.error('e2e record: no replayable case matched the filter');
  process.exitCode = 2;
} else {
  const available = Object.keys(readEnvFile()).filter((key) => readEnvFile()[key].length > 0).length;
  console.log(`e2e record: ${chosen.length} case(s), ${available} environment variable(s) present but unused`);
  console.log('e2e record: fixtures are recorded keyless so that replay never depends on this machine');
  let failed = 0;
  for (const entry of chosen) {
    const recorder = installRecorder(entry.name);
    let problems = [];
    let error;
    try {
      const harness = createHarness({ overrides: entry.settings ?? {}, env: entry.env ?? {} });
      problems = await entry.run(harness);
    } catch (failure) {
      error = failure;
    } finally {
      recorder.restore();
    }
    const ok = error === undefined && problems.length === 0;
    if (ok) {
      recorder.save();
      console.log(`RECORDED ${entry.name} (${recorder.count()} exchange(s))`);
    } else {
      failed += 1;
      console.error(`FAILED ${entry.name}: ${error === undefined ? problems.join('; ') : error.message}`);
    }
  }
  if (failed > 0) process.exitCode = 1;
}
