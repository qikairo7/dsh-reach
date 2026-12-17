#!/usr/bin/env node

import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';

import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { ResultCache } from '../../src/cache.ts';
import { fetchCacheKey, searchCacheKey } from '../../src/cacheKey.ts';
import type { KeyResolver } from '../../src/credentials.ts';
import { hasErrorCode, webError } from '../../src/errors.ts';
import { createMultiKeyProvider, shouldRotateKey } from '../../src/keyring.ts';
import { KeenableProvider } from '../../src/providers/keenable.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../../src/providers/router.ts';
import { ProviderHealth, ProviderRunner } from '../../src/providerRunner.ts';
import { fetchProviderQuota } from '../../src/quota.ts';
import { quotaIdentityFor } from '../../src/quotaIdentity.ts';
import { readProviderUsage, recordProviderUsage } from '../../src/quotaStore.ts';
import { equal, ok, same, runChecks, OFFLINE_FETCH_STUB } from '../../scripts/gates-lib.ts';
import { stubProvider } from './helpers/provider-fixtures.ts';

globalThis.fetch = OFFLINE_FETCH_STUB;

const MAX_RELEASES = 3;
const KEYS = ['ka', 'kb'];
const COOLDOWN_MS = 60_000;
type RouterSettings = ReturnType<ConstructorParameters<typeof AutoSearchProvider>[0]['settings']>;
type KeyedProviderInput = Parameters<typeof createMultiKeyProvider>[0]['provider'];

interface KeyringWrapped {
  search(request: { invoke: string }): Promise<string>;
  lastKeySlot(): number | undefined;
}

interface LogEvent {
  index: number;
  kind: string;
  invoke?: string;
  subject?: string;
  startedAt?: number;
  error?: unknown;
  remaining?: number;
  marker?: string;
  key?: string;
  hit?: boolean;
  blocked?: boolean;
  value?: unknown;
  [name: string]: unknown;
}

interface RunRecord<Result = unknown> {
  id: string;
  keys?: string[];
  slot?: number;
  enter?: LogEvent;
  racing?: boolean;
  outcome?: { value?: Result; error?: unknown };
}

interface TrackedRun<Result = unknown> extends RunRecord<Result> {
  promise: Promise<unknown>;
}

interface SurfaceBase {
  runs: TrackedRun<unknown>[];
}

interface JudgeState {
  log: LogEvent[];
  runs: RunRecord[];
  schedule: string[];
}

interface RawProblem {
  property: string;
  subject?: string;
  failure?: LogEvent;
  call?: LogEvent;
  probe?: LogEvent;
  run?: RunRecord;
  detail?: string;
  expected?: number;
  answered?: string;
  invokes?: string[];
  key?: string;
}

interface ReportedProblem extends RawProblem {
  schedule: string[];
  log: LogEvent[];
}

type Judge = (log: LogEvent[], runs: RunRecord[]) => RawProblem[];
type Scenario<Built extends SurfaceBase> = (gates: Gates, log: LogEvent[]) => Built;
type Settled<Built extends SurfaceBase> = Built & {
  log: LogEvent[];
  schedule: string[];
  pending: string[];
  labels: string[];
};
type Enumerate = <Built extends SurfaceBase>(scenario: Scenario<Built>) => Promise<Array<Settled<Built>>>;

const NO_KEYS: KeyResolver = Object.assign(async (_reference: string | undefined) => undefined, {
  all: async (_reference: string | undefined) => [],
});

class Gates {
  declare pending: Array<{ label: string; release: () => void }>;
  declare closed: boolean;

  constructor() {
    this.pending = [];
    this.closed = false;
  }

  hold(label: string): Promise<void> {
    if (this.closed) return Promise.resolve();
    let release: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.pending.push({ label, release });
    return promise;
  }

