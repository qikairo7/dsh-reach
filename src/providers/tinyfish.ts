import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { cleanMarkdown } from '../clean.ts';
import { webError } from '../errors.ts';
import { isHTTPURL, joinURL } from '../http.ts';
import { resolveRouting } from '../routing.ts';
import {
  dateBoundary,
  hasCredential,
  providerOperation,
  queryWithoutOperators,
  requireKey,
  seamSource,
  sourceHead,
  textResult,
  USER_AGENT,
} from './shared.ts';
import type { OperatorKind } from './shared.ts';

export const TINYFISH_PROVIDER_ID = 'tinyfish';

const STRIPPED_OPERATORS: readonly OperatorKind[] = ['site', 'lang', 'date'];

export interface TinyFishRouterSettings {
  tinyfish: {
    enabled?: boolean;
    apiKeyEnv?: string;
    baseURL: string;
    fetchBaseURL: string;
    networkMode?: string;
  };
  languageRouting?: boolean;
  requestTimeoutMs: number;
  maxSnippetChars: number;
  maxFetchChars: number;
}

export type TinyFishKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function tinyfishHeaders(apiKey: string, json: boolean): Record<string, string> {
  return {
    'X-API-Key': apiKey,
    'user-agent': USER_AGENT,
    ...(json ? { 'content-type': 'application/json' } : {}),
  };
}

function searchEndpoint(baseURL: string, params: URLSearchParams): string {
  const url = new URL(joinURL(baseURL, '/'));
  url.search = params.toString();
  return url.toString();
}

export function mapTinyFishSearch(data: unknown, maxChars = 800): WebSearchResult {
  if (!isRecord(data)) throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
  if (!Array.isArray(data.results)) throw webError('response.results is not an array', 'WEB_INVALID_RESPONSE');
  const sources = data.results
    .map((item) => {
      const head = sourceHead(item);
      if (head === undefined) return undefined;
      const raw = typeof item.snippet === 'string' ? item.snippet.trim() : '';
      const snippet = raw.slice(0, maxChars);
      const publishedAt = typeof item.date === 'string' ? item.date.trim() : '';
      return seamSource({ ...head, snippet, summary: snippet, publishedAt });
    })
    .filter((item): item is WebSearchSource => item !== undefined);
  return { sources, truncated: false };
}

export function mapTinyFishFetch(data: unknown, requestUrl: string, maxChars: number): WebFetchResult {
  if (!isRecord(data)) throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
  const results = Array.isArray(data.results) ? data.results : undefined;
  const page = results?.[0];
  if (!isRecord(page)) {
    const errors = Array.isArray(data.errors) ? data.errors : [];
    const first = errors.find((entry) => isRecord(entry) && entry.url === requestUrl) ?? errors.find(isRecord);
    if (isRecord(first)) {
      const code = typeof first.error === 'string' && first.error.length > 0 ? first.error : 'fetch failed';
      const status = typeof first.status === 'number' ? ` (HTTP ${first.status})` : '';
      const requestId = typeof data.request_id === 'string' && data.request_id.length > 0 ? ` [request_id ${data.request_id}]` : '';
      throw webError(`${code}${status}${requestId}`, 'WEB_PROVIDER_ERROR');
    }
    if (results === undefined) throw webError('response.results is not an array', 'WEB_INVALID_RESPONSE');
    throw webError('response.results has no page', 'WEB_INVALID_RESPONSE');
  }
  if (typeof page.text !== 'string') throw webError('response.results[0].text is not a string', 'WEB_INVALID_RESPONSE');
  const finalURL = typeof page.final_url === 'string' && isHTTPURL(page.final_url) ? page.final_url : requestUrl;
  const content = cleanMarkdown(page.text, finalURL);
  if (content.length === 0) throw webError('fetch response has no content', 'WEB_INVALID_RESPONSE');
  return textResult(finalURL, content, maxChars);
}

export class TinyFishProvider {
  declare settings: () => TinyFishRouterSettings;
  declare resolveKey: TinyFishKeyResolver;

  constructor({ settings, resolveKey }: { settings: () => TinyFishRouterSettings; resolveKey: TinyFishKeyResolver }) {
    this.settings = settings;
    this.resolveKey = resolveKey;
  }

  get id() {
    return TINYFISH_PROVIDER_ID;
  }

  get title() {
    return 'TinyFish';
  }

  get description() {
    return {
      en: 'TinyFish search and cloud fetch with daily free allowances and wallet billing beyond them.',
      zh: 'TinyFish 搜索与云端抓取；每日免费额度，超出后由钱包余额计费。',
    };
  }

  available() {
    const config = this.settings().tinyfish;
    return config.enabled === true && isHTTPURL(config.baseURL) && isHTTPURL(config.fetchBaseURL);
  }

  async ready() {
    return hasCredential(this.resolveKey, this.settings().tinyfish);
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.tinyfish;
    const apiKey = requireKey(await this.resolveKey(config.apiKeyEnv), 'TinyFish API key');
    const { intent, syntax, language } = resolveRouting(request, settings, Date.now());
    const params = new URLSearchParams();
    params.set('query', queryWithoutOperators(request.query, syntax, STRIPPED_OPERATORS));
    if (syntax.site !== undefined) params.set('include_domains', syntax.site);
    if (language !== undefined && language.length > 0) params.set('language', language);
    if (syntax.after !== undefined) {
      const after = dateBoundary(syntax.after);
      if (after !== undefined) params.set('after_date', after);
    }
    if (syntax.before !== undefined) {
      const before = dateBoundary(syntax.before, { endOfPeriod: true });
      if (before !== undefined) params.set('before_date', before);
    }
    if (intent === 'news') params.set('domain_type', 'news');
    return providerOperation({
      settings,
      provider: 'TinyFish',
      networkMode: config.networkMode,
      operation: 'search',
      url: searchEndpoint(config.baseURL, params),
      request: { method: 'GET', headers: tinyfishHeaders(apiKey, false), signal },
      map: (data) => mapTinyFishSearch(data, settings.maxSnippetChars),
    });
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    const config = settings.tinyfish;
    if (!isHTTPURL(request.url)) throw webError('TinyFish fetch requires an absolute HTTP(S) URL', 'WEB_INVALID_URL');
    const apiKey = requireKey(await this.resolveKey(config.apiKeyEnv), 'TinyFish API key');
    return providerOperation({
      settings,
      provider: 'TinyFish',
      networkMode: config.networkMode,
      operation: 'fetch',
      isFetch: true,
      url: joinURL(config.fetchBaseURL, '/'),
      request: {
        method: 'POST',
        headers: tinyfishHeaders(apiKey, true),
        body: { urls: [request.url], format: 'markdown' },
        signal,
      },
      map: (data) => mapTinyFishFetch(data, request.url, settings.maxFetchChars),
    });
  }
}
