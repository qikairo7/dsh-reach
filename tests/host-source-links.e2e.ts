import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import type { WebFetchProvider, WebSearchProvider } from '@deepseek-ai/dsh-web/types';
import { expect, test } from 'e2e';
import { apply, Config } from '../src/index.ts';

const base = 'https://203.0.113.42/';

function host() {
  const bus = new Context();
  const logs: string[] = [];
  const requests: string[] = [];
  const searches: WebSearchProvider[] = [];
  const fetches: WebFetchProvider[] = [];
  const replies = new Map<string, string[]>();
  const originalFetch = globalThis.fetch;
  apply(
    {
      on: bus.on.bind(bus),
      credentials: { resolve: async () => ({ value: 'source-links-fixture' }) },
      get: () => undefined,
      inject: () => undefined,
      logger: () => ({ debug: (line: string) => logs.push(line), warn: () => undefined }),
      web: {
        registerSearchProvider: (provider: WebSearchProvider) => searches.push(provider),
        registerFetchProvider: (provider: WebFetchProvider) => fetches.push(provider),
      },
    } as never,
    Config({
      anysearchEnabled: true,
      exaEnabled: true,
      keenableEnabled: false,
      tavilyEnabled: false,
      firecrawlEnabled: false,
      tinyfishEnabled: false,
      crawl4aiEnabled: false,
      zhihuEnabled: false,
      httpEnabled: false,
      enrichEnabled: false,
      officialDocsEnabled: false,
      intentRouting: false,
      languageRouting: false,
      searchMode: 'auto',
      defaultSearchOrder: 'anysearch',
    }) as never,
  );
  globalThis.fetch = async (input, init) => {
    const endpoint = String(input);
    assert.ok(typeof init?.body === 'string');
    const body: unknown = JSON.parse(init.body);
    assert.ok(body && typeof body === 'object');
    if (endpoint === 'https://api.exa.ai/contents') {
      requests.push('fetch:exa');
      assert.ok('urls' in body && Array.isArray(body.urls));
      return Response.json({ results: [{ url: body.urls[0], text: 'Public readable material. '.repeat(30) }] });
    }
    assert.ok('query' in body && typeof body.query === 'string');
    const provider =
      endpoint === 'https://api.exa.ai/search' ? 'exa' : endpoint === 'https://api.anysearch.com/v1/search' ? 'anysearch' : undefined;
    assert.ok(provider, 'Unexpected external request');
    const key = `${provider}:${body.query}`;
    requests.push(key);
    const results = (replies.get(key) ?? []).map((url) => ({ url, title: 'Public reference', snippet: 'Readable public material.' }));
    return Response.json(provider === 'exa' ? { results } : { code: 0, data: { results } });
  };
  const event = (session: object, type: string, turn: number) =>
    bus.emit('session/event' as never, session as never, { type, data: { turn } } as never);
  function execute<T>(session: object, name: string, next: () => Promise<T>) {
    return bus.waterfall('tools/execute' as never, { name, agent: { session } } as never, next as never) as Promise<T>;
  }
  return {
    replies,
    requests,
    logs,
    start: (session: object, turn = 1) => event(session, 'turn/start', turn),
    end: (session: object, turn = 1) => event(session, 'turn/end', turn),
    search(session: object, id: string, query: string, maxResults = 10) {
      const provider = searches.find((candidate) => candidate.id === id);
      assert.ok(provider);
      return execute(session, 'web_search', () => provider.search({ query, maxResults }));
    },
    fetch(session: object, url: string) {
      const provider = fetches.find((candidate) => candidate.id === 'exa');
      assert.ok(provider);
      return execute(session, 'web_fetch', () => provider.fetch({ url }));
    },
    stats: () => logs.filter((line) => line.startsWith('web turn ')).map((line) => JSON.parse(line.slice(9)) as Record<string, unknown>),
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

test.describe('公开工具的来源链接增量统计', { platforms: ['node'], tags: ['smoke'] }, () => {
  test('多源交付同一链接时分别关联，轮内重复与来源独有不受返回顺序影响', async () => {
    const h = host();
    try {
      const session = {};
      for (const turn of [1, 2]) {
        const query = 'reference ' + turn;
        const url = base + 'shared-' + turn;
        h.replies.set('anysearch:' + query, [url, base + 'a', base + 'a']);
        h.replies.set('exa:' + query, [url, base + 'b']);
        h.start(session, turn);
        for (const p of turn === 1 ? ['anysearch', 'exa'] : ['exa', 'anysearch']) await h.search(session, p, query);
        await h.fetch(session, url);
        h.end(session, turn);
      }
      const shared = {
        distinctPublicLinks: 2,
        exclusivePublicLinks: 1,
        sharedPublicLinks: 1,
        deliveredPublicLinks: 2,
        exclusiveDeliveredPublicLinks: 1,
        fetchedPublicLinks: 1,
      };
      const expected = {
        publicLinks: 3,
        fetchedLinks: 1,
        sourceLinks: {
          anysearch: { ...shared, returnedPublicLinks: 3, repeatedPublicLinks: 1 },
          exa: { ...shared, returnedPublicLinks: 2, repeatedPublicLinks: 0 },
        },
      };
      expect(h.stats()).toMatchObject([expected, expected]);
      expect(h.requests).toEqual([
        'anysearch:reference 1',
        'exa:reference 1',
        'fetch:exa',
        'exa:reference 2',
        'anysearch:reference 2',
        'fetch:exa',
      ]);
      expect(h.logs.join('')).not.toContain(base);
    } finally {
      h.restore();
    }
  });

  test('来源返回的公开链接与限量交付分开统计，排除私网和敏感链接', async () => {
    const h = host();
    try {
      const session = {};
      h.replies.set('anysearch:filtered', [
        base + 'a',
        base + 'b',
        base + 'c',
        'http://localhost/private',
        base + 'x?token=hidden-fixture',
      ]);
      h.start(session);
      const result = await h.search(session, 'auto', 'filtered', 1);
      h.end(session);
      expect(result.sources.map((source) => source.url)).toEqual([base + 'a']);
      expect(h.stats()[0]).toMatchObject({
        publicLinks: 1,
        sourceLinks: { anysearch: { returnedPublicLinks: 3, distinctPublicLinks: 3, deliveredPublicLinks: 1, fetchedPublicLinks: 0 } },
      });
      expect(h.logs.join('')).not.toContain('hidden-fixture');
      expect(h.requests).toEqual(['anysearch:filtered']);
    } finally {
      h.restore();
    }
  });
});
