import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { isHTTPURL, requestText } from '../http.ts';
import { resolveAllAddresses } from '../host.ts';
import { toWebError, webError } from '../errors.ts';
import { cleanMarkdown } from '../clean.ts';
import { resolveRouting } from '../routing.ts';
import { clampCount, isProviderAvailable, operatorNote, queryWithoutOperators, seamSource, textResult } from './shared.ts';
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
const EXA_MCP_PROTOCOL = '2025-06-18';
const EXA_MCP_MAX_BYTES = 2_000_000;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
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

async function callMcpTool(
  settings: ExaRouterSettings,
  name: string,
  args: Record<string, unknown>,
  operation: string,
  signal?: AbortSignal,
): Promise<string> {
  try {
    const sessionId = await openMcpSession(settings, operation, signal);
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
      const content = highlights.trim().slice(0, maxChars);
      return seamSource({
        url,
        title,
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

  constructor({ settings }: { settings: () => ExaRouterSettings; resolveKey: ExaKeyResolver }) {
    this.settings = settings;
  }

  get id() {
    return EXA_PROVIDER_ID;
  }
  get title() {
    return 'Exa';
  }
  get description() {
    return {
      en: 'Exa MCP semantic web search and page fetch through its public MCP path.',
      zh: '通过 Exa 公开 MCP 路径进行语义网页搜索与网页抓取。',
    };
  }

  available() {
    return isProviderAvailable(this.settings().exa);
  }

  async ready() {
    return true;
  }

  async search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    const settings = this.settings();
    const { syntax } = resolveRouting(request, settings, Date.now());
    const query = queryWithoutOperators(request.query, syntax, EXA_MCP_STRIPPED_OPERATORS);
    const note = operatorNote('Exa MCP', syntax, EXA_MCP_APPLIED_OPERATORS);
    const text = await callMcpTool(
      settings,
      'web_search_exa',
      {
        query,
        objective: `Find authoritative and relevant pages for: ${request.query}`.slice(0, 4096),
        numResults: clampCount(request.maxResults, 10, 100),
      },
      'search',
      signal,
    );
    const result = mapExaMcpSearch(text, settings.maxSnippetChars);
    return note === undefined ? result : { ...result, content: note };
  }

  async fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const settings = this.settings();
    if (!isHTTPURL(request.url)) {
      throw webError('Exa fetch requires an absolute HTTP(S) URL', 'WEB_INVALID_URL');
    }
    const text = await callMcpTool(
      settings,
      'web_fetch_exa',
      { urls: [request.url], maxCharacters: Math.min(settings.maxFetchChars, 40_000), offset: 0 },
      'fetch',
      signal,
    );
    const content = cleanMarkdown(text, request.url);
    if (content.length === 0) throw webError('Exa MCP fetch returned no content', 'WEB_INVALID_RESPONSE');
    return textResult(request.url, content, settings.maxFetchChars);
  }
}
