import type { WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { attemptTimeoutMs } from '../deadline.ts';
import { joinURL } from '../http.ts';
import { isSeamError, webError } from '../errors.ts';
import { resolveRouting } from '../routing.ts';
import { cleanMarkdown, htmlToMarkdown } from '../clean.ts';
import {
  clampCount,
  dateBoundary,
  isProviderAvailable,
  jsonHeaders,
  operatorNote,
  providerOperation,
  queryWithoutOperators,
  seamSource,
  sourceHead,
  textResult,
  type OperatorKind,
  type RoutedFetchRequest,
} from './shared.ts';

export const FIRECRAWL_OFFICIAL_BASE_URL = 'https://api.firecrawl.dev';

export const FIRECRAWL_PROVIDER_ID = 'firecrawl';

export interface FirecrawlRouterSettings {
  firecrawl: { enabled?: boolean; apiKeyEnv?: string; baseURL: string; networkMode?: string };
  languageRouting?: boolean;
  requestTimeoutMs: number;
  maxSnippetChars: number;
  maxFetchChars: number;
}

export type FirecrawlKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

function isOfficial(baseURL: string): boolean {
  return baseURL.replace(/\/+$/u, '') === FIRECRAWL_OFFICIAL_BASE_URL;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

const STRIPPED_OPERATORS: readonly OperatorKind[] = ['site', 'lang', 'date'];
const APPLIED_OPERATORS: readonly OperatorKind[] = ['site', 'date'];

export function toMonthDayYear(value: unknown, endOfPeriod = false): string | undefined {
  const boundary = dateBoundary(value, { endOfPeriod });
  if (boundary === undefined) return undefined;
  const [year, month, day] = boundary.split('-');
  return `${month}/${day}/${year}`;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})?)?$/u;

function isIsoDate(value: string): boolean {
  return ISO_DATE.test(value) && Number.isFinite(Date.parse(value));
}

function businessFailure(operation: 'search' | 'fetch') {
  return webError(`Firecrawl ${operation} failed: the upstream service returned an error`, 'WEB_PROVIDER_ERROR');
}

export function mapFirecrawlSearch(data: unknown, maxChars = 800): WebSearchResult {
  if (!isRecord(data)) throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
  if (data.success !== true) {
    throw new Error(typeof data.error === 'string' && data.error.length > 0 ? data.error : 'Firecrawl search failed');
  }
  const payload = isRecord(data.data) ? data.data : {};
  const items = [...(Array.isArray(payload.web) ? payload.web : []), ...(Array.isArray(payload.news) ? payload.news : [])];
  const sources = items
    .map((item) => {
      const head = sourceHead(item);
      if (head === undefined) return undefined;
      const description =
        typeof item.description === 'string' ? item.description.trim() : typeof item.snippet === 'string' ? item.snippet.trim() : '';
      const snippet = description.slice(0, maxChars);
      const date = typeof item.date === 'string' ? item.date.trim() : '';
      return seamSource({ ...head, snippet, summary: snippet, publishedAt: isIsoDate(date) ? date : '' });
    })
    .filter((item) => item !== undefined);
  return { sources, truncated: false };
}

export class FirecrawlProvider {
  declare settings: () => FirecrawlRouterSettings;

  declare apiKey: string | undefined;

  constructor({ settings, apiKey }: { settings: () => FirecrawlRouterSettings; resolveKey: FirecrawlKeyResolver; apiKey?: string }) {
    this.apiKey = apiKey?.trim() || undefined;
    this.settings = settings;
  }

  get id() {
    return FIRECRAWL_PROVIDER_ID;
  }

  get title() {
    return 'Firecrawl';
  }

  get description() {
    return {
      en: 'Firecrawl Search and Scrape use your account when configured, or anonymous access without a key.',
      zh: '使用 Firecrawl 搜索和抓取。配置 Key 后使用对应账户，未配置时匿名访问。',
    };
  }

  available() {
    return isProviderAvailable(this.settings().firecrawl);
  }

