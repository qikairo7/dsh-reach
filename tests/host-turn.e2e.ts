import assert from 'node:assert/strict';
import https from 'node:https';
import { Readable } from 'node:stream';
import { Context } from '@deepseek-ai/cordis';
import type { WebFetchProvider, WebSearchProvider } from '@deepseek-ai/dsh-web/types';
import { expect, test } from 'e2e';
import { apply, Config } from '../src/index.ts';

const base = 'https://203.0.113.42/';

function host(withUsage = false, hold?: { started: () => void; release: Promise<void> }) {
  const bus = new Context();
  const logs: string[] = [];
  const requests: string[] = [];
  const searches: WebSearchProvider[] = [];
  const fetches: WebFetchProvider[] = [];
  const config = Config({
    anysearchEnabled: true,
    anysearchApiKeyEnv: 'DSH_TURN_FIXTURE',
    keenableEnabled: false,
    exaEnabled: withUsage,
    exaApiKeyEnv: 'DSH_TURN_EXA',
    tavilyEnabled: false,
    firecrawlEnabled: withUsage,
    firecrawlApiKeyEnv: 'DSH_TURN_FIRECRAWL',
    tinyfishEnabled: false,
    crawl4aiEnabled: false,
    zhihuEnabled: false,
    httpEnabled: true,
    fetchMode: 'fast',
    fetchOrder: 'http',
    cleanFetchOrder: 'http',
    enrichEnabled: false,
    searchMode: 'auto',
    defaultSearchOrder: 'anysearch',
    languageRouting: false,
  });
  apply(
    {
      on: bus.on.bind(bus),
      credentials: { resolve: async () => (withUsage ? { value: 'fixture-only' } : undefined) },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ debug: (line: string) => logs.push(line), warn: () => undefined }),
      web: {
        registerFetchProvider: (provider: WebFetchProvider) => fetches.push(provider),
        registerSearchProvider: (provider: WebSearchProvider) => searches.push(provider),
      },
    } as never,
    config as never,
  );
  const search = searches.findLast((p) => p.id === 'auto');
  const fetch = fetches.findLast((p) => p.id === 'auto');
  assert.ok(search && fetch);
  const original = https.request;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (withUsage && String(input) === 'https://api.exa.ai/search') {
      requests.push('exa');
      if (typeof init?.body === 'string' && init.body.includes('empty-query')) return Response.json({ results: [] });
      return Response.json({
        costDollars: { total: requests.length === 1 ? 0.003 : -1 },
        results: [{ url: base + 'page', title: 'Reference', text: 'Public document.' }],
      });
    }
    if (withUsage && String(input) === 'https://api.firecrawl.dev/v2/scrape') {
      requests.push('firecrawl');
      return Response.json({ success: true, data: { markdown: 'Readable article text. '.repeat(30), metadata: { creditsUsed: 2 } } });
    }
    requests.push('search');
    if (String(input) !== 'https://api.anysearch.com/v1/search') throw new Error('Unexpected provider');
    return Response.json({ code: 0, data: { results: [{ url: base + 'page', title: 'Reference', snippet: 'Public results.' }] } });
  };
  https.request = ((options: https.RequestOptions, callback: (message: unknown) => void) => {
    const path = String(options.path);
    requests.push(path);
    const statusCode = Number(path.slice(1, 4)) || 200;
    const document = path.startsWith('/manual');
    const body = document
      ? '<main><p>' +
        'Introductory material. '.repeat(12000) +
        '</p><section id="section-15.5.5"><h4>404 Not Found</h4><p>Permanence unknown.</p></section>' +
        '<section id="section-15.5.11"><h4>410 Gone</h4><p>Likely permanent.</p></section></main>'
      : 'Readable article. '.repeat(100);
    const stream = Object.assign(Readable.from([Buffer.from(body)]), {
      statusCode,
      headers: {
        'content-type': document ? 'text/html' : 'text/plain',
        ...(path === '/manual-private' ? { 'cache-control': 'no-store' } : {}),
        ...(path === '/manual-cookie' ? { 'set-cookie': 'fixture=1' } : {}),
        ...(path === '/manual-expired' ? { 'cache-control': 'max-age=5', age: '5' } : {}),
      },
    });
    if (hold && requests.length === 1) {
      hold.started();
      void hold.release.then(() => callback(stream));
    } else queueMicrotask(() => callback(stream));
    const req = { on: () => req, end: () => undefined };
    return req;
  }) as unknown as typeof https.request;
  const event = (session: object, type: string, turn: number) =>
    bus.emit('session/event' as never, session as never, { type, data: { turn } } as never);
  function execute<T>(session: object, name: string, next: () => Promise<T>) {
    return bus.waterfall('tools/execute' as never, { name, agent: { session } } as never, next as never) as Promise<T>;
  }
  return {
    logs,
    requests,
    execute,
    search,
    fetch,
    searches,
    fetches,
    start: (session: object, turn = 1) => event(session, 'turn/start', turn),
    end: (session: object, turn = 1) => event(session, 'turn/end', turn),
    dispose: (session: object) => bus.emit('session/disposed' as never, session as never),
    read: (session: object, path: string, signal?: AbortSignal) =>
      execute(session, 'web_fetch', () => fetch.fetch({ url: new URL(path, base).href }, signal)),
    stats: () => logs.filter((line) => line.startsWith('web turn ')).map((line) => JSON.parse(line.slice(9)) as Record<string, unknown>),
    restore() {
      https.request = original;
      globalThis.fetch = originalFetch;
    },
  };
}

