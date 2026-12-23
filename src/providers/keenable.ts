import type {
  WebFetchBody,
  WebFetchRequest,
  WebFetchResult,
  WebSearchRequest,
  WebSearchResult,
  WebSearchSource,
} from '@deepseek-ai/dsh-web/types';
import { isHTTPURL, joinURL } from '../http.ts';
import { credentialBusinessFailure, safeCredentialError, webError } from '../errors.ts';
import { cleanMarkdown } from '../clean.ts';
import { KEENABLE_OFFICIAL_BASE_URL } from '../quotaIdentity.ts';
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
  keenable: { enabled?: boolean; apiKeyEnv?: string; baseURL: string; networkMode?: string };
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
  signal?: AbortSignal;
  settings: { readonly requestTimeoutMs: number };
  operation: string;
  label: string;
  isFetch?: boolean;
  apiKey?: string;
  redirect: 'error' | 'follow';
  networkMode?: string;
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
  apiKey?: string;
  onUsage?: (usage: unknown, observed: number) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function endpoint(baseURL: string, path: string, authenticated: boolean): string {
  const url = joinURL(baseURL, path);
  return authenticated ? url : `${url}/public`;
}

async function callKeenable<T>({
  url,
  method,
  body,
  signal,
  settings,
  operation,
  label,
  isFetch,
  apiKey,
  redirect,
  networkMode,
  map,
}: KeenableCallOptions<T>): Promise<T> {
  const headers: Record<string, string> = {
    'user-agent': USER_AGENT,
    'X-Keenable-Title': 'dsh-reach',
  };
  if (apiKey !== undefined) headers['x-api-key'] = apiKey;
  if (body !== undefined) headers['content-type'] = 'application/json';
  try {
    return await providerOperation<T>({
      settings,
      provider: 'Keenable',
      networkMode,
      operation,
      label,
      isFetch,
      url,
      request: { method, headers, body, signal, redirect },
      map,
    });
  } catch (error) {
    if (apiKey === undefined) throw error;
    throw safeCredentialError('Keenable', operation, error);
  }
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
  declare apiKey: string | undefined;
  declare onUsage: ((usage: unknown, observed: number) => void) | undefined;

  constructor({ settings, resolveKey, apiKey, onUsage }: KeenableProviderOptions) {
    this.settings = settings;
    this.resolveKey = resolveKey;
    this.apiKey = apiKey?.trim() || undefined;
    this.onUsage = onUsage;
  }

  private accountApiKey(config: KeenableRouterSettings['keenable']): string | undefined {
    if (this.apiKey === undefined || this.apiKey.trim().length === 0) return undefined;
    return config.baseURL.replace(/\/+$/u, '') === KEENABLE_OFFICIAL_BASE_URL ? this.apiKey : undefined;
  }

  get id() {
    return KEENABLE_PROVIDER_ID;
  }
  get title() {
    return 'Keenable';
  }
  get description() {
    return {
      en: 'Keenable search and Markdown extraction use your account when configured, or public access without a key.',
      zh: '使用 Keenable 搜索和提取 Markdown 正文。配置 Key 后使用对应账户，未配置时使用公开通道。',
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
    const apiKey = this.accountApiKey(config);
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
      url: endpoint(config.baseURL, '/v1/search', apiKey !== undefined),
      method: 'POST',
      body,
      signal,
      settings,
      operation: 'search',
      label: 'Keenable search',
      apiKey,
      redirect: apiKey === undefined ? 'follow' : 'error',
      networkMode: config.networkMode,
      map: (data) => onlyDomainSources(mapKeenableSearch(data, settings.maxSnippetChars), syntax.site),
    });
    if (isRecord(result)) this.onUsage?.(result.usage, observed);
    return result;
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    const config = settings.keenable;
    const apiKey = this.accountApiKey(config);
    if (!isHTTPURL(request.url)) throw webError('Keenable fetch requires an absolute HTTP(S) URL', 'WEB_INVALID_URL');
    const maxChars = Math.min(settings.maxFetchChars, 199999);
    const body = { urls: [request.url], content: { max_chars: maxChars + 1 }, retrieval: { max_age_hours: 0 } };
    const observed = nextUsageObservation();
    const result = await callKeenable({
      url: endpoint(config.baseURL, '/v1/fetch', apiKey !== undefined),
      method: 'POST',
      body,
      signal,
      settings,
      operation: 'fetch',
      label: 'Keenable fetch',
      isFetch: true,
      apiKey,
      redirect: apiKey === undefined ? 'follow' : 'error',
      networkMode: config.networkMode,
      map: (data) => {
        const page = isRecord(data) && Array.isArray(data.results) ? data.results[0] : undefined;
        if (!isRecord(page)) throw webError('response.results has no page', 'WEB_INVALID_RESPONSE');
        if (isRecord(page.error)) {
          if (apiKey !== undefined) throw credentialBusinessFailure('Keenable', 'fetch', page.error);
          throw webError(typeof page.error.message === 'string' ? page.error.message : 'fetch failed', 'WEB_PROVIDER_ERROR');
        }
        if (typeof page.content !== 'string') throw webError('response.results[0].content is not a string', 'WEB_INVALID_RESPONSE');
        const title = typeof page.title === 'string' ? page.title.trim() : '';
        const content = cleanMarkdown(
          title.length > 0 && !page.content.slice(0, 300).includes(title) ? '# ' + title + '\n\n' + page.content : page.content,
          request.url,
        );
        const mapped: KeenableFetchResult = { ...textResult(request.url, content, settings.maxFetchChars) };
        if (
          page.truncated === true ||
          (typeof page.total_chars === 'number' && Number.isSafeInteger(page.total_chars) && page.total_chars > page.content.length)
        ) {
          mapped.truncated = true;
        }
        const usage = isRecord(data) && isRecord(data.usage) ? data.usage : isRecord(page.usage) ? page.usage : undefined;
        if (usage !== undefined) mapped.usage = usage;
        return mapped;
      },
    });
    if (isRecord(result)) this.onUsage?.(result.usage, observed);
    return result;
  }
}
