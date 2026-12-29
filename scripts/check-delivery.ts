import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check, compile } from 'tla';

const fileName = 'scripts/tla/delivery.tla.ts';
const policy = 'scripts/delivery-policy.ts';
const source = readFileSync(fileName, 'utf8');
const code = readFileSync(policy, 'utf8');
for (const fault of ['', 'eligible && ', 'reviewed && ', 'current && ', '(!fullRequired || fullVerified) && ', ' && mainReady']) {
  const spec = await compile({ fileName, source, files: new Map([[policy, code.replace(fault, '')]]) });
  assert.ok('notes' in spec && 'exportCounts' in spec);
  assert.deepEqual(spec.notes, []);
  assert.deepEqual(spec.exportCounts, { called: 4, functions: 4, partlyCalled: 0, calledOnLiterals: 0, partlyChecked: 0 });
  const result = await check(spec);
  if (result.failure) throw new Error(result.failure.message);
  if (fault) {
    assert.equal(result.status, 'invariant-violation');
    assert.equal(result.violation?.name, 'authorizedMerge');
  } else {
    assert.equal(result.status, 'success');
    assert.equal(result.queuedStates, 0);
    assert.ok(result.distinctStates > 5);
  }
  console.log('TLA-ts delivery', fault || 'valid', result.distinctStates, result.status);
}