  async ready() {
    return true;
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.firecrawl;
    const apiKey = isOfficial(config.baseURL) ? this.apiKey : undefined;
    const { intent, syntax } = resolveRouting(request, settings, Date.now());
    const note = operatorNote('Firecrawl', syntax, APPLIED_OPERATORS);
    const news = intent === 'news';
    const body: Record<string, unknown> = {
      query: queryWithoutOperators(request.query, syntax, STRIPPED_OPERATORS),
      limit: clampCount(request.maxResults, 10, 100),
      sources: news ? [{ type: 'web' }, { type: 'news' }] : [{ type: 'web' }],
    };
    if (syntax.site !== undefined) body.includeDomains = [syntax.site];
    if (syntax.after !== undefined || syntax.before !== undefined) {
      const minimum = syntax.after === undefined ? undefined : toMonthDayYear(syntax.after, false);
      const maximum = syntax.before === undefined ? undefined : toMonthDayYear(syntax.before, true);
      body.tbs = `cdr:1${minimum === undefined ? '' : `,cd_min:${minimum}`}${maximum === undefined ? '' : `,cd_max:${maximum}`}`;
    } else if (news) {
      body.tbs = 'qdr:w';
    }

    return providerOperation({
      settings,
      provider: 'Firecrawl',
      networkMode: config.networkMode,
      operation: 'search',
      anonymous: apiKey === undefined,
      url: joinURL(config.baseURL, '/v2/search'),
      request: { method: 'POST', headers: jsonHeaders(apiKey), body, signal },
      map: (data) => {
        let result: WebSearchResult;
        try {
          result = mapFirecrawlSearch(data, settings.maxSnippetChars);
        } catch (error) {
          if (isSeamError(error)) throw error;
          throw businessFailure('search');
        }
        return note === undefined ? result : { ...result, content: note };
      },
    });
  }

  async fetch(request: RoutedFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    const config = settings.firecrawl;
    const timeout = attemptTimeoutMs(settings.requestTimeoutMs, request.fetchDeadlineAt, Date.now());
    const delay = request.dynamicPage?.renderDelayMs;
    const official = isOfficial(config.baseURL);
    const apiKey = official ? this.apiKey : undefined;
    const useHtml = request.dynamicPage !== undefined && official;
    const waitFor = delay !== undefined && delay >= 1_000 && delay <= 10_000 ? delay + 1_000 : undefined;
    const render = waitFor !== undefined && timeout >= waitFor + 3_000 ? { waitFor, timeout } : {};
    return providerOperation({
      settings,
      provider: 'Firecrawl',
      networkMode: config.networkMode,
      operation: 'fetch',
      isFetch: true,
      anonymous: apiKey === undefined,
      url: joinURL(config.baseURL, '/v2/scrape'),
      request: {
        method: 'POST',
        headers: jsonHeaders(apiKey),
        body: {
          url: request.url,
          formats: [useHtml ? 'html' : 'markdown'],
          onlyMainContent: true,
          ...(request.dynamicPage === undefined ? {} : { maxAge: 0 }),
          ...render,
        },
        signal,
      },
      map: (data) => {
        if (!isRecord(data)) throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
        if (data.success !== true) {
          throw businessFailure('fetch');
        }
        const payload = isRecord(data.data) ? data.data : {};
        const metadata = isRecord(payload.metadata) ? payload.metadata : {};
        const returnedUrl = typeof metadata.url === 'string' && metadata.url.length > 0 ? metadata.url : request.url;
        const url = returnedUrl.startsWith(request.url + '#') ? request.url : returnedUrl;
        const rendered = useHtml ? htmlToMarkdown(payload.html, url, settings.maxFetchChars) : '';
        const content = rendered || cleanMarkdown(payload.markdown, url);
        if (content.length === 0) throw webError('scrape response has no readable content', 'WEB_INVALID_RESPONSE');
        const statusCode = typeof metadata.statusCode === 'number' ? metadata.statusCode : 200;
        return textResult(url, content, settings.maxFetchChars, statusCode);
      },
    });
  }
}
