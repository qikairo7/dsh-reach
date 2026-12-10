#!/usr/bin/env node

import { AsyncLocalStorage } from 'node:async_hooks';

import { webError } from '../src/errors.ts';
import { createMultiKeyProvider } from '../src/keyring.ts';
import { KeenableProvider } from '../src/providers/keenable.ts';
import { ProviderHealth, ProviderRunner } from '../src/providerRunner.ts';
import { fetchProviderQuota } from '../src/quota.ts';
import { readProviderUsage, recordProviderUsage } from '../src/quotaStore.ts';
import { equal, ok } from './gates-lib.mjs';

globalThis.fetch = () => {
  throw new Error('offline gate: fetch is stubbed out while this gate runs');
};

const MAX_RELEASES = 3;
const KEYS = ['ka', 'kb'];
const COOLDOWN_MS = 60_000;

class Gates {
  constructor() {
    this.pending = [];
    this.closed = false;
  }

  hold(label) {
    if (this.closed) return Promise.resolve();
    let release;
    const promise = new Promise((resolve) => {
      release = resolve;
    });
    this.pending.push({ label, release });
    return promise;
  }

  release(labels) {
    if (labels.some((label) => !this.pending.some((slot) => slot.label === label))) return false;
    const taken = labels.map(
      (label) =>
        this.pending.splice(
          this.pending.findIndex((slot) => slot.label === label),
          1,
        )[0],
    );
    for (const slot of taken) slot.release();
    return true;
  }

  releaseAll() {
    const labels = [];
    while (this.pending.length > 0) {
      const slot = this.pending.shift();
      labels.push(slot.label);
      slot.release();
    }
    return labels;
  }

  close() {
    this.closed = true;
  }
}

function record(log, kind, invoke, subject, extra = {}) {
  const event = { index: log.length, kind, invoke, subject, ...extra };
  log.push(event);
  return event;
}

function quotaError(subject) {
  return Object.assign(new Error(`quota exhausted on ${subject}`), { status: 429, retryAfterMs: COOLDOWN_MS });
}

function invokeRun(wrapped, id, log) {
  const run = { id, keys: KEYS, outcome: undefined, slot: undefined };
  run.enter = record(log, 'enter', id, undefined);
  run.promise = (async () => {
    try {
      run.outcome = { value: await wrapped.search({ invoke: id }) };
    } catch (error) {
      run.outcome = { error };
    }
    run.slot = wrapped.lastKeySlot();
    return run;
  })();
  return run;
}

async function settle(path, scenario) {
  const gates = new Gates();
  const log = [];
  const built = scenario(gates, log);
  const settled = Promise.allSettled(built.runs.map((run) => run.promise));
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  await flush();
  const released = [];
  for (const step of path) {
    released.push(gates.release(step) ? step.join(' + ') : `${step.join(' + ')}!missing`);
    await flush();
  }
  const pending = gates.pending.map((slot) => slot.label);
  gates.close();
  const tail = gates.releaseAll();
  await settled;
  const schedule = [...released, ...tail];
  return { ...built, log, schedule, pending, labels: [...new Set(schedule)] };
}

async function enumerate(scenario) {
  const leaves = [];
  const walk = async (path) => {
    const state = await settle(path, scenario);
    if (state.labels.length > MAX_RELEASES) {
      throw new Error(`a schedule holds ${state.labels.length} await points, above the ${MAX_RELEASES} this gate enumerates`);
    }
    if (state.schedule.some((label) => label.endsWith('!missing'))) {
      throw new Error(`the driver scheduled an await point that never appeared: ${JSON.stringify(state.schedule)}`);
    }
    if (state.pending.length === 0 || path.length >= MAX_RELEASES) {
      leaves.push(state);
      return;
    }
    const branches = state.pending.map((label) => [label]);
    if (state.pending.length > 1) branches.push([...state.pending]);
    for (const branch of branches) await walk([...path, branch]);
  };
  await walk([]);
  return leaves;
}

