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

const INTENT_ROLE_RULES: SearchRoleTable = Object.freeze({
  general: Object.freeze({ quality: ['anysearch', 'keenable', 'exa'], fast: null }),
  technical: Object.freeze({
    quality: ['anysearch', 'keenable', 'exa', 'firecrawl', 'crawl4ai', 'tavily', 'tinyfish'],
    fast: ['anysearch', 'keenable', 'exa'],
  }),
  news: Object.freeze({
    quality: ['anysearch', 'keenable', 'tavily', 'firecrawl', 'exa', 'tinyfish'],
    fast: ['anysearch', 'keenable', 'tavily'],
  }),
  'ai-news': Object.freeze({
    quality: ['anysearch', 'keenable', 'tavily', 'firecrawl', 'exa', 'tinyfish'],
    fast: ['anysearch', 'keenable', 'tavily'],
  }),
  'chinese-community': Object.freeze({
    quality: ['anysearch', 'keenable', 'zhihu', 'exa'],
    fast: ['anysearch', 'keenable', 'zhihu'],
  }),
});

function copyRoleTable(rules: SearchRoleTable): SearchRoleTable {
  const table: Record<string, SearchRoleRow> = {};
  for (const [intent, row] of Object.entries(rules)) {
    if (row === undefined) continue;
    table[intent] = Object.freeze({
      quality: [...row.quality],
      fast: row.fast === null ? null : [...row.fast],
    });
  }
  return Object.freeze(table) as SearchRoleTable;
}

export const SEARCH_ROLES = Object.freeze({
  zh: copyRoleTable(INTENT_ROLE_RULES),
  en: copyRoleTable(INTENT_ROLE_RULES),
});

export function searchRole(language: 'zh' | 'en', intent: SearchIntent | 'ai-news'): SearchRoleRow {
  const table: SearchRoleTable = language === 'zh' ? SEARCH_ROLES.zh : SEARCH_ROLES.en;
  return table[intent] ?? table.general;
}

export const DEFAULT_SEARCH_ORDERS = Object.freeze({
  chineseSearchOrder: Object.freeze(['anysearch', 'keenable', 'zhihu', 'exa', 'tavily', 'firecrawl', 'crawl4ai', 'tinyfish']),
  defaultSearchOrder: Object.freeze(['anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'crawl4ai', 'tinyfish']),
  fetchOrder: Object.freeze(['http', 'anysearch', 'keenable', 'exa', 'tavily', 'firecrawl', 'crawl4ai', 'tinyfish']),
  cleanFetchOrder: Object.freeze(['http', 'keenable', 'anysearch', 'exa', 'tavily', 'firecrawl', 'crawl4ai', 'tinyfish']),
});

const INSTALLED_ORDERS = Object.freeze({
  fetchOrder: Object.freeze(['http', 'keenable', 'anysearch', 'exa', 'tavily', 'crawl4ai', 'firecrawl', 'tinyfish']),
  chineseSearchOrder: Object.freeze(['keenable', 'anysearch', 'zhihu', 'exa', 'tavily', 'crawl4ai', 'firecrawl', 'tinyfish']),
  defaultSearchOrder: Object.freeze(['keenable', 'anysearch', 'exa', 'tavily', 'crawl4ai', 'firecrawl', 'tinyfish']),
});

export function usesPresetOrder(key: keyof typeof INSTALLED_ORDERS, order: readonly string[]): boolean {
  return [DEFAULT_SEARCH_ORDERS[key], INSTALLED_ORDERS[key]].some(
    (preset) => order.length === preset.length && preset.every((name, index) => order[index] === name),
  );
}
