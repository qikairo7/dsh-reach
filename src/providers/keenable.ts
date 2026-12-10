import type {
  WebFetchBody,
  WebFetchRequest,
  WebFetchResult,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from '@deepseek-ai/dsh-web/types';
import { isHTTPURL, joinURL } from '../http.ts';
import { webError } from '../errors.ts';
import { cleanMarkdown } from '../clean.ts';
import { resolveRouting } from '../routing.ts';
import { nextUsageObservation } from '../quotaStore.ts';
import {
  dateBoundary,
  isProviderAvailable,
  onlyDomainSources,
  providerOperation,
  queryWithoutOperators,
  resultList,
  seamSource,
  sourceHead,
  textResult,
  USER_AGENT,
} from './shared.ts';

export const KEENABLE_PROVIDER_ID = 'keenable';

export interface KeenableRouterSettings {
  keenable: { enabled?: boolean; apiKeyEnv?: string; baseURL: string };
  languageRouting?: boolean;
  requestTimeoutMs: number;
  maxSnippetChars: number;
  maxFetchChars: number;
}

export type KeenableKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

interface KeenableCallOptions<T> {
  url: string;
  method: string;
  body?: unknown;
  apiKey: string | undefined;
  signal?: AbortSignal;
  settings: { readonly requestTimeoutMs: number };
  operation: string;
  label: string;
  isFetch?: boolean;
  map: (data: unknown) => T;
}

interface KeenableFetchResult {
  url: string;
  statusCode: number;
  body: WebFetchBody;
  truncated: boolean;
  usage?: unknown;
}

interface KeenableProviderOptions {
  settings: () => KeenableRouterSettings;
  resolveKey: KeenableKeyResolver;
  onUsage?: (usage: unknown, observed: number) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function endpoint(baseURL: string, path: string, apiKey: string | undefined): string {
  return joinURL(baseURL, path) + (apiKey ? '' : '/public');
}

async function callKeenable<T>({
  url,
  method,
  body,
  apiKey,
  signal,
  settings,
  operation,
  label,
  isFetch,
  map,
}: KeenableCallOptions<T>): Promise<T> {
  const headers: Record<string, string> = {
    'user-agent': USER_AGENT,
    'x-keenable-title': 'dsh-reach',
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (apiKey) headers['x-api-key'] = apiKey;
  return providerOperation<T>({
    settings,
    provider: 'Keenable',
    operation,
    label,
    isFetch,
    url,
    request: { method, headers, body, signal, redirect: 'follow' },
    map,
  });
}

export function mapKeenableSearch(data: unknown, maxSnippetChars = 500): WebSearchResult {
  const sources: WebSearchSource[] = [];
  for (const item of resultList(data)) {
    if (!isRecord(item)) continue;
    const head = sourceHead(item);
    if (head === undefined) continue;
    const raw =
      [item.snippet, item.description].map((value) => (typeof value === 'string' ? value.trim() : '')).find((value) => value.length > 0) ??
      '';
    const snippet = raw.replace(/\s+/gu, ' ').slice(0, maxSnippetChars);
    const publishedAt = typeof item.published_at === 'string' ? item.published_at : '';
    sources.push(seamSource({ ...head, snippet, summary: snippet, publishedAt }));
  }
  const usage = isRecord(data) ? data.usage : undefined;
  return {
    sources,
    truncated: false,
    ...(usage !== null && typeof usage === 'object' ? { usage } : {}),
  };
}

export class KeenableProvider {
  declare settings: () => KeenableRouterSettings;
  declare resolveKey: KeenableKeyResolver;
  declare onUsage: ((usage: unknown, observed: number) => void) | undefined;

  constructor({ settings, resolveKey, onUsage }: KeenableProviderOptions) {
    this.settings = settings;
    this.resolveKey = resolveKey;
    this.onUsage = onUsage;
  }

  get id() {
    return KEENABLE_PROVIDER_ID;
  }
  get title() {
    return 'Keenable';
  }
  get description() {
    return {
      en: 'Keyless-capable search and clean Markdown fetch through Keenable.',
      zh: 'Keenable 搜索与干净 Markdown 抓取，可匿名使用。',
    };
  }

  available() {
    return isProviderAvailable(this.settings().keenable);
  }

  async ready() {
    return true;
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.keenable;
    const apiKey = await this.resolveKey(config.apiKeyEnv);
    const { syntax } = resolveRouting(request, settings, Date.now());
    const body: Record<string, unknown> = {
      query: queryWithoutOperators(request.query, syntax),
      snippet_max_length: Math.min(Math.max(settings.maxSnippetChars, 180), 10000),
      disable_cards: true,
    };
    if (syntax.site !== undefined) body.site = syntax.site;
    if (syntax.after !== undefined) body.published_after = dateBoundary(syntax.after);
    if (syntax.before !== undefined) body.published_before = dateBoundary(syntax.before, { endOfPeriod: true });
    if (typeof request.maxResults === 'number' && Number.isSafeInteger(request.maxResults) && request.maxResults > 0) {
      body.max_results = Math.min(request.maxResults, 50);
    }
    const observed = nextUsageObservation();
    const result = await callKeenable({
      url: endpoint(config.baseURL, '/v1/search', apiKey),
      method: 'POST',
      body,
      apiKey,
      signal,
      settings,
      operation: 'search',
      label: 'Keenable search',
      map: (data) => onlyDomainSources(mapKeenableSearch(data, settings.maxSnippetChars), syntax.site),
    });
    if (isRecord(result)) this.onUsage?.(result.usage, observed);
    return result;
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    const config = settings.keenable;
    if (!isHTTPURL(request.url)) throw webError('Keenable fetch requires an absolute HTTP(S) URL', 'WEB_INVALID_URL');
    const apiKey = await this.resolveKey(config.apiKeyEnv);
    const maxChars = Math.min(settings.maxFetchChars, 199999);
    const body = { urls: [request.url], content: { max_chars: maxChars + 1 }, retrieval: { max_age_hours: 0 } };
    const observed = nextUsageObservation();
    const result = await callKeenable({
      url: endpoint(config.baseURL, '/v1/fetch', apiKey),
      method: 'POST',
      body,
      apiKey,
      signal,
      settings,
      operation: 'fetch',
      label: 'Keenable fetch',
      isFetch: true,
      map: (data) => {
        const page = isRecord(data) && Array.isArray(data.results) ? data.results[0] : undefined;
        if (page === null || typeof page !== 'object') throw webError('response.results has no page', 'WEB_INVALID_RESPONSE');
        if (page.error !== null && typeof page.error === 'object') {
          throw webError(typeof page.error.message === 'string' ? page.error.message : 'fetch failed', 'WEB_PROVIDER_ERROR');
        }
        if (typeof page.content !== 'string') throw webError('response.results[0].content is not a string', 'WEB_INVALID_RESPONSE');
        const title = typeof page.title === 'string' ? page.title.trim() : '';
        const content = cleanMarkdown(
          title.length > 0 && !page.content.slice(0, 300).includes(title) ? '# ' + title + '\n\n' + page.content : page.content,
          request.url,
        );
        const mapped: KeenableFetchResult = { ...textResult(request.url, content, settings.maxFetchChars) };
        if (page.truncated === true || (Number.isSafeInteger(page.total_chars) && page.total_chars > page.content.length)) {
          mapped.truncated = true;
        }
        if (page.usage !== null && typeof page.usage === 'object') mapped.usage = page.usage;
        return mapped;
      },
    });
    if (isRecord(result)) this.onUsage?.(result.usage, observed);
    return result;
  }
}
