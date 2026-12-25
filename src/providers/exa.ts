import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { InvalidNetworkModeError, ProviderRequestError, isHTTPURL, requestJSON, requestText } from '../http.ts';
import { resolveAllAddresses } from '../host.ts';
import { failureStatus, toWebError, webError } from '../errors.ts';
import { cleanMarkdown } from '../clean.ts';
import { resolveRouting } from '../routing.ts';
import {
  USER_AGENT,
  clampCount,
  isProviderAvailable,
  operatorNote,
  queryWithoutOperators,
  resultList,
  seamSource,
  sourceHead,
  textResult,
} from './shared.ts';
import type { OperatorKind } from './shared.ts';

export const EXA_PROVIDER_ID = 'exa';

export interface ExaRouterSettings {
  exa: { enabled?: boolean; apiKeyEnv?: string; baseURL: string; networkMode?: string };
  languageRouting?: boolean;
  requestTimeoutMs: number;
  maxSnippetChars: number;
  maxFetchChars: number;
}

export type ExaKeyResolver = (reference: string | undefined) => Promise<string | undefined>;

const EXA_MCP_URL = 'https://mcp.exa.ai/mcp';
const EXA_OFFICIAL_BASE_URL = 'https://api.exa.ai';
const EXA_SEARCH_URL = `${EXA_OFFICIAL_BASE_URL}/search`;
const EXA_CONTENTS_URL = `${EXA_OFFICIAL_BASE_URL}/contents`;
const EXA_MCP_PROTOCOL = '2025-06-18';
const EXA_MCP_MAX_BYTES = 2_000_000;
const EXA_MCP_SESSION_TTL_MS = 300_000;
const EXA_HIGHLIGHTS_MAX_CHARS = 1_000_000;
const EXA_TEXT_MAX_CHARS = 5_000_000;
const EXA_MCP_STRIPPED_OPERATORS: readonly OperatorKind[] = ['site', 'lang', 'date'];
const EXA_MCP_APPLIED_OPERATORS: readonly OperatorKind[] = [];

interface JsonRpcError {
  readonly code?: unknown;
  readonly message?: unknown;
}

interface JsonRpcMessage {
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: JsonRpcError;
}

interface McpToolContent {
  readonly type?: unknown;
  readonly text?: unknown;
}

interface McpToolResult {
  readonly content?: readonly McpToolContent[];
  readonly isError?: unknown;
}

interface McpSessionCache {
  session?: { readonly id: string; readonly createdAt: number };
  opening?: Promise<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function stringsFromList(value: unknown): string {
  if (!Array.isArray(value)) return '';
  const entries: readonly unknown[] = value;
  const parts: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== 'string') continue;
    const text = entry.trim();
    if (text.length > 0) parts.push(text);
  }
  return parts.join('\n');
}

function isOfficialExaBaseURL(baseURL: string): boolean {
  if (!isHTTPURL(baseURL)) return false;
  const url = new URL(baseURL);
  return (
    url.protocol === 'https:' &&
    url.host === 'api.exa.ai' &&
    (url.pathname === '/' || url.pathname === '') &&
    url.search === '' &&
    url.hash === '' &&
    url.username === '' &&
    url.password === ''
  );
}

function exaSearchText(item: Record<string, unknown>, maxChars: number): string {
  const highlights = stringsFromList(item.highlights) || textOf(item.highlights);
  const content =
    [highlights, textOf(item.snippet), textOf(item.summary), textOf(item.text), textOf(item.content), textOf(item.raw_content)].find(
      (value) => value.length > 0,
    ) ?? '';
  return content.slice(0, Math.max(maxChars, 0));
}

function exaFetchText(item: Record<string, unknown>): string {
  return (
    [
      textOf(item.text),
      textOf(item.content),
      textOf(item.raw_content),
      stringsFromList(item.highlights),
      textOf(item.highlights),
      textOf(item.summary),
    ].find((value) => value.length > 0) ?? ''
  );
}

function exaPublishedAt(item: Record<string, unknown>): string {
  return textOf(item.publishedDate) || textOf(item.published_at) || textOf(item.date);
}

function mapExaSearch(data: unknown, maxChars: number): WebSearchResult {
  const sources = resultList(data)
    .map((item) => {
      if (!isRecord(item)) return undefined;
      const head = sourceHead(item);
      if (head === undefined) return undefined;
      const snippet = exaSearchText(item, maxChars);
      return seamSource({ ...head, snippet, summary: snippet, publishedAt: exaPublishedAt(item) });
    })
    .filter((source) => source !== undefined);
  return { sources, truncated: false };
}

