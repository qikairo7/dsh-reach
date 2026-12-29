import assert from 'node:assert/strict';
import https from 'node:https';
import { Readable } from 'node:stream';
import { Context } from '@deepseek-ai/cordis';
import type { WebFetchProvider, WebSearchProvider } from '@deepseek-ai/dsh-web/types';
import { expect, test } from 'e2e';
import { apply, Config } from '../src/index.ts';

const PAGE_URL = 'https://203.0.113.42/enrichment-cache';
const ENRICHMENT_MARKER = 'enrichment-marker';
const OTHER_PAGE_TEXT =
  `A different version discusses TypeScript compiler options and module resolution reference without ${ENRICHMENT_MARKER}. ` +
  'Compiler options configure strict checking, module targets, libraries, and declaration output. '.repeat(8) +
  'Module resolution determines how TypeScript connects imports to source files and package declarations. '.repeat(8);
const PAGE_TEXT =
  `TypeScript compiler options guide. ${ENRICHMENT_MARKER} TypeScript module resolution reference. ` +
  'Compiler options configure strict checking, module targets, libraries, and declaration output. '.repeat(8) +
  'Module resolution determines how TypeScript connects imports to source files and package declarations. '.repeat(8) +
  'The guide explains configuration inheritance and path mapping. The reference documents node and bundler resolution strategies. '.repeat(
    2,
  ) +
  'Public documentation remains deterministic for enrichment and cache verification.';

const CONFIG = {
  searchMode: 'quality',
  qualityMaxEngines: 1,
  languageRouting: false,
  officialDocsEnabled: false,
  newsFreshnessEnabled: false,
  anysearchEnabled: true,
  anysearchApiKeyEnv: 'DSH_E2E_HOST_ENRICHMENT_ANYSEARCH_API_KEY',
  keenableEnabled: false,
  exaEnabled: false,
  tavilyEnabled: false,
  firecrawlEnabled: false,
  tinyfishEnabled: false,
  crawl4aiEnabled: false,
  zhihuEnabled: false,
  httpEnabled: true,
  fetchOrder: 'http',
  cleanFetchOrder: 'http',
  fetchMode: 'fast',
  enrichEnabled: true,
  enrichTopN: 1,
  enrichSummaryMinChars: 800,
  enrichSummaryMaxChars: 1_500,
  searchCacheTtlMs: 600_000,
  fetchCacheTtlMs: 600_000,
  fetchCacheMaxEntries: 100,
} as const;

async function withHost(
  run: (host: { search: WebSearchProvider; fetch: WebFetchProvider; bus: Context; logs: string[] }) => Promise<void>,
  options: Record<string, unknown> = {},
) {
  const bus = new Context();
  const logs: string[] = [];
  const searchProviders: WebSearchProvider[] = [];
  const fetchProviders: WebFetchProvider[] = [];
  apply(
    {
      on: bus.on.bind(bus),
      credentials: { resolve: async () => undefined },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ warn: () => undefined, debug: (line: string) => logs.push(line) }),
      web: {
        registerSearchProvider: (provider: WebSearchProvider) => searchProviders.push(provider),
        registerFetchProvider: (provider: WebFetchProvider) => fetchProviders.push(provider),
      },
    } as never,
    Config({ ...CONFIG, ...options }) as never,
  );
  const search = searchProviders.findLast((provider) => provider.id === 'auto');
  const fetch = fetchProviders.findLast((provider) => provider.id === 'auto');
  if (search === undefined || fetch === undefined) throw new Error('apply did not register auto search and fetch providers');
  await run({ search, fetch, bus, logs });
}

