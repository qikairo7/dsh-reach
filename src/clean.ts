import type { WebFetchProvider, WebFetchResult, WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { trackDelivery, trackLinks, trackPage, trackQuery } from './turn.ts';

interface ForwardedProvider {
  readonly id: string;
  readonly title?: string;
  readonly description?: WebSearchProvider['description'];
  available(): boolean;
  ready?(llmProvider: string | undefined): Promise<boolean>;
}

function forwarding(provider: ForwardedProvider): ForwardedProvider {
  return {
    id: provider.id,
    title: provider.title,
    description: provider.description,
    available: () => provider.available(),
    ready: (llmProvider) => (typeof provider.ready === 'function' ? provider.ready(llmProvider) : Promise.resolve(true)),
  };
}

export function markUntrustedSearch<T extends WebSearchResult>(result: T): T & { readonly untrusted: true } {
  trackLinks(result.sources);
  return { ...result, untrusted: true };
}

export function evidenceUrl(result: WebFetchResult): string {
  return 'unresolvedSection' in result && result.unresolvedSection === true ? result.url.split('#', 1)[0] : result.url;
}

export function markUntrustedFetch<T extends WebFetchResult>(result: T): T & { readonly untrusted: true } {
  return { ...result, url: evidenceUrl(result), untrusted: true };
}

interface DomainSearchProvider extends WebSearchProvider {
  searchWithDomains?(request: WebSearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
}

export function untrustedSearchProvider(provider: WebSearchProvider): WebSearchProvider {
  const wrapped: WebSearchProvider = {
    ...forwarding(provider),
    search: async (request, signal) => {
      trackQuery(request);
      return markUntrustedSearch(await provider.search(request, signal));
    },
  };
  const domainSearch = (provider as DomainSearchProvider).searchWithDomains;
  if (typeof domainSearch === 'function') {
    Object.assign(wrapped, {
      searchWithDomains: async (request: WebSearchRequest, domains: string[], signal?: AbortSignal) => {
        trackQuery(request, domains);
        return markUntrustedSearch(await domainSearch.call(provider, request, domains, signal));
      },
    });
  }
  return wrapped;
}

export function untrustedFetchProvider(provider: WebFetchProvider): WebFetchProvider {
  return {
    ...forwarding(provider),
    fetch: async (request, signal) => {
      trackPage(request.url);
      let result: WebFetchResult | undefined;
      try {
        result = await provider.fetch(request, signal);
        return markUntrustedFetch(result);
      } finally {
        trackDelivery(result, request.url);
      }
    },
  };
}

export { alternativeNoticeText, decodeHtmlEntities, emptyHtmlBody, hasArticleBody, htmlToText, isGitHubHost } from './cleanHtml.ts';
export { cleanMarkdown, htmlCharset, publicationTime, unreadableText } from './cleanMarkdown.ts';
export { htmlSection, manualContents, sectionLinks, sectionParent } from './cleanSections.ts';
export { sectionOverview } from './cleanSectionOverview.ts';
export { htmlToMarkdown } from './cleanConvert.ts';
export type { SectionRanges } from './cleanConvertSupport.ts';
