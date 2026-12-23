#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { check, compile } from 'tla';
import { createInvariantRegistry, equal, OFFLINE_FETCH_STUB, ok, runChecks, same } from '../../scripts/gates-lib.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const { invariant, asEntries } = createInvariantRegistry();
const fileName = 'e2e/oracles/attempts.tla.ts';
const policy = 'src/attemptPolicy.ts';
const model = await readFile(fileName, 'utf8');
const implementation = await readFile(policy, 'utf8');

async function explore(code: string) {
  const spec = await compile({ fileName, source: model, files: new Map([[policy, code]]) });
  ok('notes' in spec && Array.isArray(spec.notes), 'TLA-ts is missing compiler diagnostics');
  same(spec.notes, [], 'TLA-ts skipped or could not model code');
  ok('exportCounts' in spec && typeof spec.exportCounts === 'object' && spec.exportCounts !== null, 'TLA-ts is missing export coverage');
  const counts = spec.exportCounts;
  ok('called' in counts && 'functions' in counts, 'TLA-ts did not report checked functions');
  equal(counts.called, 11, 'expected six actions and five invariants');
  equal(counts.functions, counts.called, 'unexamined TLA-ts exports');
  same(
    spec.config.match(/^INVARIANT .+$/gmu),
    [
      'INVARIANT configuredLimit',
      'INVARIANT dispatchedOnly',
      'INVARIANT neverOverspend',
      'INVARIANT noDispatchAfterRejection',
      'INVARIANT onlyFastPrefers',
    ],
    'missing invariant',
  );
  const result = await check(spec);
  console.log(
    `TLA-ts ${result.status} generated=${result.generatedStates} distinct=${result.distinctStates} depth=${result.depth} queued=${result.queuedStates}`,
  );
  if (result.violation) console.log(result.violation.name, result.violation.trace.map((step) => step.action ?? 'init').join(' -> '));
  return result;
}

invariant('attempt-limits', async () => {
  const result = await explore(implementation);
  equal(result.status, 'success', 'route limits must hold');
  equal(result.queuedStates, 0, 'unfinished search');
  equal(result.generatedStates, 5626, 'generated transitions must include the reviewed input domains');
  equal(result.distinctStates, 38, 'reachable dispatch, rejection and authentication fallback states');
});

const mutations: [rule: string, original: string, wrong: string, name?: string][] = [
  ['configuredLimit', 'fallbacks === 0 ? 1 : 2', 'fallbacks === 0 ? 2 : 2', 'fast-search'],
  ['configuredLimit', 'sources > 3 ? 3 : sources', 'sources > 3 ? 4 : sources', 'cloud-fetch'],
  ['configuredLimit', 'status === 401 ? 2 : limit', 'status === 403 ? 2 : limit', 'cloud-auth'],
  ['dispatchedOnly', 'dispatched ? attempts + 1 : attempts', 'attempts'],
  ['neverOverspend', 'attempts < limit', 'attempts < limit || attempts === 2'],
  ['noDispatchAfterRejection', 'hasFailure && !dispatched', 'false'],
  ['onlyFastPrefers', "mode === 'fast' && eligible", 'eligible'],
];
for (const [rule, original, wrong, name = rule] of mutations) {
  invariant('counterexample-' + name, async () => {
    const mutant = implementation.replace(original, wrong);
    ok(mutant !== implementation, 'mutation no longer applies: ' + name);
    const result = await explore(mutant);
    equal(result.status, 'invariant-violation', 'the mutant must fail');
    equal(result.violation?.name, rule, 'wrong counterexample');
    ok(result.violation && result.violation.trace.length > 1, 'missing trace');
  });
}

await runChecks(asEntries(), { failure: 'full' });
