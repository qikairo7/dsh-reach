import { keylessSearchFallback, paidFetchFallback, paidSearchFallback } from './catalog.ts';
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
  readonly [intent: string]: SearchRoleRow | undefined;
}

export const SEARCH_ROLES = Object.freeze({
  zh: Object.freeze({
    general: Object.freeze({ quality: ['zhihu', 'keenable', 'anysearch'], fast: null }),
    technical: Object.freeze({
      quality: ['zhihu', 'keenable', 'anysearch'],
      fast: ['keenable', 'anysearch', 'zhihu', 'github', 'exa'],
    }),
    news: Object.freeze({
      quality: ['zhihu', 'keenable', 'anysearch'],
      fast: ['zhihu', 'keenable', 'anysearch', 'exa'],
    }),
    'ai-news': Object.freeze({
      quality: ['aihot', 'keenable', 'anysearch', 'zhihu'],
      fast: ['aihot', 'zhihu', 'keenable', 'anysearch', 'exa'],
    }),
  }),
  en: Object.freeze({
    general: Object.freeze({ quality: ['keenable', 'anysearch'], fast: null }),
    technical: Object.freeze({ quality: ['keenable', 'anysearch'], fast: ['keenable', 'anysearch', 'github', 'exa'] }),
    news: Object.freeze({ quality: ['keenable', 'anysearch'], fast: ['keenable', 'anysearch', 'exa'] }),
    'ai-news': Object.freeze({
      quality: ['aihot', 'keenable', 'anysearch'],
      fast: ['aihot', 'keenable', 'anysearch', 'exa'],
    }),
  }),
});

export function searchRole(language: 'zh' | 'en', intent: SearchIntent | 'ai-news'): SearchRoleRow {
  const table: SearchRoleTable = language === 'zh' ? SEARCH_ROLES.zh : SEARCH_ROLES.en;
  return table[intent] ?? table.general;
}

const PAID_SEARCH = paidSearchFallback();
const KEYLESS_SEARCH = keylessSearchFallback();
const PAID_FETCH = paidFetchFallback();

export const DEFAULT_SEARCH_ORDERS = Object.freeze({
  chineseSearchOrder: Object.freeze([...SEARCH_ROLES.zh.general.quality, 'exa', ...KEYLESS_SEARCH, ...PAID_SEARCH]),
  defaultSearchOrder: Object.freeze([...SEARCH_ROLES.en.general.quality, 'exa', ...KEYLESS_SEARCH, ...PAID_SEARCH]),
  fetchOrder: Object.freeze(['keenable', 'http', 'anysearch', 'exa', ...PAID_FETCH]),
  cleanFetchOrder: Object.freeze(['keenable', 'anysearch', 'exa', 'http', ...PAID_FETCH]),
});
