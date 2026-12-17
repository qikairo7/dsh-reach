import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

export interface StubProvider<SearchRequest = WebSearchRequest, SearchResult = WebSearchResult> {
  id: string;
  available(): boolean;
  ready(): Promise<boolean>;
  search?: (request: SearchRequest, signal?: AbortSignal) => Promise<SearchResult>;
}

export interface StubExtra {
  fetch?: (request: WebFetchRequest, signal?: AbortSignal) => Promise<WebFetchResult>;
  searchWithDomains?: (request: WebSearchRequest, domains: string[], signal?: AbortSignal) => Promise<WebSearchResult>;
  ready?: () => Promise<boolean>;
  available?: () => boolean;
  [name: string]: unknown;
}

export function stubProvider<SearchRequest = WebSearchRequest, SearchResult = WebSearchResult, Extra extends StubExtra = {}>(
  id: string,
  search: ((request: SearchRequest, signal?: AbortSignal) => Promise<SearchResult>) | null | undefined,
  extra: Extra = {} as Extra,
): StubProvider<SearchRequest, SearchResult> & Extra {
  const provider = {
    id,
    available: () => true,
    ready: async () => true,
    ...extra,
  } as StubProvider<SearchRequest, SearchResult> & Extra;
  if (search !== null && search !== undefined) provider.search = search;
  return provider;
}
