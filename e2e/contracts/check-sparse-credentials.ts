import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

import { createKeyResolver } from '../../src/credentials.ts';
import { resolveKeyCandidates } from '../../src/keyring.ts';
import { quotaSlotRef } from '../../src/quota.ts';
import { runChecks, withRecordingFetch } from '../../scripts/gates-lib.ts';
import type { CheckEntry } from '../../scripts/gates-lib.ts';
import { mountPlugin } from './helpers/apply-host.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

async function withEnv<T>(values: Readonly<Record<string, string | undefined>>, run: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function slotEnv(reference: string, overrides: Readonly<Record<number, string>> = {}): Record<string, string | undefined> {
  const values: Record<string, string | undefined> = {};
  for (let slot = 1; slot <= 8; slot += 1) values[quotaSlotRef(reference, slot)] = overrides[slot];
  return values;
}

async function invokeHealth(host: ReturnType<typeof mountPlugin>, payload: Record<string, unknown>) {
  const route = host.routes.get('/dsh-reach/health');
  assert.ok(route !== undefined, 'health route must be mounted');
  const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload), 'utf8')]), {
    method: 'POST',
    headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
  });
  let status = 0;
  let text = '';
  await route.handler(request, {
    writeHead(code: number) {
      status = code;
    },
    end(body?: unknown) {
      text = String(body ?? '');
    },
  });
  const parsed: unknown = JSON.parse(text);
  assert.ok(isRecord(parsed), 'health response must be a JSON object');
  return { status, text, json: parsed };
}

function tinyfishConfig(reference: string): Record<string, unknown> {
  return {
    requestTimeoutMs: 1_000,
    tinyfishEnabled: true,
    tinyfishSearchEnabled: true,
    tinyfishFetchEnabled: true,
    tinyfishApiKeyEnv: reference,
    tinyfishBaseURL: 'https://api.search.tinyfish.ai',
    tinyfishFetchBaseURL: 'https://api.fetch.tinyfish.ai',
    tinyfishNetworkMode: 'host',
  };
}

function tinyfishResponder(failing: ReadonlySet<string>, succeeding: string) {
  return (url: string, init: RequestInit | undefined): Response => {
    assert.ok(url.startsWith('https://api.search.tinyfish.ai/'), `unexpected TinyFish URL ${url}`);
    const presented = new Headers(init?.headers).get('x-api-key');
    assert.ok(presented !== null, 'TinyFish request must carry X-API-Key');
    if (failing.has(presented)) return jsonResponse({ error: 'rejected' }, 401);
    assert.equal(presented, succeeding, 'unexpected TinyFish credential');
    return jsonResponse({
      results: [{ url: 'https://example.com/result', title: 'Result', snippet: 'ok' }],
    });
  };
}

async function sparseResolverReadsAllSlots() {
  const reference = 'DSH_REACH_A6_RESOLVE_ALL';
  const hostValues = new Map<string, { value: string; source: string }>([
    [quotaSlotRef(reference, 2), { value: 'host-two', source: 'file' }],
    [quotaSlotRef(reference, 3), { value: '   ', source: 'file' }],
    [quotaSlotRef(reference, 6), { value: 'host-six', source: 'file' }],
  ]);
  const calls: string[] = [];
  const resolver = createKeyResolver({
    credentials: {
      resolve: async (name) => {
        const key = String(name);
        calls.push(key);
        if (key === quotaSlotRef(reference, 4)) throw new Error('host read failed');
        return hostValues.get(key);
      },
    },
  });
  const expectedRefs = Array.from({ length: 8 }, (_, index) => quotaSlotRef(reference, index + 1));
  await withEnv(
    slotEnv(reference, {
      2: 'env-shadowed-two',
      3: 'env-three',
      4: 'env-four',
      6: 'env-shadowed-six',
    }),
    async () => {
      const all: Promise<string[]> = resolver.all(reference);
      assert.deepEqual(await all, ['host-two', 'env-three', 'env-four', 'host-six']);
      assert.deepEqual(calls, expectedRefs);
      calls.length = 0;
      assert.deepEqual(await resolveKeyCandidates(resolver, reference), ['host-two', 'env-three', 'env-four', 'host-six']);
      assert.deepEqual(calls, expectedRefs);
      const detailed = resolver.resolveDetailed === undefined ? undefined : await resolver.resolveDetailed(quotaSlotRef(reference, 3));
      assert.equal(detailed?.value, 'env-three');
      assert.equal(detailed?.source, 'env');
      hostValues.delete(quotaSlotRef(reference, 2));
      await withEnv({ [quotaSlotRef(reference, 2)]: undefined, [quotaSlotRef(reference, 3)]: undefined }, async () => {
        assert.deepEqual(await resolver.all(reference), ['env-four', 'host-six']);
      });
    },
  );
  return 'resolve.all skips empty slots across host and environment and observes clearing';
}