function keyringSurface(answers, invokes, follow) {
  return (gates, log) => {
    const call = async (key, request) => {
      const entry = record(log, 'call', request.invoke, key);
      await gates.hold(`${request.invoke}:${key}`);
      if (!answers(request.invoke, key)) {
        const error = quotaError(key);
        record(log, 'fail', request.invoke, key, { startedAt: entry.index, error });
        throw error;
      }
      record(log, 'ok', request.invoke, key, { startedAt: entry.index });
      return `${request.invoke} answered on ${key}`;
    };
    const instance = (key) => ({
      id: 'fake',
      available: () => true,
      ready: async () => true,
      search: (request) => call(key, request),
    });
    const wrapped = createMultiKeyProvider({
      slots: new AsyncLocalStorage(),
      clock: Date.now,
      provider: instance('unkeyed'),
      factory: (key) => instance(key),
      resolveKeys: async () => KEYS,
    });
    return {
      wrapped,
      runs: invokes.map((id) => invokeRun(wrapped, id, log)),
      follow: follow === undefined ? undefined : () => invokeRun(wrapped, follow, log),
    };
  };
}

function breakerSurface(gates, log) {
  const settings = { fallbackFailureClasses: ['transient'], breakerCooldownMs: 300_000, breakerFailureThreshold: 1 };
  const provider = {
    available: () => true,
    ready: async () => true,
    search: async (request) => {
      const entry = record(log, 'call', request.invoke, 'p');
      await gates.hold(`${request.invoke}:call`);
      if (request.invoke === 'A') {
        const error = webError('provider p timed out', 'WEB_FETCH_TIMEOUT');
        record(log, 'fail', request.invoke, 'p', { startedAt: entry.index, error });
        throw error;
      }
      record(log, 'ok', request.invoke, 'p', { startedAt: entry.index });
      return 'p answered';
    },
  };
  const runner = new ProviderRunner({ settings: () => settings, providers: { p: provider }, clock: Date.now });
  const attempt = (id) => {
    const run = { id, outcome: undefined };
    run.enter = record(log, 'enter', id, 'p');
    run.promise = (async () => {
      try {
        run.outcome = { value: await runner.attempt('p', 'search', { invoke: id }) };
      } catch (error) {
        run.outcome = { error };
      }
      return run;
    })();
    return run;
  };
  return { runner, runs: [attempt('A'), attempt('B')] };
}

function c451FakeClockBreakerExpiry() {
  let now = 1_000_000;
  const health = new ProviderHealth(() => now);
  const settings = { fallbackFailureClasses: ['transient'], breakerCooldownMs: 300_000, breakerFailureThreshold: 1 };
  health.failure('p', settings, undefined);
  equal(health.blocked('p', undefined), true, 'a tripped breaker read unblocked before its cooldown expired on the fake clock');
  now += 300_001;
  equal(health.blocked('p', undefined), false, 'a tripped breaker stayed blocked after the fake clock walked past its cooldown');
}

function quotaSurface(remainingByInvoke, invokes) {
  return (gates, log) => {
    const pending = [...invokes];
    const provider = {
      available: () => true,
      ready: async () => true,
      search: async () => {
        const invoke = pending.shift();
        const entry = record(log, 'call', invoke, 'keenable');
        await gates.hold(`${invoke}:call`);
        const usage = { credits_remaining: remainingByInvoke[invoke] };
        record(log, 'ok', invoke, 'keenable', { startedAt: entry.index, usage, remaining: remainingByInvoke[invoke] });
        return { usage };
      },
    };
    const deps = {
      settings: () => ({ requestTimeoutMs: 1_000, keenable: { baseURL: 'https://keenable.invalid' } }),
      resolveKey: async () => undefined,
      providers: { keenable: provider },
    };
    const runs = invokes.map((id) => {
      const run = { id, outcome: undefined };
      run.enter = record(log, 'enter', id, 'keenable');
      run.promise = (async () => {
        try {
          run.outcome = { value: await fetchProviderQuota('keenable', deps) };
        } catch (error) {
          run.outcome = { error };
        }
        return run;
      })();
      return run;
    });
    const reader = { id: 'read', outcome: undefined };
    reader.promise = (async () => {
      await Promise.all(runs.map((run) => run.promise));
      const final = readProviderUsage('keenable');
      record(log, 'read', undefined, 'keenable', { value: final?.remaining });
      return reader;
    })();
    return { runs: [...runs, reader] };
  };
}

