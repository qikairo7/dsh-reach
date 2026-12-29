import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { check, compile } from 'tla';

const fileName = 'scripts/tla/turn.tla.ts';
const policy = 'src/turnPolicy.ts';
const source = await readFile(fileName, 'utf8');
const implementation = await readFile(policy, 'utf8');

async function explore(code: string, label: string, model = source) {
  const spec = await compile({ fileName, source: model, files: new Map([[policy, code]]) });
  assert.ok('notes' in spec && 'exportCounts' in spec);
  assert.deepEqual(spec.notes, []);
  assert.deepEqual(spec.exportCounts, { called: 13, functions: 13, partlyCalled: 0, calledOnLiterals: 0, partlyChecked: 0 });
  const invariants = [...spec.config.matchAll(/^INVARIANT (\w+)$/gmu)].map((match) => match[1]);
  assert.deepEqual(invariants.sort(), [
    'boundedTurnReuse',
    'privateRequestBypassesCache',
    'publicDocumentOwnerOnly',
    'sessionAndTurnIsolated',
    'transientFailuresRetry',
  ]);
  const result = await check(spec);
  if (result.failure) throw new Error(result.failure.message);
  if (result.violation) {
    const trace = result.violation.trace.map((step) => step.label?.split(' line ')[0] ?? step.action ?? 'init').join(' -> ');
    console.log(`TLA-ts turn ${label} ${result.violation.name}: ${trace}`);
  }
  return result;
}

const result = await explore(implementation, policy);
assert.equal(result.status, 'success');
assert.equal(result.queuedStates, 0);
assert.equal(result.generatedStates, 198891);
assert.equal(result.distinctStates, 1326);
console.log(
  `TLA-ts ${fileName} generated=${result.generatedStates} distinct=${result.distinctStates} depth=${result.depth} queued=${result.queuedStates}`,
);

const wrongOwner = source.replace('if (owner) {', 'if (reading(session) === slot) {');
assert.notEqual(wrongOwner, source);
const cleanup = await explore(implementation, 'read id confused with slot', wrongOwner);
assert.equal(cleanup.status, 'invariant-violation');
assert.equal(cleanup.violation?.name, 'publicDocumentOwnerOnly');

const faults = [
  [
    'privateRequestBypassesCache',
    "return requestScoped ? 'bypass' : 'disabled';",
    "return requestScoped ? 'enabled' : 'disabled';",
    'private request reads cache',
  ],
  [
    'privateRequestBypassesCache',
    "return requestScoped ? 'bypass' : 'disabled';",
    "return 'disabled';",
    'private request invalidates cache',
  ],
  ['sessionAndTurnIsolated', 'return active === ending;', 'return true;', 'endsTurn accepts every turn'],
  ['publicDocumentOwnerOnly', 'return active && owner && !cancelled;', 'return owner && !cancelled;', 'retention ignores active'],
  ['publicDocumentOwnerOnly', 'return active && owner && !cancelled;', 'return active && !cancelled;', 'retention ignores owner'],
  ['publicDocumentOwnerOnly', 'return active && owner && !cancelled;', 'return !cancelled;', 'retention ignores active and owner'],
  [
    'boundedTurnReuse',
    'return !cancelled && age >= 0 && age < ttl;',
    'return !cancelled && age >= 0 && age <= ttl;',
    'reuse includes TTL boundary',
  ],
  ['boundedTurnReuse', 'return !cancelled && age >= 0 && age < ttl;', 'return age >= 0 && age < ttl;', 'reuse ignores cancellation'],
  [
    'boundedTurnReuse',
    'return !cancelled && age >= 0 && age < ttl;',
    'return !cancelled && age > 0 && age < ttl;',
    'reuse excludes age zero',
  ],
  [
    'transientFailuresRetry',
    'return (status === 404 || status === 410) && reusableInTurn(age, ttl, cancelled);',
    'return (status === 404 || status === 410 || status === 503) && reusableInTurn(age, ttl, cancelled);',
    'missing reuse includes 503',
  ],
  [
    'transientFailuresRetry',
    'return (status === 404 || status === 410) && reusableInTurn(age, ttl, cancelled);',
    'return (status === 404 || status === 410 || status === 429) && reusableInTurn(age, ttl, cancelled);',
    'missing reuse includes 429',
  ],
] as const;

for (const [rule, from, to, label] of faults) {
  assert.ok(implementation.includes(from), label);
  const mutant = implementation.replace(from, to);
  assert.notEqual(mutant, implementation, label);
  const counterexample = await explore(mutant, label);
  assert.equal(counterexample.status, 'invariant-violation', label);
  assert.ok(counterexample.violation && counterexample.violation.trace.length > 1, label);
  assert.equal(counterexample.violation.name, rule, label);
}
console.log(`TLA-ts caught ${faults.length} policy counterexamples`);