async function delayedSlotKeepsReferenceOrder() {
  const reference = 'DSH_REACH_A6_DELAYED';
  await withEnv(slotEnv(reference), async () => {
    const delayed = Promise.withResolvers<void>();
    const started: string[] = [];
    const resolver = createKeyResolver({
      credentials: {
        resolve: async (name) => {
          const ref = String(name);
          started.push(ref);
          if (ref === quotaSlotRef(reference, 2)) {
            await delayed.promise;
            return { value: 'second', source: 'file' };
          }
          if (ref === quotaSlotRef(reference, 7)) return { value: 'seventh', source: 'file' };
          return undefined;
        },
      },
    });
    const pending = resolver.all(reference);
    const inFlight = [...started];
    delayed.resolve();
    assert.deepEqual(await pending, ['second', 'seventh']);
    assert.deepEqual(inFlight, Object.keys(slotEnv(reference)));
    assert.deepEqual(started, inFlight);
  });
  return 'a slow credential does not block later slots or change their order';
}

async function mountPluginSkipsGapsAndReportsRealSlot() {
  const reference = 'DSH_REACH_A6_MOUNT_ROTATE';
  const hostValues = new Map<string, { value: string; source: string }>([
    [quotaSlotRef(reference, 2), { value: 'host-first', source: 'file' }],
  ]);
  await withEnv(slotEnv(reference, { 4: 'env-backup' }), async () => {
    const host = mountPlugin({
      config: tinyfishConfig(reference),
      credentials: {
        resolve: async (name) => hostValues.get(name),
      },
    });
    const run = await withRecordingFetch(() => invokeHealth(host, { providerId: 'tinyfish', capability: 'search' }), {
      responder: tinyfishResponder(new Set(['host-first']), 'env-backup'),
    });
    assert.equal(run.value.json.ok, true, 'host primary failure must rotate to the environment backup');
    assert.equal(run.value.json.keySlot, 4, 'the health probe must report the backup real slot 4');
    assert.deepEqual(
      run.calls.map((call) => new Headers(call.headers).get('x-api-key')),
      ['host-first', 'env-backup'],
      'the sparse host/environment ring must try slot 2 before slot 4',
    );
  });
  return 'mountPlugin skips the empty first and middle slots, mixes host and environment, and reports slot 4';
}

async function duplicateUsesFirstRealSlot() {
  const reference = 'DSH_REACH_A6_DUPLICATE';
  const hostValues = new Map<string, { value: string; source: string }>([
    [quotaSlotRef(reference, 2), { value: 'duplicate-key', source: 'file' }],
    [quotaSlotRef(reference, 4), { value: 'duplicate-key', source: 'file' }],
    [quotaSlotRef(reference, 5), { value: 'last-key', source: 'file' }],
  ]);
  await withEnv(slotEnv(reference), async () => {
    const directHost = mountPlugin({
      config: tinyfishConfig(reference),
      credentials: { resolve: async (name) => hostValues.get(name) },
    });
    const direct = await withRecordingFetch(() => invokeHealth(directHost, { providerId: 'tinyfish', capability: 'search' }), {
      responder: tinyfishResponder(new Set(), 'duplicate-key'),
    });
    assert.equal(direct.value.json.ok, true, 'the first real duplicate slot must answer');
    assert.equal(direct.value.json.keySlot, 2, 'deduplication must report the first real slot, not the array index');
    assert.equal(direct.calls.length, 1, 'a duplicate credential must be tried once');

    const rotatedHost = mountPlugin({
      config: tinyfishConfig(reference),
      credentials: { resolve: async (name) => hostValues.get(name) },
    });
    const rotated = await withRecordingFetch(() => invokeHealth(rotatedHost, { providerId: 'tinyfish', capability: 'search' }), {
      responder: tinyfishResponder(new Set(['duplicate-key']), 'last-key'),
    });
    assert.equal(rotated.value.json.ok, true, 'auth failure on the duplicate must rotate to the next unique key');
    assert.equal(rotated.value.json.keySlot, 5, 'the rotated answer must report its real slot 5');
    assert.deepEqual(
      rotated.calls.map((call) => new Headers(call.headers).get('x-api-key')),
      ['duplicate-key', 'last-key'],
      'the duplicate must not be retried before the next unique key',
    );
  });
  return 'duplicate credentials are tried once and preserve the first real slot and later rotated slot';
}