  release(labels: string[]): boolean {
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

  releaseAll(): string[] {
    const labels: string[] = [];
    while (this.pending.length > 0) {
      const slot = this.pending.shift();
      if (slot === undefined) break;
      labels.push(slot.label);
      slot.release();
    }
    return labels;
  }

  close(): void {
    this.closed = true;
  }
}

function record(
  log: LogEvent[],
  kind: string,
  invoke: string | undefined,
  subject: string | undefined,
  extra: Partial<LogEvent> = {},
): LogEvent {
  const event: LogEvent = { index: log.length, kind, invoke, subject, ...extra };
  log.push(event);
  return event;
}

function quotaError(subject: string) {
  return Object.assign(new Error(`quota exhausted on ${subject}`), { status: 429, retryAfterMs: COOLDOWN_MS });
}

function trackedRun<Result>(
  id: string,
  body: (run: TrackedRun<Result>) => Promise<Result>,
  extra: Partial<TrackedRun<Result>> = {},
): TrackedRun<Result> {
  const run = { id, outcome: undefined, ...extra } as TrackedRun<Result>;
  run.promise = (async () => {
    try {
      run.outcome = { value: await body(run) };
    } catch (error) {
      run.outcome = { error };
    }
    return run;
  })();
  return run;
}

const callsOf = (log: LogEvent[], invoke: string) => log.filter((event) => event.kind === 'call' && event.invoke === invoke);
const callOf = (log: LogEvent[], invoke: string) => log.find((event) => event.kind === 'call' && event.invoke === invoke);

function invokeRun(wrapped: KeyringWrapped, id: string, log: LogEvent[], keys = KEYS) {
  return trackedRun(
    id,
    async (run) => {
      run.enter = record(log, 'enter', id, undefined);
      try {
        return await wrapped.search({ invoke: id });
      } finally {
        run.slot = wrapped.lastKeySlot();
      }
    },
    { keys, slot: undefined },
  );
}

async function settle<Built extends SurfaceBase>(path: string[][], scenario: Scenario<Built>): Promise<Settled<Built>> {
  const gates = new Gates();
  const log: LogEvent[] = [];
  const built = scenario(gates, log);
  const settled = Promise.allSettled(built.runs.map((run) => run.promise));
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  await flush();
  const released: string[] = [];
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

async function enumerate<Built extends SurfaceBase>(scenario: Scenario<Built>): Promise<Array<Settled<Built>>> {
  const leaves: Array<Settled<Built>> = [];
  const walk = async (path: string[][]): Promise<void> => {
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

async function singleLeaf<Built extends SurfaceBase & { readFinal(): unknown }>(
  enumerate: Enumerate,
  surface: Scenario<Built>,
  face: string,
): Promise<Settled<Built>> {
  const leaves = await enumerate(surface);
  equal(leaves.length, 1, `the ${face} race enumerated more than one schedule`);
  const state = leaves[0];
  state.readFinal();
  return state;
}

function keyringSurface(
  answers: (invoke: string, key: string) => boolean,
  invokes: string[],
  follow?: string,
  keys = KEYS,
  failureFor?: (invoke: string, key: string) => unknown,
) {
  return (gates: Gates, log: LogEvent[]) => {
    const call = async (key: string, request: { invoke: string }): Promise<string> => {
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
    const instance = (key: string) => stubProvider<{ invoke: string }, string>('fake', (request: { invoke: string }) => call(key, request));
    const wrapped = createMultiKeyProvider({
      slots: new AsyncLocalStorage<{ slot: number | undefined }>(),
      clock: Date.now,
      provider: instance('unkeyed') as unknown as KeyedProviderInput,
      factory: (key: string) => instance(key) as unknown as KeyedProviderInput,
      resolveKeys: async () => keys,
    }) as unknown as KeyringWrapped;
    return {
      wrapped,
      runs: invokes.map((id) => invokeRun(wrapped, id, log, keys)),
      follow: follow === undefined ? undefined : () => invokeRun(wrapped, follow, log, keys),
    };
  };
}

function breakerSurface(gates: Gates, log: LogEvent[]) {
  const settings = { fallbackFailureClasses: ['transient'], breakerCooldownMs: 300_000, breakerFailureThreshold: 1 };
  const provider = stubProvider<{ invoke: string }, string>('p', async (request: { invoke: string }) => {
    const entry = record(log, 'call', request.invoke, 'p');
    await gates.hold(`${request.invoke}:call`);
    if (request.invoke === 'A') {
      const error = webError('provider p timed out', 'WEB_FETCH_TIMEOUT');
      record(log, 'fail', request.invoke, 'p', { startedAt: entry.index, error });
      throw error;
    }
    record(log, 'ok', request.invoke, 'p', { startedAt: entry.index });
    return 'p answered';
  });
  const runner = new ProviderRunner({ settings: () => settings, providers: { p: provider }, clock: Date.now });
  const attempt = (id: string) =>
    trackedRun(id, async (run) => {
      run.enter = record(log, 'enter', id, 'p');
      return runner.attempt('p', 'search', { invoke: id });
    });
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

function keenableProviderSurface(remainingByInvoke: Record<string, number>, invokes: string[], readQuota = false) {
  return (gates: Gates, log: LogEvent[]) => {
    const pending = [...invokes];
    const providerId = readQuota ? 'keenable' : 'keenable-probe';
    const provider = new KeenableProvider({
      settings: () => ({
        keenable: { baseURL: 'https://keenable.invalid' },
        requestTimeoutMs: 1_000,
        maxSnippetChars: 500,
        maxFetchChars: 1_000,
      }),
      resolveKey: async () => undefined,
      onUsage: (usage, observed) =>
        recordProviderUsage(providerId, usage, observed, Date.now(), readQuota ? quotaIdentityFor('keenable', '') : ''),
    });
    const offline = globalThis.fetch;
    globalThis.fetch = async (): Promise<Response> => {
      const invoke = pending.shift();
      const entry = record(log, 'call', invoke, 'keenable');
      await gates.hold(`${invoke}:call`);
      if (invoke === undefined) throw new Error('keenable surface exhausted its invokes');
      const remaining = remainingByInvoke[invoke];
      record(log, 'ok', invoke, 'keenable', { startedAt: entry.index, remaining });
      return new Response(JSON.stringify({ results: [], usage: { credits_remaining: remaining } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const runs = invokes.map((id) =>
      trackedRun(id, async (run) => {
        run.enter = record(log, 'enter', id, 'keenable');
        return provider.search({ query: 'DeepSeek Harness', maxResults: 1 }, AbortSignal.timeout(10_000));
      }),
    );
    const reader = { id: 'read', outcome: undefined } as TrackedRun<unknown>;
    reader.promise = (async () => {
      await Promise.all(runs.map((run) => run.promise));
      globalThis.fetch = offline;
      const final = readQuota
        ? await fetchProviderQuota('keenable', {
            settings: () => ({ requestTimeoutMs: 1_000 }),
            resolveKey: NO_KEYS,
            providers: { keenable: provider },
          })
        : readProviderUsage(providerId);
      const remaining = final !== null && typeof final === 'object' && 'remaining' in final ? final.remaining : undefined;
      record(log, 'read', undefined, 'keenable', { value: remaining });
      return reader;
    })();
    return { runs: [...runs, reader] };
  };
}

const STAMPEDE_TTL_MS = 5_000;
const STAMPEDE_REQUEST: WebSearchRequest = { query: 'stampede probe concurrent' };
const STAMPEDE_SETTINGS: RouterSettings = Object.freeze({
  requestTimeoutMs: 5_000,
  searchMode: 'fast',
  fallbackFailureClasses: ['transient'],
  breakerCooldownMs: 300_000,
  breakerFailureThreshold: 3,
  searchCacheTtlMs: STAMPEDE_TTL_MS,
  searchCacheMaxEntries: 8,
  intentRouting: false,
  chineseSearchOrder: ['keenable'],
  defaultSearchOrder: ['keenable'],
  fastPrimaryProvider: 'keenable',
  fastMaxFallbacks: 1,
}) as unknown as RouterSettings;

const markerOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== 'object' || !('sources' in value)) return undefined;
  const sources = value.sources;
  if (!Array.isArray(sources)) return undefined;
  const first = sources[0];
  return first !== null && typeof first === 'object' && 'url' in first && typeof first.url === 'string' ? first.url : undefined;
};

interface CacheSurfaceOptions {
  expire?: boolean;
  serial?: boolean;
  failFor?: string;
  cancel?: { invoke: string; on: string };
  relaunch?: boolean;
  pair?: boolean;
  watchRun?: boolean;
  trio?: boolean;
}

function cacheSurface({ expire, serial, failFor, cancel, relaunch, pair, watchRun, trio }: CacheSurfaceOptions = {}) {
  return (gates: Gates, log: LogEvent[]) => {
    let now = 1_000_000;
    const cacheKey = searchCacheKey(STAMPEDE_SETTINGS, STAMPEDE_REQUEST);
    const pending = ['warm', 'A'];
    if (failFor !== undefined || (cancel !== undefined && cancel.invoke === 'A')) pending.push('B');
    if (relaunch === true) pending.push('C');
    if (pair === true) pending.push('C', 'D');
    const controllers: Record<string, AbortController> = Object.fromEntries(
      (trio === true ? ['A', 'B', 'C'] : ['A', 'B']).map((id) => [id, new AbortController()]),
    );
    let listeners = 0;
    let listenerPeak = 0;
    let cancelSeen = false;
    const backend = stubProvider<WebSearchRequest, WebSearchResult>(
      'keenable',
      async (_request: WebSearchRequest, signal?: AbortSignal) => {
        const invoke = pending.shift();
        const entry = record(log, 'call', invoke, 'keenable', { key: cacheKey });
        if (invoke === 'A' || invoke === 'B') {
          if (signal === undefined) throw new Error('racing cache call must carry a signal');
          let onAbort = () => {};
          const gone = new Promise((_done, reject) => {
            onAbort = () => reject(signal.reason);
            signal.addEventListener('abort', onAbort, { once: true });
          });
          try {
            await Promise.race([gates.hold(`${invoke}:call`), gone]);
          } catch (error) {
            gates.release([`${invoke}:call`]);
            record(log, 'fail', invoke, 'keenable', { startedAt: entry.index, error });
            throw error;
          } finally {
            signal.removeEventListener('abort', onAbort);
          }
        }
        if (invoke === failFor) {
          const error = webError(`fake refused ${invoke}`, 'WEB_PROVIDER_ERROR');
          record(log, 'fail', invoke, 'keenable', { startedAt: entry.index, error });
          throw error;
        }
        const value = { sources: [{ url: `https://fake.invalid/${invoke}` }], truncated: false };
        record(log, 'ok', invoke, 'keenable', { startedAt: entry.index, marker: markerOf(value) });
        return value;
      },
    );
    const auto = new AutoSearchProvider({ settings: () => STAMPEDE_SETTINGS, providers: { keenable: backend } });
    const cache = new ResultCache<WebSearchResult>('search', () => now);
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
          signal.addEventListener = (
            type: string,
            handler: EventListener | EventListenerObject,
            options?: boolean | AddEventListenerOptions,
          ) => {
            listeners += 1;
            listenerPeak = Math.max(listenerPeak, listeners);
            return add(type, handler, options);
          };
          signal.removeEventListener = (
            type: string,
            handler: EventListener | EventListenerObject,
            options?: boolean | EventListenerOptions,
          ) => {
            listeners -= 1;
            return remove(type, handler, options);
          };
        }
        return rawRun(key, cacheSettings, signal, load);
      };
    }
    const warm = trackedRun(
      'warm',
      async (run) => {
        run.enter = record(log, 'enter', 'warm', 'search');
        return auto.search(STAMPEDE_REQUEST);
      },
      { racing: false },
    );
    const racing = Object.keys(controllers).map((id, index) =>
      trackedRun(
        id,
        async (run) => {
          await warm.promise;
          if (serial === true && index === 1) await racing[0].promise;
          if (expire === true && index === 0) now += STAMPEDE_TTL_MS + 1;
          run.enter = record(log, 'enter', id, 'search');
          try {
            return await auto.search(STAMPEDE_REQUEST, controllers[id].signal);
          } finally {
            record(log, 'settle', id, 'search');
          }
        },
        { racing: true },
      ),
    );
    const runs = [warm, ...racing];
    if (relaunch === true) {
      const rerun = trackedRun(
        'C',
        async (run) => {
          await Promise.all(racing.map((entry) => entry.promise));
          now += STAMPEDE_TTL_MS + 1;
          run.enter = record(log, 'enter', 'C', 'search');
          try {
            return await auto.search(STAMPEDE_REQUEST);
          } finally {
            record(log, 'settle', 'C', 'search');
          }
        },
        { racing: false },
      );
      runs.push(rerun);
    }
    if (pair === true) {
      const later = ['C', 'D'].map((id) =>
        trackedRun(
          id,
          async (run) => {
            await Promise.all(racing.map((entry) => entry.promise));
            now += STAMPEDE_TTL_MS + 1;
            run.enter = record(log, 'enter', id, 'search');
            try {
              return await auto.search(STAMPEDE_REQUEST);
            } finally {
              record(log, 'settle', id, 'search');
            }
          },
          { racing: false },
        ),
      );
      runs.push(...later);
    }
    if (cancel !== undefined) {
      const driver = { id: `cancel-${cancel.invoke}`, outcome: undefined, racing: false } as TrackedRun<WebSearchResult | undefined>;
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

type RecordEvent = typeof record;
type GatesConstructor = typeof Gates;
type MarkerOf = typeof markerOf;
type CacheSurfaceFactory = typeof cacheSurface;

function freshSuccess(log: LogEvent[], subject: string | undefined, afterIndex: number, beforeIndex: number): LogEvent | undefined {
  return log.find(
    (event) =>
      event.kind === 'ok' &&
      event.subject === subject &&
      event.index > afterIndex &&
      event.index < beforeIndex &&
      event.startedAt !== undefined &&
      event.startedAt > afterIndex,
  );
}

function successBetween(log: LogEvent[], subject: string | undefined, afterIndex: number, beforeIndex: number): LogEvent | undefined {
  const found = log.filter(
    (event) => event.kind === 'ok' && event.subject === subject && event.index > afterIndex && event.index < beforeIndex,
  );
  return found[found.length - 1];
}

function clearedBy(log: LogEvent[], failure: LogEvent, beforeIndex: number): string {
  const success = successBetween(log, failure.subject, failure.index, beforeIndex);
  if (success === undefined) return 'no success happened in between';
  const earned =
    success.startedAt !== undefined && success.startedAt > failure.index
      ? 'earned after the failure'
      : `from a call started@${success.startedAt}, before the failure`;
  return `the only success in between was ok@${success.index} (${success.invoke}:${success.subject}) ${earned}`;
}

function coolingRespected(log: LogEvent[]): RawProblem[] {
  const problems: RawProblem[] = [];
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

function breakerRespected(log: LogEvent[]): RawProblem[] {
  const problems: RawProblem[] = [];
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

function candidatesKept(log: LogEvent[], runs: RunRecord[]): RawProblem[] {
  const problems: RawProblem[] = [];
  for (const run of runs) {
    const calls = callsOf(log, run.id);
    const settles = calls.map((call) =>
      log.find((event) => (event.kind === 'ok' || event.kind === 'fail') && event.startedAt === call.index),
    );
    for (let index = 0; index < calls.length - 1; index += 1) {
      const settle = settles[index];
      if (settle?.kind === 'ok') {
        problems.push({ property: 'P2', run, detail: `${calls[index].subject} answered and the invoke still walked to a later key` });
      }
      if (settle?.kind === 'fail' && !shouldRotateKey(settle.error)) {
        problems.push({
          property: 'P2',
          run,
          detail: `${calls[index].subject} failed with a non-rotatable error and the invoke still walked to a later key`,
        });
      }
    }
    if (run.outcome?.error === undefined) continue;
    assert(run.keys !== undefined && run.enter !== undefined, 'keyring run must retain keys and enter');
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
      const lastSubject = lastCall.subject;
      const nextKey = lastSubject === undefined ? 0 : run.keys.indexOf(lastSubject) + 1;
      const enterIndex = run.enter.index;
      for (const key of run.keys.slice(nextKey)) {
        const rested = log.some((event) => event.kind === 'fail' && event.subject === key && event.index < enterIndex);
        if (!rested) problems.push({ property: 'P2', run, detail: `the invoke threw on ${lastCall.subject} while ${key} was still open` });
      }
    }
  }
  return problems;
}

function slotAttributed(log: LogEvent[], runs: RunRecord[]): RawProblem[] {
  const problems: RawProblem[] = [];
  for (const run of runs) {
    if (run.outcome?.value === undefined) continue;
    const answered = log.find((event) => event.kind === 'ok' && event.invoke === run.id);
    if (answered === undefined) continue;
    assert(run.keys !== undefined, 'keyring run must retain keys');
    const expected = answered.subject === undefined ? 0 : run.keys.indexOf(answered.subject) + 1;
    if (run.slot !== expected) problems.push({ property: 'P3', run, expected, answered: answered.subject });
  }
  return problems;
}

function newestReadingKept(log: LogEvent[]): RawProblem[] {
  const problems: RawProblem[] = [];
  const enters = log.filter((event) => event.kind === 'enter' && event.subject === 'keenable');
  if (enters.length !== 2) return problems;
  const [older, newer] = enters;
  const readingOf = (enter: LogEvent) => log.find((event) => event.kind === 'ok' && event.invoke === enter.invoke)?.remaining;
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

function stampedeWidthKept(log: LogEvent[], runs: RunRecord[]): RawProblem[] {
  const problems: RawProblem[] = [];
  const ids = new Set(runs.map((run) => run.id));
  const byKey = new Map<string, string[]>();
  for (const call of log) {
    if (call.kind !== 'call' || call.key === undefined || call.invoke === undefined || !ids.has(call.invoke)) continue;
    const invokes = byKey.get(call.key) ?? [];
    invokes.push(call.invoke);
    byKey.set(call.key, invokes);
  }
  for (const [key, invokes] of byKey) {
    if (invokes.length > 1) problems.push({ property: 'P5', key, invokes });
  }
  return problems;
}

function newestWriteKept(log: LogEvent[], runs: RunRecord[]): RawProblem[] {
  const problems: RawProblem[] = [];
  const ids = new Set(runs.map((run) => run.id));
  const enters = log.filter((event) => event.kind === 'enter' && event.invoke !== undefined && ids.has(event.invoke));
  if (enters.length < 2) return problems;
  const older = enters[0];
  const newer = enters[enters.length - 1];
  const invokeOf = new Map<string, string>();
  for (const event of log) {
    if (event.kind === 'ok' && event.invoke !== undefined && ids.has(event.invoke) && event.marker !== undefined) {
      invokeOf.set(event.marker, event.invoke);
    }
  }
  const writes: Array<{ index: number; invoke: string }> = [];
  for (const event of log) {
    if (event.kind !== 'cacheWrite' || event.marker === undefined) continue;
    const invoke = invokeOf.get(event.marker);
    if (invoke !== undefined) writes.push({ index: event.index, invoke });
  }
  const writeBy = (invoke: string | undefined) => writes.find((write) => write.invoke === invoke);
  const olderWrite = writeBy(older.invoke);
  const newerWrite = writeBy(newer.invoke);
  if (olderWrite === undefined || newerWrite === undefined || olderWrite.index < newerWrite.index) return problems;
  problems.push({
    property: 'P6',
    detail: `${newer.invoke} started later and cached its result at@${newerWrite.index}, yet ${older.invoke} that started earlier cached its own at@${olderWrite.index}, leaving the older result in the cache`,
  });
  return problems;
}

function judgeRacing<State extends JudgeState>(state: State, referee: Judge): ReportedProblem[] {
  return referee(
    state.log,
    state.runs.filter((run) => run.racing === true),
  ).map((problem) => ({
    ...problem,
    schedule: state.schedule,
    log: state.log,
  }));
}

function describe(problem: ReportedProblem): string {
  const schedule = JSON.stringify(problem.schedule);
  if (problem.property === 'P1' && problem.probe !== undefined) {
    const failure = problem.failure;
    const probe = problem.probe;
    assert(failure !== undefined, 'P1 breaker problem must retain its failure');
    const cleared = clearedBy(problem.log, failure, probe.index);
    return `  ${schedule} P1 breaker on ${problem.subject} read unblocked at@${probe.index} after fail@${failure.index} (${failure.invoke}); ${cleared}`;
  }
  if (problem.property === 'P1') {
    const failure = problem.failure;
    const call = problem.call;
    assert(failure !== undefined && call !== undefined, 'P1 cooling problem must retain failure and call');
    const cleared = clearedBy(problem.log, failure, call.index);
    return `  ${schedule} P1 ${problem.subject} still cooling after fail@${failure.index} (${failure.invoke}:${failure.subject}), yet ${call.invoke}:${call.subject} called it at@${call.index}; ${cleared}`;
  }
  if (problem.property === 'P4') {
    return `  ${schedule} P4 ${problem.detail}`;
  }
  if (problem.property === 'P5') {
    const invokes = problem.invokes;
    assert(invokes !== undefined, 'P5 problem must retain its invokes');
    return `  ${schedule} P5 the expired cache key was fetched ${invokes.length} time(s) by concurrent misses (${invokes.join(', ')}); expected 1 through request coalescing`;
  }
  if (problem.property === 'P6') {
    return `  ${schedule} P6 ${problem.detail}`;
  }
  if (problem.property === 'P2') {
    const run = problem.run;
    assert(run !== undefined, 'P2 problem must retain its run');
    return `  ${schedule} P2 ${run.id}: ${problem.detail}`;
  }
  const run = problem.run;
  assert(run !== undefined, 'P3 problem must retain its run');
  return `  ${schedule} P3 ${run.id} answered on ${problem.answered} (slot ${problem.expected}) but lastKeySlot() read ${String(run.slot)} after it returned`;
}

function judged<State extends JudgeState>(state: State, referee: Judge): ReportedProblem[] {
  return referee(state.log, state.runs).map((problem) => ({ ...problem, schedule: state.schedule, log: state.log }));
}

function tally(problems: RawProblem[]): string {
  const counts = new Map<string, number>();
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
    const follow = state.follow?.();
    assert(follow !== undefined, 'keyring surface must expose its follow run');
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
  const leaves = await enumerate(keenableProviderSurface({ A: 900, B: 500 }, ['A', 'B'], true));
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
      const olderEnter = older.enter;
      const newerEnter = newer.enter;
      assert(olderEnter !== undefined && newerEnter !== undefined, 'racing runs must record enter');
      const misses = state.log.filter((event) => event.kind === 'cacheRead' && event.hit === false && event.index > olderEnter.index);
      const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
      return (
        olderEnter.index < newerEnter.index &&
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
  const calls = (invokes: string[]) =>
    invokes.map((invoke: string, index: number) => ({ index, kind: 'call', invoke, subject: 'fake', key: 'k' }));
  ok(stampedeWidthKept(calls(['A', 'B']), racing).length > 0, 'the P5 judge accepted two concurrent misses that both went to the network');
  ok(stampedeWidthKept(calls(['A']), racing).length === 0, 'the P5 judge flagged a single network call behind two misses');
  return 'the P5 judge flags a key fetched twice behind concurrent misses and passes a single fetch';
}

function s11NewestWriteJudgeSelfCheck() {
  const racing = [
    { id: 'A', racing: true },
    { id: 'B', racing: true },
  ];
  const log = (last: string) => [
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

function failureCancelChecks({
  enumerate,
  cacheSurface,
  markerOf,
}: {
  enumerate: Enumerate;
  cacheSurface: CacheSurfaceFactory;
  markerOf: MarkerOf;
}) {
  async function s12UpstreamRefusalSendsFollowerToItsOwnRetry() {
    const state = await singleLeaf(enumerate, cacheSurface({ expire: true, failFor: 'A' }), 'upstream-refusal');
    const [older, newer] = state.runs.filter((run) => run.racing === true);
    const fail = state.log.find((event) => event.kind === 'fail' && event.invoke === 'A');
    const retry = callOf(state.log, 'B');
    ok(fail !== undefined, 'the upstream refusal never reached the log, so the face went vacuous');
    assert(retry !== undefined && fail.index < retry.index, 'the follower did not start its own retry after the leader was refused');
    ok(hasErrorCode(older.outcome?.error, 'WEB_PROVIDER_ERROR'), 'the leader outcome lost its upstream refusal');
    equal(markerOf(newer.outcome?.value), 'https://fake.invalid/B', 'the follower did not return its own retried result');
    return 'the follower started its own retry after the upstream refusal and returned its own result';
  }

  async function s13CanceledLeaderReleasesFollower() {
    const state = await singleLeaf(enumerate, cacheSurface({ expire: true, cancel: { invoke: 'A', on: 'call' } }), 'canceled-leader');
    const [older, newer] = state.runs.filter((run) => run.racing === true);
    const fail = state.log.find((event) => event.kind === 'fail' && event.invoke === 'A');
    const retry = callOf(state.log, 'B');
    ok(hasErrorCode(older.outcome?.error, 'WEB_ABORTED'), 'the leader outcome lost its own caller cancellation');
    ok(state.cancelSeen() === true, 'the cancel driver never saw the leader call, so the cancel point under test was not reached');
    assert(
      retry !== undefined && fail !== undefined && fail.index < retry.index,
      'the follower did not start its own retry after the leader was canceled',
    );
    equal(markerOf(newer.outcome?.value), 'https://fake.invalid/B', 'the follower did not finish with its own successful result');
    return 'a leader canceled by its own caller released the follower to its own successful retry';
  }

  async function s14CanceledFollowerEndsOnItsOwn() {
    const state = await singleLeaf(
      enumerate,
      cacheSurface({ expire: true, cancel: { invoke: 'B', on: 'enter' }, watchRun: true }),
      'canceled-follower',
    );
    const [older, newer] = state.runs.filter((run) => run.racing === true);
    ok(hasErrorCode(newer.outcome?.error, 'WEB_ABORTED'), 'the canceled follower did not end with its own WEB_ABORTED');
    ok(
      state.cancelSeen() === true,
      'the cancel driver never saw the follower enter its wait, so the cancel point under test was not reached',
    );
    const settle = state.log.find((event) => event.kind === 'settle' && event.invoke === 'B');
    const leaderOk = state.log.find((event) => event.kind === 'ok' && event.invoke === 'A');
    ok(
      settle !== undefined && leaderOk !== undefined && settle.index < leaderOk.index,
      'the canceled follower did not end before the leader settled, so the cancellation was not immediate',
    );
    ok(state.listenerPeak() >= 1, 'the follow wait never attached an abort listener on the signal cache.run received');
    equal(state.listenerCount(), 0, 'the canceled follower left an abort listener behind on the signal cache.run received');
    equal(
      markerOf(older.outcome?.value),
      'https://fake.invalid/A',
      'the leader did not finish with its own result after its follower canceled',
    );
    const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
    equal(calls.length, 1, `the leader made ${calls.length} network call(s) after its follower canceled; expected 1`);
    return 'the canceled follower ended before the leader settled, with no listener left on the signal cache.run received';
  }

  async function s15InflightClearedAfterLeaderSuccess() {
    const state = await singleLeaf(enumerate, cacheSurface({ expire: true, relaunch: true }), 'relaunch-after-success');
    const rerun = state.runs[3];
    const misses = state.log.filter((event) => event.kind === 'cacheRead' && event.hit === false);
    const relaunchCall = callOf(state.log, 'C');
    equal(misses.length, 4, 'the relaunch did not miss the expired cache again, so the face went vacuous');
    ok(relaunchCall !== undefined, 'the relaunch did not lead its own fetch after the settled entry cleared');
    equal(markerOf(rerun.outcome?.value), 'https://fake.invalid/C', 'the relaunch did not return its own fresh result');
    return 'after the leader finished, the next expired request re-led its own fetch instead of following the settled entry';
  }

  async function s16InflightClearedAfterLeaderFailure() {
    const state = await singleLeaf(enumerate, cacheSurface({ expire: true, failFor: 'A', relaunch: true }), 'relaunch-after-failure');
    const rerun = state.runs[3];
    const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
    const fail = state.log.find((event) => event.kind === 'fail' && event.invoke === 'A');
    const retry = callOf(state.log, 'B');
    const relaunchCall = callOf(state.log, 'C');
    ok(
      fail !== undefined && retry !== undefined && fail.index < retry.index,
      'the follower retry never happened, so the face went vacuous',
    );
    assert(
      relaunchCall !== undefined && retry.index < relaunchCall.index,
      'the next expired request did not re-lead after the failure cleared',
    );
    equal(calls.length, 3, `the failure chain made ${calls.length} network call(s); expected leader, follower retry and relaunch`);
    equal(markerOf(rerun.outcome?.value), 'https://fake.invalid/C', 'the relaunch did not return its own fresh result');
    equal(state.inflightSize(), 0, 'the refused-leader in-flight entry was left behind after the failure settled');
    return 'after a refused leader and its follower retry, the next expired request re-led its own fetch';
  }

  async function s22SameKeyRerunLeadsAfterFailure() {
    const state = await singleLeaf(enumerate, cacheSurface({ expire: true, failFor: 'A', pair: true }), 'rerun-after-failure');
    const [rerun, duplicate] = state.runs.slice(3);
    const calls = state.log.filter((event) => event.kind === 'call' && event.invoke !== 'warm');
    const rerunCall = callOf(state.log, 'C');
    const duplicateCall = callOf(state.log, 'D');
    ok(rerunCall !== undefined, 'the same-key rerun after a refusal never led its own network call');
    equal(duplicateCall, undefined, `the duplicate made its own network call instead of following the rerun (${calls.length} total calls)`);
    equal(markerOf(duplicate.outcome?.value), markerOf(rerun.outcome?.value), 'the duplicate did not receive the rerun result');
    equal(calls.length, 3, `the failure chain made ${calls.length} network call(s); expected leader, follower retry and rerun`);
    equal(state.inflightSize(), 0, 'the refused-leader in-flight entry was left behind after the failure settled');
    return 'after a refusal settled, the same-key rerun led once and the duplicate followed its result';
  }

  const SEMANTICS = {
    S12: s12UpstreamRefusalSendsFollowerToItsOwnRetry,
    S13: s13CanceledLeaderReleasesFollower,
    S14: s14CanceledFollowerEndsOnItsOwn,
    S15: s15InflightClearedAfterLeaderSuccess,
    S16: s16InflightClearedAfterLeaderFailure,
    S22: s22SameKeyRerunLeadsAfterFailure,
  };
  return SEMANTICS;
}
const TIMEOUT_TTL_MS = 5_000;
const TIMEOUT_SETTINGS: RouterSettings = Object.freeze({
  requestTimeoutMs: 10,
  searchMode: 'fast',
  fallbackFailureClasses: ['transient'],
  breakerCooldownMs: 300_000,
  breakerFailureThreshold: 3,
  searchCacheTtlMs: TIMEOUT_TTL_MS,
  searchCacheMaxEntries: 8,
  intentRouting: false,
  chineseSearchOrder: ['anysearch', 'keenable'],
  defaultSearchOrder: ['anysearch', 'keenable'],
  fastMaxFallbacks: 1,
}) as unknown as RouterSettings;

interface TimeoutSurfaceOptions {
  expire?: boolean;
  requestTimeoutMs?: number;
}

function cacheWaitDeadlineChecks({
  record,
  Gates,
  enumerate,
  markerOf,
  cacheSurface,
  stampedeRequest,
}: {
  record: RecordEvent;
  Gates: GatesConstructor;
  enumerate: Enumerate;
  markerOf: MarkerOf;
  cacheSurface: CacheSurfaceFactory;
  stampedeRequest: WebSearchRequest;
}) {
  function timeoutSurface({ expire, requestTimeoutMs }: TimeoutSurfaceOptions = {}) {
    return (gates: InstanceType<GatesConstructor>, log: LogEvent[]) => {
      let now = 1_000_000;
      const settings = Object.freeze({ ...TIMEOUT_SETTINGS, requestTimeoutMs: requestTimeoutMs ?? 5_000 });
      const cacheKey = searchCacheKey(settings, stampedeRequest);
      const pending = ['warm', 'warm', 'A', 'A'];
      const controllers: Record<string, AbortController> = { A: new AbortController(), B: new AbortController() };
      const providers = {
        anysearch: stubProvider('anysearch', async () => {
          const invoke = pending.shift();
          const entry = record(log, 'call', invoke, 'anysearch', { key: cacheKey });
          const value = { sources: [], truncated: false };
          record(log, 'ok', invoke, 'anysearch', { startedAt: entry.index, marker: markerOf(value), weak: true });
          return value;
        }),
        keenable: stubProvider('keenable', async () => {
          const invoke = pending.shift();
          const entry = record(log, 'call', invoke, 'keenable', { key: cacheKey });
          if (invoke === 'A') {
            await gates.hold(`${invoke}:hang`);
          }
          const value = { sources: [{ url: `https://fake.invalid/${invoke}` }], truncated: false };
          record(log, 'ok', invoke, 'keenable', { startedAt: entry.index, marker: markerOf(value) });
          return value;
        }),
      };
      const auto = new AutoSearchProvider({ settings: () => settings, providers });
      const cache = new ResultCache<WebSearchResult>('search', () => now);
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
      const warm = trackedRun(
        'warm',
        async (run) => {
          run.enter = record(log, 'enter', 'warm', 'search');
          return auto.search(stampedeRequest);
        },
        { racing: false },
      );
      const racing = ['A', 'B'].map((id, index) =>
        trackedRun(
          id,
          async (run) => {
            await warm.promise;
            if (expire === true && index === 0) now += TIMEOUT_TTL_MS + 1;
            run.enter = record(log, 'enter', id, 'search');
            return auto.search(stampedeRequest, controllers[id].signal);
          },
          { racing: true },
        ),
      );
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
    const log: LogEvent[] = [];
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
    const followerCalls = callsOf(log, 'B');
    equal(followerCalls.length, 0, 'the timed-out follower made backend calls of its own');
    const hangCalls = log.filter((event) => event.kind === 'call' && event.subject === 'keenable' && event.invoke !== 'warm');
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
    const state = await singleLeaf(enumerate, timeoutSurface({ expire: true }), 'quiet-wait');
    const [older, newer] = state.runs.filter((run) => run.racing === true);
    ok(newer.outcome?.error === undefined, `the quiet follower ended with an error: ${String(newer.outcome?.error)}`);
    ok(newer.outcome?.value === older.outcome?.value, 'the quiet follower did not receive the exact object the leader returned');
    const followerCalls = callsOf(state.log, 'B');
    equal(followerCalls.length, 0, 'the quiet follower made backend calls of its own');
    ok(
      state.log.find((event) => event.kind === 'call' && event.subject === 'keenable' && event.invoke === 'A') !== undefined,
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
  const settleAfter = async function (
    { gates, settled }: { gates: InstanceType<GatesConstructor>; settled: Promise<PromiseSettledResult<unknown>[]> },
    ms: number,
  ): Promise<void> {
    await new Promise<void>((resolveFlush) => setImmediate(resolveFlush));
    if (ms > 0) await new Promise<void>((resolveWait) => setTimeout(resolveWait, ms));
    gates.close();
    gates.releaseAll();
    await settled;
  };
  async function s20FetchFollowerCanceledByItsCaller() {
    const gates = new Gates();
    const log: LogEvent[] = [];
    const built = fetchFollowSurface({ record, markerOf })({ expire: true, cancel: { invoke: 'B', on: 'enter' } })(gates, log);
    const settled = Promise.allSettled(built.runs.map((run) => run.promise));
    await settleAfter({ gates, settled }, 0);
    const [, newer] = built.runs.filter((run) => run.racing === true);
    ok(
      hasErrorCode(newer.outcome?.error, 'WEB_ABORTED'),
      `the canceled fetch follower did not end WEB_ABORTED: ${String(newer.outcome?.error)}`,
    );
    ok(String(newer.outcome?.error).includes('cache wait interrupted') === false, 'the fetch cancel message leaked the internal marker');
    const followerCalls = callsOf(log, 'B');
    equal(followerCalls.length, 0, 'the canceled fetch follower made backend calls of its own');
    return 'the fetch follower canceled by its own caller ended WEB_ABORTED without the internal marker';
  }
  async function s21FetchFollowerEndsAtItsOwnDeadline() {
    const gates = new Gates();
    const log: LogEvent[] = [];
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
    const followerCalls = callsOf(log, 'B');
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
  fetchOrder: ['http'],
  fallbackFailureClasses: ['transient'],
  breakerCooldownMs: 300_000,
  breakerFailureThreshold: 3,
  searchCacheTtlMs: 5_000,
  searchCacheMaxEntries: 8,
  fetchCacheTtlMs: 5_000,
  fetchCacheMaxEntries: 8,
}) as unknown as RouterSettings;

interface FetchFollowOptions {
  expire?: boolean;
  cancel?: { invoke: string; on: string };
  requestTimeoutMs?: number;
}

function fetchFollowSurface({
  record,
  markerOf,
}: {
  record: (log: LogEvent[], kind: string, invoke: string | undefined, subject: string | undefined, extra?: Partial<LogEvent>) => LogEvent;
  markerOf: (value: unknown) => string | undefined;
}) {
  return ({ expire, cancel, requestTimeoutMs }: FetchFollowOptions) =>
    (gates: Gates, log: LogEvent[]) => {
      let now = 1_000_000;
      const settings = Object.freeze({ ...FETCH_FOLLOW_SETTINGS, requestTimeoutMs: requestTimeoutMs ?? 5_000 });
      const request: WebFetchRequest = { url: 'https://1.1.1.1/cache-follow-probe' };
      const cacheKey = fetchCacheKey(settings, request, settings.fetchOrder);
      const pending = ['warm', 'A'];
      const controllers: Record<string, AbortController> = { A: new AbortController(), B: new AbortController() };
      const backend = stubProvider('http', null, {
        fetch: async (): Promise<WebFetchResult> => {
          const invoke = pending.shift();
          const entry = record(log, 'call', invoke, 'http', { key: cacheKey });
          if (invoke === 'A') await gates.hold(`${invoke}:fetch`);
          const value: WebFetchResult = {
            url: request.url,
            statusCode: 200,
            body: { content: `body ${invoke}`, kind: 'text' },
            truncated: false,
          };
          record(log, 'ok', invoke, 'http', { startedAt: entry.index, marker: markerOf(value) });
          return value;
        },
      });
      const auto = new AutoFetchProvider({ settings: () => settings, providers: { http: backend } });
      const cache = new ResultCache<WebFetchResult>('fetch', () => now);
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
      const warm = trackedRun(
        'warm',
        async (run) => {
          run.enter = record(log, 'enter', 'warm', 'fetch');
          return auto.fetch(request);
        },
        { racing: false },
      );
      const racing = ['A', 'B'].map((id, index) =>
        trackedRun(
          id,
          async (run) => {
            await warm.promise;
            if (expire === true && index === 0) now += 5_000 + 1;
            run.enter = record(log, 'enter', id, 'fetch');
            return auto.fetch(request, controllers[id].signal);
          },
          { racing: true },
        ),
      );
      const runs = [warm, ...racing];
      if (cancel !== undefined) {
        const driver = { id: `cancel-${cancel.invoke}`, outcome: undefined, racing: false } as TrackedRun<WebFetchResult | undefined>;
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

function candidatesKeptBeforeTightening(log: LogEvent[], runs: RunRecord[]): RawProblem[] {
  const problems: RawProblem[] = [];
  for (const run of runs) {
    const calls = callsOf(log, run.id);
    const settles = calls.map((call) =>
      log.find((event) => (event.kind === 'ok' || event.kind === 'fail') && event.startedAt === call.index),
    );
    for (let index = 0; index < calls.length - 1; index += 1) {
      if (settles[index]?.kind === 'ok') {
        problems.push({ property: 'P2', run, detail: `${calls[index].subject} answered and the invoke still walked to a later key` });
      }
    }
    if (run.outcome?.error === undefined) continue;
    assert(run.keys !== undefined && run.enter !== undefined, 'keyring run must retain keys and enter');
    const last = settles[settles.length - 1];
    const lastCall = calls[calls.length - 1];
    if (last?.kind !== 'fail') {
      problems.push({ property: 'P2', run, detail: 'the invoke threw without a failing attempt behind it' });
      continue;
    }
    if (run.outcome.error !== last.error) {
      problems.push({ property: 'P2', run, detail: 'the thrown error is not the error of the last attempt' });
    }
    const lastSubject = lastCall.subject;
    const nextKey = lastSubject === undefined ? 0 : run.keys.indexOf(lastSubject) + 1;
    const enterIndex = run.enter.index;
    for (const key of run.keys.slice(nextKey)) {
      const rested = log.some((event) => event.kind === 'fail' && event.subject === key && event.index < enterIndex);
      if (!rested) problems.push({ property: 'P2', run, detail: `the invoke threw on ${lastCall.subject} while ${key} was still open` });
    }
  }
  return problems;
}

type KeyringSurfaceFactory = typeof keyringSurface;
type CandidatesKeptJudge = typeof candidatesKept;
type QuotaErrorFactory = typeof quotaError;

function keyRotationChecks({
  Gates,
  keyringSurface,
  enumerate,
  candidatesKept,
  quotaError,
}: {
  Gates: GatesConstructor;
  keyringSurface: KeyringSurfaceFactory;
  enumerate: Enumerate;
  candidatesKept: CandidatesKeptJudge;
  quotaError: QuotaErrorFactory;
}) {
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  const failOn = (table: Record<string, unknown>) => (_invoke: string, key: string) => table[key];

  const verdictOf = (judge: Judge, log: LogEvent[], run: RunRecord): Array<string | undefined> =>
    judge(log, [run]).map((problem) => problem.detail);

  const attemptLog = (invoke: string, attempts: Array<[string, unknown]>): LogEvent[] => {
    const log: LogEvent[] = [{ index: 0, kind: 'enter', invoke, subject: undefined }];
    for (const [subject, error] of attempts) {
      const callIndex = log.length;
      log.push(
        { index: callIndex, kind: 'call', invoke, subject },
        { index: callIndex + 1, kind: 'fail', invoke, subject, startedAt: callIndex, error },
      );
    }
    return log;
  };

  const rotatableSamples = () => {
    const early = attemptLog('A', [['ka', quotaError('ka')]]);
    const walk = attemptLog('B', [
      ['ka', quotaError('ka')],
      ['kb', quotaError('kb')],
    ]);
    const mismatchRun = { id: 'A', keys: ['ka', 'kb'], enter: early[0], outcome: { error: quotaError('ka') } };
    return [
      {
        label: 'the rotatable early stop',
        log: early,
        run: { id: 'A', keys: ['ka', 'kb'], enter: early[0], outcome: { error: early[2].error } },
      },
      {
        label: 'the rotatable full walk',
        log: walk,
        run: { id: 'B', keys: ['ka', 'kb'], enter: walk[0], outcome: { error: walk[4].error } },
      },
      { label: 'the rotatable mismatched throw', log: early, run: mismatchRun },
    ];
  };

  async function nonRotatableStop({
    keys,
    failures,
    releases,
    walkedKey,
    code,
    atKey,
    judgeMessage,
  }: {
    keys: string[];
    failures: Record<string, unknown>;
    releases: string[];
    walkedKey: string;
    code: string;
    atKey: string;
    judgeMessage: string;
  }): Promise<void> {
    const gates = new Gates();
    const log: LogEvent[] = [];
    const built = keyringSurface(() => true, ['A'], undefined, keys, failOn(failures))(gates, log);
    const run = built.runs[0];
    await flush();
    for (const key of releases) {
      equal(gates.release([`A:${key}`]), true, `the failure on ${key} never reached its gate`);
      await flush();
    }
    gates.close();
    gates.releaseAll();
    await run.promise;
    const walked = log.filter((event) => event.kind === 'call' && event.subject === walkedKey);
    equal(walked.length, 0, `the rotation walked past the non-rotatable failure and still made ${walked.length} call(s) on ${walkedKey}`);
    ok(
      hasErrorCode(run.outcome?.error, code),
      `the invoke did not end on the ${atKey} key's non-rotatable error: ${String(run.outcome?.error)}`,
    );
    same(verdictOf(candidatesKept, log, run), [], judgeMessage);
  }

  async function s23NonRotatableOnSecondKeyStopsTheRotation() {
    await nonRotatableStop({
      keys: ['ka', 'kb', 'kc'],
      failures: { ka: false, kb: webError('fake backend broke on kb', 'WEB_INVALID_RESPONSE') },
      releases: ['ka', 'kb'],
      walkedKey: 'kc',
      code: 'WEB_INVALID_RESPONSE',
      atKey: 'second',
      judgeMessage: 'the P2 judge accused the correct immediate stop behind the non-rotatable failure',
    });
    return 'a non-rotatable failure on the second key stops the rotation at once and the judge keeps the immediate stop quiet';
  }

  async function s24AllRotatableVerdictsUnchanged() {
    const walks = [];
    for (const failing of [['ka'], ['ka', 'kb']]) {
      for (const state of await enumerate(keyringSurface((invoke, key) => !failing.includes(key), ['A']))) {
        walks.push({ failing, state });
      }
    }
    ok(walks.length >= 2, `the all-rotatable control only produced ${walks.length} schedule(s), so the enumerator went vacuous`);
    for (const walk of walks) {
      const label = `[${walk.failing.join(', ')}]`;
      const calls = callsOf(walk.state.log, 'A');
      const fails = walk.state.log.filter((event) => event.kind === 'fail');
      equal(calls.length, 2, `the all-rotatable walk ${label} degenerated to ${calls.length} call(s) on one invoke`);
      ok(fails.length >= 1, `the all-rotatable walk ${label} never failed, so the rotation premise vanished`);
      same(
        verdictOf(candidatesKept, walk.state.log, walk.state.runs[0]),
        verdictOf(candidatesKeptBeforeTightening, walk.state.log, walk.state.runs[0]),
        `the tightened judge drifted from the pre-tightening judge on the all-rotatable walk ${label}`,
      );
    }
    for (const sample of rotatableSamples()) {
      same(
        verdictOf(candidatesKept, sample.log, sample.run),
        verdictOf(candidatesKeptBeforeTightening, sample.log, sample.run),
        `the tightened judge drifted from the pre-tightening judge on ${sample.label}`,
      );
    }
    const [early, full, mismatch] = rotatableSamples();
    same(
      verdictOf(candidatesKeptBeforeTightening, early.log, early.run),
      ['the invoke threw on ka while kb was still open'],
      'the frozen pre-tightening judge stopped flagging the rotatable early stop',
    );
    same(
      verdictOf(candidatesKeptBeforeTightening, full.log, full.run),
      [],
      'the frozen pre-tightening judge started flagging a completed rotatable walk',
    );
    same(
      verdictOf(candidatesKeptBeforeTightening, mismatch.log, mismatch.run),
      ['the thrown error is not the error of the last attempt', 'the invoke threw on ka while kb was still open'],
      'the frozen pre-tightening judge stopped checking the thrown error identity',
    );
    return 'on all-rotatable walks and samples the tightened judge matches the frozen pre-tightening judge verdict for verdict';
  }

  function s25JudgeSeparatesRotatableFromNonRotatable() {
    const [early, , mismatch] = rotatableSamples();
    const garbage = () => webError('fake returned garbage on ka', 'WEB_INVALID_RESPONSE');
    const stopped = attemptLog('A', [['ka', garbage()]]);
    const rotating = attemptLog('B', [
      ['ka', garbage()],
      ['kb', quotaError('kb')],
    ]);
    const stoppedRun = { id: 'A', keys: ['ka', 'kb'], enter: stopped[0], outcome: { error: stopped[2].error } };
    same(verdictOf(candidatesKept, stopped, stoppedRun), [], 'the judge flagged the correct immediate stop on a non-rotatable failure');
    const rotatingRun = { id: 'B', keys: ['ka', 'kb'], enter: rotating[0], outcome: { error: rotating[4].error } };
    same(
      verdictOf(candidatesKept, rotating, rotatingRun),
      ['ka failed with a non-rotatable error and the invoke still walked to a later key'],
      'the judge accepted an invoke that kept rotating behind a non-rotatable failure',
    );
    same(
      verdictOf(candidatesKept, early.log, early.run),
      ['the invoke threw on ka while kb was still open'],
      'the judge stopped demanding the full candidate walk for rotatable failures',
    );
    same(
      verdictOf(candidatesKept, mismatch.log, mismatch.run),
      ['the thrown error is not the error of the last attempt', 'the invoke threw on ka while kb was still open'],
      'the judge stopped checking that the thrown error is the error of the last attempt',
    );
    return 'the judge passes a non-rotatable immediate stop, flags a walk behind one and still flags a rotatable early stop';
  }

  async function s26NonRotatableOnFirstKeyNeverTouchesTheSecond() {
    await nonRotatableStop({
      keys: ['ka', 'kb'],
      failures: { ka: webError('fake backend broke on ka', 'WEB_FETCH_TIMEOUT') },
      releases: ['ka'],
      walkedKey: 'kb',
      code: 'WEB_FETCH_TIMEOUT',
      atKey: 'first',
      judgeMessage: 'the judge accused the correct immediate stop on the first key',
    });
    return 'a non-rotatable failure on the first key throws at once and never touches the second key';
  }

  const SEMANTICS = {
    S23: s23NonRotatableOnSecondKeyStopsTheRotation,
    S24: s24AllRotatableVerdictsUnchanged,
    S25: s25JudgeSeparatesRotatableFromNonRotatable,
    S26: s26NonRotatableOnFirstKeyNeverTouchesTheSecond,
  };
  return SEMANTICS;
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

await runChecks(CHECKS, { note: 'colon', failure: 'full' });
