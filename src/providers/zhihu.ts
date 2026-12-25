import type { WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { joinURL, requestJSON, isHTTPURL } from '../http.ts';
import { decodeHtmlEntities } from '../clean.ts';
import { failureStatus, isAbortLike, isSeamError, webError } from '../errors.ts';
import { hasHan } from '../text.ts';
import { isOfficialEndpoint } from '../settings.ts';
import { resolveRouting } from '../routing.ts';
import type { RoutingFacts } from '../routing.ts';
import type { QuerySyntax } from '../query.ts';
import { dateBoundary, jsonHeaders, operatorNote, queryWithoutOperators, requireKey } from './shared.ts';
import type { OperatorKind } from './shared.ts';

export const ZHIHU_PROVIDER_ID = 'zhihu';
export const ZHIHU_SITE_PROVIDER_ID = 'zhihu-site';

const ZHIHU_DOMAIN = 'zhihu.com';

const STRIPPED_OPERATORS: readonly OperatorKind[] = ['site', 'lang', 'date'];

type ZhihuTargetMode = 'global' | 'site';

interface ZhihuRouterSettings {
  zhihu: {
    enabled?: boolean;
    searchMode?: string;
    baseURL: string;
    apiKeyEnv?: string;
    includeMetadata?: boolean;
    networkMode?: string;
  };
  languageRouting?: boolean;
  requestTimeoutMs: number;
  maxSnippetChars: number;
}

type ZhihuKeyLookup = (reference: string | undefined) => Promise<string | undefined>;

interface ZhihuSearchRequest extends WebSearchRequest {
  readonly routing?: RoutingFacts;
}

interface ZhihuSearchOptions {
  readonly mode: ZhihuTargetMode;
  readonly query: string;
  readonly count: number;
  readonly settings: ZhihuRouterSettings;
  readonly resolveKey: ZhihuKeyLookup;
  readonly routing: RoutingFacts | undefined;
  readonly signal: AbortSignal | undefined;
}

interface ZhihuSearchContext {
  readonly settings: ZhihuRouterSettings;
  readonly target: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function safeZhihuBusinessCode(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^-?\d{1,6}$/u.test(trimmed) ? trimmed : undefined;
}

function zhihuBusinessError(code: unknown) {
  const safeCode = safeZhihuBusinessCode(code);
  const suffix = safeCode === undefined ? '' : ` (business code ${safeCode})`;
  if (safeCode === '30001') {
    return webError(`Zhihu search rate limit reached${suffix}. Try again later.`, 'WEB_RATE_LIMITED');
  }
  return webError(`Zhihu search failed${suffix}`, 'WEB_PROVIDER_ERROR');
}

function safeZhihuCause(error: unknown): { status?: number; retryAfterMs?: number } | undefined {
  if (!isRecord(error)) return undefined;
  const status = failureStatus(error);
  const cause = isRecord(error.cause) ? error.cause : undefined;
  const retryAfterMs =
    typeof error.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs) && error.retryAfterMs > 0
      ? error.retryAfterMs
      : cause !== undefined && typeof cause.retryAfterMs === 'number' && Number.isFinite(cause.retryAfterMs) && cause.retryAfterMs > 0
        ? cause.retryAfterMs
        : undefined;
  if (status === undefined && retryAfterMs === undefined) return undefined;
  return {
    ...(status === undefined ? {} : { status }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  };
}

function normalizeZhihuSearchError(error: unknown, label: string, timeoutMs: number) {
  if (isSeamError(error)) return error;
  const cause = safeZhihuCause(error);
  const options = cause === undefined ? {} : { cause };
  if (isAbortLike(error)) {
    return webError(`${label} search aborted`, 'WEB_ABORTED', options);
  }
  const code = isRecord(error) && typeof error.code === 'string' ? error.code : undefined;
  const rawCause = isRecord(error) && isRecord(error.cause) ? error.cause : undefined;
  const causeName = rawCause !== undefined && typeof rawCause.name === 'string' ? rawCause.name : undefined;
  if (code === 'WEB_FETCH_TIMEOUT' || (isRecord(error) && error.name === 'TimeoutError') || causeName === 'TimeoutError') {
    return webError(
      `${label} search timed out after ${timeoutMs} ms`,
      code === 'WEB_FETCH_TIMEOUT' ? 'WEB_FETCH_TIMEOUT' : 'WEB_PROVIDER_ERROR',
      options,
    );
  }
  const status = failureStatus(error);
  if (status === 429) {
    return webError(`${label} search rate limited (HTTP 429). Try again later.`, 'WEB_RATE_LIMITED', options);
  }
  if (status === 401 || status === 403) {
    return webError(`${label} search failed (HTTP ${status}). Check the API key and permissions.`, 'WEB_PROVIDER_ERROR', options);
  }
  if (status !== undefined && status >= 500 && status <= 599) {
    return webError(
      `${label} search failed (HTTP ${status}). Provider temporarily unavailable. Try again later.`,
      'WEB_PROVIDER_ERROR',
      options,
    );
  }
  if (status !== undefined) {
    return webError(`${label} search failed (HTTP ${status})`, 'WEB_PROVIDER_ERROR', options);
  }
  if (code === 'WEB_RATE_LIMITED') {
    return webError(`${label} search rate limited. Try again later.`, code, options);
  }
  if (code === 'WEB_INVALID_RESPONSE') {
    return webError(`${label} search returned an invalid response`, code, options);
  }
  if (code === 'WEB_PROVIDER_CREDENTIAL_MISSING') {
    return webError(`${label} search credential is not configured`, code, options);
  }
  return webError(`${label} search failed. Check the network and try again.`, 'WEB_PROVIDER_ERROR', options);
}

export function isZhihuHost(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const host = value.trim().toLowerCase().split(/[/?#]/u)[0].split(':')[0].replace(/\.+$/u, '');
  return host === ZHIHU_DOMAIN || host.endsWith(`.${ZHIHU_DOMAIN}`);
}

function resolveZhihuTarget({ mode, syntax }: { readonly mode: ZhihuTargetMode; readonly syntax: QuerySyntax }): ZhihuTargetMode {
  if (mode === 'site') return 'site';
  return isZhihuHost(syntax.site) ? 'site' : mode;
}

function zhihuAvailable(settings: () => ZhihuRouterSettings, blockedMode: ZhihuTargetMode): boolean {
  const config = settings().zhihu;
  return config.enabled === true && config.searchMode !== blockedMode && isHTTPURL(config.baseURL) && isOfficialEndpoint('zhihu', config);
}

function zhihuSearchContext(provider: { readonly settings: () => ZhihuRouterSettings }, request: WebSearchRequest): ZhihuSearchContext {
  const requested = request.maxResults;
  const target = requested !== undefined && Number.isSafeInteger(requested) && requested > 0 ? requested : 10;
  return { settings: provider.settings(), target };
}

function plainText(value: unknown): string {
  if (typeof value !== 'string') return '';
  let text = value;
  for (;;) {
    const stripped = text.replace(/<[^<>]*>/gu, '');
    if (stripped === text) break;
    text = stripped;
  }
  return decodeHtmlEntities(text).replace(/\s+/gu, ' ').trim();
}

function epochSecondsToISO(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value * 1000).toISOString() : undefined;
}

export function toEpochBoundary(value: unknown, endOfPeriod = false): number | undefined {
  const boundary = dateBoundary(value, { endOfPeriod });
  if (boundary === undefined) return undefined;
  const parsed = new Date(`${boundary}T00:00:00Z`);
  return Math.floor(parsed.getTime() / 1000) + (endOfPeriod ? 86_399 : 0);
}

export function mapZhihuSearch(data: unknown, maxChars = 800, includeMetadata = true): WebSearchResult {
  if (!isRecord(data)) {
    throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
  }
  if (data.Code !== 0) {
    throw zhihuBusinessError(data.Code);
  }
  const items: unknown[] = isRecord(data.Data) && Array.isArray(data.Data.Items) ? data.Data.Items : [];
  const sources = items
    .map((item) => {
      if (!isRecord(item)) return undefined;
      const url = typeof item.Url === 'string' ? item.Url.trim() : '';
      if (!isHTTPURL(url)) return undefined;
      const title = plainText(item.Title);
      const text = plainText(item.ContentText);
      const signals: string[] = [];
      if (includeMetadata) {
        const author = typeof item.AuthorName === 'string' ? item.AuthorName.trim() : '';
        if (author.length > 0 && author !== '知乎用户') signals.push(`作者：${author}`);
        if (typeof item.VoteUpCount === 'number') signals.push(`赞同 ${item.VoteUpCount}`);
        if (typeof item.CommentCount === 'number') signals.push(`评论 ${item.CommentCount}`);
      }
      const prefix = signals.length > 0 ? `[${signals.join('；')}] ` : '';
      const snippet = `${prefix}${text}`.slice(0, maxChars);
      const publishedAt = epochSecondsToISO(item.EditTime ?? item.CreateTime);
      return {
        url,
        ...(title.length > 0 ? { title } : {}),
        ...(snippet.length > 0 ? { snippet, summary: snippet } : {}),
        ...(publishedAt === undefined ? {} : { publishedAt }),
      };
    })
    .filter((item): item is WebSearchSource => item !== undefined);
  return { sources, truncated: false };
}

async function requestZhihu({ mode, query, count, settings, resolveKey, routing, signal }: ZhihuSearchOptions): Promise<WebSearchResult> {
  const config = settings.zhihu;
  if (!isOfficialEndpoint('zhihu', config)) {
    throw webError('Zhihu search requires the official Zhihu endpoint', 'WEB_PROVIDER_CREDENTIAL_MISSING');
  }
  const apiKey = requireKey(await resolveKey(config.apiKeyEnv), 'Zhihu Access Secret');
  const { intent, syntax } = resolveRouting({ query, routing }, settings, Date.now());
  const isSite = mode === 'site';
  const path = isSite ? '/api/v1/content/zhihu_search' : '/api/v1/content/global_search';
  const url = new URL(joinURL(config.baseURL, path));
  url.searchParams.set('Query', queryWithoutOperators(query, syntax, STRIPPED_OPERATORS));
  url.searchParams.set('Count', String(Math.min(Math.max(count, 1), isSite ? 10 : 20)));
  const content = isSite ? operatorNote('Zhihu site', syntax, ['site']) : operatorNote('Zhihu', syntax, ['site', 'date']);
  if (isSite && (intent === 'news' || syntax.after !== undefined || syntax.before !== undefined)) {
    url.searchParams.set('SortBy', 'EditTime:desc');
  }
  if (!isSite) {
    url.searchParams.set('SearchDB', intent === 'news' ? 'realtime' : 'all');
    const filters: string[] = [];
    if (syntax.site !== undefined) filters.push(`host=="${syntax.site}"`);
    if (syntax.after !== undefined) {
      const epoch = toEpochBoundary(syntax.after, false);
      if (epoch !== undefined) filters.push(`publish_time>=${epoch}`);
    }
    if (syntax.before !== undefined) {
      const epoch = toEpochBoundary(syntax.before, true);
      if (epoch !== undefined) filters.push(`publish_time<=${epoch}`);
    }
    if (filters.length > 0) url.searchParams.set('Filter', filters.join(' AND '));
  }
  const { data } = await requestJSON(url.toString(), {
    method: 'GET',
    headers: jsonHeaders(apiKey, {
      'x-request-timestamp': String(Math.floor(Date.now() / 1000)),
    }),
    signal,
    timeoutMs: settings.requestTimeoutMs,
    provider: 'Zhihu',
    operation: 'search',
    networkMode: config.networkMode,
  });
  const mapped = mapZhihuSearch(data, settings.maxSnippetChars, config.includeMetadata);
  return content === undefined ? mapped : { ...mapped, content };
}

abstract class ZhihuSearchProviderBase {
  declare settings: () => ZhihuRouterSettings;
  declare resolveKey: ZhihuKeyLookup;

  constructor({ settings, resolveKey }: { settings: () => ZhihuRouterSettings; resolveKey: ZhihuKeyLookup }) {
    this.settings = settings;
    this.resolveKey = resolveKey;
  }

  async ready(): Promise<boolean> {
    return (await this.resolveKey(this.settings().zhihu.apiKeyEnv)) !== undefined;
  }

  async search(request: ZhihuSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const { settings, target } = zhihuSearchContext(this, request);
    try {
      return await this.runSearch(request, settings, target, signal);
    } catch (error) {
      throw normalizeZhihuSearchError(error, this.label, settings.requestTimeoutMs);
    }
  }

  protected abstract get label(): string;

  protected abstract runSearch(
    request: ZhihuSearchRequest,
    settings: ZhihuRouterSettings,
    target: number,
    signal: AbortSignal | undefined,
  ): Promise<WebSearchResult>;
}

export class ZhihuProvider extends ZhihuSearchProviderBase {
  get id(): string {
    return ZHIHU_PROVIDER_ID;
  }

  get title(): string {
    return '知乎全网搜索';
  }

  get description(): { en: string; zh: string } {
    return {
      en: 'Zhihu global web search; Chinese queries are supplemented with Zhihu site search.',
      zh: '知乎全网搜索；中文查询会用知乎站内搜索补足结果。',
    };
  }

  available() {
    return zhihuAvailable(this.settings, 'site');
  }

  protected get label(): string {
    return 'Zhihu';
  }

  protected async runSearch(
    request: ZhihuSearchRequest,
    settings: ZhihuRouterSettings,
    target: number,
    signal: AbortSignal | undefined,
  ): Promise<WebSearchResult> {
    const { syntax } = resolveRouting({ query: request.query, routing: request.routing }, settings, Date.now());
    const mode = resolveZhihuTarget({ mode: 'global', syntax });
    const primary = await requestZhihu({
      mode,
      query: request.query,
      count: target,
      settings,
      resolveKey: this.resolveKey,
      routing: request.routing,
      signal,
    });
    const sources = [...primary.sources];
    if (mode === 'global' && hasHan(request.query) && sources.length < target) {
      try {
        const supplement = await requestZhihu({
          mode: 'site',
          query: request.query,
          count: Math.min(target - sources.length, 10),
          settings,
          resolveKey: this.resolveKey,
          routing: request.routing,
          signal,
        });
        const seen = new Set(sources.map((source) => source.url));
        for (const source of supplement.sources) {
          if (seen.has(source.url)) continue;
          seen.add(source.url);
          sources.push(source);
          if (sources.length >= target) break;
        }
      } catch (error) {
        if (isAbortLike(error)) throw error;
      }
    }
    return {
      sources: sources.slice(0, target),
      truncated: false,
      ...(primary.content === undefined ? {} : { content: primary.content }),
    };
  }
}

export class ZhihuSiteProvider extends ZhihuSearchProviderBase {
  get id(): string {
    return ZHIHU_SITE_PROVIDER_ID;
  }

  get title(): string {
    return '知乎站内搜索';
  }

  get description(): { en: string; zh: string } {
    return {
      en: 'Zhihu site search only; returns Zhihu answers and articles.',
      zh: '仅搜索知乎站内内容，返回知乎问答与文章。',
    };
  }

  available() {
    return zhihuAvailable(this.settings, 'global');
  }

  protected get label(): string {
    return 'Zhihu site';
  }

  protected async runSearch(
    request: ZhihuSearchRequest,
    settings: ZhihuRouterSettings,
    target: number,
    signal: AbortSignal | undefined,
  ): Promise<WebSearchResult> {
    return requestZhihu({
      mode: 'site',
      query: request.query,
      count: target,
      settings,
      resolveKey: this.resolveKey,
      routing: request.routing,
      signal,
    });
  }
}
