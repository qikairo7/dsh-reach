import { ok, same, equal } from '../gates-lib.mjs';
import { webError } from '../../src/errors.ts';
import { AutoFetchProvider, AutoSearchProvider } from '../../src/providers/router.ts';
import { fakeSearch, recordingSink, sourceAt, routerSettings } from './lib.mjs';

export async function c23WeakSearchBudget() {
  const calls = [];
  const router = new AutoSearchProvider({
    settings: () =>
      routerSettings({
        defaultSearchOrder: ['keenable', 'anysearch', 'exa'],
        keenable: { enabled: true },
        anysearch: { enabled: true },
        exa: { enabled: true },
      }),
    providers: {
      keenable: fakeSearch({ sources: [], truncated: false }, calls, 'keenable'),
      anysearch: fakeSearch({ sources: [], truncated: false }, calls, 'anysearch'),
      exa: fakeSearch({ sources: [sourceAt('https://exa.example/')], truncated: false }, calls, 'exa'),
    },
  });
  const result = await router.search({ query: 'quiet harbor' });
  same(calls, ['keenable', 'anysearch'], 'the weak-result budget is not exactly one extra free provider');
  equal(result.sources.length, 0, 'the all-weak chain did not return the weak result it kept');
  const single = [];
  const direct = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable'], keenable: { enabled: true } }),
    providers: { keenable: fakeSearch({ sources: [], truncated: false }, single, 'keenable') },
  });
  const outcome = await direct.search({ query: 'quiet harbor' });
  same(single, ['keenable'], 'a zero-source result was treated as an error instead of a weak answer');
  ok(outcome.sources.length === 0, 'a zero-source search did not return its empty answer');
}

export async function c24WeakFetchShapes() {
  const bodyProvider = (name, calls, body) => ({
    id: name,
    available: () => true,
    ready: async () => true,
    async fetch() {
      calls.push(name);
      return { url: `https://${name}.example/`, statusCode: 200, body, truncated: false };
    },
  });
  const empty = [];
  const emptyRouter = new AutoFetchProvider({
    settings: () =>
      routerSettings({
        fetchOrder: ['http', 'anysearch', 'tavily'],
        http: { enabled: true },
        anysearch: { enabled: true },
        tavily: { enabled: true },
      }),
    providers: {
      http: bodyProvider('http', empty, { kind: 'text', content: '' }),
      anysearch: bodyProvider('anysearch', empty, { kind: 'text', content: 'anysearch body' }),
      tavily: bodyProvider('tavily', empty, { kind: 'text', content: 'tavily body' }),
    },
  });
  const fetched = await emptyRouter.fetch({ url: 'https://example.com/' });
  same(empty, ['http', 'anysearch'], 'an empty body did not spend exactly one extra free attempt');
  equal(fetched.body.content, 'anysearch body', 'the empty-body chain returned the weak page instead of the strong one');

  const shell = [];
  const shellRouter = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http', 'anysearch'], http: { enabled: true }, anysearch: { enabled: true } }),
    providers: {
      http: bodyProvider('http', shell, { kind: 'html', content: '<div id="root"></div>' }),
      anysearch: bodyProvider('anysearch', shell, { kind: 'text', content: 'real body' }),
    },
  });
  const shellResult = await shellRouter.fetch({ url: 'https://example.com/' });
  same(shell, ['http', 'anysearch'], 'a blank HTML shell was not read as a weak result');
  equal(shellResult.body.content, 'real body', 'the blank-shell chain kept the shell instead of the real body');
}

