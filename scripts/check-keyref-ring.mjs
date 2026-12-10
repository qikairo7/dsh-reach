#!/usr/bin/env node

import { AsyncLocalStorage } from 'node:async_hooks';

import { createKeyResolver } from '../src/credentials.ts';
import { createProviders } from '../src/index.ts';
import { createMultiKeyProvider, resolveKeyCandidates, shouldRotateKey } from '../src/keyring.ts';
import { ProviderRunner } from '../src/providerRunner.ts';
import { settingsKeyForProvider } from '../src/catalog.ts';
import { MAX_KEY_REFS, resolveSettings } from '../src/settings.ts';
import { FAILURE_CLASSES } from '../src/errors.ts';
import { Skipped, equal, ok, same } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

function withClock(start, fn) {
  let current = start;
  return fn(
    (ms) => {
      current += ms;
    },
    () => current,
  );
}

const FAILURES = {
  quota: () => Object.assign(new Error('quota exhausted'), { status: 402 }),
  auth: () => Object.assign(new Error('unauthorized'), { status: 401 }),
  'bot-wall': () => Object.assign(new Error('blocked'), { code: 'WEB_BLOCKED_URL' }),
  transient: () => Object.assign(new Error('timed out'), { code: 'WEB_FETCH_TIMEOUT' }),
  'invalid-response': () => Object.assign(new Error('bad body'), { code: 'WEB_INVALID_RESPONSE' }),
  unknown: () => new Error('network down'),
};

function answering(key, calls) {
  return {
    id: 'fake',
    available: () => true,
    ready: async () => true,
    async search() {
      calls.push(key);
      return { sources: [{ url: `https://${key}.example/` }], truncated: false };
    },
  };
}

function rotating(error, calls, keys) {
  return createMultiKeyProvider({
    slots: new AsyncLocalStorage(),
    clock: Date.now,
    provider: { id: 'fake', available: () => true, ready: async () => true, search: async () => ({ sources: [], truncated: false }) },
    factory: (key) => ({
      id: 'fake',
      available: () => true,
      ready: async () => true,
      async search() {
        calls.push(key);
        if (key === keys[0]) throw error;
        return { sources: [{ url: `https://${key}.example/` }], truncated: false };
      },
    }),
    resolveKeys: async () => keys,
  });
}

async function c9RotationTruthTable() {
  const rotatingClasses = ['quota', 'auth'];
  for (const failureClass of FAILURE_CLASSES) {
    const calls = [];
    const keys = ['first', 'second'];
    const error = FAILURES[failureClass]();
    equal(shouldRotateKey(error), rotatingClasses.includes(failureClass), `shouldRotateKey disagrees with the table for ${failureClass}`);
    const wrapped = rotating(error, calls, keys);
    const expected = rotatingClasses.includes(failureClass) ? ['first', 'second'] : ['first'];
    let thrown;
    try {
      await wrapped.search({ query: 'q' });
    } catch (caught) {
      thrown = caught;
    }
    same(calls, expected, `${failureClass} rotated the wrong way`);
    if (rotatingClasses.includes(failureClass)) {
      equal(thrown, undefined, `a ${failureClass} failure kept the second key from answering`);
    } else {
      equal(thrown, error, `a ${failureClass} failure did not rethrow the original error unchanged`);
    }
  }
  for (const [code, expected] of [
    ['WEB_RATE_LIMITED', true],
    ['WEB_PROVIDER_CREDENTIAL_MISSING', true],
    ['WEB_BLOCKED_URL', false],
    ['WEB_FETCH_TIMEOUT', false],
    ['WEB_PROVIDER_ERROR', false],
  ]) {
    equal(shouldRotateKey(Object.assign(new Error('x'), { code })), expected, `the ${code} rotation answer is wrong`);
  }
  for (const status of [402, 429, 401, 403, 408, 500, 404]) {
    equal(
      shouldRotateKey(Object.assign(new Error('x'), { status })),
      [402, 429, 401, 403].includes(status),
      `HTTP ${status} rotated the wrong way`,
    );
  }
}

