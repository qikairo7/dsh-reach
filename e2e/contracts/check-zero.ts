#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { createInvariantRegistry, equal, OFFLINE_FETCH_STUB, ok, runChecks, same } from '../../scripts/gates-lib.ts';
import { PROVIDER_IDS } from '../../src/catalog.ts';
import { normalizeRouteMode } from '../../src/routingPolicy.ts';
import { resolveSettings, SETTINGS_SPEC } from '../../src/settings.ts';
import { policies } from '../oracles/zero-cases.ts';

declare const WebAssembly: {
  instantiate(bytes: Uint8Array): Promise<{ instance: { exports: Record<string, unknown> } }>;
};

globalThis.fetch = OFFLINE_FETCH_STUB;
const { invariant, asEntries } = createInvariantRegistry();
const signatures = new Map([
  ['fast-search', { parameters: ['fallbacks'], cases: 6 }],
  ['cloud-fetch', { parameters: ['available', 'mode', 'sources'], cases: 66 }],
]);

invariant('zero-runtime-settings', () => {
  same(policies.map((policy) => policy.id).sort(), [...signatures.keys()].sort(), 'unexpected policy list');
  const fastSetting = SETTINGS_SPEC.find((field) => field.key === 'fastMaxFallbacks');
  ok(fastSetting?.kind === 'number', 'fast fallback range is missing');
  equal(fastSetting.min, 0, 'update the minimum fallback count');
  equal(fastSetting.max, 5, 'update the maximum fallback count');
  equal(fastSetting.step, 1, 'expected integer fallback counts');
  for (let count = 0; count <= 5; count += 1) {
    equal(resolveSettings({ fastMaxFallbacks: count }).fastMaxFallbacks, count, 'fast fallback value must be preserved');
  }
  const settings = resolveSettings({ cleanExtractProviders: PROVIDER_IDS, fetchMode: 'clean' });
  ok(Array.isArray(settings.cleanExtractProviders), 'expected a configured source list');
  equal(settings.cleanExtractProviders.length, 10, 'update the source count table when the catalogue changes');
  equal(normalizeRouteMode(settings.fetchMode), 'quality', 'clean uses the quality limit');
  equal(normalizeRouteMode(resolveSettings({ fetchMode: 'fast' }).fetchMode), 'fast', 'fast must map to fast');
});

for (const policy of policies) {
  invariant('zero-' + policy.id, async () => {
    const hex = await readFile('proofs/zero/' + policy.id + '/wasm32.hex', 'utf8');
    ok(/^(?:[0-9a-f]{2}\s+)*[0-9a-f]{2}$/iu.test(hex.trim()), 'invalid Wasm hex');
    const { instance } = await WebAssembly.instantiate(Buffer.from(hex.replace(/\s/gu, ''), 'hex'));
    const { limit } = instance.exports;
    ok(typeof limit === 'function', 'missing Wasm limit');
    const signature = signatures.get(policy.id);
    ok(signature !== undefined, 'unknown policy ' + policy.id);
    equal(limit.length, signature.parameters.length, policy.id + ' Wasm parameter count');
    equal(policy.cases.length, signature.cases, 'incomplete input table');
    const names = [...signature.parameters].sort();
    for (const { name, inputs, expected } of policy.cases) {
      same(Object.keys(inputs).sort(), names, policy.id + ' parameter names for ' + name);
      const values: Readonly<Record<string, number>> = inputs;
      const args = signature.parameters.map((key) => values[key]);
      equal(policy.run(args), expected.attempts, policy.id + ' TypeScript ' + name);
      equal(limit(...args), expected.attempts, policy.id + ' Wasm ' + name);
    }
  });
}

await runChecks(asEntries(), { failure: 'full' });
