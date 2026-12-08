#!/usr/bin/env node

import { formatLine, parseArgs, runReplayCase, select } from './lib/run.mjs';
import { verifyReplayGuard } from './lib/recorder.mjs';

const { filters, strict, keepGoing } = parseArgs(process.argv.slice(2));
const chosen = select(filters, 'replay');
if (chosen.length === 0) {
  console.error('e2e: no replayable case matched the filter');
  process.exitCode = 2;
} else {
  let guardFailed = false;
  try {
    const refused = await verifyReplayGuard();
    console.log(`PASS replay-guard (${refused} real channel(s) refused during replay)`);
  } catch (error) {
    console.error(`FAIL replay-guard: ${error.message}`);
    guardFailed = true;
    process.exitCode = 1;
  }
  if (!strict) {
    console.log('e2e replay: --loose keeps every channel offline; a missed exchange is reported as a problem instead of aborting the run');
  }
  let failed = 0;
  const rows = [];
  for (const entry of guardFailed ? [] : chosen) {
    const result = await runReplayCase(entry, { strict });
    rows.push(result);
    const ok = result.error === undefined && result.problems.length === 0;
    if (!ok) {
      failed += 1;
      console.error(formatLine(result));
      if (result.error !== undefined) {
        console.error(String(result.error.stack ?? result.error.message));
        if (result.error.request !== undefined) {
          console.error(`  request: ${result.error.request.method} ${result.error.request.url}`);
          console.error(`  key: ${result.error.request.key}`);
        }
      } else for (const problem of result.problems) console.error(`  - ${problem}`);
      if (!keepGoing) break;
    } else console.log(formatLine(result));
  }
  const total = rows.reduce((sum, row) => sum + row.elapsedMs, 0);
  console.log(`e2e replay: ${rows.length - failed}/${rows.length} passed in ${total}ms`);
  if (failed > 0) process.exitCode = 1;
}
