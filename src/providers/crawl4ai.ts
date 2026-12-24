import type { WebFetchResult, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { isHTTPURL, joinURL } from '../http.ts';
import { webError } from '../errors.ts';
import { cleanMarkdown } from '../clean.ts';
import { nextUsageObservation, recordProviderUsage } from '../quotaStore.ts';
import { quotaIdentityFor } from '../quotaIdentity.ts';
import { isOfficialEndpoint } from '../settings.ts';
import {
  clampCount,
  hasCredential,
  isProviderAvailable,
  jsonHeaders,
  providerOperation,
  requireKey,
  seamSource,
  sourceHead,
  textResult,
} from './shared.ts';

export const CRAWL4AI_PROVIDER_ID = 'crawl4ai';

const REPLY_MARGIN_SECONDS = 5;

const MIN_TIMEOUT_SECONDS = 5;

const MAX_TIMEOUT_SECONDS = 120;

function officialCrawl4aiEndpoint(config: crawl4aiSettings): boolean {
  return isOfficialEndpoint('crawl4ai', config);
}

export interface crawl4aiSettings {
  enabled?: boolean;
  apiKeyEnv?: string;
  baseURL: string;
  fetchEnabled?: boolean;
  searchEnabled?: boolean;
  networkMode?: string;
}

export interface crawl4aiRouterSettings {
  crawl4ai: crawl4aiSettings;
  requestTimeoutMs: number;
  maxFetchChars: number;
  maxSnippetChars: number;
}

export type crawl4aiKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

function scrapeTimeoutSeconds(requestTimeoutMs: number): number {
  const budget = Math.floor(requestTimeoutMs / 1_000) - REPLY_MARGIN_SECONDS;
  return Math.min(MAX_TIMEOUT_SECONDS, Math.max(MIN_TIMEOUT_SECONDS, budget));
}

function recordBalance(response: Response | undefined, observed: number, identity?: string): void {
  const raw = response?.headers?.get?.('x-c4-balance');
  if (raw === null || raw === undefined || raw.trim().length === 0) return;
  const remaining = Number(raw);
  if (Number.isFinite(remaining)) recordProviderUsage(CRAWL4AI_PROVIDER_ID, { remaining }, observed, Date.now(), identity ?? '');
}

export function mapCrawl4aiSearch(data: unknown, maxChars = 800): WebSearchResult {
  if (data === null || typeof data !== 'object') throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
  const rows = Array.isArray((data as { rows?: unknown }).rows) ? (data as { rows: unknown[] }).rows : [];
  const sources = rows
    .map((item) => {
      const head = sourceHead(item);
      if (head === undefined) return undefined;
      const raw = (item as { snippet?: unknown }).snippet;
      const snippet = typeof raw === 'string' ? raw.trim().slice(0, maxChars) : '';
      return seamSource({ ...head, snippet, summary: snippet });
    })
    .filter((item): item is WebSearchSource => item !== undefined);
  return { sources, truncated: false };
}

export class crawl4aiProvider {
  settings: () => crawl4aiRouterSettings;
  resolveKey: crawl4aiKeyResolver;

  constructor({ settings, resolveKey }: { settings: () => crawl4aiRouterSettings; resolveKey: crawl4aiKeyResolver }) {
    this.settings = settings;
    this.resolveKey = resolveKey;
  }

  get id(): string {
    return CRAWL4AI_PROVIDER_ID;
  }

  get title(): string {
    return 'Crawl4AI';
  }

  get description(): { en: string; zh: string } {
    return {
      en: 'Crawl4AI Cloud search and scrape for complex public pages, subject to provider access controls.',
      zh: 'Crawl4AI Cloud 搜索与抓取，面向复杂公开页面并遵守服务商访问控制。',
    };
  }

  available(): boolean {
    return isProviderAvailable(this.settings().crawl4ai);
  }

  async ready(): Promise<boolean> {
    const config = this.settings().crawl4ai;
    return officialCrawl4aiEndpoint(config) && (await hasCredential(this.resolveKey, config));
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.crawl4ai;
    if (!officialCrawl4aiEndpoint(config)) {
      throw webError('Crawl4AI search requires the official Crawl4AI endpoint', 'WEB_PROVIDER_CREDENTIAL_MISSING');
    }
    const apiKey = requireKey(await this.resolveKey(config.apiKeyEnv), 'Crawl4AI API key');
    const observed = nextUsageObservation();
    return providerOperation({
      settings,
      provider: 'Crawl4AI',
      networkMode: config.networkMode,
      operation: 'search',
      url: joinURL(config.baseURL, '/tools/search'),
      request: {
        method: 'POST',
        headers: jsonHeaders(apiKey),
        body: { q: request.query, limit: clampCount(request.maxResults, 5, 20) },
        signal,
      },
      observe: (response) => recordBalance(response, observed, quotaIdentityFor(CRAWL4AI_PROVIDER_ID, config.baseURL, apiKey)),
      map: (data: unknown) => mapCrawl4aiSearch(data, settings.maxSnippetChars),
    });
  }

  async fetch(request: { url: string }, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    const config = settings.crawl4ai;
    if (!isHTTPURL(request.url)) throw webError('Crawl4AI fetch requires an absolute HTTP(S) URL', 'WEB_INVALID_URL');
    if (!officialCrawl4aiEndpoint(config)) {
      throw webError('Crawl4AI fetch requires the official Crawl4AI endpoint', 'WEB_PROVIDER_CREDENTIAL_MISSING');
    }
    const apiKey = requireKey(await this.resolveKey(config.apiKeyEnv), 'Crawl4AI API key');
    const observed = nextUsageObservation();
    const body = {
      url: request.url,
      format: 'md',
      timeout: scrapeTimeoutSeconds(settings.requestTimeoutMs),
    };
    return providerOperation({
      settings,
      provider: 'Crawl4AI',
      networkMode: config.networkMode,
      operation: 'fetch',
      isFetch: true,
      url: joinURL(config.baseURL, '/tools/scrape'),
      request: {
        method: 'POST',
        headers: jsonHeaders(apiKey),
        body,
        signal,
      },
      observe: (response) => recordBalance(response, observed, quotaIdentityFor(CRAWL4AI_PROVIDER_ID, config.baseURL, apiKey)),
      map: (data: unknown) => {
        if (data === null || typeof data !== 'object') throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
        const payload = data as { data?: { markdown?: unknown } };
        const markdown = typeof payload.data?.markdown === 'string' ? payload.data.markdown : '';
        if (markdown.length === 0) throw webError('scrape response has no markdown', 'WEB_INVALID_RESPONSE');
        return textResult(request.url, cleanMarkdown(markdown, request.url), settings.maxFetchChars);
      },
    });
  }
}
