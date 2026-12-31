import assert from 'node:assert/strict';
import https from 'node:https';
import { Readable } from 'node:stream';
import { test } from 'e2e';
import { apply } from '../src/index.ts';

const PAGE = 'https://203.0.113.42/article';
const BYPASS = PAGE + '?token=bypass';
const ABORTED = PAGE + '/aborted';
const PUBLIC_QUERY = 'cache evidence article';
const SENSITIVE_QUERY = 'cache evidence article api_key=fixture';

interface RegisteredFetchProvider {
  readonly id: string;
  fetch(request: { url: string }, signal?: AbortSignal): Promise<{ statusCode: number; url: string; body: { content: string } }>;
}

interface RegisteredSearchProvider {
  readonly id: string;
  search(request: { query: string; maxResults?: number }): Promise<{
    sources: Array<{ url: string; title?: string; summary?: string }>;
  }>;
}

interface DirectRequest {
  readonly url: string;
  readonly account: string;
  readonly call: number;
}

interface DirectResponse {
  readonly html: string;
  readonly statusCode?: number;
  readonly headers?: Record<string, string>;
}

interface SearchSource {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
}

interface HostState {
  account: string;
  changedRef: string | undefined;
  resolveCalls: number;
  readonly references: Set<string>;
  directCalls: number;
  searchCalls: number;
  readonly directRequests: DirectRequest[];
  readonly searchQueries: string[];
}

interface HostOptions {
  readonly allProviders?: boolean;
  readonly search?: boolean;
  readonly direct?: (request: DirectRequest, state: HostState) => Promise<DirectResponse> | DirectResponse;
  readonly searchResults?: (query: string, state: HostState) => Promise<readonly SearchSource[]> | readonly SearchSource[];
}

interface Host {
  readonly fetch: RegisteredFetchProvider;
  readonly search: RegisteredSearchProvider;
  readonly state: HostState;
}

interface MockRequest {
  on(event: string, listener: (error: unknown) => void): MockRequest;
  end(): void;
  destroy(reason: unknown): void;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function article(request: DirectRequest): DirectResponse {
  const body =
    `${request.account}:${request.call} cache evidence article. ` +
    'Cache evidence article records account isolation, concurrent fetch behavior, cache bypass, cancellation recovery, and source verification. '.repeat(
      6,
    );
  return { html: `<html><body><main>${body}</main></body></html>` };
}

async function withHost(options: HostOptions, run: (host: Host) => Promise<void>) {
  const previousPrivate = process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
  const previousAnySearch = process.env.ANYSEARCH_API_KEY;
  const previousExa = process.env.EXA_API_KEY;
  const originalHttps = https.request;
  const originalFetch = globalThis.fetch;
  const state: HostState = {
    account: 'account-A',
    changedRef: undefined,
    resolveCalls: 0,
    references: new Set<string>(),
    directCalls: 0,
    searchCalls: 0,
    directRequests: [],
    searchQueries: [],
  };
  const fetchers = new Map<string, RegisteredFetchProvider>();
  const searchers = new Map<string, RegisteredSearchProvider>();
  const baseConfig = {
    keenableEnabled: false,
    exaEnabled: false,
    tavilyEnabled: false,
    firecrawlEnabled: false,
    tinyfishEnabled: false,
    crawl4aiEnabled: false,
    zhihuEnabled: false,
    httpEnabled: true,
    anysearchEnabled: true,
    anysearchFetchEnabled: true,
    anysearchSearchEnabled: options.search === true,
    anysearchNetworkMode: 'host',
    fetchOrder: 'http',
    cleanFetchOrder: 'http',
    fetchMode: 'fast',
    fetchViaHostProxy: false,
    minDirectHtmlChars: 10,
    fetchCacheTtlMs: 600_000,
    fetchCacheMaxEntries: 100,
    searchMode: 'quality',
    qualityMaxEngines: 1,
    officialDocsEnabled: false,
    newsFreshnessEnabled: false,
    enrichEnabled: options.search === true,
    enrichTopN: 1,
    enrichSummaryMinChars: 20,
    enrichSummaryMaxChars: 1_500,
    searchCacheTtlMs: 600_000,
    searchCacheMaxEntries: 100,
    languageRouting: false,
    intentRouting: false,
  };
  const config =
    options.allProviders === true
      ? {
          ...baseConfig,
          keenableEnabled: true,
          exaEnabled: true,
          tavilyEnabled: true,
          firecrawlEnabled: true,
          tinyfishEnabled: true,
          crawl4aiEnabled: true,
          zhihuEnabled: true,
        }
      : baseConfig;
  try {
    delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    delete process.env.ANYSEARCH_API_KEY;
    delete process.env.EXA_API_KEY;
    https.request = ((requestOptions: https.RequestOptions, callback: (message: unknown) => void) => {
      const url = `https://${String(requestOptions.hostname)}${String(requestOptions.path ?? '')}`;
      state.directCalls += 1;
      const requestInfo: DirectRequest = { url, account: state.account, call: state.directCalls };
      state.directRequests.push(requestInfo);
      let destroyed = false;
      let completed = false;
      const errorListeners: Array<(error: unknown) => void> = [];
      const handle: MockRequest = {
        on(event, listener) {
          if (event === 'error') errorListeners.push(listener);
          return handle;
        },
        end() {
          void (async () => {
            try {
              const response = options.direct === undefined ? article(requestInfo) : await options.direct(requestInfo, state);
              if (destroyed || completed) return;
              completed = true;
              const stream = Object.assign(Readable.from([Buffer.from(response.html)]), {
                statusCode: response.statusCode ?? 200,
                headers: { 'content-type': 'text/html; charset=utf-8', ...(response.headers ?? {}) },
              });
              callback(stream);
            } catch (error) {
              if (!destroyed) {
                for (const listener of errorListeners) listener(error);
              }
            }
          })();
        },
        destroy(reason) {
          if (destroyed) return;
          destroyed = true;
          for (const listener of errorListeners) listener(reason ?? new Error('aborted'));
        },
      };
      return handle;
    }) as unknown as typeof https.request;
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== 'https://api.anysearch.com/v1/search') throw new Error('Unexpected outbound request: ' + url);
      const payload = typeof init?.body === 'string' ? (JSON.parse(init.body) as { query?: string }) : {};
      const query = typeof payload.query === 'string' ? payload.query : '';
      state.searchCalls += 1;
      state.searchQueries.push(query);
      const sources =
        options.searchResults === undefined
          ? [{ url: PAGE, title: 'Cache evidence article', snippet: 'short' }]
          : await options.searchResults(query, state);
      return Response.json({ code: 0, data: { results: sources } });
    };
    const resolve = async (reference: unknown) => {
      const name = String(reference);
      state.resolveCalls += 1;
      state.references.add(name);
      const variant = state.changedRef === name ? 'changed' : 'stable';
      return { value: `${state.account}:${name}:${variant}` };
    };
    apply(
      {
        credentials: { resolve },
        get: () => undefined,
        inject: () => undefined,
        logger: () => ({ warn: () => undefined, debug: () => undefined }),
        web: {
          registerFetchProvider: (provider: RegisteredFetchProvider) => fetchers.set(provider.id, provider),
          registerSearchProvider: (provider: RegisteredSearchProvider) => searchers.set(provider.id, provider),
        },
      } as never,
      config as never,
    );
    const fetch = fetchers.get('auto');
    const search = searchers.get('auto');
    if (fetch === undefined || search === undefined) throw new Error('apply did not register auto providers');
    await run({ fetch, search, state });
  } finally {
    https.request = originalHttps;
    globalThis.fetch = originalFetch;
    if (previousPrivate === undefined) delete process.env.DSH_WEB_HTTP_ALLOW_PRIVATE;
    else process.env.DSH_WEB_HTTP_ALLOW_PRIVATE = previousPrivate;
    if (previousAnySearch === undefined) delete process.env.ANYSEARCH_API_KEY;
    else process.env.ANYSEARCH_API_KEY = previousAnySearch;
    if (previousExa === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = previousExa;
  }
}

