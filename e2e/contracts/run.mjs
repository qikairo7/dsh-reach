import { Skipped } from '../../scripts/gates-lib.mjs';

function firstLine(error) {
  return String(error?.message ?? error).split('\n')[0];
}

function propertyDetails(error) {
  const message = String(error?.message ?? error);
  const details = message
    .split('\n')
    .filter((line) => line.startsWith('Property failed') || line.startsWith('Counterexample:'))
    .join(' | ');
  return details.length > 0 ? details : message;
}

export async function runChecks(entries, options = {}) {
  const { note = 'none', failure = 'first', skip = false, failStream = 'log' } = options;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const [id, run] of entries) {
    try {
      const detail = await run();
      passed += 1;
      if (note === 'paren') console.log(`${id} ok${detail === undefined ? '' : ` (${detail})`}`);
      else if (note === 'colon') console.log(`${id} ok: ${detail}`);
      else console.log(`${id} ok`);
    } catch (error) {
      if (skip && error instanceof Skipped) {
        skipped += 1;
        console.log(`${id} SKIP: ${error.message}`);
        continue;
      }
      failed += 1;
      const message =
        failure === 'full' ? String(error?.message ?? error) : failure === 'property' ? propertyDetails(error) : firstLine(error);
      const line = `${id} FAIL: ${message}`;
      if (failStream === 'error') console.error(line);
      else console.log(line);
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
  if (failed > 0) process.exitCode = 1;
}