function canonicalFetchUrl(value: string): { origin: string; path: string } | undefined {
  const parsed = URL.parse(value);
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return undefined;
  return { origin: parsed.origin, path: parsed.pathname.replace(/\/+$/u, '') };
}

function matchesRequestedFetchUrl(returnedUrl: string, requestUrl: string): boolean {
  const returned = canonicalFetchUrl(returnedUrl);
  const requested = canonicalFetchUrl(requestUrl);
  return returned !== undefined && requested !== undefined && returned.origin === requested.origin && returned.path === requested.path;
}

function mapExaFetch(data: unknown, requestUrl: string, maxChars: number): WebFetchResult {
  if (!isRecord(data)) throw webError('response is not an object', 'WEB_INVALID_RESPONSE');
  if (!Array.isArray(data.results)) throw webError('response.results is not an array', 'WEB_INVALID_RESPONSE');
  const results: readonly unknown[] = data.results;
  const page = results[0];
  if (!isRecord(page)) throw webError('response.results has no page', 'WEB_INVALID_RESPONSE');
  const raw = exaFetchText(page);
  if (raw.length === 0) throw webError('Exa fetch returned no content', 'WEB_INVALID_RESPONSE');
  const returnedUrl = textOf(page.url);
  if (returnedUrl.length > 0 && !isHTTPURL(returnedUrl)) {
    throw webError('Exa fetch returned an invalid URL', 'WEB_INVALID_RESPONSE');
  }
  if (returnedUrl.length > 0 && !matchesRequestedFetchUrl(returnedUrl, requestUrl)) {
    throw webError('Exa fetch returned a URL that does not match the requested URL', 'WEB_BLOCKED_URL');
  }
  const resultUrl = requestUrl;
  const content = cleanMarkdown(raw, resultUrl);
  if (content.length === 0) throw webError('Exa fetch returned no content', 'WEB_INVALID_RESPONSE');
  return textResult(resultUrl, content, maxChars);
}

function safeRequestMessage(error: ProviderRequestError): string {
  if (error.status !== undefined) return `upstream request failed (HTTP ${error.status})`;
  if (error instanceof InvalidNetworkModeError) return 'invalid networkMode';
  if (error.code === 'WEB_ABORTED') return 'request aborted';
  if (error.code === 'WEB_FETCH_TIMEOUT') return 'request timed out';
  if (error.code === 'WEB_INVALID_URL') return 'request URL is invalid';
  if (error.code === 'WEB_PRIVATE_URL') return 'request URL is private';
  if (error.code === 'WEB_BLOCKED_URL') return 'request URL is blocked';
  if (error.code === 'WEB_INVALID_RESPONSE') return 'response is invalid';
  return 'upstream request failed';
}

function safeProviderError(error: ProviderRequestError, operation: 'search' | 'fetch'): ProviderRequestError {
  const status = error.status;
  const message = safeRequestMessage(error);
  return new ProviderRequestError(message, {
    provider: 'Exa',
    operation,
    status,
    code: error.code,
    retryAfterMs: error.retryAfterMs,
  });
}

async function callExaRest<T>({
  settings,
  config,
  apiKey,
  operation,
  url,
  body,
  signal,
  map,
}: {
  settings: ExaRouterSettings;
  config: ExaRouterSettings['exa'];
  apiKey: string;
  operation: 'search' | 'fetch';
  url: string;
  body: Record<string, unknown>;
  signal?: AbortSignal;
  map: (data: unknown) => T;
}): Promise<T> {
  let data: unknown;
  try {
    const response = await requestJSON(url, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
      },
      body,
      signal,
      timeoutMs: settings.requestTimeoutMs,
      ...(operation === 'fetch' ? { timeoutCode: 'WEB_FETCH_TIMEOUT' } : {}),
      provider: 'Exa',
      operation,
      redirect: 'error',
      networkMode: config.networkMode,
    });
    data = response.data;
  } catch (error) {
    if (error instanceof ProviderRequestError) {
      throw toWebError(safeProviderError(error, operation), 'Exa', operation, { fetch: operation === 'fetch' });
    }
    throw toWebError(error, 'Exa', operation, { fetch: operation === 'fetch' });
  }
  try {
    return map(data);
  } catch (error) {
    throw toWebError(error, 'Exa', operation, { fetch: operation === 'fetch' });
  }
}

function mcpMessage(text: string, id: number): JsonRpcMessage {
  const candidates: unknown[] = [];
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) candidates.push(JSON.parse(trimmed));
  for (const line of text.split(/\r?\n/u)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload.length === 0 || payload === '[DONE]') continue;
    candidates.push(JSON.parse(payload));
  }
  const message = candidates.find((candidate): candidate is JsonRpcMessage => isRecord(candidate) && candidate.id === id);
  if (message === undefined) throw webError('Exa MCP returned no JSON-RPC response', 'WEB_INVALID_RESPONSE');
  if (message.error !== undefined) {
    const detail = typeof message.error.message === 'string' ? message.error.message : 'unknown MCP error';
    throw webError(`Exa MCP error: ${detail}`, 'WEB_PROVIDER_ERROR');
  }
  return message;
}