test.describe('抓取缓存账号切换边界', { platforms: ['node'], tags: ['perf-fetch-cache-account'] }, () => {
  test('缓存启用时同账号命中且跨账号不串', { tags: ['good'] }, async () => {
    await withHost({}, async ({ fetch, state }) => {
      const firstA = await fetch.fetch({ url: PAGE });
      assert.match(firstA.body.content, /account-A:1/u);
      const secondA = await fetch.fetch({ url: PAGE });
      assert.deepEqual(secondA, firstA);
      assert.equal(state.directCalls, 1);
      state.account = 'account-B';
      const firstB = await fetch.fetch({ url: PAGE });
      assert.match(firstB.body.content, /account-B:2/u);
      assert.notDeepEqual(firstB, firstA);
      const secondB = await fetch.fetch({ url: PAGE });
      assert.deepEqual(secondB, firstB);
      assert.equal(state.directCalls, 2);
    });
  });

  test('缓存绕过时零凭据解析且不读取或覆盖公开缓存', { tags: ['smoke', 'good'] }, async () => {
    await withHost({}, async ({ fetch, state }) => {
      const firstA = await fetch.fetch({ url: PAGE });
      assert.match(firstA.body.content, /account-A:1/u);
      const resolvesBefore = state.resolveCalls;
      const bypass = await fetch.fetch({ url: BYPASS });
      assert.match(bypass.body.content, /account-A:2/u);
      assert.equal(state.resolveCalls, resolvesBefore);
      assert.equal(state.directCalls, 2);
      const cachedA = await fetch.fetch({ url: PAGE });
      assert.deepEqual(cachedA, firstA);
      assert.equal(state.directCalls, 2);
      state.account = 'account-B';
      const firstB = await fetch.fetch({ url: PAGE });
      assert.match(firstB.body.content, /account-B:3/u);
      assert.notEqual(firstB.body.content, firstA.body.content);
      assert.deepEqual(await fetch.fetch({ url: PAGE }), firstB);
      assert.equal(state.directCalls, 3);
    });
  });

  test('公开读取与绕过读取交替时不回写旧命名空间', { tags: ['good'] }, async () => {
    await withHost({ search: true }, async ({ fetch, search, state }) => {
      const firstPublic = await fetch.fetch({ url: PAGE });
      assert.match(firstPublic.body.content, /account-A:1/u);
      const publicSearch = await search.search({ query: PUBLIC_QUERY, maxResults: 1 });
      assert.match(publicSearch.sources[0]?.summary ?? '', /account-A:1/u);
      assert.equal(state.directCalls, 1);
      for (let cycle = 0; cycle < 3; cycle += 1) {
        const sensitive = await search.search({ query: `${SENSITIVE_QUERY} ${cycle}`, maxResults: 1 });
        assert.match(sensitive.sources[0]?.summary ?? '', new RegExp(`account-A:${cycle + 2}`, 'u'));
        const cached = await fetch.fetch({ url: PAGE });
        assert.match(cached.body.content, /account-A:1/u);
      }
      assert.equal(state.directCalls, 4);
    });
  });

  test('运行中切换账号与取消不污染恢复后的缓存', { tags: ['good'] }, async () => {
    const startedA = deferred();
    const releaseA = deferred();
    const startedB = deferred();
    const releaseB = deferred();
    const startedCancel = deferred();
    const releaseCancel = deferred();
    await withHost(
      {
        direct: async (request) => {
          if (request.call === 1) {
            startedA.resolve();
            await releaseA.promise;
          }
          if (request.call === 2) {
            startedB.resolve();
            await releaseB.promise;
          }
          if (request.call === 3) {
            startedCancel.resolve();
            await releaseCancel.promise;
          }
          return article(request);
        },
      },
      async ({ fetch, state }) => {
        const pendingA = fetch.fetch({ url: PAGE });
        await startedA.promise;
        state.account = 'account-B';
        const pendingB = fetch.fetch({ url: PAGE });
        await startedB.promise;
        releaseB.resolve();
        const resultB = await pendingB;
        assert.match(resultB.body.content, /account-B:2/u);
        releaseA.resolve();
        const resultA = await pendingA;
        assert.match(resultA.body.content, /account-A:1/u);
        state.account = 'account-A';
        assert.deepEqual(await fetch.fetch({ url: PAGE }), resultA);
        state.account = 'account-B';
        assert.deepEqual(await fetch.fetch({ url: PAGE }), resultB);
        assert.equal(state.directCalls, 2);

        state.account = 'account-C';
        const controller = new AbortController();
        const aborted = fetch.fetch({ url: ABORTED }, controller.signal);
        await startedCancel.promise;
        controller.abort(new Error('stop fetch'));
        await assert.rejects(aborted, { code: 'WEB_ABORTED' });
        releaseCancel.resolve();
        const freshC = await fetch.fetch({ url: ABORTED });
        assert.match(freshC.body.content, /account-C:4/u);
        state.account = 'account-D';
        const freshD = await fetch.fetch({ url: ABORTED });
        assert.match(freshD.body.content, /account-D:5/u);
        assert.deepEqual(await fetch.fetch({ url: ABORTED }), freshD);
        assert.equal(state.directCalls, 5);
      },
    );
  });

  test('六十四个槽位的账号集合参与隔离且绕过时不解析', { tags: ['good'] }, async () => {
    await withHost({ allProviders: true }, async ({ fetch, state }) => {
      const first = await fetch.fetch({ url: PAGE });
      assert.match(first.body.content, /account-A:1/u);
      assert.equal(state.references.size, 64);
      assert.equal(state.resolveCalls, 64);
      assert.equal(state.directCalls, 1);
      const resolvesBefore = state.resolveCalls;
      const bypass = await fetch.fetch({ url: BYPASS });
      assert.match(bypass.body.content, /account-A:2/u);
      assert.equal(state.resolveCalls, resolvesBefore);
      assert.equal(state.directCalls, 2);
      state.changedRef = 'ANYSEARCH_API_KEY_8';
      const changed = await fetch.fetch({ url: PAGE });
      assert.match(changed.body.content, /account-A:3/u);
      assert.deepEqual(await fetch.fetch({ url: PAGE }), changed);
      assert.equal(state.directCalls, 3);
    });
  });

  test('绕过请求在公开读取完成后才返回也不能写入公开命名空间', async () => {
    const bypassStarted = deferred();
    const releaseBypass = deferred();
    await withHost(
      {
        search: true,
        direct: async (request) => {
          if (request.call === 1) {
            bypassStarted.resolve();
            await releaseBypass.promise;
          }
          return article(request);
        },
      },
      async ({ fetch, search, state }) => {
        const pendingSearch = search.search({ query: SENSITIVE_QUERY, maxResults: 1 });
        await bypassStarted.promise;
        const publicResult = await fetch.fetch({ url: PAGE });
        assert.match(publicResult.body.content, /account-A:2/u);
        releaseBypass.resolve();
        const sensitive = await pendingSearch;
        assert.match(sensitive.sources[0]?.summary ?? '', /account-A:1/u);
        assert.deepEqual(await fetch.fetch({ url: PAGE }), publicResult);
        assert.equal(state.directCalls, 2);
      },
    );
  });
});
