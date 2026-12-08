import { equal, ok, same } from '../gates-lib.mjs';
import { webError } from '../../src/errors.ts';
import { realtimeSearch } from '../../src/realtime.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../../src/providers/router.ts';
import { resolveSettings } from '../../src/settings.ts';
import { readSources, routerSettings, sourceAt } from './lib.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SEARCH_PROVIDERS = ['p1', 'p2', 'p3', 'p4', 'p5'];

function failingSearchProviders(called, attemptMs = 0) {
  const providers = {};
  for (const name of SEARCH_PROVIDERS) {
    providers[name] = {
      id: name,
      available: () => true,
      ready: async () => true,
      async search() {
        called.push(name);
        if (attemptMs > 0) await sleep(attemptMs);
        throw webError(`${name} boom`, 'WEB_PROVIDER_ERROR');
      },
    };
  }
  return providers;
}

function searchSettings(overrides = {}) {
  return routerSettings({
    searchMode: 'quality',
    chineseSearchOrder: SEARCH_PROVIDERS,
    defaultSearchOrder: SEARCH_PROVIDERS,
    ...overrides,
  });
}

export async function c186SearchHandsInternalDeadlineToRunner() {
  const attemptMs = 250;
  const called = [];
  const router = new AutoSearchProvider({
    settings: () => searchSettings({ requestTimeoutMs: attemptMs, fastMaxFallbacks: 4 }),
    providers: failingSearchProviders(called, attemptMs),
  });
  let thrown;
  try {
    await router.search({ query: 'quiet harbor' });
  } catch (error) {
    thrown = error;
  }
  equal(thrown?.code, 'WEB_PROVIDER_ERROR', 'the exhausted fast chain did not surface the provider error');
  ok(called.length <= 4, `the fast chain tried ${called.length} of ${SEARCH_PROVIDERS.length} providers after its internal budget expired`);
}

export async function c187FastFallbackCapStandsAlone() {
  const attempts = async (primary, maxFallbacks) => {
    const called = [];
    const router = new AutoSearchProvider({
      settings: () =>
        searchSettings({
          searchMode: 'fast',
          requestTimeoutMs: 200,
          fastPrimaryProvider: primary,
          fastMaxFallbacks: maxFallbacks,
        }),
      providers: failingSearchProviders(called),
    });
    try {
      await router.search({ query: 'quiet harbor' });
    } catch {
      return called;
    }
    return called;
  };
  same(await attempts('', 0), ['p1'], 'fastMaxFallbacks=0 without a primary did not stop after the first backend');
  same(await attempts('', 2), ['p1', 'p2', 'p3'], 'fastMaxFallbacks=2 without a primary did not stop after three backends');
  same(await attempts('p3', 1), ['p3', 'p1'], 'a non-empty primary was not promoted before the cap was applied');
  same(await attempts('p3', 0), ['p3'], 'fastMaxFallbacks=0 with a primary tried more than the primary');
}

function hangingFetch(_url, init) {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    const fail = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    if (signal?.aborted === true) {
      fail();
      return;
    }
    signal?.addEventListener('abort', fail, { once: true });
  });
}

async function realtimeOutcome(signal) {
  try {
    const result = await realtimeSearch('北京天气', { requestTimeoutMs: 30_000 }, signal);
    return result === undefined ? 'undefined' : `sources:${result.sources.length}`;
  } catch (error) {
    return `threw:${error.code ?? error.name}`;
  }
}