async function mcpPost(
  settings: ExaRouterSettings,
  operation: string,
  body: Record<string, unknown>,
  signal: AbortSignal | undefined,
  sessionId?: string,
) {
  const headers: Record<string, string> = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    'mcp-protocol-version': EXA_MCP_PROTOCOL,
  };
  if (sessionId !== undefined) headers['mcp-session-id'] = sessionId;
  return requestText(EXA_MCP_URL, {
    method: 'POST',
    headers,
    body,
    signal,
    timeoutMs: settings.requestTimeoutMs,
    provider: 'Exa MCP',
    operation,
    assertPublic: true,
    maxBytes: EXA_MCP_MAX_BYTES,
    lookup: async (hostname) => (await resolveAllAddresses(hostname)).filter((entry) => entry.family === 4),
    networkMode: settings.exa.networkMode,
  });
}

async function openMcpSession(settings: ExaRouterSettings, operation: string, signal?: AbortSignal): Promise<string> {
  const initialized = await mcpPost(
    settings,
    `${operation} initialize`,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: EXA_MCP_PROTOCOL,
        capabilities: {},
        clientInfo: { name: 'dsh-reach', version: '1' },
      },
    },
    signal,
  );
  mcpMessage(initialized.data ?? '', 1);
  const sessionId = initialized.response.headers.get('mcp-session-id');
  if (sessionId === null || sessionId.length === 0) {
    throw webError('Exa MCP did not return a session id', 'WEB_INVALID_RESPONSE');
  }
  await mcpPost(settings, `${operation} initialized`, { jsonrpc: '2.0', method: 'notifications/initialized' }, signal, sessionId);
  return sessionId;
}

function acquireMcpSession(settings: ExaRouterSettings, cache: McpSessionCache, operation: string, signal?: AbortSignal): Promise<string> {
  const cached = cache.session;
  if (cached !== undefined && Date.now() - cached.createdAt < EXA_MCP_SESSION_TTL_MS) return Promise.resolve(cached.id);
  if (cache.opening !== undefined) return cache.opening;
  const opening = openMcpSession(settings, operation, signal)
    .then((sessionId) => {
      cache.session = { id: sessionId, createdAt: Date.now() };
      return sessionId;
    })
    .finally(() => {
      if (cache.opening === opening) cache.opening = undefined;
    });
  cache.opening = opening;
  return opening;
}

function isMcpSessionInvalid(error: unknown): boolean {
  const status = failureStatus(error);
  if (status === 400 || status === 401 || status === 404) return true;
  return error instanceof Error && /\bsession\b.*\b(?:not found|expired|invalid)\b|\b(?:expired|invalid) session\b/iu.test(error.message);
}

async function callMcpTool(
  settings: ExaRouterSettings,
  name: string,
  args: Record<string, unknown>,
  operation: string,
  cache: McpSessionCache,
  signal?: AbortSignal,
): Promise<string> {
  try {
    let sessionId = await acquireMcpSession(settings, cache, operation, signal);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const called = await mcpPost(
          settings,
          operation,
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name, arguments: args },
          },
          signal,
          sessionId,
        );
        const message = mcpMessage(called.data ?? '', 2);
        const result = message.result as McpToolResult | undefined;
        const text = Array.isArray(result?.content)
          ? result.content
              .map((item) => (item.type === 'text' && typeof item.text === 'string' ? item.text : ''))
              .filter((item) => item.length > 0)
              .join('\n')
          : '';
        if (result?.isError === true || text.length === 0) {
          throw webError(text.length > 0 ? text : 'Exa MCP tool returned no text', 'WEB_PROVIDER_ERROR');
        }
        return text;
      } catch (error) {
        if (attempt === 1 || !isMcpSessionInvalid(error)) throw error;
        if (cache.session?.id === sessionId) cache.session = undefined;
        sessionId = await acquireMcpSession(settings, cache, operation, signal);
      }
    }
    throw webError('Exa MCP session retry exhausted', 'WEB_PROVIDER_ERROR');
  } catch (error) {
    if (error instanceof Error && error.name === 'WebError') throw error;
    throw toWebError(error, 'Exa MCP', operation);
  }
}