test.describe('宿主轮次与网络请求', { platforms: ['node'], tags: ['smoke', 'cache'] }, () => {
  test('搜索发现、正文交付与未定位预览分别计数，文本页不回显未经确认的章节', async () => {
    const h = host(true);
    try {
      const session = {};
      const exa = h.searches.find((provider) => provider.id === 'exa');
      assert.ok(exa);
      h.start(session);
      await h.execute(session, 'web_search', () => exa.search({ query: 'reference' }));
      const preview = await h.read(session, 'page#absent');
      expect(preview.url).toBe(base + 'page');
      expect(preview.body.content).toContain('Readable article.');
      await h.read(session, 'manual#section-15.5.5');
      await h.read(session, 'manual#absent');
      await assert.rejects(h.read(session, '404'), /HTTP 404/u);
      h.end(session);
      expect(h.stats()[0]).toMatchObject({
        publicLinks: 1,
        fetchedLinks: 0,
        deliveries: { page: 0, section: 1, overview: 0, preview: 2, failed: 1 },
      });
      h.start(session, 2);
      await h.read(session, 'page');
      await h.execute(session, 'web_search', () => exa.search({ query: 'reference' }));
      await h.read(session, 'page');
      h.end(session, 2);
      expect(h.stats()[1]).toMatchObject({
        publicLinks: 1,
        fetchedLinks: 1,
        deliveries: { page: 2, section: 0, overview: 0, preview: 0, failed: 0 },
      });
      expect(h.logs.join('')).not.toContain('absent');
    } finally {
      h.restore();
    }
  });

  test('同轮并发读取不同章节只直连一次，每个结果保留自己的定位、正文和出处', async () => {
    const h = host();
    try {
      const a = {};
      h.start(a);
      const paths = ['manual#section-15.5.5', 'manual#section-15.5.11'];
      const [first, second] = await Promise.all(paths.map((path) => h.read(a, path)));
      expect(first.body.content).toContain('Permanence unknown.');
      expect(first.body.content).not.toContain('Likely permanent.');
      expect(second.body.content).toContain('Likely permanent.');
      expect(second.body.content).not.toContain('Permanence unknown.');
      expect([first.url, second.url]).toEqual(paths.map((path) => base + path));
      expect([first.truncated, second.truncated]).toEqual([false, false]);
      await h.read(a, paths[0]);
      await assert.rejects(h.read(a, paths[1], AbortSignal.abort()), /aborted/u);
      h.end(a);
      expect(h.requests).toEqual(['/manual']);
      expect(h.stats()[0]?.sectionReads).toBe(3);
      expect(h.stats()[0]?.sectionReuses).toBe(2);
      expect(h.stats()[0]?.repeatedUrls).toBe(2);
      expect(h.logs.join('')).not.toContain('section-15');
      h.start(a, 2);
      await h.read(a, paths[1]);
      h.end(a, 2);
      expect(h.requests).toHaveLength(2);
    } finally {
      h.restore();
    }
  });

  test('取消等待中的章节不打断首个读取，迟到正文不能填入下一轮', async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const h = host(false, { started: started.resolve, release: release.promise });
    try {
      const a = {};
      h.start(a);
      const first = h.read(a, 'manual#section-15.5.5');
      await started.promise;
      const controller = new AbortController();
      const waiting = h.read(a, 'manual#section-15.5.11', controller.signal);
      await new Promise<void>((resolve) => setImmediate(resolve));
      controller.abort();
      await assert.rejects(waiting, /aborted/u);
      expect(h.requests).toHaveLength(1);
      h.start(a, 2);
      release.resolve();
      expect((await first).body.content).toContain('Permanence unknown.');
      await h.read(a, 'manual#section-15.5.11');
      h.end(a, 2);
      expect(h.requests).toHaveLength(2);
      expect(h.stats().map((row) => row.sectionReuses)).toEqual([0, 0]);
    } finally {
      release.resolve();
      h.restore();
    }
  });

  test('仅发生宿主参数错误时保留工具尝试次数，不虚增网络请求', async () => {
    const h = host();
    try {
      const a = {};
      h.start(a);
      await assert.rejects(
        h.execute(a, 'web_fetch', async () => {
          throw new Error('invalid url');
        }),
        /invalid url/u,
      );
      h.end(a);
      expect(h.stats()[0]).toMatchObject({ fetches: 1, pages: 0, directRequests: 0, sourceRequests: 0 });
      expect(h.requests).toEqual([]);
    } finally {
      h.restore();
    }
  });

  test('不跨会话、私密响应、查询参数或路由片段复用文档', async () => {
    const h = host();
    try {
      const a = {};
      const b = {};
      h.start(a);
      h.start(b);
      for (const session of [a, b, a]) await h.read(session, 'manual#section-15.5.5');
      expect(h.requests).toHaveLength(2);
      for (const path of ['manual-cookie', 'manual-expired', 'manual?']) {
        const before = h.requests.length;
        for (const id of ['15.5.5', '15.5.11']) await h.read(a, path + '#section-' + id);
        expect(h.requests.length - before, path).toBe(2);
      }
      for (const path of ['manual-private#section-15.5.5', 'manual?token=private-value#section-15.5.5', 'manual#/route', 'manual#absent']) {
        const before = h.requests.length;
        for (let i = 0; i < 2; i++) await h.read(a, path);
        expect(h.requests.length - before, path).toBe(2);
      }
      h.end(a);
      h.end(b);
      expect(h.logs.join('')).not.toContain('private-value');
    } finally {
      h.restore();
    }
  });

  test('手选来源分开累计美元与点数，忽略无效用量', async () => {
    const h = host(true);
    try {
      const a = {};
      const exa = h.searches.find((p) => p.id === 'exa');
      const firecrawl = h.fetches.find((p) => p.id === 'firecrawl');
      assert.ok(exa && firecrawl);
      h.start(a);
      for (const query of ['first', 'second']) await h.execute(a, 'web_search', () => exa.search({ query }));
      await h.execute(a, 'web_fetch', () => firecrawl.fetch({ url: base + 'page' }));
      h.end(a);
      expect(h.requests).toEqual(['exa', 'exa', 'firecrawl']);
      expect(h.stats()[0]?.reportedUsage).toEqual({ exaUsd: 0.003, firecrawlCredits: 2 });
      expect(h.stats()[0]?.sources).toEqual({ Exa: 2, Firecrawl: 1 });
      expect(h.stats()[0]?.searchesWithoutNewLinks).toBe(1);
      expect(h.stats()[0]?.outcomes).toEqual({
        'search:exa': { nonempty: 2, empty: 0, failed: 0 },
        'fetch:firecrawl': { nonempty: 1, empty: 0, failed: 0 },
      });
      expect(h.logs.join('')).not.toContain('fixture-only');
    } finally {
      h.restore();
    }
  });

  test('空搜索和请求失败分别记录，复用失效页不重复计入来源失败', async () => {
    const h = host(true);
    try {
      const session = {};
      const exa = h.searches.find((provider) => provider.id === 'exa');
      assert.ok(exa);
      h.start(session);
      await h.execute(session, 'web_search', () => exa.search({ query: 'empty-query' }));
      for (let i = 0; i < 2; i++) await assert.rejects(h.read(session, '404'), /HTTP 404/u);
      h.end(session);
      expect(h.requests).toEqual(['exa', '/404']);
      expect(h.stats()[0]?.outcomes).toEqual({
        'search:exa': { nonempty: 0, empty: 1, failed: 0 },
        'fetch:http': { nonempty: 0, empty: 0, failed: 1 },
      });
    } finally {
      h.restore();
    }
  });

  test('上一轮迟到的工具结果不计入下一轮，也不复用旧轮失效页', async () => {
    const h = host();
    try {
      const a = {};
      h.start(a);
      const gate = Promise.withResolvers<void>();
      const old = h.execute(a, 'web_fetch', async () => {
        await gate.promise;
        return h.fetch.fetch({ url: base + '410' });
      });
      h.start(a, 2);
      gate.resolve();
      await assert.rejects(old, /HTTP 410/u);
      await assert.rejects(h.read(a, '410'), /HTTP 410/u);
      h.end(a, 2);
      expect(h.requests).toEqual(['/410', '/410']);
      expect(h.stats().map((row) => [row.fetches, row.directRequests, row.missingHits])).toEqual([
        [1, 0, 0],
        [1, 1, 0],
      ]);
    } finally {
      h.restore();
    }
  });
  test('同轮仅复用公开的失效页，追问和并行会话独立重试', async () => {
    const h = host();
    try {
      const a = {},
        b = {};
      h.start(a);
      h.start(b);
      for (const session of [a, b, a]) await assert.rejects(h.read(session, '404'), /HTTP 404/u);
      expect(h.requests).toEqual(['/404', '/404']);
      h.end(a);
      h.start(a, 2);
      h.end(a);
      await assert.rejects(h.read(a, '404'), /HTTP 404/u);
      h.end(a, 2);
      h.dispose(b);
      await assert.rejects(h.read(b, '404'), /HTTP 404/u);
      expect(h.requests).toHaveLength(4);
      expect(h.stats().map((row) => [row.fetches, row.directRequests, row.missingHits])).toEqual([
        [2, 1, 1],
        [1, 1, 0],
        [1, 1, 0],
      ]);
    } finally {
      h.restore();
    }
  });

  test('敏感链接和临时失败可以重试，取消和私网拒绝不派发', async () => {
    const h = host();
    try {
      const a = {};
      h.start(a);
      for (const path of ['410', '404?token=private-value', '503']) {
        for (let n = 0; n < 2; n++) await assert.rejects(h.read(a, path));
      }
      await assert.rejects(h.read(a, '410', AbortSignal.abort()), /aborted/u);
      await assert.rejects(h.read(a, 'http://127.0.0.1/private'));
      h.end(a);
      expect(h.requests).toEqual(['/410', '/404?token=private-value', '/404?token=private-value', '/503', '/503']);
      expect(h.stats()[0]?.missingHits).toBe(1);
      expect(h.logs.join('')).not.toContain('private-value');
    } finally {
      h.restore();
    }
  });

  test('一次批量搜索与重复阅读按实际调用计数，只记录脱敏统计', async () => {
    const h = host();
    try {
      const a = {};
      h.start(a);
      const query = 'private-example-news';
      await h.execute(a, 'web_search', () => Promise.all([1, 2].map(() => h.search.search({ query, maxResults: 1 }))));
      await h.read(a, 'page');
      await h.read(a, 'page');
      h.end(a);
      expect(h.requests).toEqual(['search', '/page']);
      expect(h.stats()).toHaveLength(1);
      const [row] = h.stats();
      expect([row.searches, row.queries, row.publicLinks, row.fetches, row.repeatedUrls]).toEqual([1, 2, 1, 2, 1]);
      expect([row.sourceRequests, row.directRequests, row.cacheHits, row.joinedRequests]).toEqual([1, 1, 1, 1]);
      expect([row.repeatedQueries, row.searchesWithoutNewLinks]).toEqual([1, 1]);
      expect(row.reportedUsage).toEqual({});
      expect(h.logs.join('')).not.toContain(query);
      expect(h.logs.join('')).not.toContain('203.0.113');
    } finally {
      h.restore();
    }
  });
});
