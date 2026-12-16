import type { WebFetchResult, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { htmlToText } from './clean.ts';
import { hostMatchesDomain } from './domains.ts';
import type { SearchIntent } from './intent.ts';
import type { QuerySyntax } from './query.ts';

export type RouteMode = 'auto' | 'fast' | 'quality';

export const ACTIVE_SEARCH_PROVIDER_IDS = Object.freeze([
  'anysearch',
  'keenable',
  'zhihu',
  'zhihu-site',
  'tavily',
  'exa',
  'firecrawl',
  'tinyfish',
  'crawl4ai',
]);

export const ACTIVE_CLOUD_FETCH_PROVIDER_IDS = Object.freeze([
  'anysearch',
  'keenable',
  'tavily',
  'exa',
  'firecrawl',
  'tinyfish',
  'crawl4ai',
]);

export const ACTIVE_FETCH_PROVIDER_IDS = Object.freeze(['http', ...ACTIVE_CLOUD_FETCH_PROVIDER_IDS]);

const SEARCH_PROVIDER_SET = new Set<string>(ACTIVE_SEARCH_PROVIDER_IDS);
const CLOUD_FETCH_PROVIDER_SET = new Set<string>(ACTIVE_CLOUD_FETCH_PROVIDER_IDS);
const FETCH_PROVIDER_SET = new Set<string>(ACTIVE_FETCH_PROVIDER_IDS);
const CONSTRAINT_CAPABLE = new Set(['keenable', 'zhihu', 'zhihu-site', 'tavily', 'exa', 'firecrawl']);
const ZHIHU_SITE = 'zhihu.com';
const ACCESS_GATE_PATTERN =
  /(captcha|cf-chl|challenge-platform|verify (?:that )?you are human|just a moment|enable javascript and cookies|sign in to continue|log in to continue|login required|authentication required|请先登录|登录后继续|人机验证|安全验证|访问受限|拒绝访问)/iu;

interface SearchRouteSettings {
  readonly qualityExcludedProviders?: readonly string[];
  readonly fastPrimaryProvider?: string;
  readonly zhihu?: { readonly searchMode?: string };
}

interface SearchRouteInput {
  readonly query: string;
  readonly intent: SearchIntent;
  readonly syntax: QuerySyntax;
  readonly mode: RouteMode;
  readonly baseOrder: readonly string[];
  readonly settings: SearchRouteSettings;
}

export interface ConstraintCounts {
  offsite: number;
  missingDate: number;
  outOfRange: number;
}

export function normalizeRouteMode(value: unknown): RouteMode {
  if (value === 'fast') return 'fast';
  if (value === 'quality' || value === 'clean') return 'quality';
  return 'auto';
}

function excluded(name: string, settings: SearchRouteSettings): boolean {
  const list = settings.qualityExcludedProviders;
  if (!Array.isArray(list)) return false;
  if (list.includes(name)) return true;
  return name.startsWith('zhihu') && list.includes('zhihu');
}

function appendUnique(target: string[], values: readonly string[], allowed: ReadonlySet<string>, settings: SearchRouteSettings): void {
  for (const value of values) {
    if (!allowed.has(value) || excluded(value, settings) || target.includes(value)) continue;
    target.push(value);
  }
}

function hasConstraints(syntax: QuerySyntax): boolean {
  return syntax.site !== undefined || syntax.after !== undefined || syntax.before !== undefined;
}

function isZhihuSite(value: string | undefined): boolean {
  if (value === undefined) return false;
  return hostMatchesDomain(`https://${value}`, ZHIHU_SITE);
}

function zhihuProviders(query: string, intent: SearchIntent, syntax: QuerySyntax, settings: SearchRouteSettings): string[] {
  if (syntax.site !== undefined && !isZhihuSite(syntax.site)) return [];
  if (!isZhihuSite(syntax.site) && intent !== 'chinese-community' && !/(?:知乎|zhihu)/iu.test(query)) return [];
  const configured = settings.zhihu?.searchMode;
  if (configured === 'site' || isZhihuSite(syntax.site)) return ['zhihu-site', 'zhihu'];
  return ['zhihu', 'zhihu-site'];
}

function specializedProviders(query: string, intent: SearchIntent, syntax: QuerySyntax): string[] {
  const values: string[] = [];
  if (intent === 'news') values.push('tavily', 'firecrawl', 'exa');
  if (intent === 'technical') values.push('exa', 'firecrawl', 'tavily');
  if (intent === 'chinese-community') values.push('zhihu', 'exa');
  if (intent === 'general') values.push('exa');
  if (syntax.after !== undefined || syntax.before !== undefined) values.push('tavily', 'exa', 'firecrawl', 'keenable');
  if (syntax.site !== undefined) values.push('keenable', 'tavily', 'exa', 'firecrawl');
  if (/(?:javascript|spa|动态页面|网页应用|pdf|文档解析|cloudflare)/iu.test(query)) values.push('crawl4ai');
  return values;
}

function constraintCapableFirst(order: string[], settings: SearchRouteSettings): void {
  const primary = typeof settings.fastPrimaryProvider === 'string' ? settings.fastPrimaryProvider.trim() : '';
  const prefix = primary.length > 0 && order[0] === primary ? [order.shift() as string] : [];
  order.sort((left, right) => Number(!CONSTRAINT_CAPABLE.has(left)) - Number(!CONSTRAINT_CAPABLE.has(right)));
  order.unshift(...prefix);
}

export function searchProviderOrder({ query, intent, syntax, mode, baseOrder, settings }: SearchRouteInput): string[] {
  const order: string[] = [];
  appendUnique(order, zhihuProviders(query, intent, syntax, settings), SEARCH_PROVIDER_SET, settings);
  appendUnique(order, baseOrder, SEARCH_PROVIDER_SET, settings);
  appendUnique(order, ['anysearch', 'keenable'], SEARCH_PROVIDER_SET, settings);
  if (mode !== 'fast') {
    appendUnique(order, specializedProviders(query, intent, syntax), SEARCH_PROVIDER_SET, settings);
  }
  const primary = typeof settings.fastPrimaryProvider === 'string' ? settings.fastPrimaryProvider.trim() : '';
  if (primary.length > 0 && order.includes(primary)) {
    order.splice(order.indexOf(primary), 1);
    order.unshift(primary);
  }
  if (hasConstraints(syntax)) constraintCapableFirst(order, settings);
  return order;
}

function lowerBound(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (/^\d{4}$/u.test(value)) return Date.parse(`${value}-01-01T00:00:00.000Z`);
  return Date.parse(`${value}T00:00:00.000Z`);
}

function upperBound(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (/^\d{4}$/u.test(value)) return Date.parse(`${value}-12-31T23:59:59.999Z`);
  return Date.parse(`${value}T23:59:59.999Z`);
}

function sourceTimestamp(source: WebSearchSource): number | undefined {
  const value = source.publishedAt;
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function constraintLabel(syntax: QuerySyntax): string {
  return [
    syntax.site === undefined ? undefined : `site:${syntax.site}`,
    syntax.after === undefined ? undefined : `after:${syntax.after}`,
    syntax.before === undefined ? undefined : `before:${syntax.before}`,
  ]
    .filter((value): value is string => value !== undefined)
    .join('、');
}

function constraintNote(counts: ConstraintCounts, syntax: QuerySyntax): string | undefined {
  if (!hasConstraints(syntax)) return undefined;
  const removed = counts.offsite + counts.missingDate + counts.outOfRange;
  if (removed === 0) return undefined;
  const reasons = [
    counts.offsite === 0 ? undefined : `站外 ${counts.offsite} 条`,
    counts.missingDate === 0 ? undefined : `无可证发布时间 ${counts.missingDate} 条`,
    counts.outOfRange === 0 ? undefined : `超出日期范围 ${counts.outOfRange} 条`,
  ].filter((value): value is string => value !== undefined);
  return `已按 ${constraintLabel(syntax)} 复核，排除${reasons.join('、')}。`;
}

export function constrainSearchResult(result: WebSearchResult, syntax: QuerySyntax): WebSearchResult {
  if (!hasConstraints(syntax)) return result;
  const lower = lowerBound(syntax.after);
  const upper = upperBound(syntax.before);
  const counts: ConstraintCounts = { offsite: 0, missingDate: 0, outOfRange: 0 };
  const sources = result.sources.filter((source) => {
    if (syntax.site !== undefined && !hostMatchesDomain(source.url, syntax.site)) {
      counts.offsite += 1;
      return false;
    }
    if (lower === undefined && upper === undefined) return true;
    const timestamp = sourceTimestamp(source);
    if (timestamp === undefined) {
      counts.missingDate += 1;
      return false;
    }
    if ((lower !== undefined && timestamp < lower) || (upper !== undefined && timestamp > upper)) {
      counts.outOfRange += 1;
      return false;
    }
    return true;
  });
  const removed = counts.offsite + counts.missingDate + counts.outOfRange;
  const note =
    sources.length === 0 && removed === 0 ? `没有找到符合 ${constraintLabel(syntax)} 条件的来源。` : constraintNote(counts, syntax);
  if (note === undefined) return removed === 0 ? result : { ...result, sources };
  const content = typeof result.content === 'string' && result.content.trim().length > 0 ? `${result.content.trim()}\n\n${note}` : note;
  return { ...result, content, sources };
}

function fetchedText(result: WebFetchResult): string {
  const content = result.body.content;
  return result.body.kind === 'html' ? htmlToText(content) : content;
}

export function isChallengeOrLoginResult(result: WebFetchResult): boolean {
  if (result.statusCode === 401 || result.statusCode === 403) return true;
  const text = fetchedText(result).slice(0, 30_000);
  return ACCESS_GATE_PATTERN.test(text);
}

export function isChallengeOrLoginError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  if (code === 'WEB_BLOCKED_URL') return true;
  const status = 'status' in error && typeof error.status === 'number' ? error.status : undefined;
  if (status === 401 || status === 403) return true;
  const message = error instanceof Error ? error.message : '';
  return ACCESS_GATE_PATTERN.test(message);
}

export function activeCloudFetchOrder(
  order: readonly string[],
  _settings: { readonly qualityExcludedProviders?: readonly string[] },
): string[] {
  return order.filter((name) => CLOUD_FETCH_PROVIDER_SET.has(name));
}

export function activeFetchOrder(order: readonly string[], _settings: { readonly qualityExcludedProviders?: readonly string[] }): string[] {
  const direct = order.includes('http') ? ['http'] : [];
  const cloud = activeCloudFetchOrder(order, _settings);
  return [...new Set([...direct, ...cloud])].filter((name) => FETCH_PROVIDER_SET.has(name));
}
