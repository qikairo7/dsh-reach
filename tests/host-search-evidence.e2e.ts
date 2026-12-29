import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { applyWebSearchTool } from '@deepseek-ai/dsh-tool-web';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import type { WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import WebRuntime from '@deepseek-ai/dsh-web';
import { test } from 'e2e';
import { apply, Config, inject, name } from '../src/index.ts';

type ProviderId = 'anysearch' | 'keenable';
const query = 'examples reference';
const plugin = { name, Config, inject, apply };

function searchResultOf(result: unknown): WebSearchResult {
  if (result === null || typeof result !== 'object') throw new Error('web_search returned no result');
  const candidate = result as { readonly isError?: unknown; readonly value?: unknown; readonly error?: unknown };
  if (candidate.isError !== false) throw new Error('web_search failed: ' + JSON.stringify(candidate.error));
  const value = candidate.value;
  if (value === null || typeof value !== 'object' || !('sources' in value) || !Array.isArray(value.sources)) {
    throw new Error('web_search result does not expose sources');
  }
  return value as WebSearchResult;
}

function firstToolResult(batch: unknown): unknown {
  if (batch === null || typeof batch !== 'object' || !('results' in batch) || !Array.isArray(batch.results)) {
    throw new Error('web_search batch did not expose results');
  }
  const first = batch.results[0];
  if (first === null || typeof first !== 'object' || !('result' in first)) return undefined;
  return first.result;
}

function sourceText(source: WebSearchSource): string {
  return source.summary ?? source.snippet ?? '';
}

function anySearchItem(source: WebSearchSource) {
  return {
    url: source.url,
    title: source.title ?? '',
    content: sourceText(source),
    ...(source.publishedAt === undefined ? {} : { date: source.publishedAt }),
  };
}

function keenableItem(source: WebSearchSource) {
  return {
    url: source.url,
    title: source.title ?? '',
    snippet: sourceText(source),
    ...(source.publishedAt === undefined ? {} : { published_at: source.publishedAt }),
  };
}

function installNetwork(sources: Readonly<Record<ProviderId, readonly WebSearchSource[]>>, calls: string[]) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const provider: ProviderId | undefined =
      url.hostname === 'api.anysearch.com' && url.pathname === '/v1/search'
        ? 'anysearch'
        : url.hostname === 'api.keenable.ai' && url.pathname.startsWith('/v1/search')
          ? 'keenable'
          : undefined;
    if (provider === undefined) throw new Error('Unexpected network target in evidence fixture: ' + url.hostname + url.pathname);
    calls.push(provider);
    const rows = sources[provider] ?? [];
    return Response.json(
      provider === 'anysearch' ? { code: 0, data: { results: rows.map(anySearchItem) } } : { results: rows.map(keenableItem) },
    );
  };
  return () => {
    globalThis.fetch = originalFetch;
  };
}

async function autoSearch(order: readonly ProviderId[], sources: Readonly<Record<ProviderId, readonly WebSearchSource[]>>) {
  const calls: string[] = [];
  const restore = installNetwork(sources, calls);
  const agent = {
    id: 'evidence-agent',
    model: { current: () => ({ provider: 'e2e' }) },
    session: { requestContext: () => ({ provider: 'e2e' }) },
  };
  const root = new Context();
  try {
    await root.plugin(
      {
        name: 'evidence-host-fixture',
        apply(ctx: unknown) {
          const provide = (ctx as { provide(name: string, value: unknown): void }).provide.bind(ctx);
          provide('systemPrompt', {
            tools: () => undefined,
            section: () => () => undefined,
            getSectionOrder: () => 100,
          });
          provide('credentials', { resolve: async () => ({ value: 'fixture-key' }) });
          provide('agents', {
            list: () => [agent],
            get: (id: string) => (id === agent.id ? agent : undefined),
          });
        },
      } as never,
      {} as never,
    );
    await root.plugin(ToolsService);
    root.tools.setRoot(new NativeToolRegistry());
    await root.plugin(WebRuntime as never, { searchProvider: 'auto', fetchProvider: 'auto' } as never);
    await root.plugin(
      plugin as never,
      {
        httpEnabled: false,
        anysearchEnabled: true,
        keenableEnabled: true,
        zhihuEnabled: false,
        exaEnabled: false,
        tavilyEnabled: false,
        firecrawlEnabled: false,
        tinyfishEnabled: false,
        crawl4aiEnabled: false,
        enrichEnabled: false,
        officialDocsEnabled: false,
        newsFreshnessEnabled: false,
        intentRouting: false,
        languageRouting: false,
        searchMode: 'auto',
        defaultSearchOrder: order.join(','),
        chineseSearchOrder: order.join(','),
        fallbackFailureClasses: [],
        breakerFailureThreshold: 100,
        anysearchNetworkMode: 'host',
        keenableNetworkMode: 'host',
      } as never,
    );
    applyWebSearchTool(root, 10, 1, 800, 30_000, () => false);
    await root.serial('agent/created' as never, { agent } as never);
    const outcome = await root.tools.execute({
      calls: [
        {
          type: 'tool-call',
          id: 'call-1' as never,
          name: 'web_search',
          arguments: JSON.stringify({ queries: [query] }),
        },
      ],
      signal: new AbortController().signal,
      agent: agent as never,
    });
    return { calls, result: searchResultOf(firstToolResult(outcome)) };
  } finally {
    try {
      await root.fiber.dispose();
    } finally {
      restore();
    }
  }
}

