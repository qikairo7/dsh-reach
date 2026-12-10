import { ok, same, equal } from '../gates-lib.mjs';
import { fetchDeadlineMs, HOST_TOOL_DEADLINE_MS, internalDeadlineMs, remainingMs } from '../../src/deadline.ts';
import { webError } from '../../src/errors.ts';
import { AutoSearchProvider } from '../../src/providers/router.ts';
import { qualitySettings, fakeSearch, makeEngine, sourceAt, routerSettings } from './lib.mjs';

export async function c34InternalDeadlineDegrades() {
  const controller = new AbortController();
  const engine = makeEngine({
    settings: () => qualitySettings(),
    providers: {
      keenable: fakeSearch({ sources: [sourceAt('https://example.com/a')], truncated: false }, [], 'keenable'),
      anysearch: {
        id: 'anysearch',
        available: () => true,
        ready: async () => true,
        async search() {
          controller.abort(new DOMException('search budget expired', 'TimeoutError'));
          throw webError('fan-out aborted', 'WEB_ABORTED');
        },
      },
    },
  });
  const outcome = await engine.search({ query: 'fan-out budget query' }, controller.signal);
  ok(outcome !== undefined, 'an internal deadline discarded the settled sources');
  same(
    outcome.sources.map((source) => source.url),
    ['https://example.com/a'],
    'the internal deadline lost the surviving source',
  );

  const enrichController = new AbortController();
  const ordered = makeEngine({
    settings: () => qualitySettings({ enrichEnabled: true, enrichTopN: 2 }),
    providers: {
      keenable: fakeSearch(
        { sources: [sourceAt('https://example.com/plain'), sourceAt('https://developer.mozilla.org/docs')], truncated: false },
        [],
        'keenable',
      ),
    },
    fetcher: {
      async fetch() {
        enrichController.abort(new DOMException('search budget expired', 'TimeoutError'));
        throw webError('enrich aborted', 'WEB_ABORTED');
      },
    },
  });
  const sorted = await ordered.search({ query: 'quiet harbor', maxResults: 10 }, enrichController.signal);
  same(
    sorted.sources.map((source) => source.url),
    ['https://developer.mozilla.org/docs', 'https://example.com/plain'],
    'the internal deadline skipped the merge-then-sort order',
  );
}

export async function c37CallerCancellationAtEveryStage() {
  const stages = [
    {
      name: 'fan-out',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings(),
          providers: {
            keenable: fakeSearch({ sources: [sourceAt('https://k1.example/')], truncated: false }, [], 'keenable'),
            anysearch: {
              id: 'anysearch',
              available: () => true,
              ready: async () => true,
              async search() {
                controller.abort(new DOMException('caller cancelled', 'AbortError'));
                throw webError('fan-out aborted', 'WEB_ABORTED');
              },
            },
          },
        }),
      request: { query: 'cancel fan-out query' },
    },
    {
      name: 'embeddings',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings(),
          providers: {
            keenable: fakeSearch(
              { sources: [sourceAt('https://k1.example/'), sourceAt('https://k2.example/')], truncated: false },
              [],
              'keenable',
            ),
          },
          embeddings: {
            async dedupe() {
              controller.abort(new DOMException('caller cancelled', 'AbortError'));
              throw webError('embeddings aborted', 'WEB_ABORTED');
            },
          },
        }),
      request: { query: 'dedupe cancel query' },
    },
    {
      name: 'official-docs',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings({ officialDocsEnabled: true }),
          providers: {
            keenable: fakeSearch({ sources: [sourceAt('https://stackoverflow.com/questions/1')], truncated: false }, [], 'keenable'),
            tavily: {
              id: 'tavily',
              available: () => true,
              ready: async () => true,
              async searchWithDomains() {
                controller.abort(new DOMException('caller cancelled', 'AbortError'));
                throw webError('official docs aborted', 'WEB_ABORTED');
              },
            },
          },
        }),
      request: { query: 'node.js fs promises', maxResults: 10 },
    },
    {
      name: 'news-freshness',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings({ newsFreshnessEnabled: true }),
          providers: {
            keenable: fakeSearch(
              { sources: [sourceAt('https://www.sohu.com/a/free', { publishedAt: '2020-01-01T00:00:00Z' })], truncated: false },
              [],
              'keenable',
            ),
            tavily: {
              id: 'tavily',
              available: () => true,
              ready: async () => true,
              async search() {
                controller.abort(new DOMException('caller cancelled', 'AbortError'));
                throw webError('news supplement aborted', 'WEB_ABORTED');
              },
            },
          },
        }),
      request: { query: '2026年11月 行业新闻', maxResults: 10 },
    },
    {
      name: 'enrichment',
      engine: (controller) =>
        makeEngine({
          settings: () => qualitySettings({ enrichEnabled: true, enrichTopN: 1 }),
          providers: { keenable: fakeSearch({ sources: [sourceAt('https://example.com/a')], truncated: false }, [], 'keenable') },
          fetcher: {
            async fetch() {
              controller.abort(new DOMException('caller cancelled', 'AbortError'));
              throw webError('enrich aborted', 'WEB_ABORTED');
            },
          },
        }),
      request: { query: 'quiet harbor', maxResults: 10 },
    },
  ];
  for (const stage of stages) {
    const controller = new AbortController();
    const engine = stage.engine(controller);
    let thrown;
    try {
      await engine.search(stage.request, controller.signal);
    } catch (error) {
      thrown = error;
    }
    equal(thrown?.code, 'WEB_ABORTED', `caller cancellation was swallowed at the ${stage.name} stage`);
  }
}