function installNetworkFixture(
  pageUrl = PAGE_URL,
  pageText: string | (() => string) = PAGE_TEXT,
  statusCode = 200,
  headers: Record<string, string> = {},
) {
  const originalFetch = globalThis.fetch;
  const originalRequest = https.request;
  const requestedUrls: string[] = [];
  let searchRequests = 0;
  const redirects = new Map<string, string>();
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== 'https://api.anysearch.com/v1/search') throw new Error(`Unexpected mocked request: ${url}`);
    if (new Headers(init?.headers).has('authorization')) throw new Error('Search request unexpectedly carried authorization');
    searchRequests += 1;
    return Response.json({
      code: 0,
      data: { results: [{ url: pageUrl, title: 'TypeScript documentation', snippet: 'Short search excerpt.' }] },
    });
  };
  https.request = ((options: https.RequestOptions, callback: (message: unknown) => void) => {
    requestedUrls.push(String(options.path));
    const path = String(options.path);
    const redirect = redirects.get(path);
    const content = typeof pageText === 'function' ? pageText() : pageText;
    const stream = Object.assign(
      Readable.from([Buffer.from(`<html><body><main>${redirect === undefined ? content : ''}</main></body></html>`)]),
      {
        statusCode: redirect === undefined ? statusCode : 302,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          ...headers,
          ...(redirect === undefined ? {} : { location: redirect }),
        },
      },
    );
    queueMicrotask(() => callback(stream));
    const request = {
      on() {
        return request;
      },
      end: () => undefined,
    };
    return request;
  }) as unknown as typeof https.request;
  return {
    requestedUrls,
    redirects,
    get searchRequests() {
      return searchRequests;
    },
    restore() {
      globalThis.fetch = originalFetch;
      https.request = originalRequest;
    },
  };
}

function turnTools(bus: Context, logs: string[]) {
  const session = {};
  const event = (type: string, turn: number) => bus.emit('session/event' as never, session as never, { type, data: { turn } } as never);
  function execute<T>(name: string, next: () => Promise<T>) {
    return bus.waterfall('tools/execute' as never, { name, agent: { session } } as never, next as never) as Promise<T>;
  }
  const stats = () =>
    logs.filter((line) => line.startsWith('web turn ')).map((line) => JSON.parse(line.slice(9)) as Record<string, unknown>);
  return { event, execute, stats };
}

