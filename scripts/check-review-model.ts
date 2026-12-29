import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check, compile } from 'tla';

const fileName = 'scripts/tla/review.tla.ts';
const policy = 'scripts/pr-review/merge-policy.ts';
const source = readFileSync(fileName, 'utf8');
const code = readFileSync(policy, 'utf8');
for (const [label, implementation] of [
  ['review', code],
  ['stale', code.replace('currentBase &&', '')],
  ['veto', code.replace('!pendingCleanup', 'true')],
] as const) {
  const spec = await compile({ fileName, source, files: new Map([[policy, implementation]]) });
  assert.ok('notes' in spec && 'exportCounts' in spec);
  assert.deepEqual(spec.notes, []);
  assert.deepEqual(spec.exportCounts, { called: 5, functions: 5, partlyCalled: 0, calledOnLiterals: 0, partlyChecked: 0 });
  const result = await check(spec);
  if (result.failure) throw new Error(result.failure.message);
  if (label === 'review') {
    assert.equal(result.status, 'success');
    assert.equal(result.queuedStates, 0);
    assert.ok(result.distinctStates > 20);
  } else {
    assert.equal(result.status, 'invariant-violation');
    assert.equal(result.violation?.name, label === 'stale' ? 'reviewedCurrentCommit' : 'vetoBlocksMerge');
  }
  console.log('TLA-ts', label, result.distinctStates, result.status, result.violation?.name ?? '');
}
