#!/usr/bin/env node

import { AsyncLocalStorage } from 'node:async_hooks';

import { ResultCache } from '../src/cache.ts';
import { searchCacheKey } from '../src/cacheKey.ts';
import { webError } from '../src/errors.ts';
import { createMultiKeyProvider, shouldRotateKey } from '../src/keyring.ts';
import { KeenableProvider } from '../src/providers/keenable.ts';
import { AutoSearchProvider } from '../src/providers/router.ts';
import { ProviderHealth, ProviderRunner } from '../src/providerRunner.ts';
import { fetchProviderQuota } from '../src/quota.ts';
import { readProviderUsage, recordProviderUsage } from '../src/quotaStore.ts';
import { equal, ok } from './gates-lib.mjs';
import { failureCancelChecks } from './scheduling/failure-cancel.mjs';
import { cacheWaitDeadlineChecks } from './scheduling/cache-wait-deadline.mjs';
import { keyRotationChecks } from './scheduling/key-rotation.mjs';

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

function invokeRun(wrapped, id, log, keys = KEYS) {
  const run = { id, keys, outcome: undefined, slot: undefined };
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

function keyringSurface(answers, invokes, follow, keys = KEYS, failureFor = undefined) {
  return (gates, log) => {
    const call = async (key, request) => {
      const entry = record(log, 'call', request.invoke, key);
      await gates.hold(`${request.invoke}:${key}`);
      const planned = failureFor === undefined ? (answers(request.invoke, key) ? undefined : false) : failureFor(request.invoke, key);
      if (planned === false) {
        const error = quotaError(key);
        record(log, 'fail', request.invoke, key, { startedAt: entry.index, error });
        throw error;
      }
      if (planned !== undefined) {
        record(log, 'fail', request.invoke, key, { startedAt: entry.index, error: planned });
        throw planned;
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
      resolveKeys: async () => keys,
    });
    return {
      wrapped,
      runs: invokes.map((id) => invokeRun(wrapped, id, log, keys)),
      follow: follow === undefined ? undefined : () => invokeRun(wrapped, follow, log, keys),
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
  return 'a tripped breaker reads blocked before its cooldown and unblocked after, judged on the injected fake clock';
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
      onUsage: (usage, observed) => recordProviderUsage('keenable-probe', usage, observed, Date.now()),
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
      const final = readProviderUsage('keenable-probe');
      record(log, 'read', undefined, 'keenable', { value: final?.remaining });
      return reader;
    })();
    return { runs: [...runs, reader] };
  };
}

const STAMPEDE_TTL_MS = 5_000;
const STAMPEDE_REQUEST = { query: 'stampede probe concurrent' };
const STAMPEDE_SETTINGS = Object.freeze({
  requestTimeoutMs: 5_000,
  searchMode: 'fast',
  fallbackFailureClasses: ['transient'],
  breakerCooldownMs: 300_000,
  breakerFailureThreshold: 3,
  searchCacheTtlMs: STAMPEDE_TTL_MS,
  searchCacheMaxEntries: 8,
  intentRouting: false,
  chineseSearchOrder: ['fake'],
  defaultSearchOrder: ['fake'],
  fastPrimaryProvider: 'fake',
  fastMaxFallbacks: 1,
});

const markerOf = (value) => value?.sources?.[0]?.url;