export function mapExaMcpSearch(text: string, maxChars = 4000): WebSearchResult {
  const sources = text
    .split(/\n---\n/u)
    .map((block) => {
      const match = /^Title:\s*(.*?)\nURL:\s*(\S+)\nPublished:\s*(.*?)\nAuthor:\s*(.*?)\nHighlights:\s*\n?([\s\S]*)$/iu.exec(block.trim());
      if (match === null) return undefined;
      const [, title, url, published, , highlights] = match;
      const head = sourceHead({ url, title });
      if (head === undefined) return undefined;
      const content = highlights.trim().slice(0, maxChars);
      return seamSource({
        ...head,
        snippet: content,
        summary: content,
        publishedAt: published === 'N/A' ? '' : published,
      });
    })
    .filter((source) => source !== undefined);
  if (sources.length === 0) throw webError('Exa MCP search returned no sources', 'WEB_INVALID_RESPONSE');
  return { sources, truncated: false };
}

export class ExaProvider {
  declare settings: () => ExaRouterSettings;
  declare apiKey: string | undefined;
  private readonly mcpSessionCache: McpSessionCache = {};

  constructor({ settings, apiKey }: { settings: () => ExaRouterSettings; resolveKey: ExaKeyResolver; apiKey?: string }) {
    this.settings = settings;
    this.apiKey = apiKey;
  }

  get id() {
    return EXA_PROVIDER_ID;
  }
  get title() {
    return 'Exa';
  }
  get description() {
    return {
      en: 'Exa semantic web search and page fetch through the official API with a configured key or the public MCP path.',
      zh: '配置 Key 时通过 Exa 官方接口进行语义网页搜索与网页抓取，未配置时使用公开 MCP 通路。',
    };
  }

  available() {
    return isProviderAvailable(this.settings().exa);
  }

  async ready() {
    return true;
  }

  private accountApiKey(config: ExaRouterSettings['exa']): string | undefined {
    const key = this.apiKey?.trim();
    if (key === undefined || key.length === 0) return undefined;
    return isOfficialExaBaseURL(config.baseURL) ? key : undefined;
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const config = settings.exa;
    const apiKey = this.accountApiKey(config);
    const { syntax } = resolveRouting(request, settings, Date.now());
    const query = queryWithoutOperators(request.query, syntax, EXA_MCP_STRIPPED_OPERATORS);
    const note = operatorNote(apiKey === undefined ? 'Exa MCP' : 'Exa', syntax, EXA_MCP_APPLIED_OPERATORS);
    const objective = `Find authoritative and relevant pages for: ${request.query}`.slice(0, 4096);
    const numResults = clampCount(request.maxResults, 10, 100);
    if (apiKey !== undefined) {
      const result = await callExaRest({
        settings,
        config,
        apiKey,
        operation: 'search',
        url: EXA_SEARCH_URL,
        body: {
          query,
          type: 'auto',
          numResults,
          objective,
          contents: {
            highlights: {
              maxCharacters: Math.min(Math.max(settings.maxSnippetChars, 1), EXA_HIGHLIGHTS_MAX_CHARS),
            },
          },
        },
        signal,
        map: (data) => mapExaSearch(data, settings.maxSnippetChars),
      });
      return note === undefined ? result : { ...result, content: note };
    }
    const text = await callMcpTool(
      settings,
      'web_search_exa',
      {
        query,
        objective,
        numResults,
      },
      'search',
      this.mcpSessionCache,
      signal,
    );
    const result = mapExaMcpSearch(text, settings.maxSnippetChars);
    return note === undefined ? result : { ...result, content: note };
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    const config = settings.exa;
    if (!isHTTPURL(request.url)) {
      throw webError('Exa fetch requires an absolute HTTP(S) URL', 'WEB_INVALID_URL');
    }
    const apiKey = this.accountApiKey(config);
    if (apiKey !== undefined) {
      return callExaRest({
        settings,
        config,
        apiKey,
        operation: 'fetch',
        url: EXA_CONTENTS_URL,
        body: {
          urls: [request.url],
          text: {
            maxCharacters: Math.min(Math.max(settings.maxFetchChars, 1), EXA_TEXT_MAX_CHARS),
          },
        },
        signal,
        map: (data) => mapExaFetch(data, request.url, settings.maxFetchChars),
      });
    }
    const text = await callMcpTool(
      settings,
      'web_fetch_exa',
      { urls: [request.url], maxCharacters: Math.min(settings.maxFetchChars, 40_000), offset: 0 },
      'fetch',
      this.mcpSessionCache,
      signal,
    );
    const content = cleanMarkdown(text, request.url);
    if (content.length === 0) throw webError('Exa MCP fetch returned no content', 'WEB_INVALID_RESPONSE');
    return textResult(request.url, content, settings.maxFetchChars);
  }
}