async function c10RingStopsAtTheFirstGap() {
  const names = ['GATE_FAKE_GAP', 'GATE_FAKE_GAP_2', 'GATE_FAKE_GAP_3'];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  delete process.env.GATE_FAKE_GAP;
  process.env.GATE_FAKE_GAP_2 = 'fake-second';
  process.env.GATE_FAKE_GAP_3 = 'fake-third';
  try {
    const resolve = createKeyResolver({});
    same(await resolve.all('GATE_FAKE_GAP'), [], 'a missing primary key did not stop the ring, so leftover numbered keys rejoined it');
    const wrapped = createMultiKeyProvider({
      slots: new AsyncLocalStorage(),
      clock: Date.now,
      provider: { id: 'fake', available: () => true, ready: async () => false, search: async () => ({ sources: [], truncated: false }) },
      factory: () => ({
        id: 'fake',
        available: () => true,
        ready: async () => true,
        search: async () => ({ sources: [], truncated: false }),
      }),
      resolveKeys: () => resolve.all('GATE_FAKE_GAP'),
    });
    equal(await wrapped.ready(), false, 'numbered leftovers made a keyless provider report itself ready');
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
  const contiguous = ['GATE_FAKE_RUN', 'GATE_FAKE_RUN_2'];
  const before = Object.fromEntries(contiguous.map((name) => [name, process.env[name]]));
  process.env.GATE_FAKE_RUN = 'fake-first';
  process.env.GATE_FAKE_RUN_2 = 'fake-second';
  try {
    const resolve = createKeyResolver({});
    same(await resolve.all('GATE_FAKE_RUN'), ['fake-first', 'fake-second'], 'a contiguous ring did not read both references in order');
    same(await resolveKeyCandidates(resolve, 'GATE_FAKE_RUN'), ['fake-first', 'fake-second'], 'resolveKeyCandidates lost the ring');
    same(await resolveKeyCandidates(async () => 'fake-single', 'GATE_FAKE_RUN'), ['fake-single'], 'a single-key resolver lost its value');
    same(await resolveKeyCandidates(async () => undefined, 'GATE_FAKE_RUN'), [], 'an unresolved key was reported as a candidate');
  } finally {
    for (const name of contiguous) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
}

async function c11KeyedCooldownReachesTheRouter() {
  const cooldown = { available: () => false };
  const wrapped = createMultiKeyProvider({
    slots: new AsyncLocalStorage(),
    clock: Date.now,
    provider: { id: 'fake', available: () => true, ready: async () => true, search: async () => ({ sources: [], truncated: false }) },
    factory: () => ({ ...cooldown, id: 'fake', ready: async () => true, search: async () => ({ sources: [], truncated: false }) }),
    resolveKeys: async () => ['fake-key'],
  });
  equal(wrapped.available(), true, 'before any keyed instance exists the wrapper must report the primary provider');
  await wrapped.search({ query: 'q' });
  equal(wrapped.available(), false, 'a cooldown written on the keyed instance did not reach available(), so the router keeps calling it');

  const mixed = createMultiKeyProvider({
    slots: new AsyncLocalStorage(),
    clock: Date.now,
    provider: { id: 'fake', available: () => false, ready: async () => true, search: async () => ({ sources: [], truncated: false }) },
    factory: (key) => ({
      id: 'fake',
      available: () => key === 'free',
      ready: async () => true,
      search: async () => ({ sources: [], truncated: false }),
    }),
    resolveKeys: async () => ['free', 'resting'],
  });
  await mixed.search({ query: 'q' });
  equal(mixed.available(), true, 'available() must read every keyed instance and answer true while one key can still answer');
}

async function c92BreakerStateTransitions() {
  function settingsOf(overrides = {}) {
    return { fallbackFailureClasses: FAILURE_CLASSES, breakerFailureThreshold: 3, breakerCooldownMs: 300_000, ...overrides };
  }
  function providerOf(name, calls, error) {
    return {
      id: name,
      available: () => true,
      ready: async () => true,
      async search() {
        calls.push(name);
        if (error !== undefined) throw error;
        return { sources: [{ url: `https://${name}.example/` }], truncated: false };
      },
    };
  }
  function runnerOver(providers, settings, clock) {
    return new ProviderRunner({ settings: () => settings, providers, clock });
  }

  const cost = () => Object.assign(new Error('quota exhausted'), { status: 402 });
  {
    const calls = [];
    const runner = runnerOver(
      { anysearch: providerOf('anysearch', calls, cost()), keenable: providerOf('keenable', calls) },
      settingsOf({ anysearch: { enabled: true, apiKeyEnv: 'GATE_FAKE_ANYSEARCH' } }),
      Date.now,
    );
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    same(calls, ['anysearch', 'keenable', 'keenable'], 'a 402 did not trip the breaker on the first failure');
  }
  {
    const calls = [];
    const onCause = () => {
      const error = new Error('quota exhausted; upstream body withheld');
      error.cause = { httpStatus: 402 };
      return error;
    };
    const runner = runnerOver(
      { anysearch: providerOf('anysearch', calls, onCause()), keenable: providerOf('keenable', calls) },
      settingsOf({ anysearch: { enabled: true, apiKeyEnv: 'GATE_FAKE_ANYSEARCH' } }),
      Date.now,
    );
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    same(calls, ['anysearch', 'keenable', 'keenable'], 'a 402 carried on the cause did not trip the breaker');
  }
  {
    const calls = [];
    const rateLimited = () => Object.assign(new Error('rate limited'), { status: 429 });
    const runner = runnerOver(
      { anysearch: providerOf('anysearch', calls, rateLimited()), keenable: providerOf('keenable', calls) },
      settingsOf({ anysearch: { enabled: true, apiKeyEnv: 'GATE_FAKE_ANYSEARCH' } }),
      Date.now,
    );
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    same(
      calls,
      ['anysearch', 'keenable', 'anysearch', 'keenable'],
      'a 429 tripped the breaker, so a rate limit is read as an exhausted quota',
    );
  }
  {
    const calls = [];
    await withClock(0, async (advance, now) => {
      const runner = runnerOver(
        { anysearch: providerOf('anysearch', calls, cost()), keenable: providerOf('keenable', calls) },
        settingsOf({ breakerCooldownMs: 1_000, anysearch: { enabled: true, apiKeyEnv: 'GATE_FAKE_ANYSEARCH' } }),
        now,
      );
      await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
      advance(1_001);
      await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    });
    same(calls, ['anysearch', 'keenable', 'anysearch', 'keenable'], 'the trip did not end at breakerCooldownMs');
  }
  {
    const calls = [];
    let reference = 'GATE_FAKE_ANYSEARCH';
    const base = settingsOf({ anysearch: { enabled: true, apiKeyEnv: reference } });
    const runner = new ProviderRunner({
      settings: () => ({ ...base, anysearch: { ...base.anysearch, apiKeyEnv: reference } }),
      providers: { anysearch: providerOf('anysearch', calls, cost()), keenable: providerOf('keenable', calls) },
      clock: Date.now,
    });
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    reference = 'GATE_FAKE_ANYSEARCH_2';
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    same(
      calls,
      ['anysearch', 'keenable', 'keenable', 'anysearch', 'keenable'],
      'a changed credential reference did not release the provider from its cooldown at once',
    );
  }
  {
    const calls = [];
    const runner = runnerOver(
      { anysearch: providerOf('anysearch', calls, cost()), keenable: providerOf('keenable', calls) },
      settingsOf({ anysearch: { enabled: true, apiKeyEnv: 'GATE_FAKE_ANYSEARCH' } }),
      Date.now,
    );
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    same(calls, ['anysearch', 'keenable', 'keenable'], 'an unchanged reference let the provider back in before its cooldown');
  }
  {
    const calls = [];
    const health = providerOf('anysearch', calls, cost());
    const runner = runnerOver(
      { anysearch: health },
      settingsOf({ anysearch: { enabled: true, apiKeyEnv: 'GATE_FAKE_ANYSEARCH' } }),
      Date.now,
    );
    try {
      await runner.run({ capability: 'search', order: ['anysearch'], request: { query: 'q' } });
    } catch {}
    const state = runner.health.state.get('anysearch');
    equal(state.failures, 0, 'an exhausted trip must reset the consecutive-failure counter instead of leaving a partial count');
    ok(typeof state.blockedUntil === 'number', 'an exhausted trip recorded no cooldown deadline');
  }
}

const KEYLESS_IDS = ['aihot', 'http', 'bing', 'x', 'bilibili', 'xhs'];

async function d6WrapperSetMatchesTheCatalog() {
  const settings = () => resolveSettings();
  const providers = createProviders({ settings, resolveKey: async () => 'gate-fake-value' });
  const wrapped = Object.entries(providers)
    .filter(([, provider]) => typeof provider.lastKeySlot === 'function')
    .map(([id]) => id);
  const expected = Object.keys(providers).filter((id) => !KEYLESS_IDS.includes(id));
  same(wrapped.sort(), expected.sort(), 'the set of multi-key-wrapped providers drifted from the declared eight');
  for (const id of Object.keys(providers)) {
    const section = settings()[settingsKeyForProvider(id)];
    const reference = section?.apiKeyEnv;
    if (KEYLESS_IDS.includes(id)) {
      equal(typeof providers[id].lastKeySlot, 'undefined', `${id} is declared keyless yet is wrapped in a key ring`);
      continue;
    }
    ok(
      typeof reference === 'string' && reference.length > 0,
      `${id} is wrapped but its settings section names no apiKeyEnv to read keys from`,
    );
  }
}

async function d7DuplicateKeysAreTriedOnce() {
  const calls = [];
  const wrapped = rotating(Object.assign(new Error('quota'), { status: 402 }), calls, ['alpha', 'alpha', 'beta']);
  await wrapped.search({ query: 'q' });
  same(calls, ['alpha', 'beta'], 'a key listed twice in the ring was tried twice, so each failure booked a second rest for one credential');
  equal(wrapped.lastKeySlot(), 2, 'the answering slot must be the index in the deduped keys array, not the attempt count');
}

async function d8AllRestingRetriesTheWholeRing() {
  const calls = [];
  const exhausted = () => Object.assign(new Error('quota'), { status: 402 });
  const wrapped = createMultiKeyProvider({
    slots: new AsyncLocalStorage(),
    clock: Date.now,
    provider: { id: 'fake', available: () => true, ready: async () => true, search: async () => ({ sources: [], truncated: false }) },
    factory: (key) => ({
      id: 'fake',
      available: () => true,
      ready: async () => true,
      async search() {
        calls.push(key);
        throw exhausted();
      },
    }),
    resolveKeys: async () => ['first', 'second'],
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let threw = false;
    try {
      await wrapped.search({ query: 'q' });
    } catch {
      threw = true;
    }
    ok(threw, 'an all-resting ring was expected to fail after retrying every key');
  }
  same(
    calls,
    ['first', 'second', 'first', 'second'],
    'a fully resting ring gave up without a request instead of trying the whole ring once more',
  );
}

async function d9RestTiers() {
  const cases = [
    { status: 429, restMs: 30_000 },
    { code: 'WEB_RATE_LIMITED', restMs: 30_000 },
    { status: 402, restMs: 20 * 60_000 },
    { status: 401, restMs: 30 * 60_000 },
    { status: 429, retryAfterMs: 600_000, restMs: 600_000 },
    { status: 429, retryAfterMs: 3_600_000, restMs: 30 * 60_000 },
  ];
  for (const { status, code, retryAfterMs, restMs } of cases) {
    const other = restMs - 1;
    const label = status === undefined ? code : `HTTP ${status}`;
    const calls = [];
    await withClock(0, async (advance, now) => {
      const wrapped = createMultiKeyProvider({
        slots: new AsyncLocalStorage(),
        clock: now,
        provider: { id: 'fake', available: () => true, ready: async () => true, search: async () => ({ sources: [], truncated: false }) },
        factory: (key) => ({
          id: 'fake',
          available: () => true,
          ready: async () => true,
          async search() {
            calls.push(key);
            if (key === 'first')
              throw Object.assign(
                new Error(label),
                status === undefined ? { code } : { status, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) },
              );
            return { sources: [{ url: 'https://second.example/' }], truncated: false };
          },
        }),
        resolveKeys: async () => ['first', 'second'],
      });
      await wrapped.search({ query: 'q' });
      calls.length = 0;
      advance(other);
      await wrapped.search({ query: 'q' });
      same(calls, ['second'], `a ${label} failure rested for the wrong length; the key came back at ${other} ms`);
      calls.length = 0;
      advance(restMs - other + 1);
      await wrapped.search({ query: 'q' });
      same(calls, ['first', 'second'], `a ${label} failure kept the key resting past ${restMs} ms`);
    });
  }
}

async function d10LastKeySlotIsOneBased() {
  const calls = [];
  const single = createMultiKeyProvider({
    slots: new AsyncLocalStorage(),
    clock: Date.now,
    provider: { id: 'fake', available: () => true, ready: async () => true, search: async () => ({ sources: [], truncated: false }) },
    factory: (key) => answering(key, calls),
    resolveKeys: async () => ['only'],
  });
  equal(single.lastKeySlot(), undefined, 'a provider that has not answered yet named a slot');
  await single.search({ query: 'q' });
  equal(single.lastKeySlot(), 1, 'a single-key ring reported the wrong slot');

  const keylessCalls = [];
  const keyless = createMultiKeyProvider({
    slots: new AsyncLocalStorage(),
    clock: Date.now,
    provider: { id: 'fake', available: () => true, ready: async () => true, search: async () => ({ sources: [], truncated: false }) },
    factory: (key) => answering(key, keylessCalls),
    resolveKeys: async () => [],
  });
  await keyless.search({ query: 'q' });
  equal(keyless.lastKeySlot(), undefined, 'an anonymous call named a key slot');

  const slotCalls = [];
  const slot = createMultiKeyProvider({
    slots: new AsyncLocalStorage(),
    clock: Date.now,
    provider: { id: 'fake', available: () => true, ready: async () => true, search: async () => ({ sources: [], truncated: false }) },
    factory: (key) => ({
      id: 'fake',
      available: () => true,
      ready: async () => true,
      async search() {
        slotCalls.push(key);
        if (key === 'first') throw Object.assign(new Error('quota'), { status: 402 });
        return { sources: [{ url: 'https://second.example/' }], truncated: false };
      },
    }),
    resolveKeys: async () => ['first', 'second', 'third'],
  });
  await slot.search({ query: 'q' });
  equal(
    slot.lastKeySlot(),
    2,
    'the verify row names the key that answered, so a probe that fell through to a later key must report that key at its 1-based index and not read as a pass for the one just typed',
  );
  slotCalls.length = 0;
  await slot.search({ query: 'q' });
  same(slotCalls, ['second'], 'the resting key was not skipped on the next call');
  equal(slot.lastKeySlot(), 2, 'the slot must stay the raw keys-array index even when an earlier key is resting');

  let keys = ['first'];
  const forgetting = createMultiKeyProvider({
    slots: new AsyncLocalStorage(),
    clock: Date.now,
    provider: { id: 'fake', available: () => true, ready: async () => true, search: async () => ({ sources: [], truncated: false }) },
    factory: (key) => answering(key, []),
    resolveKeys: async () => keys,
  });
  await forgetting.search({ query: 'q' });
  equal(forgetting.lastKeySlot(), 1, 'the first call reported the wrong slot');
  keys = [];
  await forgetting.search({ query: 'q' });
  equal(forgetting.lastKeySlot(), undefined, 'a stale slot survived into a keyless call');
}

async function d11RingReadsAtMostEightKeys() {
  const names = ['GATE_FAKE_RING', ...Array.from({ length: MAX_KEY_REFS }, (_, index) => `GATE_FAKE_RING_${index + 2}`)];
  equal(names.length, MAX_KEY_REFS + 1, `the fixture did not offer ${MAX_KEY_REFS + 1} keys to the ring`);
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const [index, name] of names.entries()) process.env[name] = `fake-${index}`;
  try {
    const resolve = createKeyResolver({});
    const keys = await resolve.all('GATE_FAKE_RING');
    equal(keys.length, MAX_KEY_REFS, `resolve.all read ${keys.length} keys instead of the shared cap ${MAX_KEY_REFS}`);
    same(
      keys,
      names.slice(0, MAX_KEY_REFS).map((_, index) => `fake-${index}`),
      'the ring did not read the primary reference and its numbered suffixes in order',
    );
    ok(!keys.includes(`fake-${MAX_KEY_REFS}`), 'a reference past the shared cap reached the ring');
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
}

const CHECKS = [
  ['C9', c9RotationTruthTable],
  ['C10', c10RingStopsAtTheFirstGap],
  ['C11', c11KeyedCooldownReachesTheRouter],
  ['C92', c92BreakerStateTransitions],
  ['D6', d6WrapperSetMatchesTheCatalog],
  ['D7', d7DuplicateKeysAreTriedOnce],
  ['D8', d8AllRestingRetriesTheWholeRing],
  ['D9', d9RestTiers],
  ['D10', d10LastKeySlotIsOneBased],
  ['D11', d11RingReadsAtMostEightKeys],
];

let passed = 0;
let failed = 0;
let skipped = 0;
for (const [id, run] of CHECKS) {
  try {
    await run();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    if (error instanceof Skipped) {
      skipped += 1;
      console.log(`${id} SKIP: ${error.message}`);
      continue;
    }
    failed += 1;
    console.log(`${id} FAIL: ${error.message}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped ${skipped}`);
if (failed > 0) process.exitCode = 1;
