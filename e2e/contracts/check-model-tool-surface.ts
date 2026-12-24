#!/usr/bin/env node

import assert from 'node:assert/strict';
import { mountPlugin } from './helpers/apply-host.ts';
import { runChecks } from '../../scripts/gates-lib.ts';

function assertNoExtraModelTools(tools: ReadonlyMap<string | undefined, { name?: string } | undefined>): void {
  const names = [...tools.keys()].map((name) => String(name ?? ''));
  assert.deepEqual(names, [], `plugin must not register provider-specific model tools: ${names.join(', ')}`);
}

await runChecks([
  [
    'MODEL_SURFACE_NO_PROVIDER_TOOLS_REGISTERED',
    () => {
      const host = mountPlugin({
        config: { searchMode: 'auto', fetchMode: 'fast' },
        credentials: { resolve: async () => undefined },
      });
      assertNoExtraModelTools(host.tools);
      assert.ok(host.search.size > 0, 'plugin registers search providers into host web service');
      assert.ok(host.fetch.size > 0, 'plugin registers fetch providers into host web service');
      return 'apply registers providers behind ctx.web and zero model tools on ctx.tools';
    },
  ],
  [
    'MODEL_SURFACE_MUTATION_CAUGHT',
    () => {
      const mutated = new Map<string | undefined, { name?: string } | undefined>([['anysearch_search', { name: 'anysearch_search' }]]);
      let threw = false;
      try {
        assertNoExtraModelTools(mutated);
      } catch {
        threw = true;
      }
      assert.equal(threw, true, 'surface assertion must reject a simulated provider-specific tool registration');
      return 'simulated provider-specific tool registration is rejected';
    },
  ],
]);
