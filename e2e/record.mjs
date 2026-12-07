#!/usr/bin/env node

import cases from './lib/cases.mjs';
import { createHarness, readEnvFile } from './lib/harness.mjs';
import { installRecorder } from './lib/recorder.mjs';

const filters = process.argv.slice(2);
const chosen = filters.length === 0 ? cases : cases.filter((entry) => filters.some((filter) => entry.name.includes(filter)));
if (chosen.length === 0) {
  console.error('e2e record: no case matched the filter');
  process.exitCode = 2;
} else {
  const env = readEnvFile();
  const available = Object.keys(env).filter((key) => env[key].length > 0).length;
  console.log(`e2e record: ${chosen.length} case(s), ${available} environment variable(s) available`);
  let failed = 0;
  for (const entry of chosen) {
    const recorder = installRecorder(entry.name);
    let problems = [];
    let error;
    try {
      const harness = createHarness({ overrides: entry.settings ?? {}, env });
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