async function clearedSlotsDoNotLinger() {
  const reference = 'DSH_REACH_A6_CLEAR';
  const hostValues = new Map<string, { value: string; source: string }>([
    [quotaSlotRef(reference, 2), { value: 'first-key', source: 'file' }],
    [quotaSlotRef(reference, 4), { value: 'second-key', source: 'file' }],
  ]);
  await withEnv(slotEnv(reference), async () => {
    const host = mountPlugin({
      config: tinyfishConfig(reference),
      credentials: { resolve: async (name) => hostValues.get(name) },
    });
    const first = await withRecordingFetch(() => invokeHealth(host, { providerId: 'tinyfish', capability: 'search' }), {
      responder: tinyfishResponder(new Set(), 'first-key'),
    });
    assert.equal(first.value.json.keySlot, 2, 'the first call must report slot 2');

    hostValues.delete(quotaSlotRef(reference, 2));
    const second = await withRecordingFetch(() => invokeHealth(host, { providerId: 'tinyfish', capability: 'search' }), {
      responder: tinyfishResponder(new Set(), 'second-key'),
    });
    assert.equal(second.value.json.keySlot, 4, 'clearing slot 2 must select slot 4');
    assert.deepEqual(
      second.calls.map((call) => new Headers(call.headers).get('x-api-key')),
      ['second-key'],
      'a cleared slot must not be sent',
    );

    hostValues.clear();
    const third = await withRecordingFetch(() => invokeHealth(host, { providerId: 'tinyfish', capability: 'search' }), {
      responder: () => {
        throw new Error('cleared slots must not send a request');
      },
    });
    assert.equal(third.calls.length, 0, 'an empty ring must send no request');
    assert.equal(third.value.json.ok, false, 'an empty ring must fail readiness');
    assert.equal(third.value.json.code, 'WEB_PROVIDER_UNAVAILABLE', 'an empty ring must report unavailable');
    assert.equal('keySlot' in third.value.json, false, 'an empty ring must not retain a stale keySlot');
  });
  return 'clearing removes stale slots, selects the next real slot, and reports no stale slot when empty';
}

async function business429KeepsSharedPause() {
  const reference = 'DSH_REACH_A6_SHARED_PAUSE';
  const hostValues = new Map<string, { value: string; source: string }>([
    [quotaSlotRef(reference, 1), { value: 'rate-key', source: 'file' }],
    [quotaSlotRef(reference, 2), { value: 'backup-key', source: 'file' }],
  ]);
  await withEnv(slotEnv(reference), async () => {
    const host = mountPlugin({
      config: tinyfishConfig(reference),
      credentials: { resolve: async (name) => hostValues.get(name) },
    });
    let backupCalls = 0;
    const first = await withRecordingFetch(() => invokeHealth(host, { providerId: 'tinyfish', capability: 'search' }), {
      responder: (_url, init) => {
        const presented = new Headers(init?.headers).get('x-api-key');
        if (presented === 'backup-key') backupCalls += 1;
        return jsonResponse({ error: 'rate limited' }, 429);
      },
    });
    assert.equal(first.value.json.ok, false, 'a business 429 must fail the probe');
    assert.equal(first.value.json.code, 'WEB_RATE_LIMITED', 'a business 429 must keep its rate-limit code');
    assert.equal(first.calls.length, 1, 'the shared pause must stop rotation after the first 429');
    assert.equal(backupCalls, 0, 'the backup slot must not be called during the shared pause');

    const second = await withRecordingFetch(() => invokeHealth(host, { providerId: 'tinyfish', capability: 'search' }), {
      responder: () => {
        throw new Error('a shared pause must prevent the next request');
      },
    });
    assert.equal(second.calls.length, 0, 'the next probe must stay paused');
    assert.equal(second.value.json.ok, false, 'the paused probe must fail');
  });
  return 'a business 429 keeps the shared pause before the next slot and on the next request';
}

const checks: readonly CheckEntry[] = [
  ['A6:resolve-all', sparseResolverReadsAllSlots],
  ['A6:delayed-slot', delayedSlotKeepsReferenceOrder],
  ['A6:mount-gap-rotation', mountPluginSkipsGapsAndReportsRealSlot],
  ['A6:duplicate-first-slot', duplicateUsesFirstRealSlot],
  ['A6:clear-slots', clearedSlotsDoNotLinger],
  ['A6:business-429-pause', business429KeepsSharedPause],
];

await runChecks(checks, { failure: 'full' });
