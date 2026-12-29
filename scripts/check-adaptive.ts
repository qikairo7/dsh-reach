import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check, compile } from 'tla';

const fileName = 'scripts/tla/adaptive.tla.ts';
const policy = 'scripts/pr-review/merge-policy.ts';
const source = readFileSync(fileName, 'utf8');
const code = readFileSync(policy, 'utf8');
for (const [expected, implementation] of [
  ['valid', code],
  ['currentReview', code.replace('confident(confidencePercent) &&', '')],
  ['boundedCleanup', code.replace('&& confident(confidencePercent)', '')],
  ['currentReview', code.replace('scorePercent >= threshold', 'true')],
  ['boundedCleanup', code.replace('permitted &&', '')],
  ['boundedCleanup', code.replace('currentBase && permitted', 'permitted')],
] as const) {
  const spec = await compile({ fileName, source, files: new Map([[policy, implementation]]) });
  assert.ok('notes' in spec && 'exportCounts' in spec);
  assert.deepEqual(spec.notes, []);
  assert.deepEqual(spec.exportCounts, { called: 6, functions: 6, partlyCalled: 0, calledOnLiterals: 0, partlyChecked: 0 });
  const result = await check(spec);
  if (result.failure) throw new Error(result.failure.message);
  if (expected === 'valid') {
    assert.equal(result.status, 'success');
    assert.equal(result.queuedStates, 0);
    assert.ok(result.distinctStates > 5);
  } else {
    assert.equal(result.status, 'invariant-violation');
    assert.equal(result.violation?.name, expected);
  }
  console.log('TLA-ts adaptive', expected, result.distinctStates, result.status);
}
