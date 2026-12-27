import type { WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { expect, test } from 'e2e';
import { AutoSearchProvider } from '../src/providers/router.ts';
import { DEFAULT_SETTINGS } from '../src/settings.ts';

type SearchProvider = ConstructorParameters<typeof AutoSearchProvider>[0]['providers'][string];
type RouterSettings = ConstructorParameters<typeof AutoSearchProvider>[0]['settings'] extends () => infer Value ? Value : never;

const providerIds = ['anysearch', 'keenable'] as const;
const query = 'examples reference';

async function autoSearch(order: readonly (typeof providerIds)[number][], sources: Readonly<Record<string, readonly WebSearchSource[]>>) {
  const calls: string[] = [];
  const providers = Object.fromEntries(
    providerIds.map((name) => [
      name,
      {
        id: name,
        available: () => true,
        ready: async () => true,
        search: async () => {
          calls.push(name);
          return { sources: sources[name] ?? [], truncated: false };
        },
      } satisfies SearchProvider,
    ]),
  );
  const settings: RouterSettings = {
    ...DEFAULT_SETTINGS,
    http: { enabled: false },
    intentRouting: false,
    languageRouting: false,
    searchMode: 'auto',
    defaultSearchOrder: order,
    chineseSearchOrder: order,
    fallbackFailureClasses: [],
    breakerFailureThreshold: 100,
  };
  const provider = new AutoSearchProvider({ settings: () => settings, providers });
  const result = await provider.search({ query, maxResults: 10 });
  return { calls, result };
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
        summary: 'Ticket selection includes more cancellation details and eligibility rules. ',
      };
      const exactDuplicate: WebSearchSource = {
        url: 'https://example.org/guide#booking',
        title: 'Duplicate booking chapter',
        summary: 'Booking evidence covering reservation changes, deadlines, and refund conditions. ',
        publishedAt: '2026-06-01T00:00:00.000Z',
      };
      const byProvider = {
        anysearch: [booking, tickets],
        keenable: [exactDuplicate],
      };
      const { calls, result } = await autoSearch(order, byProvider);

      expect(calls).toEqual([...order]);
      expect(result.sources).toHaveLength(2);
      expect(result.sources).toEqual([
        { ...exactDuplicate, title: order[0] === 'anysearch' ? booking.title : exactDuplicate.title },
        tickets,
      ]);
      expect(result.sources.map((source) => new URL(source.url).hash)).toEqual(['#booking', '#tickets']);
    }
  });

  test('整页与分节、不同数字锚点保持独立，避免借用其他位置的摘要', async () => {
    const sources = ['', '#part', '#again', '#2', '#3'].map((hash, i) => ({
      url: 'https://example.org/guide' + hash,
      title: 'Guide ' + i,
      summary: 'Evidence at ' + (hash || 'the root'),
    }));
    const { result } = await autoSearch(['anysearch', 'keenable'], { anysearch: sources, keenable: [] });
    expect(result.sources).toEqual(sources);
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

    expect(calls).toEqual(['anysearch', 'keenable']);
    expect(result.sources).toHaveLength(6);
    expect(result.sources[0]).toEqual({ ...trackingBase, summary: trackedVariant.summary });
    expect(result.sources.slice(1)).toEqual(variants);
  });
});