export async function c25WeakNeverEscalatesToPaid() {
  const calls = [];
  const router = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'tavily'], keenable: { enabled: true }, tavily: { enabled: true } }),
    providers: {
      keenable: fakeSearch({ sources: [], truncated: false }, calls, 'keenable'),
      tavily: fakeSearch({ sources: [sourceAt('https://tavily.example/')], truncated: false }, calls, 'tavily'),
    },
  });
  const result = await router.search({ query: 'quiet harbor' });
  same(calls, ['keenable'], 'a weak result escalated into the paid tail');
  equal(result.sources.length, 0, 'the weak result was replaced instead of returned');

  const errorCalls = [];
  const overError = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'tavily'], keenable: { enabled: true }, tavily: { enabled: true } }),
    providers: {
      keenable: fakeSearch(undefined, errorCalls, 'keenable', { fail: true }),
      tavily: fakeSearch({ sources: [sourceAt('https://tavily.example/')], truncated: false }, errorCalls, 'tavily'),
    },
  });
  const paid = await overError.search({ query: 'quiet harbor' });
  same(errorCalls, ['keenable', 'tavily'], 'a paid provider was skipped after a free provider failed with an error');
  equal(paid.sources[0].url, 'https://tavily.example/', 'the paid tail no longer answers after free providers error');

  const fetchCalls = [];
  const fetchRouter = new AutoFetchProvider({
    settings: () => routerSettings({ fetchOrder: ['http', 'tavily'], http: { enabled: true }, tavily: { enabled: true } }),
    providers: {
      http: {
        id: 'http',
        available: () => true,
        ready: async () => true,
        async fetch() {
          fetchCalls.push('http');
          return { url: 'https://http.example/', statusCode: 200, body: { kind: 'text', content: '' }, truncated: false };
        },
      },
      tavily: {
        id: 'tavily',
        available: () => true,
        ready: async () => true,
        async fetch() {
          fetchCalls.push('tavily');
          return { url: 'https://tavily.example/', statusCode: 200, body: { kind: 'text', content: 'tavily body' }, truncated: false };
        },
      },
    },
  });
  await fetchRouter.fetch({ url: 'https://example.com/' });
  same(fetchCalls, ['http'], 'a weak fetch escalated into the paid tail');
}

const TRAIL_KEYS = ['answered', 'capability', 'tried'];

export async function c28TrailShapeSnapshot() {
  const successCalls = [];
  const successSink = recordingSink();
  const successRouter = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable'], keenable: { enabled: true } }),
    providers: { keenable: fakeSearch({ sources: [sourceAt('https://keenable.example/')], truncated: false }, successCalls, 'keenable') },
    debug: successSink.debug,
  });
  await successRouter.search({ query: 'quiet harbor' });
  equal(successSink.trails.length, 1, 'a successful search recorded no trail');
  same(Object.keys(successSink.trails[0].fields).sort(), TRAIL_KEYS, 'the trail fields changed shape');

  const terminalSink = recordingSink();
  const terminalRouter = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'http'], keenable: { enabled: true }, http: { enabled: true } }),
    providers: {
      keenable: {
        id: 'keenable',
        available: () => true,
        ready: async () => true,
        async search() {
          throw webError('blocked', 'WEB_PRIVATE_URL');
        },
      },
      http: fakeSearch({ sources: [sourceAt('https://http.example/')], truncated: false }, [], 'http'),
    },
    debug: terminalSink.debug,
  });
  let terminalError;
  try {
    await terminalRouter.search({ query: 'quiet harbor' });
  } catch (error) {
    terminalError = error;
  }
  equal(terminalError?.code, 'WEB_PRIVATE_URL', 'the terminal error did not escape the search');
  equal(terminalSink.trails.length, 1, 'a terminal failure recorded no trail');
  same(Object.keys(terminalSink.trails[0].fields).sort(), TRAIL_KEYS, 'the terminal trail fields changed shape');
  same(terminalSink.trails[0].fields.tried, ['keenable'], 'the terminal trail did not name the backend that failed');
  same(terminalSink.trails[0].fields.answered, [], 'the terminal trail named an answerer');

  const failedSink = recordingSink();
  const failedRouter = new AutoSearchProvider({
    settings: () => routerSettings({ defaultSearchOrder: ['keenable', 'http'], keenable: { enabled: true }, http: { enabled: true } }),
    providers: {
      keenable: fakeSearch(undefined, [], 'keenable', { fail: true }),
      http: fakeSearch(undefined, [], 'http', { fail: true }),
    },
    debug: failedSink.debug,
  });
  await failedRouter.search({ query: 'quiet harbor' }).catch(() => {});
  equal(failedSink.trails.length, 1, 'an exhausted chain recorded no trail');
  same(Object.keys(failedSink.trails[0].fields).sort(), TRAIL_KEYS, 'the exhausted trail fields changed shape');
  same(failedSink.trails[0].fields.tried, ['keenable', 'http'], 'the exhausted trail lost a tried backend');
  same(failedSink.trails[0].fields.answered, [], 'the exhausted trail named an answerer');
}
