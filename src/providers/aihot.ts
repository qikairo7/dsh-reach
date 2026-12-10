import type { WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { joinURL, isHTTPURL } from '../http.ts';
import { webError } from '../errors.ts';
import { resolveRouting } from '../routing.ts';
import { clampCount, isProviderAvailable, providerOperation, seamSource, USER_AGENT } from './shared.ts';

export const AIHOT_PROVIDER_ID = 'aihot';

export interface AihotRouterSettings {
  aihot: { enabled?: boolean; baseURL: string };
  languageRouting?: boolean;
  requestTimeoutMs: number;
  maxSnippetChars: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

const NEWS_TAIL = /(?:最新|全新|新)?(?:版本|发布|更新|上市|新品)[了的吗呢没什么啥嘛呀啊?？。.,，!！\s]*$/u;
type AihotWindow = '24h' | '7d';

function stripNewsTail(query: string): string {
  let text = query;
  for (;;) {
    const next = text.replace(NEWS_TAIL, '').trimEnd();
    if (next === text) return text;
    text = next;
  }
}

export function normalizeAihotQuery(query: unknown): string {
  const cleaned = String(query ?? '')
    .replace(/20\d{2}年(?:\d{1,2}月)?/gu, ' ')
    .replace(/\b20\d{2}[-/]\d{1,2}(?:[-/]\d{1,2})?\b/gu, ' ')
    .replace(/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/giu, ' ')
    .replace(/\b20\d{2}\b/gu, ' ')
    .replace(/(新闻|资讯|行业|最新|今日|日报|周报|月报|动态|消息|头条|news|industry|latest|headlines?)/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const stripped = stripNewsTail(cleaned);
  if (stripped.length === 0 || /^ai$/iu.test(stripped)) return 'AI';
  return stripped.slice(0, 60);
}

function attributionPrefix(item: Record<string, unknown>, url: string): string {
  const attribution = isRecord(item.attribution) ? item.attribution : undefined;
  if (attribution === undefined) return '';
  const name = typeof attribution.name === 'string' ? attribution.name.trim() : '';
  if (name.length === 0) return '';
  const provenance = typeof attribution.url === 'string' ? attribution.url.trim() : '';
  const linked = isHTTPURL(provenance) && provenance !== url ? `｜${provenance}` : '';
  return `[来源：${name}${linked}] `;
}

export function mapAihotItems(data: unknown, maxChars = 800): WebSearchResult {
  if (!isRecord(data)) throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
  const items = Array.isArray(data.items) ? data.items : [];
  const sources = items
    .map((item) => {
      if (!isRecord(item)) return undefined;
      const links = isRecord(item.links) ? item.links : {};
      const url = typeof links.original === 'string' ? links.original : typeof links.aihot === 'string' ? links.aihot : '';
      if (!isHTTPURL(url)) return undefined;
      const title = typeof item.title === 'string' ? item.title.trim() : '';
      const summary = typeof item.summary === 'string' ? item.summary.trim() : '';
      const snippet = `${attributionPrefix(item, url)}${summary}`.slice(0, maxChars);
      const publishedAt = typeof item.publishedAt === 'string' ? item.publishedAt : '';
      return seamSource({ url, title, snippet, summary: snippet, publishedAt });
    })
    .filter((item) => item !== undefined);
  return { sources, truncated: false };
}

export class AihotProvider {
  declare settings: () => AihotRouterSettings;

  constructor({ settings }: { settings: () => AihotRouterSettings }) {
    this.settings = settings;
  }

  get id() {
    return AIHOT_PROVIDER_ID;
  }

  get title() {
    return 'AIHOT';
  }

  get description() {
    return {
      en: 'Curated AI news and hot topics from AIHOT; anonymous and read-only.',
      zh: 'AIHOT 的 AI 新闻与热点精选；匿名只读。',
    };
  }

  available() {
    return isProviderAvailable(this.settings().aihot);
  }

  async ready() {
    return true;
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.aihot;
    const { intent } = resolveRouting(request, settings, Date.now());
    const url = new URL(joinURL(config.baseURL, '/api/v1/items'));
    url.searchParams.set('mode', 'selected');
    const window: AihotWindow = intent === 'news' ? '24h' : '7d';
    url.searchParams.set('window', window);
    url.searchParams.set('limit', String(clampCount(request.maxResults, 10, 30)));
    url.searchParams.set('q', normalizeAihotQuery(request.query));

    return providerOperation({
      settings,
      provider: 'AIHOT',
      operation: 'search',
      url: url.toString(),
      request: { method: 'GET', headers: { 'user-agent': USER_AGENT }, signal },
      map: (data) => mapAihotItems(data, settings.maxSnippetChars),
    });
  }
}
