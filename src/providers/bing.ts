import type { WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { joinURL, isHTTPURL } from '../http.ts';
import { webError } from '../errors.ts';
import { decodeHtmlEntities } from '../clean.ts';
import { resolveRouting } from '../routing.ts';
import { clampCount, isProviderAvailable, providerOperation, USER_AGENT } from './shared.ts';

export const BING_PROVIDER_ID = 'bing';

export interface BingRouterSettings {
  bing: { enabled?: boolean; baseURL: string; market?: string };
  languageRouting?: boolean;
  requestTimeoutMs: number;
  maxSnippetChars: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

export function unwrapBingUrl(href: string | undefined): string | undefined {
  if (typeof href !== 'string' || href.length === 0) return href;
  const url = decodeHtmlEntities(href);
  if (!/^https?:\/\/([a-z0-9-]+\.)*bing\.com\/ck\/a/iu.test(url)) return href;
  try {
    const u = new URL(url).searchParams.get('u');
    if (u === null || u.length === 0) return href;
    const b64 = u.startsWith('a1') ? u.slice(2) : u;
    const decoded = Buffer.from(b64.replace(/-/gu, '+').replace(/_/gu, '/'), 'base64').toString('utf8');
    return /^https?:\/\//iu.test(decoded) ? decoded : href;
  } catch {
    return href;
  }
}

function overlapTokens(query: unknown): string[] {
  const tokens = new Set<string>();
  for (const run of String(query).match(/\p{Script=Han}+/gu) ?? []) {
    for (let index = 0; index + 1 < run.length; index += 1) tokens.add(run.slice(index, index + 2));
  }
  for (const word of String(query)
    .toLowerCase()
    .split(/[^a-z0-9]+/u)) {
    if (word.length >= 2) tokens.add(word);
  }
  return [...tokens];
}

function batchLooksRelevant(query: unknown, sources: readonly WebSearchSource[]): boolean {
  const tokens = overlapTokens(query);
  if (tokens.length === 0) return true;
  const strong = tokens.filter((token) => !/^\d+$/u.test(token));
  const usable = strong.length > 0 ? strong : tokens;
  const matched = new Set();
  let relevant = 0;
  for (const source of sources) {
    const title = String(source.title ?? '').toLowerCase();
    const hay = `${title} ${source.snippet ?? ''} ${source.url ?? ''}`.toLowerCase();
    const hits = usable.filter((token) => hay.includes(token));
    if (hits.length === 0) continue;
    relevant += 1;
    for (const hit of hits) matched.add(hit);
  }
  const enoughSources = relevant >= Math.max(1, Math.ceil(sources.length / 3));
  const enoughTokens = matched.size >= Math.min(2, usable.length) || matched.size / usable.length >= 0.5;
  return enoughSources && enoughTokens;
}

function textOf(fragment: unknown): string {
  if (fragment === undefined) return '';
  return decodeHtmlEntities(String(fragment).replace(/<[^>]+>/gu, ' '))
    .replace(/\s+/gu, ' ')
    .trim();
}

function bingResultBlocks(text: string): string[] {
  const starts = [];
  for (const match of text.matchAll(/<li\b[^>]*?\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/giu)) {
    if ((match[1] ?? match[2] ?? '').toLowerCase().split(/\s+/u).includes('b_algo')) starts.push(match.index);
  }
  return starts.map((start) => {
    let depth = 0;
    const tags = /<\/?li\b[^>]*>/giu;
    tags.lastIndex = start;
    let tag;
    while ((tag = tags.exec(text)) !== null) {
      if (tag[0][1] === '/') {
        depth -= 1;
        if (depth === 0) return text.slice(start, tag.index + tag[0].length);
      } else {
        depth += 1;
      }
    }
    return text.slice(start);
  });
}

export function mapBingSearch(html: unknown, query: unknown, maxSnippetChars = 4000): WebSearchResult {
  const blocks = bingResultBlocks(String(html));
  const seen = new Set();
  const sources = [];
  for (const block of blocks) {
    const href = block.match(/<a\b[^>]*?\bhref\s*=\s*(?:"(https?:\/\/[^"]+)"|'(https?:\/\/[^']+)')/iu);
    if (href === null) continue;
    const url = unwrapBingUrl(href[1] ?? href[2]);
    if (typeof url !== 'string' || !isHTTPURL(url) || seen.has(url)) continue;
    seen.add(url);
    const title = textOf(block.match(/<h2[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/u)?.[1]);
    const snippet = textOf(block.match(/<p[^>]*>([\s\S]*?)<\/p>/u)?.[1]).slice(0, maxSnippetChars);
    sources.push({
      url,
      ...(title.length > 0 ? { title } : {}),
      ...(snippet.length > 0 ? { snippet } : {}),
    });
  }
  if (sources.length > 0 && !batchLooksRelevant(query, sources)) {
    return { sources: [], truncated: false };
  }
  return { sources, truncated: false };
}

export class BingProvider {
  declare settings: () => BingRouterSettings;

  constructor({ settings }: { settings: () => BingRouterSettings }) {
    this.settings = settings;
  }

  get id() {
    return BING_PROVIDER_ID;
  }

  get title() {
    return 'Bing';
  }

  get description() {
    return {
      en: 'Keyless Bing web search over the public SERP; fallback floor before paid backends.',
      zh: '免 Key 的 Bing 网页搜索（公开 SERP）；付费后端之前的兜底地板。',
    };
  }

  available() {
    return isProviderAvailable(this.settings().bing);
  }

  async ready() {
    return true;
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.bing;
    const market = typeof config.market === 'string' ? config.market.trim() : '';
    const url = new URL(joinURL(config.baseURL, '/search'));
    url.searchParams.set('q', String(request.query ?? ''));
    if (market.length > 0) url.searchParams.set('mkt', market);
    const { language } = resolveRouting(request, settings, Date.now());
    const result = await providerOperation({
      settings,
      provider: 'Bing',
      operation: 'search',
      text: true,
      url: url.toString(),
      request: {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html',
          'accept-language': market.length > 0 ? market : language === 'zh' ? 'zh-CN,zh;q=0.9,en;q=0.8' : 'en-US,en;q=0.9',
        },
        signal,
      },
      map: (html) => mapBingSearch(html, request.query, settings.maxSnippetChars),
    });
    const sources = isRecord(result) && Array.isArray(result.sources) ? result.sources : [];
    if (sources.length === 0) {
      throw webError('Bing search returned no relevant results', 'WEB_PROVIDER_ERROR');
    }
    return {
      sources: sources.slice(0, clampCount(request.maxResults, 10, 50)),
      truncated: false,
    };
  }
}
