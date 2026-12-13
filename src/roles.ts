import type { SearchIntent } from './intent.ts';

interface SearchRoleRow {
  readonly quality: string[];
  readonly fast: string[] | null;
}

interface SearchRoleTable {
  readonly general: SearchRoleRow;
  readonly technical: SearchRoleRow;
  readonly news: SearchRoleRow;
  readonly 'ai-news': SearchRoleRow;
  readonly 'chinese-community': SearchRoleRow;
  readonly [intent: string]: SearchRoleRow | undefined;
}

export const SEARCH_ROLES = Object.freeze({
  zh: Object.freeze({
    general: Object.freeze({ quality: ['anysearch', 'keenable', 'exa'], fast: null }),
    technical: Object.freeze({
      quality: ['anysearch', 'keenable', 'exa', 'firecrawl', 'crawl4ai', 'tavily'],
      fast: ['anysearch', 'keenable', 'exa'],
    }),
    news: Object.freeze({
      quality: ['anysearch', 'keenable', 'tavily', 'firecrawl', 'exa'],
      fast: ['anysearch', 'keenable', 'tavily'],
    }),
    'ai-news': Object.freeze({
      quality: ['anysearch', 'keenable', 'tavily', 'firecrawl', 'exa'],
      fast: ['anysearch', 'keenable', 'tavily'],
    }),
    'chinese-community': Object.freeze({
      quality: ['anysearch', 'keenable', 'zhihu', 'exa'],
      fast: ['anysearch', 'keenable', 'zhihu'],
    }),
  }),
  en: Object.freeze({
    general: Object.freeze({ quality: ['anysearch', 'keenable', 'exa'], fast: null }),
    technical: Object.freeze({
      quality: ['anysearch', 'keenable', 'exa', 'firecrawl', 'crawl4ai', 'tavily'],
      fast: ['anysearch', 'keenable', 'exa'],
    }),
    news: Object.freeze({
      quality: ['anysearch', 'keenable', 'tavily', 'firecrawl', 'exa'],
      fast: ['anysearch', 'keenable', 'tavily'],
    }),
    'ai-news': Object.freeze({
      quality: ['anysearch', 'keenable', 'tavily', 'firecrawl', 'exa'],
      fast: ['anysearch', 'keenable', 'tavily'],
    }),
    'chinese-community': Object.freeze({
      quality: ['anysearch', 'keenable', 'zhihu', 'exa'],
      fast: ['anysearch', 'keenable', 'zhihu'],
    }),
  }),
});

export function searchRole(language: 'zh' | 'en', intent: SearchIntent | 'ai-news'): SearchRoleRow {
  const table: SearchRoleTable = language === 'zh' ? SEARCH_ROLES.zh : SEARCH_ROLES.en;
  return table[intent] ?? table.general;
}

export const DEFAULT_SEARCH_ORDERS = Object.freeze({
  chineseSearchOrder: Object.freeze(['anysearch', 'keenable', 'zhihu', 'exa', 'tavily', 'firecrawl', 'crawl4ai']),
  defaultSearchOrder: Object.freeze(['anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'crawl4ai']),
  fetchOrder: Object.freeze(['http', 'anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'crawl4ai']),
  cleanFetchOrder: Object.freeze(['http', 'keenable', 'anysearch', 'exa', 'tavily', 'firecrawl', 'crawl4ai']),
});
