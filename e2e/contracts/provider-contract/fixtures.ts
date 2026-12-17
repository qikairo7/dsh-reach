import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ANYSEARCH_DSH_CLIENT_ID } from '../../../src/providers/anysearchClient.ts';
import { html, json } from './respond.ts';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const SEARCH_QUERY = 'deepseek harness';
export const FETCH_URL = 'https://example.com/';
export const FAKE_API_KEY = 'fake-test-credential';
export const ANYSEARCH_CLIENT_ID = ANYSEARCH_DSH_CLIENT_ID;
export const EXTRA_ENTRY_POINTS = ['searchAdvanced', 'extractMany', 'searchWithDomains'];

export type ProviderResponder = (url?: string, init?: RequestInit) => Response | Promise<Response>;
export type TransportResponder = (url: string, init?: RequestInit) => Response | Promise<Response>;

export interface ProviderFixtureCase {
  responds: {
    search?: ProviderResponder;
    fetch?: ProviderResponder;
  };
}

const ANYSEARCH_SEARCH = {
  code: 0,
  data: { results: [{ url: 'https://a.example/one', title: 'A', snippet: 'alpha snippet', content: 'alpha content' }] },
};

const ANYSEARCH_FETCH = { code: 0, data: { url: FETCH_URL, title: 'Example', content: '# Example\n\nbody text' } };
const KEENABLE_SEARCH = { results: [{ url: 'https://k.example/one', title: 'K', snippet: 'k snippet' }] };
const KEENABLE_FETCH = { results: [{ url: FETCH_URL, title: 'Example', content: 'body text' }] };
export const TAVILY_SEARCH = { results: [{ url: 'https://t.example/one', title: 'T', content: 't content' }] };
const TAVILY_FETCH = { results: [{ url: FETCH_URL, raw_content: 'body text' }] };

const FIRECRAWL_SEARCH = {
  success: true,
  data: { web: [{ url: 'https://f.example/one', title: 'F', description: 'f description' }] },
};

const FIRECRAWL_FETCH = { success: true, data: { markdown: 'body text', metadata: { url: FETCH_URL, statusCode: 200 } } };

const TINYFISH_SEARCH = {
  query: 'deepseek harness',
  results: [
    {
      position: 1,
      site_name: 'tf.example',
      title: 'TinyFish result',
      snippet: 'tinyfish snippet',
      url: 'https://tf.example/one',
      date: '2026-12-15',
    },
  ],
  total_results: 1,
  page: 0,
};

const TINYFISH_FETCH = {
  results: [
    {
      url: FETCH_URL,
      final_url: FETCH_URL,
      title: 'Example',
      text: 'body text',
      format: 'markdown',
      latency_ms: 1,
    },
  ],
  errors: [],
};

const CRAWL4AI_FETCH = {
  tool: 'scrape',
  request_id: 'req_fixture',
  took_ms: 312,
  usage: { credits: 0.1 },
  data: { ok: true, markdown: '# Example Domain\n\nbody text', content_hash: 'fp_fixture' },
};

const CRAWL4AI_SEARCH = {
  tool: 'search',
  request_id: 'req_fixture',
  took_ms: 304,
  usage: { credits: 0.525 },
  data: {
    cached: true,
    ms: 0,
    n: 2,
    usage: { units: 1, remaining_before: { concurrent: 1, credits_month: 2498, requests: 5, search: 18 } },
  },
  rows: [
    { title: 'DeepSeek Harness guide', url: 'https://c.example/one', snippet: 'c snippet one', source: 'gg' },
    { title: 'DeepSeek Harness notes', url: 'https://c.example/two', snippet: 'c snippet two', source: 'gg' },
  ],
};

const ZHIHU_SEARCH = {
  Code: 0,
  Data: { Items: [{ Url: 'https://zhuanlan.zhihu.example/one', Title: 'Z', ContentText: 'zhihu body' }] },
};

const EXA_MCP_SEARCH_TEXT = 'Title: E\nURL: https://e.example/one\nPublished: N/A\nAuthor: Fake\nHighlights:\nexa text';
const EXA_MCP_FETCH_TEXT = 'body text from exa';
const HTTP_HTML = `<html><body><p>${'deepseek harness body '.repeat(80)}</p></body></html>`;

const RESPONDS = (bodies: Record<string, unknown>): Record<string, ProviderResponder> =>
  Object.fromEntries(Object.entries(bodies).map(([method, body]) => [method, () => json(body)]));

const exaMcpResponds =
  (text: string): ProviderResponder =>
  (url, init) => {
    let rpc: { method?: unknown; id?: unknown };
    try {
      rpc = JSON.parse(String(init?.body ?? '')) as { method?: unknown; id?: unknown };
    } catch {
      throw new Error(`unmapped exa mcp request: ${url}`);
    }
    if (rpc.method === 'initialize') {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake-exa', version: '1' } },
        }),
        { headers: { 'content-type': 'application/json', 'mcp-session-id': 'fake-exa-session' } },
      );
    }
    if (rpc.method === 'notifications/initialized') return new Response('', { status: 200 });
    if (rpc.method === 'tools/call') {
      return json({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text }] } });
    }
    throw new Error(`unmapped exa mcp method: ${String(rpc.method)}`);
  };

export const CASES: Record<string, ProviderFixtureCase> = {
  anysearch: { responds: RESPONDS({ search: ANYSEARCH_SEARCH, fetch: ANYSEARCH_FETCH }) },
  keenable: { responds: RESPONDS({ search: KEENABLE_SEARCH, fetch: KEENABLE_FETCH }) },
  tavily: { responds: RESPONDS({ search: TAVILY_SEARCH, fetch: TAVILY_FETCH }) },
  firecrawl: { responds: RESPONDS({ search: FIRECRAWL_SEARCH, fetch: FIRECRAWL_FETCH }) },
  tinyfish: { responds: RESPONDS({ search: TINYFISH_SEARCH, fetch: TINYFISH_FETCH }) },
  'crawl4ai': { responds: RESPONDS({ search: CRAWL4AI_SEARCH, fetch: CRAWL4AI_FETCH }) },
  zhihu: { responds: RESPONDS({ search: ZHIHU_SEARCH }) },
  'zhihu-site': { responds: RESPONDS({ search: ZHIHU_SEARCH }) },
  exa: { responds: { search: exaMcpResponds(EXA_MCP_SEARCH_TEXT), fetch: exaMcpResponds(EXA_MCP_FETCH_TEXT) } },
  http: { responds: { fetch: () => html(HTTP_HTML) } },
};