test.describe('公开入口的增强抓取缓存', { platforms: ['node'], tags: ['cache', 'search'] }, () => {
  test('动态页直连后向云端提取一次，重复读取仅命中缓存，额外请求与真实调用一致', async () => {
    const network = installNetworkFixture(PAGE_URL, '<div id="root"></div><script src="/app.js"></script>');
    const calls: string[] = [];
    globalThis.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push(url);
      assert.equal(url, 'https://api.anysearch.com/v1/extract');
      assert.ok(!new Headers(init?.headers).has('authorization'));
      return Response.json({ code: 0, data: { url: PAGE_URL, title: 'Rendered page', content: PAGE_TEXT } });
    };
    try {
      await withHost(
        async ({ fetch, bus, logs }) => {
          const { event, execute, stats } = turnTools(bus, logs);
          event('turn/start', 1);
          for (let i = 0; i < 2; i++) {
            const page = await execute('web_fetch', () => fetch.fetch({ url: PAGE_URL }));
            assert.ok(page.body.content.includes(ENRICHMENT_MARKER));
          }
          event('turn/end', 1);
          assert.deepEqual(network.requestedUrls, ['/enrichment-cache']);
          assert.deepEqual(calls, ['https://api.anysearch.com/v1/extract']);
          const [turn] = stats();
          assert.deepEqual(turn.fetchRequests, { zero: 1, one: 0, multiple: 1, extra: 1 });
          assert.deepEqual(turn.extraRequests, { redirects: 0, toCloud: 1, toDirect: 0, switchedSource: 0, sameSource: 0 });
        },
        { fetchOrder: 'http,anysearch', anysearchFetchEnabled: true, anysearchNetworkMode: 'host' },
      );
    } finally {
      network.restore();
    }
  });

  test('并发抓取按调用分别统计重定向和缓存命中，嵌套搜索的增强请求不计入抓取', async () => {
    const network = installNetworkFixture();
    network.redirects.set('/start', '/middle');
    network.redirects.set('/middle', '/final');
    try {
      await withHost(async ({ search, fetch, bus, logs }) => {
        const { event, execute, stats } = turnTools(bus, logs);
        const read = (url: string) => execute('web_fetch', () => fetch.fetch({ url }));
        event('turn/start', 1);
        await execute('web_fetch', async () => {
          await Promise.all([read(new URL('/start', PAGE_URL).href), read(PAGE_URL + '?token=fixture')]);
          await execute('web_search', () => search.search({ query: 'TypeScript compiler options guide', maxResults: 1 }));
          return fetch.fetch({ url: PAGE_URL });
        });
        event('turn/end', 1);
        assert.deepEqual(network.requestedUrls.sort(), [
          '/enrichment-cache',
          '/enrichment-cache?token=fixture',
          '/final',
          '/middle',
          '/start',
        ]);
        const [turn] = stats();
        assert.deepEqual([turn.searches, turn.fetches, turn.sourceRequests, turn.directRequests, turn.cacheHits], [1, 3, 1, 5, 1]);
        assert.deepEqual(turn.fetchRequests, { zero: 1, one: 1, multiple: 1, extra: 2 });
        assert.deepEqual(turn.extraRequests, { redirects: 2, toCloud: 0, toDirect: 0, switchedSource: 0, sameSource: 0 });
        assert.doesNotMatch(
          JSON.stringify(turn),
          /https?:|token=fixture|enrichment-marker|enrichment-cache|compiler options|[a-f0-9]{64}/u,
        );
        event('turn/start', 2);
        await read(PAGE_URL);
        event('turn/end', 2);
        const cached = stats()[1];
        assert.deepEqual(network.requestedUrls.length, 5);
        assert.deepEqual([cached.fetches, cached.sourceRequests, cached.directRequests, cached.cacheHits], [1, 0, 0, 1]);
        assert.deepEqual(cached.fetchRequests, { zero: 1, one: 0, multiple: 0, extra: 0 });
      });
    } finally {
      network.restore();
    }
  });

  test('同轮区分同址重读与不同地址的相同正文，保留独立出处且不跨轮累计', async () => {
    for (const policy of ['public', 'no-store']) {
      const network = installNetworkFixture(PAGE_URL, PAGE_TEXT, 200, { 'cache-control': policy });
      try {
        await withHost(async ({ fetch, bus, logs }) => {
          const session = {};
          const event = (type: string, turn: number) =>
            bus.emit('session/event' as never, session as never, { type, data: { turn } } as never);
          const read = (url: string) =>
            bus.waterfall(
              'tools/execute' as never,
              { name: 'web_fetch', agent: { session } } as never,
              (() => fetch.fetch({ url })) as never,
            ) as ReturnType<typeof fetch.fetch>;
          event('turn/start', 1);
          const copy = PAGE_URL + '-copy';
          let delivered = 0;
          let repeated = 0;
          for (const url of [PAGE_URL, PAGE_URL, copy, copy, PAGE_URL + '?token=fixture']) {
            const result = await read(url);
            if (delivered && !url.includes('?')) repeated += result.body.content.length;
            delivered += result.body.content.length;
            assert.equal(result.url, url);
            assert.ok(result.body.content.includes(ENRICHMENT_MARKER));
          }
          event('turn/end', 1);
          assert.equal(network.requestedUrls.length, policy === 'public' ? 3 : 5);
          event('turn/start', 2);
          await read(copy);
          event('turn/end', 2);
          const turns = logs.filter((line) => line.startsWith('web turn ')).map((line) => JSON.parse(line.slice(9)));
          assert.equal(turns[0].sameUrlBodyRepeats, policy === 'public' ? 2 : 0);
          assert.equal(turns[0].otherUrlBodyRepeats, policy === 'public' ? 1 : 0);
          assert.equal(turns[0].deliveredChars, delivered);
          expect(turns[0]).toMatchObject({
            deliveredCharsByKind: { page: delivered, section: 0, overview: 0, preview: 0 },
            truncatedByKind: { page: 0, section: 0, overview: 0, preview: 0 },
            repeatedDeliveryUrls: policy === 'public' ? 2 : 0,
          });
          assert.equal(turns[0].repeatedBodyChars, policy === 'public' ? repeated : 0);
          assert.equal(turns[0].distinctBodies, policy === 'public' ? 1 : 0);
          assert.equal(turns[1].repeatedBodyChars, 0);
          assert.equal(turns[1].sameUrlBodyRepeats, 0);
          assert.equal(turns[1].otherUrlBodyRepeats, 0);
          assert.doesNotMatch(JSON.stringify(turns), /enrichment-marker|enrichment-cache|token=fixture|[a-f0-9]{64}/u);
        });
      } finally {
        network.restore();
      }
    }
  });

  test('整页目录与章节分开计量，禁存和过期响应只累计交付量', async () => {
    const manual = Array.from(
      { length: 40 },
      (_, i) => '<h2 id="part' + i + '"><a href="#part' + i + '">Part ' + i + '</a></h2><p>' + PAGE_TEXT.repeat(4) + '</p>',
    ).join('');
    const policies: Record<string, string>[] = [{ 'set-cookie': 'theme=light' }, { 'cache-control': 'max-age=30', age: '60' }];
    for (const headers of policies) {
      const network = installNetworkFixture(PAGE_URL, manual, 200, headers);
      try {
        await withHost(async ({ fetch, bus, logs }) => {
          const session = {};
          const event = (type: string) => bus.emit('session/event' as never, session as never, { type, data: { turn: 1 } } as never);
          const read = (suffix: string) =>
            bus.waterfall(
              'tools/execute' as never,
              { name: 'web_fetch', agent: { session } } as never,
              (() => fetch.fetch({ url: PAGE_URL + suffix })) as never,
            ) as ReturnType<typeof fetch.fetch>;
          event('turn/start');
          const overview = await read('');
          expect(overview.body.content).toContain(PAGE_URL + '#part39');
          const first = await read('#part1');
          const again = await read('#part1');
          const preview = await read('#absent');
          const page = await read('?token=fixture');
          event('turn/end');
          const line = logs.find((entry) => entry.startsWith('web turn '));
          assert.ok(line);
          const chars = {
            page: page.body.content.length,
            section: first.body.content.length + again.body.content.length,
            overview: overview.body.content.length,
            preview: preview.body.content.length,
          };
          expect(JSON.parse(line.slice(9))).toMatchObject({
            deliveries: { page: 1, section: 2, overview: 1, preview: 1, failed: 0 },
            deliveredChars: chars.page + chars.section + chars.overview + chars.preview,
            deliveredCharsByKind: chars,
            truncatedByKind: { page: 1, section: 0, overview: 1, preview: 1 },
            repeatedDeliveryUrls: 0,
            distinctSections: 0,
            additionalSections: 0,
            repeatedSections: 0,
          });
          assert.doesNotMatch(line, /https?:|enrichment-marker|part39|token=fixture|theme=light|[a-f0-9]{64}/u);
        });
      } finally {
        network.restore();
      }
    }
  });

  test('未命中的锚点不驱逐同轮有效的手册，禁存响应仍按次下载', async () => {
    for (const policy of ['public', 'no-store']) {
      const network = installNetworkFixture(
        PAGE_URL,
        '<h2>Guide</h2><h3>Read<a id=read href=#read>#</a></h3><p>Read safely.</p>' +
          '<h3>Write<a id=write href=#write>#</a></h3><p>Write once.</p>',
        200,
        { 'cache-control': policy },
      );
      try {
        await withHost(async ({ fetch, bus }) => {
          const session = {};
          bus.emit('session/event' as never, session as never, { type: 'turn/start', data: { turn: 1 } } as never);
          const read = (id: string) =>
            bus.waterfall(
              'tools/execute' as never,
              { name: 'web_fetch', agent: { session } } as never,
              (() => fetch.fetch({ url: PAGE_URL + id })) as never,
            ) as ReturnType<typeof fetch.fetch>;
          assert.match((await read('#read')).body.content, /Read safely/u);
          assert.equal((await read('#read.2')).url, PAGE_URL);
          const write = await read('#write');
          assert.match(write.body.content, /Write once/u);
          assert.doesNotMatch(write.body.content, /Read safely/u);
          assert.equal(network.requestedUrls.length, policy === 'public' ? 1 : 3);
          const before = network.requestedUrls.length;
          assert.equal((await read('#unknown')).url, PAGE_URL);
          assert.equal(network.requestedUrls.length, before + 1);
          assert.match((await read('#read')).body.content, /Read safely/u);
          assert.equal(network.requestedUrls.length - before, policy === 'public' ? 1 : 2);
          bus.emit('session/disposed' as never, session as never);
        });
      } finally {
        network.restore();
      }
    }
  });

  test('区分搜索线索与本轮实际交付，未定位的纯文本预览不保留请求锚点', async () => {
    const manual =
      '<h2 id="guide">Guide</h2><h3 id="first">First</h3><p>' + PAGE_TEXT.repeat(36) + '</p><h3 id="second">Second</h3><p>Read this.</p>';
    for (const [body, type, status] of [
      [PAGE_TEXT, 'text/plain', 200],
      [manual, 'text/html', 200],
      [PAGE_TEXT, 'text/plain', 404],
    ] as const) {
      const network = installNetworkFixture(PAGE_URL, body, status, { 'content-type': type });
      try {
        await withHost(async ({ search, fetch, bus, logs }) => {
          const { event, execute, stats } = turnTools(bus, logs);
          const read = (fragment: string) => execute('web_fetch', () => fetch.fetch({ url: PAGE_URL + fragment }));
          event('turn/start', 1);
          if (status === 404) {
            const error: unknown = await read('').catch((cause: unknown) => cause);
            expect(String(error)).toContain('HTTP 404');
            event('turn/end', 1);
            expect(stats()[0]).toMatchObject({ deliveries: { page: 0, section: 0, overview: 0, preview: 0, failed: 1 } });
            assert.deepEqual(stats()[0].fetchRequests, { zero: 0, one: 1, multiple: 0, extra: 0 });
            expect(stats()[0]).toMatchObject({
              deliveredCharsByKind: { page: 0, section: 0, overview: 0, preview: 0 },
              truncatedByKind: { page: 0, section: 0, overview: 0, preview: 0 },
            });
            return;
          }
          const preview = await read('#absent');
          expect(preview.url).toBe(PAGE_URL);
          if (type === 'text/html') {
            const overview = await read('#guide');
            const section = await read('#second');
            expect(overview.body.content).toContain(PAGE_URL + '#second');
            expect(section.body.content).toContain('Read this.');
            event('turn/end', 1);
            expect(stats()[0]).toMatchObject({ deliveries: { page: 0, section: 1, overview: 1, preview: 1, failed: 0 } });
            expect(stats()[0]).toMatchObject({
              deliveredCharsByKind: {
                page: 0,
                section: section.body.content.length,
                overview: overview.body.content.length,
                preview: preview.body.content.length,
              },
              truncatedByKind: { page: 0, section: 0, overview: 1, preview: 1 },
              distinctSections: 1,
              additionalSections: 0,
              repeatedSections: 0,
            });
            event('turn/start', 2);
            for (const suffix of ['#second', '#first', '#second', '#%73econd', '-copy#second']) await read(suffix);
            event('turn/end', 2);
            expect(stats()[1]).toMatchObject({
              deliveries: { section: 5 },
              repeatedUrls: 1,
              repeatedDeliveryUrls: 1,
              distinctSections: 3,
              additionalSections: 1,
              repeatedSections: 2,
            });
            assert.doesNotMatch(JSON.stringify(stats()), /https?:|enrichment-marker|#second|Read this|[a-f0-9]{64}/u);
            return;
          }
          expect(preview.body.content).toContain(ENRICHMENT_MARKER);
          const discover = () =>
            execute('web_search', () => search.search({ query: 'TypeScript compiler options module resolution reference', maxResults: 1 }));
          await discover();
          event('turn/end', 1);
          expect(stats()[0]).toMatchObject({
            publicLinks: 1,
            fetchedLinks: 0,
            deliveries: { page: 0, section: 0, overview: 0, preview: 1, failed: 0 },
          });
          event('turn/start', 2);
          await read('');
          await discover();
          await read('');
          event('turn/end', 2);
          expect(stats()[1]).toMatchObject({
            publicLinks: 1,
            fetchedLinks: 1,
            deliveries: { page: 2, section: 0, overview: 0, preview: 0, failed: 0 },
          });
          expect(logs.join('')).not.toContain('absent');
        });
      } finally {
        network.restore();
      }
    }
  });

  test('整页命中后同轮读取表格和章节无需再下载，未读整页的另一轮仍需请求', async () => {
    const network = installNetworkFixture(
      PAGE_URL,
      '<article><p>' +
        PAGE_TEXT +
        '</p><section id="scores"><h2>Results</h2><figure id="trial"><figcaption>Trial</figcaption>' +
        '<table><tr><td>41.8</td></tr></table></figure>' +
        Array.from({ length: 52 }, (_, i) => `<div id="note${i}"><p id="line${i}">Sample ${i}.</p></div>`).join('') +
        '<div id="notes.p2"><p id="notes.p2.1">Text gives 41.0.</p></div></section></article>',
    );
    try {
      await withHost(async ({ fetch, bus }) => {
        const session = {};
        const event = (type: string, turn: number) =>
          bus.emit('session/event' as never, session as never, { type, data: { turn } } as never);
        const read = (fragment: string) =>
          bus.waterfall(
            'tools/execute' as never,
            { name: 'web_fetch', agent: { session } } as never,
            (() => fetch.fetch({ url: PAGE_URL + fragment })) as never,
          ) as ReturnType<typeof fetch.fetch>;
        await fetch.fetch({ url: PAGE_URL });
        event('turn/start', 1);
        expect((await read('')).body.content).toContain('41.8');
        expect(network.requestedUrls).toHaveLength(1);
        const table = await read('#trial');
        expect(table.url).toBe(PAGE_URL + '#trial');
        expect(table.body.content).toContain('41.8');
        expect(table.body.content).not.toMatch(/41\.0|Results/u);
        const section = await read('#scores');
        expect(section.body.content).toContain('41.0');
        expect(section.body.content).not.toContain(ENRICHMENT_MARKER);
        expect((await read('#notes.p2')).body.content).toBe('Text gives 41.0.');
        expect((await read('#notes.p2.1')).body.content).toBe('Text gives 41.0.');
        expect((await read('')).body.content).toContain('41.8');
        event('turn/end', 1);
        expect(network.requestedUrls).toHaveLength(1);
        event('turn/start', 2);
        await read('#trial');
        event('turn/end', 2);
        expect(network.requestedUrls).toHaveLength(2);
      });
    } finally {
      network.restore();
    }
  });

  test('禁止缓存或已过期的 HTTP 整页不进入公共缓存', async () => {
    const cases: Record<string, string>[] = [
      { 'cache-control': 'private' },
      { 'cache-control': 'no-store' },
      { 'cache-control': 'no-cache' },
      { 'set-cookie': 'theme=light' },
      { vary: '*' },
      { 'cache-control': 'max-age=30', age: '30' },
    ];
    for (const headers of cases) {
      const network = installNetworkFixture(PAGE_URL, PAGE_TEXT, 200, headers);
      try {
        await withHost(async ({ fetch }) => {
          await fetch.fetch({ url: PAGE_URL });
          await fetch.fetch({ url: PAGE_URL });
          expect(network.requestedUrls, JSON.stringify(headers)).toHaveLength(2);
          await Promise.all([fetch.fetch({ url: PAGE_URL }), fetch.fetch({ url: PAGE_URL })]);
          expect(network.requestedUrls, JSON.stringify(headers)).toHaveLength(4);
        });
      } finally {
        network.restore();
      }
    }
  });

  test('两个公开查询并行增强同一页面后，显式读取该页只抓取一次', async () => {
    const network = installNetworkFixture();
    try {
      await withHost(async ({ search, fetch }) => {
        const queries = ['TypeScript compiler options guide', 'TypeScript module resolution reference'];
        const results = await Promise.all(queries.map((query) => search.search({ query, maxResults: 1 })));
        for (const result of results) {
          expect(result.sources.map((source) => source.url)).toEqual([PAGE_URL]);
          expect(result.sources[0]?.summary).toContain(ENRICHMENT_MARKER);
          expect(result.sources[0]?.summary?.length).toBeGreaterThanOrEqual(800);
        }
        const result = await fetch.fetch({ url: PAGE_URL });
        expect(result.statusCode).toBe(200);
        expect(result.body.content).toContain(ENRICHMENT_MARKER);
        expect(network.searchRequests).toBe(2);
        expect(network.requestedUrls).toEqual(['/enrichment-cache']);
      });
    } finally {
      network.restore();
    }
  });

  test('公开搜索预热后，带 token 的抓取每次独立下载，随后读取公开页面仍命中缓存', async () => {
    const network = installNetworkFixture();
    try {
      await withHost(async ({ search, fetch }) => {
        const result = await search.search({ query: 'TypeScript compiler options guide', maxResults: 1 });
        assert.ok(result.sources[0]?.summary?.includes(ENRICHMENT_MARKER));
        assert.deepEqual(network.requestedUrls, ['/enrichment-cache']);
        const url = PAGE_URL + '?token=fixture';
        for (let i = 0; i < 2; i += 1) {
          const page = await fetch.fetch({ url });
          assert.ok(page.body.content.includes(ENRICHMENT_MARKER));
        }
        const page = await fetch.fetch({ url: PAGE_URL });
        assert.equal(page.url, PAGE_URL);
        assert.ok(page.body.content.includes(ENRICHMENT_MARKER));
        assert.deepEqual(network.requestedUrls, [
          '/enrichment-cache',
          '/enrichment-cache?token=fixture',
          '/enrichment-cache?token=fixture',
        ]);
      });
    } finally {
      network.restore();
    }
  });

  test('敏感查询增强同一网址时独立下载，不读取或覆盖已缓存的公开正文', async () => {
    let text = PAGE_TEXT;
    const network = installNetworkFixture(PAGE_URL, () => text);
    try {
      await withHost(async ({ search, fetch }) => {
        const first = await fetch.fetch({ url: PAGE_URL });
        assert.ok(first.body.content.includes(ENRICHMENT_MARKER));
        text = PAGE_TEXT.replace(ENRICHMENT_MARKER, 'private-marker');
        const result = await search.search({ query: 'TypeScript compiler options api_key=private-value', maxResults: 1 });
        assert.ok(result.sources[0]?.summary?.includes('private-marker'));
        assert.deepEqual(network.requestedUrls, ['/enrichment-cache', '/enrichment-cache']);
        const page = await fetch.fetch({ url: PAGE_URL });
        assert.equal(page.body.content, first.body.content);
        assert.ok(!page.body.content.includes('private-marker'));
        assert.deepEqual(network.requestedUrls, ['/enrichment-cache', '/enrichment-cache']);
      });
    } finally {
      network.restore();
    }
  });

  test('敏感查询不为后续的公开抓取预热缓存', async () => {
    const network = installNetworkFixture();
    try {
      await withHost(async ({ search, fetch }) => {
        const result = await search.search({ query: 'TypeScript compiler options api_key=private-value', maxResults: 1 });
        expect(result.sources[0]?.summary).toContain(ENRICHMENT_MARKER);
        await fetch.fetch({ url: PAGE_URL });
        expect(network.requestedUrls).toEqual(['/enrichment-cache', '/enrichment-cache']);
      });
    } finally {
      network.restore();
    }
  });

  test('未定位的章节不以请求片段标注整页，也不把整页写进该章节的搜索摘要', async () => {
    const missing = PAGE_URL + '#missing';
    const network = installNetworkFixture(missing);
    try {
      await withHost(async ({ search, fetch }) => {
        const result = await fetch.fetch({ url: missing });
        expect(result.url).toBe(PAGE_URL);
        expect(result.body.content).toContain(ENRICHMENT_MARKER);
        const found = await search.search({ query: 'TypeScript compiler options module resolution reference', maxResults: 1 });
        expect(found.sources[0]?.summary).toBe('Short search excerpt.');
        expect(found.sources[0]?.url).toBe(missing);
      });
    } finally {
      network.restore();
    }
  });

  test('增强读取返回 400 时保留候选摘要', async () => {
    const network = installNetworkFixture(PAGE_URL, OTHER_PAGE_TEXT, 400);
    try {
      await withHost(async ({ search }) => {
        const result = await search.search({ query: 'TypeScript compiler options module resolution reference', maxResults: 1 });
        expect(result.sources.map((source) => source.url)).toEqual([PAGE_URL]);
        expect(result.sources[0]?.summary).toBe('Short search excerpt.');
        expect(result.sources[0]?.summary).not.toContain(ENRICHMENT_MARKER);
        expect(network.requestedUrls).toEqual(['/enrichment-cache']);
      });
    } finally {
      network.restore();
    }
  });

  test('增强读取跳转到其他版本时保留候选摘要，正常页面仍可增强', async () => {
    const redirected = installNetworkFixture(PAGE_URL, OTHER_PAGE_TEXT);
    redirected.redirects.set('/enrichment-cache', '/other-version');
    try {
      await withHost(async ({ search }) => {
        const result = await search.search({ query: 'TypeScript compiler options module resolution reference', maxResults: 1 });
        expect(result.sources.map((source) => source.url)).toEqual([PAGE_URL]);
        expect(result.sources[0]?.summary).toBe('Short search excerpt.');
        expect(result.sources[0]?.summary).not.toContain(ENRICHMENT_MARKER);
        expect(redirected.requestedUrls).toEqual(['/enrichment-cache', '/other-version']);
      });
    } finally {
      redirected.restore();
    }
    const normalNetwork = installNetworkFixture();
    try {
      await withHost(async ({ search }) => {
        const normalResult = await search.search({ query: 'TypeScript compiler options module resolution reference', maxResults: 1 });
        expect(normalResult.sources[0]?.summary).toContain(ENRICHMENT_MARKER);
        expect(normalResult.sources[0]?.summary?.length).toBeGreaterThanOrEqual(800);
        expect(normalNetwork.requestedUrls).toEqual(['/enrichment-cache']);
      });
    } finally {
      normalNetwork.restore();
    }
  });

  test('公开查询返回含令牌的网址时，每次增强都独立读取', async () => {
    const network = installNetworkFixture(`${PAGE_URL}?token=private-value`);
    try {
      await withHost(async ({ search }) => {
        for (const query of ['TypeScript compiler options', 'TypeScript module resolution']) {
          const result = await search.search({ query, maxResults: 1 });
          expect(result.sources[0]?.summary).toContain(ENRICHMENT_MARKER);
        }
        expect(network.requestedUrls).toEqual(['/enrichment-cache?token=private-value', '/enrichment-cache?token=private-value']);
      });
    } finally {
      network.restore();
    }
  });
});
