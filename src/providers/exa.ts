import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { joinURL, isHTTPURL } from '../http.ts';
import { webError } from '../errors.ts';
import { cleanMarkdown } from '../clean.ts';
import { resolveRouting } from '../routing.ts';
import {
  clampCount,
  dateBoundary,
  hasCredential,
  isProviderAvailable,
  jsonHeaders,
  onlyDomainSources,
  providerOperation,
  queryWithoutOperators,
  requireKey,
  resultList,
  seamSource,
  sourceHead,
  textResult,
} from './shared.ts';

export const EXA_PROVIDER_ID = 'exa';
export const EXA_DEFAULT_BASE_URL = 'https://api.exa.ai';

export interface ExaRouterSettings {
  exa: { enabled?: boolean; apiKeyEnv?: string; baseURL: string };
  languageRouting?: boolean;
  requestTimeoutMs: number;
  maxSnippetChars: number;
  maxFetchChars: number;
}

export type ExaKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

const HIGHLIGHTS_ONLY = { highlights: true } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function isoBoundary(value: unknown, endOfPeriod: boolean): string | undefined {
  const day = dateBoundary(value, { endOfPeriod });
  return day === undefined ? undefined : `${day}T${endOfPeriod ? '23:59:59.999' : '00:00:00.000'}Z`;
}

export function mapExaSearch(data: unknown, maxChars = 4000): WebSearchResult {
  const sources = [];
  for (const item of resultList(data)) {
    if (!isRecord(item)) continue;
    const head = sourceHead(item);
    if (head === undefined) continue;
    const highlights = Array.isArray(item.highlights)
      ? item.highlights.filter((value) => typeof value === 'string' && value.trim().length > 0).map((value) => value.trim())
      : [];
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    const snippet = (highlights[0] ?? text).slice(0, maxChars);
    const summary = highlights.join(' ').slice(0, Math.min(maxChars, 1500)) || snippet;
    const publishedAt = typeof item.publishedDate === 'string' ? item.publishedDate : '';
    sources.push(seamSource({ ...head, snippet, summary, publishedAt }));
  }
  return { sources, truncated: false };
}

export class ExaProvider {
  declare settings: () => ExaRouterSettings;
  declare resolveKey: ExaKeyResolver;

  constructor({ settings, resolveKey }: { settings: () => ExaRouterSettings; resolveKey: ExaKeyResolver }) {
    this.settings = settings;
    this.resolveKey = resolveKey;
  }

  get id() {
    return EXA_PROVIDER_ID;
  }
  get title() {
    return 'Exa';
  }
  get description() {
    return { en: 'Exa semantic search and clean Contents extraction.', zh: 'Exa 语义搜索与干净 Contents 提取。' };
  }

  available() {
    return isProviderAvailable(this.settings().exa);
  }

  async ready() {
    return hasCredential(this.resolveKey, this.settings().exa);
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.exa;
    const apiKey = requireKey(await this.resolveKey(config.apiKeyEnv), 'Exa API key');
    const { syntax } = resolveRouting(request, settings);
    const body: Record<string, unknown> = {
      query: queryWithoutOperators(request.query, syntax),
      type: 'auto',
      numResults: clampCount(request.maxResults, 10, 100),
      contents: HIGHLIGHTS_ONLY,
    };
    if (syntax.site !== undefined) body.includeDomains = [syntax.site];
    if (syntax.after !== undefined) body.startPublishedDate = isoBoundary(syntax.after, false);
    if (syntax.before !== undefined) body.endPublishedDate = isoBoundary(syntax.before, true);
    return providerOperation({
      settings,
      provider: 'Exa',
      operation: 'search',
      url: joinURL(config.baseURL, '/search'),
      request: {
        method: 'POST',
        headers: jsonHeaders(apiKey),
        body,
        signal,
      },
      map: (data) => onlyDomainSources(mapExaSearch(data, settings.maxSnippetChars), syntax.site),
    });
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    const config = settings.exa;
    if (!isHTTPURL(request.url)) {
      throw webError('Exa fetch requires an absolute HTTP(S) URL', 'WEB_INVALID_URL');
    }
    const apiKey = requireKey(await this.resolveKey(config.apiKeyEnv), 'Exa API key');
    const maxChars = Math.min(settings.maxFetchChars, 199999);
    return providerOperation({
      settings,
      provider: 'Exa',
      operation: 'fetch',
      isFetch: true,
      url: joinURL(config.baseURL, '/contents'),
      request: {
        method: 'POST',
        headers: jsonHeaders(apiKey),
        body: { urls: [request.url], text: { maxCharacters: maxChars + 1 }, maxAgeHours: 0 },
        signal,
      },
      map: (data) => {
        const first = isRecord(data) && Array.isArray(data.results) ? data.results[0] : undefined;
        if (first === undefined) throw webError('contents response has no result', 'WEB_INVALID_RESPONSE');
        const text = typeof first.text === 'string' ? first.text : '';
        const content = cleanMarkdown(text, request.url);
        if (content.length === 0) throw webError('contents response has no text', 'WEB_INVALID_RESPONSE');
        return textResult(request.url, content, settings.maxFetchChars);
      },
    });
  }
}
