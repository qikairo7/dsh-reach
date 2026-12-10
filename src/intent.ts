import { keylessSearchFallback, paidSearchFallback } from './catalog.ts';
import { searchRole } from './roles.ts';
import { hasHan } from './text.ts';
import { isTechnicalQuery, wantsGithub } from './technical.ts';

export type SearchIntent = 'news' | 'technical' | 'chinese-community' | 'general';

interface NewsPatternCache {
  year: number;
  pattern: RegExp | null;
}

let newsCache: NewsPatternCache = { year: -1, pattern: null };
const COMMUNITY_PATTERN = /(怎么|如何|评价|推荐|经验|为什么|哪个|值得|知乎|教程|踩坑)/iu;
const AI_PATTERN = /(\bai\b|人工智能|大模型|模型|\bllm\b|deepseek|openai|anthropic|nvidia|gemini|claude|智能体|agent)/iu;

export function isAiQuery(query: string): boolean {
  return AI_PATTERN.test(query);
}

export function classifyIntent(query: string, now: number): SearchIntent {
  const year = new Date(now).getFullYear();
  if (year !== newsCache.year) {
    newsCache = {
      year,
      pattern: new RegExp(
        `(新闻|最新|今天|今日|本周|本月|刚刚|发布|上线|release|news|announcement|changelog|update|${year}|${year - 1})`,
        'iu',
      ),
    };
  }
  if (newsCache.pattern !== null && newsCache.pattern.test(query)) return 'news';
  if (isTechnicalQuery(query)) return 'technical';
  if (hasHan(query) && COMMUNITY_PATTERN.test(query)) return 'chinese-community';
  return 'general';
}

const BODY_NEEDED_PATTERN =
  /(怎么|如何|为什么|对比|比较|差异|区别|选型|教程|指南|入门|踩坑|排查|\bhow\s+(?:to|do|does)\b|\bwhy\b|\bcompare\b|comparison|\bdiffer|\bversus\b|\bvs\.?\b|tutorial|\btroubleshoot)/iu;
const LATIN_WORD_PATTERN = /[A-Za-z]{2,}/u;

export function researchDepth(query: unknown, base: number, now: number): number {
  const value = typeof query === 'string' ? query : '';
  if (classifyIntent(value, now) === 'news') return base;
  if (isTechnicalQuery(value)) return base * 2;
  if (BODY_NEEDED_PATTERN.test(value) && LATIN_WORD_PATTERN.test(value)) return base * 2;
  return base;
}

function roleKey(query: string, intent: SearchIntent): SearchIntent | 'ai-news' {
  if (intent === 'news' && isAiQuery(query)) return 'ai-news';
  return intent;
}

export function qualityPair(query: string, intent: SearchIntent): string[] {
  return searchRole(hasHan(query) ? 'zh' : 'en', roleKey(query, intent)).quality;
}

function githubFirst(order: readonly string[]): string[] {
  return ['github', ...order.filter((id) => id !== 'github')];
}

export interface FastOrderSettings {
  readonly intentRouting?: boolean;
  readonly chineseSearchOrder: readonly string[];
  readonly defaultSearchOrder: readonly string[];
}

export function fastOrder(query: string, settings: FastOrderSettings, intent: SearchIntent): readonly string[] {
  const chinese = hasHan(query);
  const direct = wantsGithub(query);
  if (settings.intentRouting !== true) {
    const order = chinese ? settings.chineseSearchOrder : settings.defaultSearchOrder;
    return direct ? githubFirst(order) : order;
  }
  const { fast } = searchRole(chinese ? 'zh' : 'en', roleKey(query, intent));
  if (fast === null) {
    const order = chinese ? settings.chineseSearchOrder : settings.defaultSearchOrder;
    return direct ? githubFirst(order) : order;
  }
  const base = [...fast, ...keylessSearchFallback(), ...paidSearchFallback()];
  return direct ? githubFirst(base) : base;
}