test.describe('自动搜索章节证据合并', { platforms: ['node'], tags: ['search'] }, () => {
  test('来源正反顺序均保留不同章节 URL 与对应摘要，完全相同定位仍合并摘要', { tags: ['smoke'] }, async () => {
    for (const order of [
      ['anysearch', 'keenable'],
      ['keenable', 'anysearch'],
    ] as const) {
      const booking: WebSearchSource = {
        url: 'https://example.org/guide#booking',
        title: 'Booking chapter',
        summary: '预订规则与费用说明。',
        publishedAt: '2026-06-01T00:00:00.000Z',
      };
      const tickets: WebSearchSource = {
        url: 'https://example.org/guide#tickets',
        title: 'Tickets chapter',
        summary: 'Ticket selection includes more cancellation details and eligibility rules.',
      };
      const exactDuplicate: WebSearchSource = {
        url: 'https://example.org/guide#booking',
        title: 'Duplicate booking chapter',
        summary: 'Booking evidence covering reservation changes, deadlines, and refund conditions.',
        publishedAt: '2026-06-01T00:00:00.000Z',
      };
      const { calls, result } = await autoSearch(order, {
        anysearch: [booking, tickets],
        keenable: [exactDuplicate],
      });

      assert.deepEqual(calls, [...order]);
      assert.equal(result.sources.length, 2);
      const merged = result.sources[0];
      assert.ok(merged);
      assert.equal(merged.url, booking.url);
      assert.equal(merged.title, order[0] === 'anysearch' ? booking.title : exactDuplicate.title);
      assert.equal(merged.summary, exactDuplicate.summary);
      assert.equal(merged.publishedAt, exactDuplicate.publishedAt);
      assert.deepEqual(result.sources[1], tickets);
      assert.deepEqual(
        result.sources.map((source) => new URL(source.url).hash),
        ['#booking', '#tickets'],
      );
    }
  });

  test('整页与分节、不同数字锚点保持独立，避免借用其他位置的摘要', async () => {
    const sources = ['', '#part', '#again', '#2', '#3'].map((hash, index) => ({
      url: 'https://example.org/guide' + hash,
      title: 'Guide ' + index,
      summary: 'Evidence at ' + (hash || 'the root'),
    }));
    const { result } = await autoSearch(['anysearch', 'keenable'], { anysearch: sources, keenable: [] });
    assert.deepEqual(result.sources, sources);
  });

  test('跟踪参数仍合并，具有内容或身份语义的查询参数保持独立', { tags: ['smoke'] }, async () => {
    const trackingBase: WebSearchSource = {
      url: 'https://example.org/manual?utm_source=directory&page=12&utm_medium=email',
      title: 'Manual page 12',
      summary: '页面十二的操作说明。',
    };
    const trackedVariant: WebSearchSource = {
      url: 'https://example.org/manual?page=12&gclid=fixture-click&spm=fixture&scm=fixture&fbclid=fixture&msclkid=fixture',
      title: 'Tracked manual page 12',
      summary: '页面十二包含更完整的配置步骤、输入校验和故障恢复说明。',
    };
    const variants: readonly WebSearchSource[] = [
      { url: 'https://example.org/manual?page=13', title: 'Manual page 13', summary: '页面十三的操作说明。' },
      { url: 'https://example.org/manual?version=18', title: 'Version 18', summary: '第十八版的操作说明。' },
      { url: 'https://example.org/manual?from=booking', title: 'From booking', summary: '从预订章节进入的说明。' },
      { url: 'https://example.org/manual?source=booking', title: 'Booking source', summary: '预订来源的说明。' },
      { url: 'https://example.org/manual?ref=booking', title: 'Booking reference', summary: '预订引用的说明。' },
    ];
    const { calls, result } = await autoSearch(['anysearch', 'keenable'], {
      anysearch: [trackingBase],
      keenable: [trackedVariant, ...variants],
    });

    assert.deepEqual(calls, ['anysearch', 'keenable']);
    assert.equal(result.sources.length, 6);
    assert.deepEqual(
      {
        url: result.sources[0]?.url,
        title: result.sources[0]?.title,
        summary: result.sources[0]?.summary,
      },
      {
        url: trackingBase.url,
        title: trackingBase.title,
        summary: trackedVariant.summary,
      },
    );
    assert.deepEqual(
      result.sources.slice(1).map((source) => ({ url: source.url, title: source.title, summary: source.summary })),
      variants,
    );
  });
});
