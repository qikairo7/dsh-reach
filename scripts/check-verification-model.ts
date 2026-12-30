import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { check, compile } from 'tla';

const policy = 'scripts/verification-policy.ts';
const implementation = await readFile(policy, 'utf8');

async function explore(fileName: string, replacement?: string) {
  const source = await readFile(fileName, 'utf8');
  const files = new Map([[policy, replacement ?? implementation]]);
  if (replacement !== undefined) files.set('scripts/original.ts', implementation);
  const specification = await compile({ fileName, source, files });
  assert.ok('notes' in specification && 'exportCounts' in specification);
  assert.deepEqual(specification.notes, []);
  const result = await check(specification);
  if (result.failure) throw new Error(result.failure.message);
  return result;
}

for (const file of ['scripts/tla/verification.tla.ts', 'scripts/tla/verification-lease.tla.ts']) {
  const result = await explore(file);
  assert.equal(result.status, 'success', file);
  assert.equal(result.queuedStates, 0, file);
  assert.ok(result.distinctStates > 3, file);
  console.log(`TLA-ts ${file} generated=${result.generatedStates} distinct=${result.distinctStates} depth=${result.depth}`);
}

for (const [invariant, replacement] of [
  ['dependencyBeforeUse', '(ready, stopped, active, limit) => !stopped && active < limit'],
  ['boundedConcurrency', '(ready, stopped) => ready && !stopped'],
  ['failureStopsNewWork', '(ready, stopped, active, limit) => ready && active < limit'],
] as const) {
  const mutant = `import * as real from './original.ts'; export * from './original.ts'; export const canStartVerification: typeof real.canStartVerification = ${replacement};`;
  const result = await explore('scripts/tla/verification.tla.ts', mutant);
  assert.equal(result.status, 'invariant-violation');
  assert.equal(result.violation?.name, invariant);
  assert.ok((result.violation?.trace.length ?? 0) > 1);
  console.log('TLA-ts caught verification counterexample: ' + invariant);
}

const invalidRelease =
  "export * from './original.ts'; export const canReleaseLease = (current: string, expected: string) => current !== 'none';";
const counterexample = await explore('scripts/tla/verification-lease.tla.ts', invalidRelease);
assert.equal(counterexample.status, 'invariant-violation');
assert.equal(counterexample.violation?.name, 'onlyOwnerReleases');
assert.ok((counterexample.violation?.trace.length ?? 0) > 1);
console.log('TLA-ts caught verification counterexample: onlyOwnerReleases');
