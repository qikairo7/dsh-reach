import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check, compile } from 'tla';

export async function verifyPartitions() {
  const fileName = 'scripts/tla/partitions.tla.ts';
  const policy = 'scripts/e2e-ci-policy.ts';
  const source = readFileSync(fileName, 'utf8');
  const code = readFileSync(policy, 'utf8');
  for (const [expected, implementation] of [
    ['valid', code],
    ['sameAttempt', code.replace('current && assigned', 'assigned')],
    ['ownPartition', code.replace('assigned && complete', 'complete')],
    ['completeEvidence', code.replace(' && complete', '')],
    ['matchingCoverage', code.replace('revision && plan', 'plan')],
    ['matchingCoverage', code.replace('plan && position', 'position')],
    ['matchingCoverage', code.replace(' && position', '')],
    ['coverageUnion', code.replace('incoming > previous ? incoming : previous', 'incoming')],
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
      assert.equal(result.generatedStates, 29);
      assert.equal(result.distinctStates, 7);
    } else {
      assert.equal(result.status, 'invariant-violation', expected);
      assert.equal(result.violation?.name, expected);
      assert.ok(result.violation && result.violation.trace.length > 1);
    }
  }
  console.log('TLA-ts partitions: 29 generated, 7 distinct, 7 counterexamples');
}