export async function c188RealtimeDistinguishesInternalDeadlineFromCancel() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = hangingFetch;
  try {
    const caller = new AbortController();
    const expired = AbortSignal.any([caller.signal, AbortSignal.timeout(5)]);
    await sleep(30);
    equal(
      await realtimeOutcome(expired),
      'undefined',
      'an expired internal deadline made a realtime query throw instead of falling back to the normal search',
    );

    const cancelled = new AbortController();
    setTimeout(() => cancelled.abort(new DOMException('caller cancelled', 'AbortError')), 5);
    equal(await realtimeOutcome(cancelled.signal), 'threw:WEB_ABORTED', 'a real caller cancellation was not surfaced as WEB_ABORTED');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

export async function c191FallbackCapCountsOnlyRealAttempts() {
  const called = [];
  const heads = [];
  const router = new AutoSearchProvider({
    settings: () =>
      searchSettings({
        searchMode: 'fast',
        requestTimeoutMs: 200,
        intentRouting: false,
        fastMaxFallbacks: 1,
        defaultSearchOrder: ['p1', 'p2', 'p3'],
        chineseSearchOrder: ['p1', 'p2', 'p3'],
        p1: { enabled: true },
        p2: { enabled: true },
        p3: { enabled: true },
      }),
    providers: {
      p1: {
        id: 'p1',
        available: () => true,
        ready: async () => false,
        search: async () => {
          called.push('p1');
          throw webError('p1 should have been skipped', 'WEB_PROVIDER_ERROR');
        },
      },
      p2: {
        id: 'p2',
        available: () => true,
        ready: async () => true,
        search: async (request) => {
          called.push('p2');
          heads.push(request.fastHead);
          throw webError('p2 boom', 'WEB_PROVIDER_ERROR');
        },
      },
      p3: {
        id: 'p3',
        available: () => true,
        ready: async () => true,
        search: async (request) => {
          called.push('p3');
          heads.push(request.fastHead);
          return { sources: [sourceAt('https://p3.example/')], truncated: false };
        },
      },
    },
  });
  const result = await router.search({ query: 'quiet harbor' });
  same(called, ['p2', 'p3'], 'a backend skipped for a missing credential still consumed a fallback slot');
  same(heads[0], { name: 'p2', timeoutMs: 100 }, 'the head budget did not move to the first ready backend');
  equal(result.sources[0].url, 'https://p3.example/', 'the chain did not reach the backend after the skipped one');
}

export async function c192DefaultConfigWalksSixBackends() {
  const names = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
  const called = [];
  const settings = {
    ...resolveSettings({}),
    searchMode: 'fast',
    intentRouting: false,
    languageRouting: false,
    requestTimeoutMs: 200,
    defaultSearchOrder: names,
    chineseSearchOrder: names,
    searchCacheMaxEntries: 0,
  };
  const providers = {};
  for (const name of names) {
    providers[name] = {
      id: name,
      available: () => true,
      ready: async () => true,
      async search() {
        called.push(name);
        throw webError(`${name} boom`, 'WEB_PROVIDER_ERROR');
      },
    };
  }
  const router = new AutoSearchProvider({ settings: () => settings, providers });
  let thrown;
  try {
    await router.search({ query: 'quiet harbor' });
  } catch (error) {
    thrown = error;
  }
  equal(thrown?.code, 'WEB_PROVIDER_ERROR', 'the exhausted six-backend chain did not surface the provider error');
  equal(settings.fastMaxFallbacks, 5, 'the shipped default must leave room for a six-backend fast prefix');
  same(called, names, 'the default fastMaxFallbacks did not walk the whole six-backend fast prefix');
}

export async function c189FetchOrderKeepsSiteRouting() {
  const routes = [];
  const providers = {};
  for (const name of ['http', 'github', 'exa']) {
    providers[name] = {
      id: name,
      available: () => true,
      ready: async () => true,
      async fetch(request) {
        routes.push(name);
        return { url: request.url, status: 200, body: { kind: 'text', content: `${name} body` } };
      },
    };
  }
  const router = new AutoFetchProvider({
    settings: () => routerSettings({ fetchMode: 'fast', fetchOrder: ['http', 'exa'], github: { enabled: true } }),
    providers,
  });
  const result = await router.fetch({ url: 'https://github.com/deepseek-ai/dsh' }, undefined, { order: ['http', 'exa'] });
  same(routes, ['github'], 'an explicit fetch order skipped the github site route');
  equal(result.body.content, 'github body', 'the github site route did not answer the fetch');
}

export async function d34EnrichmentFetcherUsesDefaultOrder() {
  const sources = await readSources();
  const text = sources.get('index.ts') ?? '';
  ok(text.includes('autoFetch.fetch(request, signal)'), 'the enrichment fetcher does not call fetch() with the request and signal only');
  ok(
    !text.includes('order: settings().fetchOrder'),
    'the enrichment fetcher still overrides the fetch order, bypassing the clean-mode default order',
  );
}

export async function d33HasErrorCodeLivesInErrors() {
  const sources = await readSources();
  const errorsText = sources.get('errors.ts') ?? '';
  ok(/export function hasErrorCode\(/u.test(errorsText), 'hasErrorCode is not exported from src/errors.ts');
  for (const file of ['providers/router.ts', 'realtime.ts']) {
    const text = sources.get(file) ?? '';
    ok(!/function hasErrorCode\(/u.test(text), `${file} still keeps its own copy of hasErrorCode`);
    ok(/import \{[^}]*hasErrorCode[^}]*\} from '\.\.?\/errors\.ts'/u.test(text), `${file} does not import hasErrorCode from src/errors.ts`);
  }
  const routerText = sources.get('providers/router.ts') ?? '';
  ok(
    !/export \{ internalDeadlineMs \} from '\.\.\/deadline\.ts'/u.test(routerText),
    'providers/router.ts still forwards internalDeadlineMs without a consumer',
  );
}
