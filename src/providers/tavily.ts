import type { WebFetchRequest, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { joinURL } from '../http.ts';
import { TAVILY_OFFICIAL_BASE_URL } from '../quotaIdentity.ts';
import { credentialBusinessFailure, safeCredentialError, webError } from '../errors.ts';
import { resolveRouting } from '../routing.ts';
import { cleanMarkdown } from '../clean.ts';
import {
  clampCount,
  dateBoundary,
  isProviderAvailable,
  jsonHeaders,
  providerOperation,
  queryWithoutOperators,
  seamSource,
  sourceHead,
  textResult,
} from './shared.ts';
import type { OperatorKind } from './shared.ts';

export const TAVILY_PROVIDER_ID = 'tavily';

const MAX_EXTRACT_CONTENT_CHARS = 12_000;

const STRIPPED_OPERATORS: readonly OperatorKind[] = ['site', 'lang', 'date'];
const DOMAIN_OPERATORS: readonly OperatorKind[] = ['site'];

interface TavilySettings {
  tavily: {
    enabled?: boolean;
    baseURL: string;
    apiKeyEnv?: string;
    includeAnswer?: boolean;
    networkMode?: string;
  };
  languageRouting?: boolean;
  requestTimeoutMs: number;
  maxSnippetChars: number;
  maxFetchChars: number;
}

type TavilyConfig = TavilySettings['tavily'];

type TavilyKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

interface TavilySearchBody {
  include_answer?: boolean;
  [key: string]: unknown;
}

export interface TavilySearchAdvancedOptions {
  readonly query: string;
  readonly searchDepth?: string;
  readonly maxResults?: number;
  readonly includeAnswer?: boolean;
  readonly includeRawContent?: boolean;
  readonly topic?: string;
  readonly timeRange?: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly includeDomains?: string[];
  readonly excludeDomains?: string[];
  readonly country?: string;
  readonly chunksPerSource?: number;
  readonly filterByPublishedDate?: boolean;
}

export interface TavilyExtractOptions {
  readonly extractDepth?: string;
  readonly format?: string;
  readonly includeImages?: boolean;
  readonly includePublishedDate?: boolean;
  readonly query?: string;
  readonly chunksPerSource?: number;
}

export interface TavilyExtractedPage {
  readonly url: string;
  readonly title?: string;
  readonly content: string;
  readonly truncated: boolean;
}

export interface TavilyExtractFailure {
  readonly url: string;
  readonly error: string;
}

export interface TavilyExtractOutcome {
  readonly results: readonly TavilyExtractedPage[];
  readonly failed: readonly TavilyExtractFailure[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function requestedFailureUrl(urls: readonly string[], value: string): string {
  const echo = URL.parse(value);
  if (!echo || (echo.protocol !== 'https:' && echo.protocol !== 'http:')) return '';
  return urls.find((url) => URL.parse(url)?.href === echo.href) ?? '';
}

function tavilyHeaders(): Record<string, string> {
  return jsonHeaders(undefined, { 'X-Tavily-Access-Mode': 'keyless' });
}

async function tavilySearch(
  settings: TavilySettings,
  config: TavilyConfig,
  body: TavilySearchBody,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  credential: boolean,
) {
  try {
    return await providerOperation({
      settings,
      provider: 'Tavily',
      operation: 'search',
      networkMode: config.networkMode,
      url: joinURL(config.baseURL, '/search'),
      request: { method: 'POST', headers, body, signal },
      map: (data) => mapTavilySearch(data, settings.maxSnippetChars, body.include_answer),
    });
  } catch (error) {
    if (!credential) throw error;
    throw safeCredentialError('Tavily', 'search', error);
  }
}

export function mapTavilySearch(data: unknown, maxChars = 800, includeAnswer = true): WebSearchResult {
  if (!isRecord(data)) throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
  const answer = includeAnswer && typeof data.answer === 'string' ? data.answer.trim() : '';
  const results = Array.isArray(data.results) ? data.results : [];
  const sources = results
    .map((item) => {
      const head = sourceHead(item);
      if (head === undefined) return undefined;
      const content =
        typeof item.raw_content === 'string' ? item.raw_content.trim() : typeof item.content === 'string' ? item.content.trim() : '';
      const snippet = content.slice(0, maxChars);
      const publishedAt = typeof item.published_date === 'string' ? item.published_date : '';
      return seamSource({ ...head, snippet, summary: snippet, publishedAt });
    })
    .filter((item): item is WebSearchSource => item !== undefined);
  return {
    ...(answer.length > 0 ? { content: answer } : {}),
    sources,
    truncated: false,
  };
}

export class TavilyProvider {
  declare settings: () => TavilySettings;
  declare apiKey: string | undefined;

  constructor({ settings, apiKey }: { settings: () => TavilySettings; resolveKey: TavilyKeyResolver; apiKey?: string }) {
    this.settings = settings;
    this.apiKey = apiKey?.trim() || undefined;
  }

  private headersFor(config: TavilyConfig): Record<string, string> {
    if (this.apiKey !== undefined && this.usesCredential(config)) return jsonHeaders(this.apiKey);
    return tavilyHeaders();
  }

  private usesCredential(config: TavilyConfig): boolean {
    return this.apiKey !== undefined && config.baseURL.replace(/\/+$/u, '') === TAVILY_OFFICIAL_BASE_URL;
  }

  get id() {
    return TAVILY_PROVIDER_ID;
  }

  get title() {
    return 'Tavily';
  }

  get description() {
    return {
      en: 'Tavily Search and Extract use your account when configured, or public access without a key.',
      zh: '使用 Tavily 搜索和提取正文。配置 Key 后使用对应账户，未配置时使用公开通道。',
    };
  }

  available() {
    return isProviderAvailable(this.settings().tavily);
  }

  async ready() {
    return true;
  }

  async searchAdvanced(options: TavilySearchAdvancedOptions, signal?: AbortSignal) {
    const settings = this.settings();
    const config = settings.tavily;
    const body: TavilySearchBody = {
      query: options.query,
      search_depth: options.searchDepth ?? 'basic',
      max_results: clampCount(options.maxResults, 10, 20),
      include_answer: options.includeAnswer ?? false,
      include_raw_content: options.includeRawContent ?? true,
      include_published_date: true,
    };
    if (options.topic !== undefined) body.topic = options.topic;
    if (options.timeRange !== undefined) body.time_range = options.timeRange;
    if (options.startDate !== undefined) body.start_date = options.startDate;
    if (options.endDate !== undefined) body.end_date = options.endDate;
    if (Array.isArray(options.includeDomains) && options.includeDomains.length > 0) {
      body.include_domains = options.includeDomains.slice(0, 20);
    }
    if (Array.isArray(options.excludeDomains) && options.excludeDomains.length > 0) {
      body.exclude_domains = options.excludeDomains.slice(0, 20);
    }
    if (options.country !== undefined) body.country = options.country;
    if (options.chunksPerSource !== undefined) body.chunks_per_source = options.chunksPerSource;
    if (options.filterByPublishedDate !== undefined) {
      body.filter_by_published_date = options.filterByPublishedDate;
    }
    return tavilySearch(settings, config, body, this.headersFor(config), signal, this.usesCredential(config));
  }

  async extractMany(urls: string[], options: TavilyExtractOptions, signal?: AbortSignal) {
    const settings = this.settings();
    const config = settings.tavily;
    const credential = this.usesCredential(config);
    const body: Record<string, unknown> = {
      urls,
      extract_depth: options.extractDepth ?? 'basic',
      format: options.format ?? 'markdown',
      include_images: options.includeImages ?? false,
      include_published_date: options.includePublishedDate ?? false,
    };
    if (options.query !== undefined) body.query = options.query;
    if (options.chunksPerSource !== undefined) body.chunks_per_source = options.chunksPerSource;
    try {
      return await providerOperation({
        settings,
        provider: 'Tavily',
        networkMode: config.networkMode,
        operation: 'extract',
        isFetch: true,
        url: joinURL(config.baseURL, '/extract'),
        request: { method: 'POST', headers: this.headersFor(config), body, signal },
        map: (data) => {
          if (!isRecord(data)) throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
          let remaining = MAX_EXTRACT_CONTENT_CHARS;
          const results = (Array.isArray(data.results) ? data.results : []).map((item) => {
            const url = typeof item?.url === 'string' ? item.url : '';
            const raw = typeof item?.raw_content === 'string' ? item.raw_content : '';
            const content = cleanMarkdown(raw, url);
            const limit = Math.max(0, Math.min(settings.maxFetchChars, remaining));
            const shown = content.slice(0, limit);
            const truncated = shown.length < content.length;
            remaining -= shown.length;
            return {
              url,
              ...(typeof item?.title === 'string' && item.title.length > 0 ? { title: item.title } : {}),
              ...(typeof item?.published_date === 'string' && item.published_date.length > 0 ? { publishedDate: item.published_date } : {}),
              content: shown,
              truncated,
            };
          });
          const failed = (Array.isArray(data.failed_results) ? data.failed_results : []).map((item) => {
            const rawUrl = isRecord(item) && typeof item.url === 'string' ? item.url : '';
            if (credential) {
              return { url: requestedFailureUrl(urls, rawUrl), error: 'extract failed' };
            }
            return {
              url: rawUrl,
              error: isRecord(item) && typeof item.error === 'string' ? item.error : 'extract failed',
            };
          });
          return { results, failed };
        },
      });
    } catch (error) {
      if (!credential) throw error;
      throw safeCredentialError('Tavily', 'extract', error);
    }
  }

  async search(request: WebSearchRequest, signal?: AbortSignal) {
    const settings = this.settings();
    const config = settings.tavily;
    const { intent, syntax, language } = resolveRouting(request, settings, Date.now());
    const news = intent === 'news';
    const body: TavilySearchBody = {
      query: queryWithoutOperators(request.query, syntax, STRIPPED_OPERATORS),
      search_depth: 'basic',
      max_results: clampCount(request.maxResults, 10, 20),
      include_answer: settings.tavily.includeAnswer === true,
      include_raw_content: true,
      ...(syntax.after === undefined && syntax.before === undefined ? {} : { filter_by_published_date: true }),
    };
    if (syntax.site !== undefined) body.include_domains = [syntax.site];
    if (language !== undefined) body.language = language;
    if (syntax.after !== undefined) body.start_date = dateBoundary(syntax.after);
    if (syntax.before !== undefined) body.end_date = dateBoundary(syntax.before, { endOfPeriod: true });
    if (news) {
      body.topic = 'news';
      if (syntax.after === undefined && syntax.before === undefined) body.time_range = 'week';
      body.include_published_date = true;
    }

    return tavilySearch(settings, config, body, this.headersFor(config), signal, this.usesCredential(config));
  }

  async searchWithDomains(request: WebSearchRequest, domains: string[], signal?: AbortSignal) {
    const settings = this.settings();
    const config = settings.tavily;
    const credential = this.usesCredential(config);
    const { syntax } = resolveRouting(request, settings, Date.now());
    try {
      return await providerOperation({
        settings,
        provider: 'Tavily',
        networkMode: config.networkMode,
        operation: 'search',
        url: joinURL(config.baseURL, '/search'),
        request: {
          method: 'POST',
          headers: this.headersFor(config),
          body: {
            query: queryWithoutOperators(request.query, syntax, DOMAIN_OPERATORS),
            search_depth: 'basic',
            max_results: Math.min(clampCount(request.maxResults, 5, 20), 10),
            include_answer: false,
            include_raw_content: false,
            include_domains: domains,
          },
          signal,
        },
        map: (data) => mapTavilySearch(data, settings.maxSnippetChars, false),
      });
    } catch (error) {
      if (!credential) throw error;
      throw safeCredentialError('Tavily', 'search', error);
    }
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal) {
    const settings = this.settings();
    const config = settings.tavily;
    const credential = this.usesCredential(config);
    try {
      return await providerOperation({
        settings,
        provider: 'Tavily',
        networkMode: config.networkMode,
        operation: 'fetch',
        isFetch: true,
        url: joinURL(config.baseURL, '/extract'),
        request: {
          method: 'POST',
          headers: this.headersFor(config),
          body: {
            urls: [request.url],
            extract_depth: 'basic',
            format: 'markdown',
            include_images: false,
            include_usage: false,
          },
          signal,
        },
        map: (data) => {
          if (!isRecord(data)) throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
          const first = Array.isArray(data.results) ? data.results[0] : undefined;
          const content = cleanMarkdown(
            typeof first?.raw_content === 'string' ? first.raw_content : '',
            typeof first?.url === 'string' && first.url.length > 0 ? first.url : request.url,
          );
          if (content.length === 0) {
            const failure = Array.isArray(data.failed_results) ? data.failed_results[0] : undefined;
            if (credential) {
              if (!isRecord(failure)) throw webError('Tavily fetch failed: extract response has no content', 'WEB_INVALID_RESPONSE');
              throw credentialBusinessFailure('Tavily', 'fetch', failure, 'WEB_INVALID_RESPONSE');
            }
            const error: Error & { code?: string } = new Error(
              typeof failure?.error === 'string' && failure.error.length > 0 ? failure.error : 'extract response has no content',
            );
            error.code = 'WEB_INVALID_RESPONSE';
            throw error;
          }
          return textResult(request.url, content, settings.maxFetchChars);
        },
      });
    } catch (error) {
      if (!credential) throw error;
      throw safeCredentialError('Tavily', 'fetch', error);
    }
  }
}
