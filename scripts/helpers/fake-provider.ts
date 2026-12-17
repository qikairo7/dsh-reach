import type { WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

export interface FakeSearchProviderOptions {
  fail?: unknown;
  result?: WebSearchResult;
}

export function fakeSearchProvider(name: string, calls: string[], { fail, result }: FakeSearchProviderOptions = {}): WebSearchProvider {
  return {
    id: name,
    available: () => true,
    ready: async () => true,
    async search(_request: WebSearchRequest, _signal?: AbortSignal): Promise<WebSearchResult> {
      calls.push(name);
      if (fail !== undefined) throw fail;
      return result ?? { sources: [{ url: `https://${name}.example/` }], truncated: false };
    },
  };
}
