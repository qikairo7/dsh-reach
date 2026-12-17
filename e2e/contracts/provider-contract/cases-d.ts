import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { PROVIDER_IDS } from '../../../src/catalog.ts';
import { ANYSEARCH_HTTP_TIMEOUT_MS } from '../../../src/providers/anysearchClient.ts';
import { providerOperation, USER_AGENT } from '../../../src/providers/shared.ts';
import { secChUaFor } from '../../../src/tools/ch-ua.ts';
import { json } from './respond.ts';
import { ROOT, ANYSEARCH_CLIENT_ID, CASES } from './fixtures.ts';
import { createTransport, runCase, collectSources, withTransport } from './lib.ts';

export async function d22UserAgentSingleSource() {
  const pkg = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8'));
  const expected = `dsh-reach/${pkg.version}`;
  assert.equal(USER_AGENT, expected, `D22 USER_AGENT is ${USER_AGENT}, expected ${expected}`);
  for (const source of await collectSources(resolve(ROOT, 'src'))) {
    if (source.rel === 'src/providers/shared.ts') continue;
    assert.ok(
      !/(?<!\/)dsh-reach\//u.test(source.text),
      `D22 ${source.rel} builds its own product user agent instead of importing USER_AGENT`,
    );
  }
  const allowed = new Set([USER_AGENT, ANYSEARCH_CLIENT_ID]);
  for (const id of PROVIDER_IDS) {
    const method = CASES[id].responds.search === undefined ? 'fetch' : 'search';
    const { calls } = await runCase(id, method);
    const agent = calls[0]?.headers?.['user-agent'];
    if (agent !== undefined) assert.ok(allowed.has(agent), `D22 ${id} sends its own user agent ${agent}`);
  }
  assert.equal(ANYSEARCH_HTTP_TIMEOUT_MS, 55_000, 'D22 the AnySearch client deadline must stay at the official 55 s');
  assert.ok(ANYSEARCH_HTTP_TIMEOUT_MS < 60_000, 'D22 the AnySearch client deadline must stay below the 60 s tool budget');
  return `version ${pkg.version}, ${allowed.size} declared sources`;
}

export async function c489GeneratedBrandListStaysPinned() {
  const pinned: ReadonlyArray<readonly [number, string]> = [
    [120, '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"'],
    [131, '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"'],
    [146, '"Chromium";v="146", "Not-A.Brand";v="24", "Google Chrome";v="146"'],
    [149, '"Google Chrome";v="149", "Chromium";v="149", "Not)A;Brand";v="24"'],
    [158, '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"'],
  ];
  for (const [seed, expected] of pinned) {
    assert.equal(secChUaFor(seed), expected, `C489 the generated brand list for Chrome ${seed} must stay pinned`);
  }
  return `${pinned.length} pinned outputs`;
}

export async function d30ObserveBeforeMap() {
  const order: string[] = [];
  const transport = createTransport(() => json({ ok: true }));
  const result = await withTransport(transport, () =>
    providerOperation({
      settings: { requestTimeoutMs: 1_000 },
      provider: 'Probe',
      operation: 'probe',
      url: 'https://probe.example/',
      request: { method: 'GET' },
      observe: () => order.push('observe'),
      map: () => {
        order.push('map');
        return 'mapped';
      },
    }),
  );
  assert.equal(result, 'mapped', 'D30 providerOperation did not return the mapped value');
  assert.equal(order.join(','), 'observe,map', `D30 providerOperation ran ${order.join(',') || '(nothing)'}`);
  return 'observe then map';
}
