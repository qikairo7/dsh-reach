import type { WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { isHTTPURL } from '../http.ts';
import { errorMessage, isAbortLike, isSeamError, webError } from '../errors.ts';
import { clampCount } from './shared.ts';
import type { Wire } from '../tools/wire.ts';
import { XClient } from '../tools/x/client.ts';
import { searchWork } from '../tools/x/search.ts';
import { item, tweetResults } from '../tools/x/normalize.ts';

export const X_PROVIDER_ID = 'x';

const TITLE_EXCERPT_CHARS = 80;

const X_FAILURE_CODES = new Map([
  ['X_COOKIE_MISSING', 'WEB_PROVIDER_CREDENTIAL_MISSING'],
  ['X_COOKIE_INVALID', 'WEB_PROVIDER_CREDENTIAL_MISSING'],
  ['X_RISK_CONTROL', 'WEB_RATE_LIMITED'],
  ['X_UPSTREAM_CHANGED', 'WEB_INVALID_RESPONSE'],
  ['X_NETWORK', 'WEB_PROVIDER_ERROR'],
]);

export interface XRouterSettings {
  xTools?: { enabled?: boolean; cookieRef?: string };
  requestTimeoutMs: number;
  maxSnippetChars: number;
}

export type XKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function authorHandle(url: unknown): string {
  if (typeof url !== 'string') return '';
  try {
    return new URL(url).pathname.replace(/^\/+/u, '').trim();
  } catch {
    return '';
  }
}

function tweetTitle(tweet: ReturnType<typeof item>, text: string): string {
  const name = typeof tweet.author?.name === 'string' ? tweet.author.name.trim() : '';
  const handle = authorHandle(tweet.author?.url);
  const author = name.length > 0 ? name : handle.length > 0 ? `@${handle}` : '';
  const excerpt = text.replace(/\s+/gu, ' ').slice(0, TITLE_EXCERPT_CHARS);
  if (author.length === 0) return excerpt;
  return excerpt.length === 0 ? author : `${author}: ${excerpt}`;
}

export function mapXTweetSearch(response: unknown, maxSnippetChars = 4_000): WebSearchResult {
  if (response === null || typeof response !== 'object') {
    throw webError('X response is not an object', 'WEB_INVALID_RESPONSE');
  }
  const sources: WebSearchSource[] = [];
  for (const raw of tweetResults(response)) {
    const tweet = item(raw);
    if (!isHTTPURL(tweet.url)) continue;
    const text = typeof tweet.text === 'string' ? tweet.text.trim() : '';
    const title = tweetTitle(tweet, text);
    const snippet = text.slice(0, maxSnippetChars);
    sources.push({
      url: tweet.url,
      ...(title.length > 0 ? { title } : {}),
      ...(snippet.length > 0 ? { snippet } : {}),
      ...(typeof tweet.created_at === 'string' && tweet.created_at.length > 0 ? { publishedAt: tweet.created_at } : {}),
    });
  }
  return { sources, truncated: false };
}

function xSearchError(error: unknown) {
  if (isSeamError(error)) return error;
  if (isAbortLike(error)) return webError('X search aborted', 'WEB_ABORTED', { cause: error });
  const mapped = isRecord(error) && typeof error.code === 'string' ? X_FAILURE_CODES.get(error.code) : undefined;
  return webError(`X search failed: ${errorMessage(error)}`, mapped ?? 'WEB_PROVIDER_ERROR', { cause: error });
}

export class XProvider {
  declare settings: () => XRouterSettings;
  declare resolveKey: XKeyResolver;
  declare wire: Wire | undefined;

  constructor({ settings, resolveKey, wire }: { settings: () => XRouterSettings; resolveKey: XKeyResolver; wire?: Wire }) {
    this.settings = settings;
    this.resolveKey = resolveKey;
    this.wire = wire;
  }

  get id() {
    return X_PROVIDER_ID;
  }

  get title() {
    return 'X / Twitter';
  }

  get description() {
    return {
      en: 'X (Twitter) tweet search through the signed-in web endpoint; cookie auth, off by default.',
      zh: 'X（Twitter）推文搜索：用浏览器 cookie 走网页端，默认关闭。',
    };
  }

  available() {
    const config = this.settings().xTools ?? {};
    return config.enabled === true && typeof config.cookieRef === 'string' && config.cookieRef.trim().length > 0;
  }

  async ready() {
    const config = this.settings().xTools ?? {};
    if (config.enabled !== true) return false;
    const reference = typeof config.cookieRef === 'string' ? config.cookieRef.trim() : '';
    if (reference.length === 0 || typeof this.resolveKey !== 'function') return false;
    try {
      return (await this.resolveKey(reference)) !== undefined;
    } catch {
      return false;
    }
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.xTools ?? {};
    if (config.enabled !== true) {
      throw webError('X search is disabled (xToolsEnabled=false)', 'WEB_PROVIDER_UNAVAILABLE');
    }
    const reference = typeof config.cookieRef === 'string' ? config.cookieRef.trim() : '';
    if (reference.length === 0) {
      throw webError('X cookie reference is not configured', 'WEB_PROVIDER_CREDENTIAL_MISSING');
    }
    try {
      const cookie = typeof this.resolveKey === 'function' ? await this.resolveKey(reference) : undefined;
      if (cookie === undefined) {
        throw webError(`X cookie credential is not configured (${reference})`, 'WEB_PROVIDER_CREDENTIAL_MISSING');
      }
      const timeoutMs = Math.min(Number(settings.requestTimeoutMs) || 30_000, 30_000);
      const client = new XClient({ cookie, timeoutMs, wire: this.wire });
      await client.init();
      const response = await searchWork(client, String(request.query ?? ''), {
        product: 'Top',
        count: clampCount(request.maxResults, 20, 100),
        signal,
      });
      return mapXTweetSearch(response, settings.maxSnippetChars);
    } catch (error) {
      throw xSearchError(error);
    }
  }
}