export async function c35FastHeadBudget() {
  const calls = [];
  const seenSecond = [];
  const router = new AutoSearchProvider({
    settings: () =>
      routerSettings({ requestTimeoutMs: 120, defaultSearchOrder: ['slow', 'fast'], slow: { enabled: true }, fast: { enabled: true } }),
    providers: {
      slow: {
        id: 'slow',
        available: () => true,
        ready: async () => true,
        search: () =>
          new Promise((resolve) => setTimeout(() => resolve({ sources: [sourceAt('https://slow.example/')], truncated: false }), 300)),
      },
      fast: {
        id: 'fast',
        available: () => true,
        ready: async () => true,
        async search(request) {
          seenSecond.push(request.fastHead);
          calls.push('fast');
          return { sources: [sourceAt('https://fast.example/')], truncated: false };
        },
      },
    },
  });
  const started = Date.now();
  const result = await router.search({ query: 'quiet harbor' });
  const elapsed = Date.now() - started;
  equal(result.sources[0].url, 'https://fast.example/', 'the fast chain did not fall through to the next provider');
  ok(elapsed < 120, `the head provider was allowed to run ${elapsed} ms, so it did not get the halved budget`);
  equal(seenSecond.length, 1, 'the provider after the head was not called');
  same(seenSecond[0], { name: 'slow', timeoutMs: 60 }, 'the fallback provider did not receive the head budget under the head name');
  ok(seenSecond[0].name !== 'fast', 'the second provider received a head budget of its own instead of the full per-provider timeout');
}

export async function c35bFloorProviderKeepsCallerSignal() {
  const caller = new AbortController();
  const received = [];
  const router = new AutoSearchProvider({
    settings: () =>
      routerSettings({
        searchMode: 'fast',
        requestTimeoutMs: 0,
        defaultSearchOrder: ['head', 'floor'],
        head: { enabled: true },
        floor: { enabled: true },
      }),
    providers: {
      head: fakeSearch(undefined, [], 'head', { fail: true }),
      floor: {
        id: 'floor',
        available: () => true,
        ready: async () => true,
        async search(request, signal) {
          received.push(signal);
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (signal?.aborted === true) throw webError('the internal deadline poisoned the floor provider', 'WEB_ABORTED');
          return { sources: [sourceAt('https://floor.example/')], truncated: false };
        },
      },
    },
  });
  const result = await router.search({ query: 'quiet harbor' }, caller.signal);
  equal(result.sources[0].url, 'https://floor.example/', 'the floor provider did not answer after the head failed');
  equal(received.length, 1, 'the floor provider was called more or less than once');
  ok(received[0] === caller.signal, 'the fast fallback received a derived signal instead of the caller signal (#195)');
  equal(received[0]?.aborted, false, 'the internal deadline aborted the caller signal handed to the floor provider (#195)');
}

export async function c36DeadlineConstantsAndDateBounds() {
  equal(
    HOST_TOOL_DEADLINE_MS,
    30_000,
    'the host tool deadline must stay at the default 30 s: a result that outlives it is replaced by a timeout message, and the plugin cannot read the host config, so the cap uses the lower default even when the standard preset raises searchTimeoutMs',
  );
  equal(
    internalDeadlineMs({}),
    23_000,
    'the default search budget must be 30 s minus a 7 s return margin kept for host dispatch, card rendering and session teardown after the search returns',
  );
  equal(internalDeadlineMs({ requestTimeoutMs: 30_000 }), 23_000, 'the search budget is not capped at 23 s');
  equal(internalDeadlineMs({ requestTimeoutMs: 2_000 }), 6_000, 'the search budget is not three request timeouts');
  equal(
    internalDeadlineMs({ requestTimeoutMs: 1 }),
    3,
    'a tiny requestTimeoutMs must have no lower bound on purpose: it degrades at once, which is what asking for that timeout means',
  );
  equal(
    fetchDeadlineMs({}),
    25_000,
    'the default fetch budget must be 30 s minus a 5 s margin: smaller than the search margin because a fetch only projects the page it already downloaded, not rank and dedupe a result set',
  );
  equal(fetchDeadlineMs({ requestTimeoutMs: 2_000 }), 6_000, 'the fetch budget is not three request timeouts');
  ok(internalDeadlineMs({ requestTimeoutMs: 60_000 }) < HOST_TOOL_DEADLINE_MS, 'a search may outlive the host tool deadline');

  for (const query of ['after:2026-11-01 node 新闻', 'before:2026-11-01 node 新闻']) {
    const calls = [];
    const router = new AutoSearchProvider({
      settings: () =>
        qualitySettings({
          officialDocsEnabled: true,
          newsFreshnessEnabled: true,
          qualityExcludedProviders: ['tavily'],
          searchCacheMaxEntries: 0,
        }),
      providers: {
        anysearch: fakeSearch({ sources: [sourceAt('https://a.example/', { title: 'A' })], truncated: false }, calls, 'anysearch'),
        tavily: {
          id: 'tavily',
          available: () => true,
          ready: async () => true,
          async search() {
            calls.push('tavily:search');
            return { sources: [], truncated: false };
          },
          async searchWithDomains() {
            calls.push('tavily:domains');
            return { sources: [], truncated: false };
          },
        },
      },
    });
    await router.search({ query });
    same(calls, ['anysearch'], `a dated query (${query}) still ran the supplements`);
  }
}

export async function d15RemainingMsFloor() {
  const now = Date.now();
  equal(remainingMs(now - 60_000, now), 1, 'a spent budget returned 0 or a negative number');
  equal(remainingMs(now - 1, now), 1, 'a budget one millisecond past due did not floor at 1');
  ok(remainingMs(now + 5_000, now) > 4_000, 'a live budget is not reported in milliseconds');
}