function cacheSurface({ expire, serial, failFor, cancel, relaunch, pair, watchRun, trio }) {
  return (gates, log) => {
    let now = 1_000_000;
    const cacheKey = searchCacheKey(STAMPEDE_SETTINGS, STAMPEDE_REQUEST);
    const pending = ['warm', 'A'];
    if (failFor !== undefined || (cancel !== undefined && cancel.invoke === 'A')) pending.push('B');
    if (relaunch === true) pending.push('C');
    if (pair === true) pending.push('C', 'D');
    const controllers = Object.fromEntries((trio === true ? ['A', 'B', 'C'] : ['A', 'B']).map((id) => [id, new AbortController()]));
    let listeners = 0;
    let listenerPeak = 0;
    let cancelSeen = false;
    const backend = {
      id: 'fake',
      available: () => true,
      ready: async () => true,
      search: async (request, signal) => {
        const invoke = pending.shift();
        const entry = record(log, 'call', invoke, 'fake', { key: cacheKey });
        if (invoke === 'A' || invoke === 'B') {
          let onAbort = () => {};
          const gone = new Promise((_done, reject) => {
            onAbort = () => reject(signal.reason);
            signal?.addEventListener('abort', onAbort, { once: true });
          });
          try {
            await Promise.race([gates.hold(`${invoke}:call`), gone]);
          } catch (error) {
            gates.release([`${invoke}:call`]);
            record(log, 'fail', invoke, 'fake', { startedAt: entry.index, error });
            throw error;
          } finally {
            signal?.removeEventListener('abort', onAbort);
          }
        }
        if (invoke === failFor) {
          const error = webError(`fake refused ${invoke}`, 'WEB_PROVIDER_ERROR');
          record(log, 'fail', invoke, 'fake', { startedAt: entry.index, error });
          throw error;
        }
        const value = { sources: [{ url: `https://fake.invalid/${invoke}` }], truncated: false };
        record(log, 'ok', invoke, 'fake', { startedAt: entry.index, marker: markerOf(value) });
        return value;
      },
    };
    const auto = new AutoSearchProvider({ settings: () => STAMPEDE_SETTINGS, providers: { fake: backend } });
    const cache = new ResultCache('search', () => now);
    const rawRead = cache.read.bind(cache);
    const rawWrite = cache.write.bind(cache);
    cache.read = (key, cacheSettings) => {
      const value = rawRead(key, cacheSettings);
      record(log, 'cacheRead', undefined, key, { hit: value !== undefined, marker: markerOf(value) });
      return value;
    };
    cache.write = (key, value, cacheSettings) => {
      rawWrite(key, value, cacheSettings);
      record(log, 'cacheWrite', undefined, key, { marker: markerOf(value) });
    };
    auto.cache = cache;
    if (watchRun === true) {
      const rawRun = cache.run.bind(cache);
      cache.run = (key, cacheSettings, signal, load) => {
        if (signal !== undefined) {
          const add = signal.addEventListener.bind(signal);
          const remove = signal.removeEventListener.bind(signal);
          signal.addEventListener = (type, handler, options) => {
            listeners += 1;
            listenerPeak = Math.max(listenerPeak, listeners);
            return add(type, handler, options);
          };
          signal.removeEventListener = (type, handler, options) => {
            listeners -= 1;
            return remove(type, handler, options);
          };
        }
        return rawRun(key, cacheSettings, signal, load);
      };
    }
    const warm = { id: 'warm', outcome: undefined, racing: false };
    warm.enter = record(log, 'enter', 'warm', 'search');
    warm.promise = (async () => {
      try {
        warm.outcome = { value: await auto.search(STAMPEDE_REQUEST) };
      } catch (error) {
        warm.outcome = { error };
      }
      return warm;
    })();
    const racing = Object.keys(controllers).map((id, index) => {
      const run = { id, outcome: undefined, racing: true };
      run.promise = (async () => {
        await warm.promise;
        if (serial === true && index === 1) await racing[0].promise;
        if (expire === true && index === 0) now += STAMPEDE_TTL_MS + 1;
        run.enter = record(log, 'enter', id, 'search');
        try {
          run.outcome = { value: await auto.search(STAMPEDE_REQUEST, controllers[id].signal) };
        } catch (error) {
          run.outcome = { error };
        }
        record(log, 'settle', id, 'search');
        return run;
      })();
      return run;
    });
    const runs = [warm, ...racing];
    if (relaunch === true) {
      const rerun = { id: 'C', outcome: undefined, racing: false };
      rerun.promise = (async () => {
        await Promise.all(racing.map((run) => run.promise));
        now += STAMPEDE_TTL_MS + 1;
        rerun.enter = record(log, 'enter', 'C', 'search');
        try {
          rerun.outcome = { value: await auto.search(STAMPEDE_REQUEST) };
        } catch (error) {
          rerun.outcome = { error };
        }
        record(log, 'settle', 'C', 'search');
        return rerun;
      })();
      runs.push(rerun);
    }
    if (pair === true) {
      const later = ['C', 'D'].map((id) => {
        const run = { id, outcome: undefined, racing: false };
        run.promise = (async () => {
          await Promise.all(racing.map((entry) => entry.promise));
          now += STAMPEDE_TTL_MS + 1;
          run.enter = record(log, 'enter', id, 'search');
          try {
            run.outcome = { value: await auto.search(STAMPEDE_REQUEST) };
          } catch (error) {
            run.outcome = { error };
          }
          record(log, 'settle', id, 'search');
          return run;
        })();
        return run;
      });
      runs.push(...later);
    }
    if (cancel !== undefined) {
      const driver = { id: `cancel-${cancel.invoke}`, outcome: undefined, racing: false };
      driver.promise = (async () => {
        for (let waited = 0; waited < 100; waited += 1) {
          if (log.find((event) => event.kind === cancel.on && event.invoke === cancel.invoke) !== undefined) {
            cancelSeen = true;
            break;
          }
          await new Promise((resolveTick) => setImmediate(resolveTick));
        }
        controllers[cancel.invoke].abort(webError(`caller canceled ${cancel.invoke}`, 'WEB_ABORTED'));
      })();
      runs.push(driver);
    }
    return {
      runs,
      listenerCount: () => listeners,
      listenerPeak: () => listenerPeak,
      cancelSeen: () => cancelSeen,
      inflightSize: () => cache.inflight.size,
      readFinal: () => {
        const value = rawRead(cacheKey, STAMPEDE_SETTINGS);
        record(log, 'finalRead', undefined, cacheKey, { marker: markerOf(value) });
        return value;
      },
    };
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
      if (settles[index]?.kind === 'fail' && !shouldRotateKey(settles[index].error)) {
        problems.push({
          property: 'P2',
          run,
          detail: `${calls[index].subject} failed with a non-rotatable error and the invoke still walked to a later key`,
        });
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
    if (shouldRotateKey(run.outcome.error)) {
      for (const key of run.keys.slice(run.keys.indexOf(lastCall.subject) + 1)) {
        const rested = log.some((event) => event.kind === 'fail' && event.subject === key && event.index < run.enter.index);
        if (!rested) problems.push({ property: 'P2', run, detail: `the invoke threw on ${lastCall.subject} while ${key} was still open` });
      }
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

function stampedeWidthKept(log, runs) {
  const problems = [];
  const ids = new Set(runs.map((run) => run.id));
  const byKey = new Map();
  for (const call of log) {
    if (call.kind !== 'call' || call.key === undefined || !ids.has(call.invoke)) continue;
    const invokes = byKey.get(call.key) ?? [];
    invokes.push(call.invoke);
    byKey.set(call.key, invokes);
  }
  for (const [key, invokes] of byKey) {
    if (invokes.length > 1) problems.push({ property: 'P5', key, invokes });
  }
  return problems;
}

function newestWriteKept(log, runs) {
  const problems = [];
  const ids = new Set(runs.map((run) => run.id));
  const enters = log.filter((event) => event.kind === 'enter' && ids.has(event.invoke));
  if (enters.length < 2) return problems;
  const older = enters[0];
  const newer = enters[enters.length - 1];
  const invokeOf = new Map();
  for (const event of log) {
    if (event.kind === 'ok' && ids.has(event.invoke) && event.marker !== undefined) invokeOf.set(event.marker, event.invoke);
  }
  const writes = log
    .filter((event) => event.kind === 'cacheWrite' && invokeOf.has(event.marker))
    .map((event) => ({ index: event.index, invoke: invokeOf.get(event.marker) }));
  const writeBy = (invoke) => writes.find((write) => write.invoke === invoke);
  const olderWrite = writeBy(older.invoke);
  const newerWrite = writeBy(newer.invoke);
  if (olderWrite === undefined || newerWrite === undefined || olderWrite.index < newerWrite.index) return problems;
  problems.push({
    property: 'P6',
    detail: `${newer.invoke} started later and cached its result at@${newerWrite.index}, yet ${older.invoke} that started earlier cached its own at@${olderWrite.index}, leaving the older result in the cache`,
  });
  return problems;
}

function judgeRacing(state, referee) {
  return referee(
    state.log,
    state.runs.filter((run) => run.racing === true),
  ).map((problem) => ({
    ...problem,
    schedule: state.schedule,
    log: state.log,
  }));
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
  if (problem.property === 'P5') {
    return `  ${schedule} P5 the expired cache key was fetched ${problem.invokes.length} time(s) by concurrent misses (${problem.invokes.join(', ')}); expected 1 through request coalescing`;
  }
  if (problem.property === 'P6') {
    return `  ${schedule} P6 ${problem.detail}`;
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

async function s7CacheStampedeInterleavings() {
  const problems = [];
  const leaves = await enumerate(cacheSurface({ expire: true }));
  for (const state of leaves) {
    state.readFinal();
    problems.push(...judgeRacing(state, stampedeWidthKept), ...judgeRacing(state, newestWriteKept));
  }
  ok(leaves.length >= 1, 'the cache stampede race produced no schedule, so the enumerator went vacuous');
  ok(
    leaves.every((state) => {
      const [older, newer] = state.runs.filter((run) => run.racing === true);
      const misses = state.log.filter((event) => event.kind === 'cacheRead' && event.hit === false && event.index > older.enter.index);
      const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
      return (
        older.enter.index < newer.enter.index &&
        misses.length === 2 &&
        calls.length === 1 &&
        calls[0].invoke === older.id &&
        newer.outcome?.value === older.outcome?.value &&
        markerOf(newer.outcome?.value) === markerOf(older.outcome?.value)
      );
    }),
    'the coalescing did not turn two racing misses into one network call with the follower taking the leader result',
  );
  if (problems.length > 0) {
    throw new Error(`${tally(problems)} across ${leaves.length} cache interleaving(s):\n${problems.map(describe).join('\n')}`);
  }
  return `${leaves.length} cache interleaving(s) keep P5 and P6 through request coalescing`;
}

async function s8FreshCacheServesConcurrentDuplicates() {
  const leaves = await enumerate(cacheSurface({ expire: false }));
  equal(leaves.length, 1, 'the fresh-cache control enumerated more than one schedule');
  const state = leaves[0];
  state.readFinal();
  const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
  equal(calls.length, 0, `two identical requests raced past a fresh cache entry and still made ${calls.length} network call(s)`);
  const hits = state.log.filter((event) => event.kind === 'cacheRead' && event.hit === true);
  equal(hits.length, 2, 'the fresh-cache control did not record two cache hits, so the face is not wired to the cache');
  const warmMarker = markerOf(state.runs[0].outcome?.value);
  for (const run of state.runs.filter((candidate) => candidate.racing === true)) {
    equal(markerOf(run.outcome?.value), warmMarker, `the racing duplicate ${run.id} did not return the warm cached result`);
  }
  return 'two concurrent duplicates on a fresh cache entry: 2 cache hits, 0 network calls';
}

async function s9ExpiredCacheServesSerialDuplicate() {
  const leaves = await enumerate(cacheSurface({ expire: true, serial: true }));
  equal(leaves.length, 1, 'the serial control enumerated more than one schedule');
  const state = leaves[0];
  state.readFinal();
  const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
  equal(calls.length, 1, `the serial duplicate made ${calls.length} network call(s); expected 1`);
  const hits = state.log.filter((event) => event.kind === 'cacheRead' && event.hit === true);
  equal(hits.length, 1, 'the serial duplicate did not record a cache hit, so the face is not wired to the cache');
  equal(
    markerOf(state.runs[2].outcome?.value),
    markerOf(state.runs[1].outcome?.value),
    'the serial duplicate did not return the result the first request had just cached',
  );
  return 'a serial duplicate after expiry: 1 network call, the second request served from the refreshed cache';
}

function s10StampedeWidthJudgeSelfCheck() {
  const racing = [
    { id: 'A', racing: true },
    { id: 'B', racing: true },
  ];
  const calls = (invokes) => invokes.map((invoke, index) => ({ index, kind: 'call', invoke, subject: 'fake', key: 'k' }));
  ok(stampedeWidthKept(calls(['A', 'B']), racing).length > 0, 'the P5 judge accepted two concurrent misses that both went to the network');
  ok(stampedeWidthKept(calls(['A']), racing).length === 0, 'the P5 judge flagged a single network call behind two misses');
  return 'the P5 judge flags a key fetched twice behind concurrent misses and passes a single fetch';
}

function s11NewestWriteJudgeSelfCheck() {
  const racing = [
    { id: 'A', racing: true },
    { id: 'B', racing: true },
  ];
  const log = (last) => [
    { index: 0, kind: 'enter', invoke: 'A', subject: 'search' },
    { index: 1, kind: 'enter', invoke: 'B', subject: 'search' },
    { index: 2, kind: 'ok', invoke: 'A', subject: 'fake', marker: 'mA' },
    { index: 3, kind: 'ok', invoke: 'B', subject: 'fake', marker: 'mB' },
    { index: 4, kind: 'cacheWrite', invoke: undefined, subject: 'k', marker: 'mB' },
    { index: 5, kind: 'cacheWrite', invoke: undefined, subject: 'k', marker: last },
  ];
  ok(newestWriteKept(log('mA'), racing).length > 0, 'the P6 judge accepted an older result overwriting the newer write');
  ok(newestWriteKept(log('mB'), racing).length === 0, 'the P6 judge flagged a schedule where the newer result was written last');
  return 'the P6 judge flags an older result landing after the newer write and passes the reverse order';
}

const CHECKS = [
  ['S2', s2KeyringInterleavings],
  ['S3', s3BreakerInterleavings],
  ['S4', s4QuotaInterleavings],
  ['S5', s5QuotaStoreOrdering],
  ['S6', s6KeenableUsagePassthrough],
  ['S7', s7CacheStampedeInterleavings],
  ['S8', s8FreshCacheServesConcurrentDuplicates],
  ['S9', s9ExpiredCacheServesSerialDuplicate],
  ['S10', s10StampedeWidthJudgeSelfCheck],
  ['S11', s11NewestWriteJudgeSelfCheck],
  ...Object.entries(failureCancelChecks({ enumerate, cacheSurface, markerOf })),
  ['C451', c451FakeClockBreakerExpiry],
  ...Object.entries(cacheWaitDeadlineChecks({ record, Gates, enumerate, markerOf, cacheSurface, stampedeRequest: STAMPEDE_REQUEST })),
  ...Object.entries(keyRotationChecks({ Gates, keyringSurface, enumerate, candidatesKept, quotaError })),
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
