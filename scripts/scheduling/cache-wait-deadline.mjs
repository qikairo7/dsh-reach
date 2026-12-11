import { hasErrorCode } from '../../src/errors.ts';
import { ResultCache } from '../../src/cache.ts';
import { fetchCacheKey, searchCacheKey } from '../../src/cacheKey.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../../src/providers/router.ts';
import { ok, equal } from '../gates-lib.mjs';
const TIMEOUT_TTL_MS = 5_000;
const TIMEOUT_SETTINGS = Object.freeze({
  requestTimeoutMs: 10,
  searchMode: 'fast',
  fallbackFailureClasses: ['transient'],
  breakerCooldownMs: 300_000,
  breakerFailureThreshold: 3,
  searchCacheTtlMs: TIMEOUT_TTL_MS,
  searchCacheMaxEntries: 8,
  intentRouting: false,
  chineseSearchOrder: ['quick', 'hang'],
  defaultSearchOrder: ['quick', 'hang'],
  fastMaxFallbacks: 1,
});
export function cacheWaitDeadlineChecks({ record, Gates, enumerate, markerOf, cacheSurface, stampedeRequest }) {
  function timeoutSurface({ expire, requestTimeoutMs }) {
    return (gates, log) => {
      let now = 1_000_000;
      const settings = Object.freeze({ ...TIMEOUT_SETTINGS, requestTimeoutMs: requestTimeoutMs ?? 5_000 });
      const cacheKey = searchCacheKey(settings, stampedeRequest);
      const pending = ['warm', 'warm', 'A', 'A'];
      const controllers = { A: new AbortController(), B: new AbortController() };
      const providers = {
        quick: {
          id: 'quick',
          available: () => true,
          ready: async () => true,
          search: async () => {
            const invoke = pending.shift();
            const entry = record(log, 'call', invoke, 'quick', { key: cacheKey });
            const value = { sources: [], truncated: false };
            record(log, 'ok', invoke, 'quick', { startedAt: entry.index, marker: markerOf(value), weak: true });
            return value;
          },
        },
        hang: {
          id: 'hang',
          available: () => true,
          ready: async () => true,
          search: async () => {
            const invoke = pending.shift();
            const entry = record(log, 'call', invoke, 'hang', { key: cacheKey });
            if (invoke === 'A') {
              await gates.hold(`${invoke}:hang`);
            }
            const value = { sources: [{ url: `https://fake.invalid/${invoke}` }], truncated: false };
            record(log, 'ok', invoke, 'hang', { startedAt: entry.index, marker: markerOf(value) });
            return value;
          },
        },
      };
      const auto = new AutoSearchProvider({ settings: () => settings, providers });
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
      const warm = { id: 'warm', outcome: undefined, racing: false };
      warm.enter = record(log, 'enter', 'warm', 'search');
      warm.promise = (async () => {
        try {
          warm.outcome = { value: await auto.search(stampedeRequest) };
        } catch (error) {
          warm.outcome = { error };
        }
        return warm;
      })();
      const racing = ['A', 'B'].map((id, index) => {
        const run = { id, outcome: undefined, racing: true };
        run.promise = (async () => {
          await warm.promise;
          if (expire === true && index === 0) now += TIMEOUT_TTL_MS + 1;
          run.enter = record(log, 'enter', id, 'search');
          try {
            run.outcome = { value: await auto.search(stampedeRequest, controllers[id].signal) };
          } catch (error) {
            run.outcome = { error };
          }
          return run;
        })();
        return run;
      });
      return {
        runs: [warm, ...racing],
        readFinal: () => {
          const value = rawRead(cacheKey, settings);
          record(log, 'finalRead', undefined, cacheKey, { marker: markerOf(value) });
          return value;
        },
      };
    };
  }
  async function s17HeldLeaderEndsFollowerAtItsOwnDeadline() {
    const gates = new Gates();
    const log = [];
    const built = timeoutSurface({ expire: true, requestTimeoutMs: 5 })(gates, log);
    const settled = Promise.allSettled(built.runs.map((run) => run.promise));
    await settleAfter({ gates, settled }, 50);
    built.readFinal();
    const [, newer] = built.runs.filter((run) => run.racing === true);
    ok(
      hasErrorCode(newer.outcome?.error, 'WEB_FETCH_TIMEOUT'),
      `the follower did not end on its own deadline timeout: ${String(newer.outcome?.error)}`,
    );
    ok(hasErrorCode(newer.outcome?.error, 'WEB_ABORTED') === false, 'the follower deadline was misclassified as a caller cancellation');
    const followerCalls = log.filter((event) => event.kind === 'call' && event.invoke === 'B');
    equal(followerCalls.length, 0, 'the timed-out follower made backend calls of its own');
    const hangCalls = log.filter((event) => event.kind === 'call' && event.subject === 'hang' && event.invoke !== 'warm');
    equal(hangCalls.length, 1, `the hanging fallback saw ${hangCalls.length} racing call(s); expected only the leader`);
    const racingCalls = log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
    equal(
      racingCalls.length,
      2,
      `the held leader recorded ${racingCalls.length} racing network call(s); expected weak head plus hanging fallback`,
    );
    return 'the follower ended on its own deadline timeout while the held leader alone made the two network calls';
  }
  async function s18QuietFollowerTakesTheLeaderResult() {
    const leaves = await enumerate(timeoutSurface({ expire: true }));
    equal(leaves.length, 1, 'the quiet-wait race enumerated more than one schedule');
    const state = leaves[0];
    state.readFinal();
    const [older, newer] = state.runs.filter((run) => run.racing === true);
    ok(newer.outcome?.error === undefined, `the quiet follower ended with an error: ${String(newer.outcome?.error)}`);
    ok(newer.outcome?.value === older.outcome?.value, 'the quiet follower did not receive the exact object the leader returned');
    const followerCalls = state.log.filter((event) => event.kind === 'call' && event.invoke === 'B');
    equal(followerCalls.length, 0, 'the quiet follower made backend calls of its own');
    ok(
      state.log.find((event) => event.kind === 'call' && event.subject === 'hang' && event.invoke === 'A') !== undefined,
      'the leader never reached the hanging fallback, so the face went vacuous',
    );
    return 'the quiet follower waited inside its own deadline and received the exact object the leader returned';
  }
  async function s19ThreeDuplicatesShareOneResultObject() {
    const leaves = await enumerate(cacheSurface({ expire: true, trio: true }));
    ok(leaves.length >= 1, 'the three-way race produced no schedule, so the enumerator went vacuous');
    const state = leaves[0];
    state.readFinal();
    const racing = state.runs.filter((run) => run.racing === true);
    const misses = state.log.filter((event) => event.kind === 'cacheRead' && event.hit === false);
    const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
    equal(racing.length, 3, 'the trio face did not start three racing invokes');
    equal(misses.length, 4, 'the trio face did not show every racing invoke missing the expired cache');
    equal(calls.length, 1, `the three-way race made ${calls.length} network call(s); expected 1`);
    ok(
      racing.every((run) => run.outcome?.value === racing[0].outcome?.value),
      'the racing duplicates did not all receive the exact same result object',
    );
    return 'three concurrent duplicates made one network call and all received the same result object';
  }
  const settleAfter = async function ({ gates, settled }, ms) {
    await new Promise((resolveFlush) => setImmediate(resolveFlush));
    if (ms > 0) await new Promise((resolveWait) => setTimeout(resolveWait, ms));
    gates.close();
    gates.releaseAll();
    await settled;
  };
  async function s20FetchFollowerCanceledByItsCaller() {
    const gates = new Gates();
    const log = [];
    const built = fetchFollowSurface({ record, markerOf })({ expire: true, cancel: { invoke: 'B', on: 'enter' } })(gates, log);
    const settled = Promise.allSettled(built.runs.map((run) => run.promise));
    await settleAfter({ gates, settled }, 0);
    const [, newer] = built.runs.filter((run) => run.racing === true);
    ok(
      hasErrorCode(newer.outcome?.error, 'WEB_ABORTED'),
      `the canceled fetch follower did not end WEB_ABORTED: ${String(newer.outcome?.error)}`,
    );
    ok(String(newer.outcome?.error).includes('cache wait interrupted') === false, 'the fetch cancel message leaked the internal marker');
    const followerCalls = log.filter((event) => event.kind === 'call' && event.invoke === 'B');
    equal(followerCalls.length, 0, 'the canceled fetch follower made backend calls of its own');
    return 'the fetch follower canceled by its own caller ended WEB_ABORTED without the internal marker';
  }
  async function s21FetchFollowerEndsAtItsOwnDeadline() {
    const gates = new Gates();
    const log = [];
    const built = fetchFollowSurface({ record, markerOf })({ expire: true, requestTimeoutMs: 5 })(gates, log);
    const settled = Promise.allSettled(built.runs.map((run) => run.promise));
    await settleAfter({ gates, settled }, 60);
    const [, newer] = built.runs.filter((run) => run.racing === true);
    ok(
      hasErrorCode(newer.outcome?.error, 'WEB_FETCH_TIMEOUT'),
      `the fetch follower did not end on its own deadline timeout: ${String(newer.outcome?.error)}`,
    );
    const message = String(newer.outcome?.error);
    ok(message.includes('cache wait interrupted') === false, `the fetch timeout message leaked the internal marker: ${message}`);
    ok(message.includes('internal deadline'), `the fetch timeout message lost its budget wording: ${message}`);
    const followerCalls = log.filter((event) => event.kind === 'call' && event.invoke === 'B');
    equal(followerCalls.length, 0, 'the timed-out fetch follower made backend calls of its own');
    return 'the fetch follower ended on its own deadline timeout with the router-owned wording';
  }
  const SEMANTICS = {
    S17: s17HeldLeaderEndsFollowerAtItsOwnDeadline,
    S18: s18QuietFollowerTakesTheLeaderResult,
    S19: s19ThreeDuplicatesShareOneResultObject,
    S20: s20FetchFollowerCanceledByItsCaller,
    S21: s21FetchFollowerEndsAtItsOwnDeadline,
  };
  return SEMANTICS;
}
const FETCH_FOLLOW_SETTINGS = Object.freeze({
  requestTimeoutMs: 5_000,
  fetchMode: 'fast',
  fetchOrder: ['fake'],
  fallbackFailureClasses: ['transient'],
  breakerCooldownMs: 300_000,
  breakerFailureThreshold: 3,
  searchCacheTtlMs: 5_000,
  searchCacheMaxEntries: 8,
  fetchCacheTtlMs: 5_000,
  fetchCacheMaxEntries: 8,
});
function fetchFollowSurface({ record, markerOf }) {
  return ({ expire, cancel, requestTimeoutMs }) =>
    (gates, log) => {
      let now = 1_000_000;
      const settings = Object.freeze({ ...FETCH_FOLLOW_SETTINGS, requestTimeoutMs: requestTimeoutMs ?? 5_000 });
      const request = { url: 'https://1.1.1.1/cache-follow-probe' };
      const cacheKey = fetchCacheKey(settings, request, settings.fetchOrder);
      const pending = ['warm', 'A'];
      const controllers = { A: new AbortController(), B: new AbortController() };
      const backend = {
        id: 'fake',
        available: () => true,
        ready: async () => true,
        fetch: async () => {
          const invoke = pending.shift();
          const entry = record(log, 'call', invoke, 'fake', { key: cacheKey });
          if (invoke === 'A') await gates.hold(`${invoke}:fetch`);
          const value = { url: request.url, body: { content: `body ${invoke}`, kind: 'text' } };
          record(log, 'ok', invoke, 'fake', { startedAt: entry.index, marker: markerOf(value) });
          return value;
        },
      };
      const auto = new AutoFetchProvider({ settings: () => settings, providers: { fake: backend } });
      const cache = new ResultCache('fetch', () => now);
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
      const warm = { id: 'warm', outcome: undefined, racing: false };
      warm.enter = record(log, 'enter', 'warm', 'fetch');
      warm.promise = (async () => {
        try {
          warm.outcome = { value: await auto.fetch(request) };
        } catch (error) {
          warm.outcome = { error };
        }
        return warm;
      })();
      const racing = ['A', 'B'].map((id, index) => {
        const run = { id, outcome: undefined, racing: true };
        run.promise = (async () => {
          await warm.promise;
          if (expire === true && index === 0) now += 5_000 + 1;
          run.enter = record(log, 'enter', id, 'fetch');
          try {
            run.outcome = { value: await auto.fetch(request, controllers[id].signal) };
          } catch (error) {
            run.outcome = { error };
          }
          return run;
        })();
        return run;
      });
      const runs = [warm, ...racing];
      if (cancel !== undefined) {
        const driver = { id: `cancel-${cancel.invoke}`, outcome: undefined, racing: false };
        driver.promise = (async () => {
          for (let waited = 0; waited < 100; waited += 1) {
            if (log.find((event) => event.kind === cancel.on && event.invoke === cancel.invoke) !== undefined) break;
            await new Promise((resolveTick) => setImmediate(resolveTick));
          }
          controllers[cancel.invoke].abort(new Error('caller gave up on the fetch follower'));
        })();
        runs.push(driver);
      }
      return {
        runs,
        readFinal: () => {
          const value = rawRead(cacheKey, settings);
          record(log, 'finalRead', undefined, cacheKey, { marker: markerOf(value) });
          return value;
        },
      };
    };
}
