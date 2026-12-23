#!/usr/bin/env node

import { AsyncLocalStorage } from 'node:async_hooks';

import type { WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

import { createKeyResolver } from '../src/credentials.ts';
import { createProviders } from '../src/index.ts';
import { createMultiKeyProvider, resolveKeyCandidates, shouldRotateKey } from '../src/keyring.ts';
import { ProviderRunner } from '../src/providerRunner.ts';
import type { RunnerSettings } from '../src/providerRunner.ts';
import { settingsKeyForProvider } from '../src/catalog.ts';
import { MAX_KEY_REFS, resolveSettings } from '../src/settings.ts';
import { FAILURE_CLASSES } from '../src/errors.ts';
import { equal, ok, same, runChecks } from './gates-lib.ts';
import { fakeSearchProvider } from './helpers/fake-provider.ts';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

function withClock<T>(start: number, fn: (advance: (ms: number) => void, now: () => number) => T): T {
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
const KEYLESS_PROVIDERS = new Set(['http']);
const EMPTY_RESULT = { sources: [], truncated: false };
const PRIMARY = fakeSearchProvider('fake', [], { result: EMPTY_RESULT });
type CreateProvidersOptions = Parameters<typeof createProviders>[0];
type KeyRingEntry = string | { readonly key: string; readonly slot: number };

interface RunnerSearchProvider {
  available(): boolean;
  ready(): Promise<boolean>;
  search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
}

interface TestRunnerSettings extends RunnerSettings {
  anysearch?: { enabled: boolean; apiKeyEnv: string };
}

function toRunnerSearchProvider(provider: WebSearchProvider): RunnerSearchProvider {
  return {
    available: () => provider.available(),
    ready: async () => (await provider.ready?.(undefined)) ?? true,
    search: (request, signal) => provider.search(request, signal),
  };
}

interface KeyringScenarioOptions {
  keys: readonly KeyRingEntry[];
  clock: () => number;
  primary: WebSearchProvider;
  providerFor: (key: string) => WebSearchProvider;
}

type KeyedProvider = Parameters<typeof createMultiKeyProvider>[0]['provider'];
type KeyedSearchProvider = WebSearchProvider &
  KeyedProvider & {
    ready(llmProvider: string | undefined): Promise<boolean>;
  };

function isKeyedSearchProvider(provider: WebSearchProvider): provider is KeyedSearchProvider {
  return typeof provider.id === 'string' && typeof provider.available === 'function' && typeof provider.ready === 'function';
}

function keyringScenario({ keys, clock, primary, providerFor }: KeyringScenarioOptions) {
  if (!isKeyedSearchProvider(primary)) throw new TypeError('primary provider cannot rotate keys');
  return createMultiKeyProvider({
    slots: new AsyncLocalStorage<{ slot: number | undefined }>(),
    clock,
    provider: primary,
    factory: (key) => {
      const instance = providerFor(key);
      if (!isKeyedSearchProvider(instance)) throw new TypeError(`${key}: provider cannot rotate keys`);
      return instance;
    },
    resolveKeys: async () => keys,
  });
}

function rotating(error: unknown, calls: string[], keys: readonly KeyRingEntry[]) {
  const first = keys[0];
  const firstKey = typeof first === 'string' ? first : first?.key;
  return keyringScenario({
    keys,
    clock: Date.now,
    primary: PRIMARY,
    providerFor: (key) => fakeSearchProvider(key, calls, key === firstKey ? { fail: error } : {}),
  });
}

async function c9RotationTruthTable() {
  const rotatingClasses = ['quota', 'auth'];
  for (const failureClass of FAILURE_CLASSES) {
    const calls: string[] = [];
    const keys = ['first', 'second'];
    const error = FAILURES[failureClass]();
    equal(shouldRotateKey(error), rotatingClasses.includes(failureClass), `shouldRotateKey disagrees with the table for ${failureClass}`);
    const wrapped = rotating(error, calls, keys);
    const expected = rotatingClasses.includes(failureClass) ? ['first', 'second'] : ['first'];
    const thrown: unknown = await wrapped.search({ query: 'q' }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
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

async function c10RingSkipsEmptySlots() {
  const names = ['GATE_FAKE_GAP', 'GATE_FAKE_RUN'].flatMap((base) =>
    Array.from({ length: MAX_KEY_REFS }, (_, index) => (index === 0 ? base : `${base}_${index + 1}`)),
  );
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    process.env.GATE_FAKE_GAP_2 = 'fake-second';
    process.env.GATE_FAKE_GAP_4 = 'fake-fourth';
    const resolve = createKeyResolver({});
    const keys = await resolve.all('GATE_FAKE_GAP');
    same(keys, ['fake-second', 'fake-fourth'], 'a missing primary or middle slot did not skip to the later references');
    same(
      await resolveKeyCandidates(resolve, 'GATE_FAKE_GAP'),
      ['fake-second', 'fake-fourth'],
      'resolveKeyCandidates dropped later references after a sparse slot',
    );
    const calls: string[] = [];
    const wrapped = keyringScenario({
      keys: [
        { key: 'fake-second', slot: 2 },
        { key: 'fake-fourth', slot: 4 },
      ],
      clock: Date.now,
      primary: { ...PRIMARY, ready: async () => false },
      providerFor: (key) =>
        key === 'fake-second'
          ? fakeSearchProvider(key, calls, { fail: FAILURES.auth() })
          : fakeSearchProvider(key, calls, { result: { sources: [{ url: 'https://fake-fourth.example/' }], truncated: false } }),
    });
    equal(await wrapped.ready(), true, 'later numbered slots must make the ring ready even when the primary slot is empty');
    await wrapped.search({ query: 'q' });
    same(calls, ['fake-second', 'fake-fourth'], 'a sparse ring must rotate from slot 2 to slot 4 on auth failure');
    equal(wrapped.lastKeySlot(), 4, 'the answering sparse slot must report its original slot 4');

    process.env.GATE_FAKE_RUN = 'fake-first';
    process.env.GATE_FAKE_RUN_2 = 'fake-second';
    same(await resolve.all('GATE_FAKE_RUN'), ['fake-first', 'fake-second'], 'a contiguous ring did not read both references in order');
    same(await resolveKeyCandidates(resolve, 'GATE_FAKE_RUN'), ['fake-first', 'fake-second'], 'resolveKeyCandidates lost the ring');
    same(await resolveKeyCandidates(async () => 'fake-single', 'GATE_FAKE_RUN'), ['fake-single'], 'a single-key resolver lost its value');
    same(await resolveKeyCandidates(async () => undefined, 'GATE_FAKE_RUN'), [], 'an unresolved key was reported as a candidate');
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
}

async function c11KeyedCooldownReachesTheRouter() {
  const cooldown = { available: () => false };
  const wrapped = keyringScenario({
    keys: ['fake-key'],
    clock: Date.now,
    primary: PRIMARY,
    providerFor: () => ({ ...PRIMARY, available: cooldown.available }),
  });
  equal(wrapped.available(), true, 'before any keyed instance exists the wrapper must report the primary provider');
  await wrapped.search({ query: 'q' });
  equal(wrapped.available(), false, 'a cooldown written on the keyed instance did not reach available(), so the router keeps calling it');

  const mixed = keyringScenario({
    keys: ['free', 'resting'],
    clock: Date.now,
    primary: { ...PRIMARY, available: () => false },
    providerFor: (key) => ({ ...PRIMARY, available: () => key === 'free' }),
  });
  await mixed.search({ query: 'q' });
  equal(mixed.available(), true, 'available() must read every keyed instance and answer true while one key can still answer');
}

async function c92BreakerStateTransitions() {
  function settingsOf(overrides: Partial<TestRunnerSettings> = {}): TestRunnerSettings {
    return { fallbackFailureClasses: FAILURE_CLASSES, breakerFailureThreshold: 3, breakerCooldownMs: 300_000, ...overrides };
  }
  function providerOf(name: string, calls: string[], error?: unknown): RunnerSearchProvider {
    return toRunnerSearchProvider(fakeSearchProvider(name, calls, { fail: error }));
  }
  function runnerOver(
    providers: Record<string, RunnerSearchProvider>,
    settings: RunnerSettings,
    clock: () => number,
  ): ProviderRunner<WebSearchRequest, WebSearchResult> {
    return new ProviderRunner({ settings: () => settings, providers, clock });
  }

  const cost = () => Object.assign(new Error('quota exhausted'), { status: 402 });
  const onCause = () => {
    const error = new Error('quota exhausted; upstream body withheld');
    error.cause = { httpStatus: 402 };
    return error;
  };
  const rateLimited = () => Object.assign(new Error('rate limited'), { status: 429 });
  const tripRows: ReadonlyArray<readonly [message: string, makeError: () => Error, expected: string[]]> = [
    ['a 402 did not trip the breaker on the first failure', cost, ['anysearch', 'keenable', 'keenable']],
    ['a 402 carried on the cause did not trip the breaker', onCause, ['anysearch', 'keenable', 'keenable']],
    [
      'a 429 tripped the breaker, so a rate limit is read as an exhausted quota',
      rateLimited,
      ['anysearch', 'keenable', 'anysearch', 'keenable'],
    ],
    ['an unchanged reference let the provider back in before its cooldown', cost, ['anysearch', 'keenable', 'keenable']],
  ];
  for (const [message, makeError, expected] of tripRows) {
    const calls: string[] = [];
    const runner = runnerOver(
      { anysearch: providerOf('anysearch', calls, makeError()), keenable: providerOf('keenable', calls) },
      settingsOf({ anysearch: { enabled: true, apiKeyEnv: 'GATE_FAKE_ANYSEARCH' } }),
      Date.now,
    );
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    await runner.run({ capability: 'search', order: ['anysearch', 'keenable'], request: { query: 'q' } });
    same(calls, expected, message);
  }
  {
    const calls: string[] = [];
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
    const calls: string[] = [];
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
    const calls: string[] = [];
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
    ok(state !== undefined, 'the anysearch breaker state must exist after a failed run');
    equal(state.failures, 0, 'an exhausted trip must reset the consecutive-failure counter instead of leaving a partial count');
    ok(typeof state.blockedUntil === 'number', 'an exhausted trip recorded no cooldown deadline');
  }
}

async function d6WrapperSetMatchesTheCatalog() {
  const settings = () => resolveSettings();
  const resolveKey: CreateProvidersOptions['resolveKey'] = Object.assign(async () => 'gate-fake-value', {
    all: async () => ['gate-fake-value'],
  });
  const providers = createProviders({
    settings: settings as CreateProvidersOptions['settings'],
    resolveKey,
  });
  const wrapped = Object.entries(providers)
    .filter(([, provider]) => typeof provider.lastKeySlot === 'function')
    .map(([id]) => id);
  const expected = Object.keys(providers).filter((id) => !KEYLESS_PROVIDERS.has(id));
  same(wrapped.sort(), expected.sort(), 'the set of multi-key-wrapped providers drifted from the provider settings');
  for (const id of Object.keys(providers)) {
    const section = settings()[settingsKeyForProvider(id)];
    const reference = section !== null && typeof section === 'object' && 'apiKeyEnv' in section ? section.apiKeyEnv : undefined;
    if (KEYLESS_PROVIDERS.has(id)) {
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
  const firstCalls: string[] = [];
  const first = rotating(undefined, firstCalls, [
    { key: 'alpha', slot: 2 },
    { key: 'alpha', slot: 4 },
  ]);
  await first.search({ query: 'q' });
  same(firstCalls, ['alpha'], 'a duplicate key must be tried once');
  equal(first.lastKeySlot(), 2, 'the first duplicate must keep its real slot 2');

  const spacedCalls: string[] = [];
  const spaced = rotating(FAILURES.auth(), spacedCalls, [
    { key: 'alpha', slot: 2 },
    { key: ' alpha ', slot: 4 },
    { key: ' beta ', slot: 6 },
  ]);
  await spaced.search({ query: 'q' });
  same(spacedCalls, ['alpha', 'beta'], 'whitespace must not bypass duplicate detection or reach the provider');
  equal(spaced.lastKeySlot(), 6, 'a trimmed backup must retain its real slot');

  const calls: string[] = [];
  const wrapped = rotating(FAILURES.auth(), calls, [
    { key: 'alpha', slot: 2 },
    { key: 'alpha', slot: 4 },
    { key: 'beta', slot: 6 },
  ]);
  await wrapped.search({ query: 'q' });
  same(calls, ['alpha', 'beta'], 'a key listed twice in the ring was tried twice, so each failure booked a second rest for one credential');
  equal(wrapped.lastKeySlot(), 6, 'the rotated answer must report its original slot 6, not the deduped array index');
}

async function d8AllRestingRetriesTheWholeRing() {
  const calls: string[] = [];
  const exhausted = () => Object.assign(new Error('quota'), { status: 402 });
  const wrapped = keyringScenario({
    keys: ['first', 'second'],
    clock: Date.now,
    primary: PRIMARY,
    providerFor: (key) => fakeSearchProvider(key, calls, { fail: exhausted() }),
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let threw = false;
    await wrapped.search({ query: 'q' }).catch(() => {
      threw = true;
    });
    ok(threw, 'an all-resting ring was expected to fail after retrying every key');
  }
  same(
    calls,
    ['first', 'second', 'first', 'second'],
    'a fully resting ring gave up without a request instead of trying the whole ring once more',
  );
}

async function d9RestTiers() {
  const cases: Array<{ status?: number; code?: string; retryAfterMs?: number; restMs: number }> = [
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
    const calls: string[] = [];
    await withClock(0, async (advance, now) => {
      const wrapped = keyringScenario({
        keys: ['first', 'second'],
        clock: now,
        primary: PRIMARY,
        providerFor: (key) =>
          key === 'first'
            ? fakeSearchProvider(key, calls, {
                fail: Object.assign(
                  new Error(label),
                  status === undefined ? { code } : { status, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) },
                ),
              })
            : fakeSearchProvider(key, calls, {
                result: { sources: [{ url: 'https://second.example/' }], truncated: false },
              }),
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
  const calls: string[] = [];
  const single = keyringScenario({
    keys: ['only'],
    clock: Date.now,
    primary: PRIMARY,
    providerFor: (key) => fakeSearchProvider(key, calls, {}),
  });
  equal(single.lastKeySlot(), undefined, 'a provider that has not answered yet named a slot');
  await single.search({ query: 'q' });
  equal(single.lastKeySlot(), 1, 'a single-key ring reported the wrong slot');

  const keylessCalls: string[] = [];
  const keyless = keyringScenario({
    keys: [],
    clock: Date.now,
    primary: PRIMARY,
    providerFor: (key) => fakeSearchProvider(key, keylessCalls, {}),
  });
  await keyless.search({ query: 'q' });
  equal(keyless.lastKeySlot(), undefined, 'an anonymous call named a key slot');

  const slotCalls: string[] = [];
  const slot = keyringScenario({
    keys: ['first', 'second', 'third'],
    clock: Date.now,
    primary: PRIMARY,
    providerFor: (key) =>
      key === 'first'
        ? fakeSearchProvider(key, slotCalls, { fail: Object.assign(new Error('quota'), { status: 402 }) })
        : fakeSearchProvider(key, slotCalls, { result: { sources: [{ url: 'https://second.example/' }], truncated: false } }),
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

  const keys = ['first'];
  const forgetting = keyringScenario({
    keys,
    clock: Date.now,
    primary: PRIMARY,
    providerFor: (key) => fakeSearchProvider(key, [], {}),
  });
  await forgetting.search({ query: 'q' });
  equal(forgetting.lastKeySlot(), 1, 'the first call reported the wrong slot');
  keys.length = 0;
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
  ['C10', c10RingSkipsEmptySlots],
  ['C11', c11KeyedCooldownReachesTheRouter],
  ['C92', c92BreakerStateTransitions],
  ['D6', d6WrapperSetMatchesTheCatalog],
  ['D7', d7DuplicateKeysAreTriedOnce],
  ['D8', d8AllRestingRetriesTheWholeRing],
  ['D9', d9RestTiers],
  ['D10', d10LastKeySlotIsOneBased],
  ['D11', d11RingReadsAtMostEightKeys],
];

await runChecks(CHECKS, { skip: true, failure: 'full' });