function keenableProviderSurface(remainingByInvoke, invokes) {
  return (gates, log) => {
    const pending = [...invokes];
    const provider = new KeenableProvider({
      settings: () => ({
        keenable: { baseURL: 'https://keenable.invalid' },
        requestTimeoutMs: 1_000,
        maxSnippetChars: 500,
        maxFetchChars: 1_000,
      }),
      resolveKey: async () => undefined,
      onUsage: (usage, observed) => recordProviderUsage('quota-probe', usage, observed, Date.now()),
    });
    const offline = globalThis.fetch;
    globalThis.fetch = async () => {
      const invoke = pending.shift();
      const entry = record(log, 'call', invoke, 'keenable');
      await gates.hold(`${invoke}:call`);
      const remaining = remainingByInvoke[invoke];
      record(log, 'ok', invoke, 'keenable', { startedAt: entry.index, remaining });
      return new Response(JSON.stringify({ results: [], usage: { credits_remaining: remaining } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const runs = invokes.map((id) => {
      const run = { id, outcome: undefined };
      run.enter = record(log, 'enter', id, 'keenable');
      run.promise = (async () => {
        try {
          run.outcome = { value: await provider.search({ query: 'DeepSeek Harness', maxResults: 1 }, AbortSignal.timeout(10_000)) };
        } catch (error) {
          run.outcome = { error };
        }
        return run;
      })();
      return run;
    });
    const reader = { id: 'read', outcome: undefined };
    reader.promise = (async () => {
      await Promise.all(runs.map((run) => run.promise));
      globalThis.fetch = offline;
      const final = readProviderUsage('quota-probe');
      record(log, 'read', undefined, 'keenable', { value: final?.remaining });
      return reader;
    })();
    return { runs: [...runs, reader] };
  };
}

function freshSuccess(log, subject, afterIndex, beforeIndex) {
  return log.find(
    (event) =>
      event.kind === 'ok' &&
      event.subject === subject &&
      event.index > afterIndex &&
      event.index < beforeIndex &&
      event.startedAt > afterIndex,
  );
}

function successBetween(log, subject, afterIndex, beforeIndex) {
  const found = log.filter(
    (event) => event.kind === 'ok' && event.subject === subject && event.index > afterIndex && event.index < beforeIndex,
  );
  return found[found.length - 1];
}

function clearedBy(log, failure, beforeIndex) {
  const success = successBetween(log, failure.subject, failure.index, beforeIndex);
  if (success === undefined) return 'no success happened in between';
  const earned =
    success.startedAt > failure.index ? 'earned after the failure' : `from a call started@${success.startedAt}, before the failure`;
  return `the only success in between was ok@${success.index} (${success.invoke}:${success.subject}) ${earned}`;
}

function coolingRespected(log) {
  const problems = [];
  for (const failure of log) {
    if (failure.kind !== 'fail') continue;
    for (const call of log) {
      if (call.kind !== 'call' || call.subject !== failure.subject || call.index <= failure.index) continue;
      if (freshSuccess(log, failure.subject, failure.index, call.index) !== undefined) continue;
      problems.push({ property: 'P1', subject: failure.subject, failure, call });
    }
  }
  return problems;
}

function breakerRespected(log) {
  const problems = [];
  for (const probe of log) {
    if (probe.kind !== 'probe' || probe.blocked !== false) continue;
    const failures = log.filter((event) => event.kind === 'fail' && event.subject === probe.subject && event.index < probe.index);
    if (failures.length === 0) continue;
    const failure = failures[failures.length - 1];
    if (freshSuccess(log, failure.subject, failure.index, probe.index) !== undefined) continue;
    problems.push({ property: 'P1', subject: failure.subject, failure, probe });
  }
  return problems;
}

function candidatesKept(log, runs) {
  const problems = [];
  for (const run of runs) {
    const calls = log.filter((event) => event.kind === 'call' && event.invoke === run.id);
    const settles = calls.map((call) =>
      log.find((event) => (event.kind === 'ok' || event.kind === 'fail') && event.startedAt === call.index),
    );
    for (let index = 0; index < calls.length - 1; index += 1) {
      if (settles[index]?.kind === 'ok') {
        problems.push({ property: 'P2', run, detail: `${calls[index].subject} answered and the invoke still walked to a later key` });
      }
    }
    if (run.outcome?.error === undefined) continue;
    const last = settles[settles.length - 1];
    const lastCall = calls[calls.length - 1];
    if (last?.kind !== 'fail') {
      problems.push({ property: 'P2', run, detail: 'the invoke threw without a failing attempt behind it' });
      continue;
    }
    if (run.outcome.error !== last.error) {
      problems.push({ property: 'P2', run, detail: 'the thrown error is not the error of the last attempt' });
    }
    for (const key of run.keys.slice(run.keys.indexOf(lastCall.subject) + 1)) {
      const rested = log.some((event) => event.kind === 'fail' && event.subject === key && event.index < run.enter.index);
      if (!rested) problems.push({ property: 'P2', run, detail: `the invoke threw on ${lastCall.subject} while ${key} was still open` });
    }
  }
  return problems;
}

function slotAttributed(log, runs) {
  const problems = [];
  for (const run of runs) {
    if (run.outcome?.value === undefined) continue;
    const answered = log.find((event) => event.kind === 'ok' && event.invoke === run.id);
    if (answered === undefined) continue;
    const expected = run.keys.indexOf(answered.subject) + 1;
    if (run.slot !== expected) problems.push({ property: 'P3', run, expected, answered: answered.subject });
  }
  return problems;
}

function newestReadingKept(log) {
  const problems = [];
  const enters = log.filter((event) => event.kind === 'enter' && event.subject === 'keenable');
  if (enters.length !== 2) return problems;
  const [older, newer] = enters;
  const readingOf = (enter) => log.find((event) => event.kind === 'ok' && event.invoke === enter.invoke)?.remaining;
  const finalRead = [...log].reverse().find((event) => event.kind === 'read');
  if (finalRead === undefined) return problems;
  if (finalRead.value !== readingOf(newer)) {
    problems.push({
      property: 'P4',
      detail: `the refresh ${newer.invoke} that started later wrote remaining ${readingOf(newer)}, yet the final read returned ${finalRead.value}: the older reading ${readingOf(older)} from the first-started refresh ${older.invoke} overwrote it`,
    });
  }
  return problems;
}

function describe(problem) {
  const schedule = JSON.stringify(problem.schedule);
  if (problem.property === 'P1' && problem.probe !== undefined) {
    const cleared = clearedBy(problem.log, problem.failure, problem.probe.index);
    return `  ${schedule} P1 breaker on ${problem.subject} read unblocked at@${problem.probe.index} after fail@${problem.failure.index} (${problem.failure.invoke}); ${cleared}`;
  }
  if (problem.property === 'P1') {
    const cleared = clearedBy(problem.log, problem.failure, problem.call.index);
    return `  ${schedule} P1 ${problem.subject} still cooling after fail@${problem.failure.index} (${problem.failure.invoke}:${problem.failure.subject}), yet ${problem.call.invoke}:${problem.call.subject} called it at@${problem.call.index}; ${cleared}`;
  }
  if (problem.property === 'P4') {
    return `  ${schedule} P4 ${problem.detail}`;
  }
  if (problem.property === 'P2') {
    return `  ${schedule} P2 ${problem.run.id}: ${problem.detail}`;
  }
  return `  ${schedule} P3 ${problem.run.id} answered on ${problem.answered} (slot ${problem.expected}) but lastKeySlot() read ${String(problem.run.slot)} after it returned`;
}

function judged(state, referee) {
  return referee(state.log, state.runs).map((problem) => ({ ...problem, schedule: state.schedule, log: state.log }));
}

function tally(problems) {
  const counts = new Map();
  for (const problem of problems) counts.set(problem.property, (counts.get(problem.property) ?? 0) + 1);
  return [...counts.entries()].map(([property, count]) => `${property} ${count}`).join(' / ');
}

function p2CatchesAnEarlyStop() {
  const early = quotaError('ka');
  const log = [
    { index: 0, kind: 'enter', invoke: 'X', subject: undefined },
    { index: 1, kind: 'call', invoke: 'X', subject: 'ka' },
    { index: 2, kind: 'fail', invoke: 'X', subject: 'ka', startedAt: 1, error: early },
  ];
  const run = { id: 'X', keys: KEYS, enter: log[0], outcome: { error: early } };
  ok(
    candidatesKept(log, [run]).length > 0,
    'the P2 judge accepted an invoke that threw on the first key while the second key was still open',
  );
}

function p4CatchesAStaleOverwrite() {
  const stale = [
    { index: 0, kind: 'enter', invoke: 'A', subject: 'keenable' },
    { index: 1, kind: 'enter', invoke: 'B', subject: 'keenable' },
    { index: 2, kind: 'ok', invoke: 'A', subject: 'keenable', startedAt: 0, remaining: 900 },
    { index: 3, kind: 'ok', invoke: 'B', subject: 'keenable', startedAt: 1, remaining: 500 },
    { index: 4, kind: 'read', invoke: undefined, subject: 'keenable', value: 900 },
  ];
  ok(
    newestReadingKept(stale).length > 0,
    'the P4 judge accepted a final read that returned the first-started refresh after the newer write landed',
  );
  const fresh = stale.slice(0, 4).concat([{ index: 4, kind: 'read', invoke: undefined, subject: 'keenable', value: 500 }]);
  ok(newestReadingKept(fresh).length === 0, 'the P4 judge flagged a final read that returned the newer reading');
}

async function s2KeyringInterleavings() {
  p2CatchesAnEarlyStop();
  const problems = [];
  const race = await enumerate(keyringSurface((invoke, key) => !(invoke === 'A' && key === 'ka'), ['A', 'B'], 'C'));
  for (const state of race) {
    const follow = state.follow();
    state.runs.push(follow);
    await follow.promise;
    problems.push(...judged(state, coolingRespected), ...judged(state, slotAttributed));
  }
  const walks = [];
  for (const failing of [['ka'], ['ka', 'kb']]) {
    for (const state of await enumerate(keyringSurface((invoke, key) => !failing.includes(key), ['A']))) {
      walks.push(state);
      problems.push(...judged(state, candidatesKept), ...judged(state, slotAttributed), ...judged(state, coolingRespected));
    }
  }
  ok(race.length >= 3, `the keyring race only produced ${race.length} interleaving(s), so the enumerator went vacuous`);
  ok(walks.length >= 2, `the keyring candidate walk only produced ${walks.length} schedule(s), so the enumerator went vacuous`);
  ok(
    race.some((state) => state.schedule.some((step) => step.includes(' + '))),
    'no keyring schedule released two await points in one batch, so the slot race was never reachable',
  );
  if (problems.length > 0) {
    throw new Error(
      `${tally(problems)} across ${race.length} keyring interleaving(s) and ${walks.length} candidate walk(s):\n${problems.map(describe).join('\n')}`,
    );
  }
  return `${race.length} keyring interleaving(s) and ${walks.length} candidate walk(s) keep P1, P2 and P3`;
}

async function s3BreakerInterleavings() {
  const problems = [];
  const leaves = await enumerate(breakerSurface);
  for (const state of leaves) {
    record(state.log, 'probe', undefined, 'p', { blocked: state.runner.health.blocked('p', undefined) });
    problems.push(...judged(state, breakerRespected));
  }
  ok(leaves.length >= 2, `the breaker race only produced ${leaves.length} interleaving(s), so the enumerator went vacuous`);
  if (problems.length > 0) {
    throw new Error(`${tally(problems)} across ${leaves.length} breaker interleaving(s):\n${problems.map(describe).join('\n')}`);
  }
  return `${leaves.length} breaker interleaving(s) keep P1`;
}

async function s4QuotaInterleavings() {
  p4CatchesAStaleOverwrite();
  const problems = [];
  const leaves = await enumerate(quotaSurface({ A: 900, B: 500 }, ['A', 'B']));
  for (const state of leaves) {
    problems.push(...judged(state, newestReadingKept));
  }
  ok(leaves.length >= 3, `the quota race only produced ${leaves.length} interleaving(s), so the enumerator went vacuous`);
  ok(
    leaves.some((state) => {
      const first = state.schedule.indexOf('A:call');
      const second = state.schedule.indexOf('B:call');
      return first >= 0 && second >= 0 && second < first;
    }),
    'no quota schedule released the later-started refresh first, so the stale overwrite was never reachable',
  );
  if (problems.length > 0) {
    throw new Error(`${tally(problems)} across ${leaves.length} quota interleaving(s):\n${problems.map(describe).join('\n')}`);
  }
  return `${leaves.length} quota interleaving(s) keep P4`;
}

function s5QuotaStoreOrdering() {
  recordProviderUsage('quota-probe', { remaining: 100 }, 2, Date.now());
  recordProviderUsage('quota-probe', { remaining: 900 }, 1, Date.now());
  equal(readProviderUsage('quota-probe')?.remaining, 100, 'a stale observation overwrote the newer reading in the quota store');
  recordProviderUsage('quota-probe', { remaining: 500 }, 3, Date.now());
  equal(readProviderUsage('quota-probe')?.remaining, 500, 'a newer observation failed to replace the older reading in the quota store');
  recordProviderUsage('quota-probe', { remaining: 200 }, 3, Date.now());
  equal(readProviderUsage('quota-probe')?.remaining, 200, 'the quota store discarded a same-number observation instead of writing it');
  return 'the store keeps the newest observation, writes newer or equal ones and discards stale ones';
}

async function s6KeenableUsagePassthrough() {
  const problems = [];
  const leaves = await enumerate(keenableProviderSurface({ A: 900, B: 500 }, ['A', 'B']));
  for (const state of leaves) {
    problems.push(...judged(state, newestReadingKept));
  }
  ok(leaves.length >= 3, `the keenable usage race only produced ${leaves.length} interleaving(s), so the enumerator went vacuous`);
  ok(
    leaves.some((state) => {
      const first = state.schedule.indexOf('A:call');
      const second = state.schedule.indexOf('B:call');
      return first >= 0 && second >= 0 && second < first;
    }),
    'no keenable schedule released the later-started search first, so the stale overwrite was never reachable',
  );
  if (problems.length > 0) {
    throw new Error(`${tally(problems)} across ${leaves.length} keenable interleaving(s):\n${problems.map(describe).join('\n')}`);
  }
  return `${leaves.length} keenable interleaving(s) keep P4 through the real onUsage passthrough`;
}

const CHECKS = [
  ['S2', s2KeyringInterleavings],
  ['S3', s3BreakerInterleavings],
  ['S4', s4QuotaInterleavings],
  ['S5', s5QuotaStoreOrdering],
  ['S6', s6KeenableUsagePassthrough],
  ['C451', c451FakeClockBreakerExpiry],
];

let passed = 0;
let failed = 0;
for (const [id, run] of CHECKS) {
  try {
    const detail = await run();
    passed += 1;
    console.log(`${id} ok: ${detail}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${error.message}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
