import type { WebFetchProvider, WebFetchResult, WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';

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
  return { ...result, untrusted: true };
}

export function markUntrustedFetch<T extends WebFetchResult>(result: T): T & { readonly untrusted: true } {
  return { ...result, untrusted: true };
}

interface DomainSearchProvider extends WebSearchProvider {
  searchWithDomains?(request: WebSearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
}

export function untrustedSearchProvider(provider: WebSearchProvider): WebSearchProvider {
  const wrapped: WebSearchProvider = {
    ...forwarding(provider),
    search: async (request, signal) => markUntrustedSearch(await provider.search(request, signal)),
  };
  const domainSearch = (provider as DomainSearchProvider).searchWithDomains;
  if (typeof domainSearch === 'function') {
    Object.assign(wrapped, {
      searchWithDomains: async (request: WebSearchRequest, domains: string[], signal?: AbortSignal) =>
        markUntrustedSearch(await domainSearch.call(provider, request, domains, signal)),
    });
  }
  return wrapped;
}

export function untrustedFetchProvider(provider: WebFetchProvider): WebFetchProvider {
  return {
    ...forwarding(provider),
    fetch: async (request, signal) => markUntrustedFetch(await provider.fetch(request, signal)),
  };
}

const BOILERPLATE =
  /^(?:\[(?:skip to content|sign in|sign up|navigation menu|reload|dismiss alert)[^\]]*\]|skip to content|sign in|sign up|navigation menu|you signed in with another tab|reload|dismiss alert)(?!\w)/iu;
const BOILERPLATE_HEADING =
  /^#{1,6}\s+(?:navigation menu|footer|site navigation|breadcrumbs?|repository navigation|repository files navigation)\s*$/iu;
const GITHUB_HEADING = /^#{1,6}\s+(?:releases|packages|contributors|languages|activity|metadata)\s*$/iu;
const GITHUB_HEADING_TEXT = /^(?:releases|packages|contributors|languages|activity|metadata)$/iu;
const BOILERPLATE_LABEL =
  /^(?:appearance settings|\{\{ message \}\}|repository navigation|repository files navigation|navigation menu|footer|site navigation|breadcrumbs?)$/iu;
const GITHUB_NAV_LINE =
  /^(?:[-*+]\s+)?\[(?:notifications|fork|star|code|discussions|issues|pull requests|actions|projects|wiki|security|insights|settings|login|log in|sign in|sign up)\b[^\]]*\]/iu;
const GITHUB_NAV_LABEL = /^(?:code|discussions|login|log in|sign in|sign up)$/iu;
const AVATAR_LINE = /^!\[[^\]]*\]\([^)]*(?:avatars\.githubusercontent\.com|static\.zhihu\.com|zhimg\.com|heifetz)[^)]*\)$/iu;

export function isGitHubHost(value: unknown): boolean {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  const candidate = value.trim();
  let host: string;
  try {
    host = new URL(candidate.includes('://') ? candidate : `https://${candidate}`).hostname;
  } catch {
    return false;
  }
  host = host.toLowerCase().replace(/^www\./u, '');
  return host === 'github.com' || host.endsWith('.github.com');
}

export function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/giu, ' ')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&quot;/giu, '"')
    .replace(/&#39;/giu, "'")
    .replace(/&amp;/giu, '&');
}

export function htmlToText(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0) return '';
  const text = input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/giu, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/giu, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\b[^>]*>/giu, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg\b[^>]*>/giu, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|pre|code)>/giu, '\n')
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<[^>]+>/gu, ' ');
  return decodeHtmlEntities(text)
    .replace(/[ \t]+/gu, ' ')
    .replace(/[ \t]*\n[ \t]*/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

export function cleanMarkdown(text: unknown, url?: unknown): string {
  if (typeof text !== 'string' || text.length === 0) return '';
  const github = isGitHubHost(url);
  const lines = text.split(/\r?\n/u);
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      trimmed.length > 0 &&
      (BOILERPLATE.test(trimmed) ||
        BOILERPLATE_HEADING.test(trimmed) ||
        (github && GITHUB_HEADING.test(trimmed)) ||
        (github && GITHUB_HEADING_TEXT.test(trimmed)) ||
        BOILERPLATE_LABEL.test(trimmed) ||
        (github && GITHUB_NAV_LINE.test(trimmed)) ||
        (github && GITHUB_NAV_LABEL.test(trimmed)) ||
        AVATAR_LINE.test(trimmed))
    ) {
      continue;
    }
    kept.push(line);
  }
  return kept
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}
