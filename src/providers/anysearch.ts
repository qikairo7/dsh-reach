import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { webError, toWebError } from '../errors.ts';
import { resolveRouting } from '../routing.ts';
import { cleanMarkdown } from '../clean.ts';
import { summarizeContent } from '../summarize.ts';
import { clampCount, isProviderAvailable, operatorNote, queryWithoutOperators, seamSource, sourceHead, textResult } from './shared.ts';
import type { OperatorKind } from './shared.ts';
import { AnySearchClient, AnySearchClientError, ANYSEARCH_HTTP_TIMEOUT_MS } from './anysearchClient.ts';

export const ANYSEARCH_PROVIDER_ID = 'anysearch';

const STRIPPED_OPERATORS: readonly OperatorKind[] = ['site', 'lang', 'date'];
const APPLIED_OPERATORS: readonly OperatorKind[] = ['lang'];

interface AnySearchSettings {
  anysearch: {
    enabled?: boolean;
    searchEnabled?: boolean;
    fetchEnabled?: boolean;
    apiKeyEnv?: string;
    baseURL: string;
    tag?: string;
    zone?: 'auto' | 'cn' | 'intl';
    cleanContent?: boolean;
    networkMode?: string;
  };
  languageRouting?: boolean;
  requestTimeoutMs: number;
  maxSnippetChars: number;
  maxFetchChars: number;
}

type AnySearchKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

interface AnySearchSourceItem {
  readonly url?: string;
  readonly title?: string;
  readonly snippet?: string;
  readonly content?: string;
  readonly date?: string;
  readonly published_at?: string;
}

export function mapAnySearchSource(item: AnySearchSourceItem, maxChars = 800, query = ''): WebSearchSource | undefined {
  const head = sourceHead(item);
  if (head === undefined) return undefined;
  const snippet = typeof item.snippet === 'string' ? item.snippet.trim() : '';
  const content = typeof item.content === 'string' ? item.content.trim() : '';
  const date = typeof item.date === 'string' ? item.date.trim() : typeof item.published_at === 'string' ? item.published_at.trim() : '';
  const summary = summarizeContent(content || snippet, query, 800, Math.min(maxChars, 1500));
  return seamSource({ ...head, snippet, summary, publishedAt: date });
}

export function anySearchErrorCode(error: unknown): string {
  if (error instanceof AnySearchClientError && error.kind === 'aborted') return 'WEB_ABORTED';
  if (error instanceof AnySearchClientError && error.kind === 'invalid-echo') return 'WEB_BLOCKED_URL';
  if (error instanceof AnySearchClientError && error.httpStatus === 429) return 'WEB_RATE_LIMITED';
  if (error instanceof AnySearchClientError && error.kind === 'timeout') {
    return error.operation === 'extract' || error.operation === 'fetch' ? 'WEB_FETCH_TIMEOUT' : 'WEB_PROVIDER_ERROR';
  }
  const code = error instanceof AnySearchClientError ? error.errorCode : undefined;
  switch (code) {
    case 'invalid_extract_url':
      return 'WEB_INVALID_URL';
    case 'extract_target_blocked':
      return 'WEB_PROVIDER_ERROR';
    case 'extract_content_too_large':
      return 'WEB_FETCH_TOO_LARGE';
    case 'extract_unsupported_content':
      return 'WEB_UNSUPPORTED_CONTENT_TYPE';
    case 'extract_timeout':
      return 'WEB_FETCH_TIMEOUT';
    case 'extract_canceled':
      return 'WEB_ABORTED';
    case 'WEB_FETCH_TOO_LARGE':
      return 'WEB_FETCH_TOO_LARGE';
    case 'WEB_INVALID_RESPONSE':
      return 'WEB_INVALID_RESPONSE';
    default:
      return 'WEB_PROVIDER_ERROR';
  }
}

function asWebError(error: unknown, operation: string) {
  if (error instanceof AnySearchClientError) {
    return webError(`AnySearch ${operation} failed: ${error.message}`, anySearchErrorCode(error), {
      cause: error,
    });
  }
  return toWebError(error, 'AnySearch', operation, { fetch: operation === 'fetch' });
}

export class AnySearchProvider {
  declare settings: () => AnySearchSettings;

  declare apiKey: string | undefined;

  constructor({ settings, apiKey }: { settings: () => AnySearchSettings; resolveKey?: AnySearchKeyResolver; apiKey?: string }) {
    this.apiKey = apiKey;
    this.settings = settings;
  }

  get id() {
    return ANYSEARCH_PROVIDER_ID;
  }

  get title() {
    return 'AnySearch';
  }

  get description() {
    return {
      en: 'AnySearch search and extraction use your account when configured, or public access without a key.',
      zh: '使用 AnySearch 搜索和提取正文。配置 Key 后使用对应账户，未配置时使用公开通道。',
    };
  }

  available(): boolean {
    return isProviderAvailable(this.settings().anysearch);
  }

  async ready(): Promise<boolean> {
    return true;
  }

  client(settings: AnySearchSettings): AnySearchClient {
    const config = settings.anysearch;
    return new AnySearchClient({
      baseURL: config.baseURL,
      timeoutMs: Math.max(settings.requestTimeoutMs ?? 0, ANYSEARCH_HTTP_TIMEOUT_MS),
      apiKeyReference: config.apiKeyEnv,
      resolveApiKey: async () => this.apiKey,
      networkMode: config.networkMode,
    });
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.anysearch;
    const { language, syntax } = resolveRouting(request, settings, Date.now());
    const note = operatorNote('AnySearch', syntax, APPLIED_OPERATORS);
    const query = queryWithoutOperators(request.query, syntax, STRIPPED_OPERATORS);
    const tag = typeof config.tag === 'string' && config.tag.trim().length > 0 ? config.tag.trim() : undefined;
    const zone = config.zone === 'cn' || config.zone === 'intl' ? config.zone : undefined;
    try {
      const result = await this.client(settings).search(
        {
          query,
          ...(request.maxResults === undefined ? {} : { maxResults: clampCount(request.maxResults, 10, 10) }),
          ...(tag === undefined ? {} : { tag }),
          ...(zone === undefined ? {} : { zone }),
          ...(language === undefined ? {} : { language }),
        },
        signal,
      );
      const sources = result.results
        .map((item) => mapAnySearchSource(item, settings.maxSnippetChars, query))
        .filter((item) => item !== undefined);
      return { sources, truncated: false, ...(note === undefined ? {} : { content: note }) };
    } catch (error) {
      throw asWebError(error, 'search');
    }
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    try {
      const result = await this.client(settings).extract({ url: request.url }, signal);
      const content =
        settings.anysearch.cleanContent === false
          ? result.content.trim()
          : cleanMarkdown(result.content, result.url.length > 0 ? result.url : request.url);
      if (content.length === 0) {
        throw webError('extract response has no content', 'WEB_INVALID_RESPONSE');
      }
      return textResult(request.url, content, settings.maxFetchChars);
    } catch (error) {
      throw asWebError(error, 'fetch');
    }
  }
}
