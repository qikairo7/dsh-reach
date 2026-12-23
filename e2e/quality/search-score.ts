import type { WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import type { SearchCase } from './search-cases.ts';
import { matchesTerm } from './text-match.ts';

export interface SearchScore {
  readonly top1Official: boolean;
  readonly top3Useful: boolean;
  readonly results: number;
  readonly relevant: number;
  readonly duplicates: number;
  readonly noise: number;
  readonly offSite: number;
  readonly dated: number;
  readonly outOfDate: number;
  readonly unknownDate: number;
  readonly characters: number;
  readonly evidenceIndex: number | null;
}

type ExtraField = 'description' | 'published_at' | 'published_date' | 'publishedDate' | 'published' | 'pubDate' | 'date';

const TRACKING_PARAMS = new Set([
  'gclid',
  'fbclid',
  'msclkid',
  'yclid',
  'dclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  '_ga',
  '_gl',
  'spm',
  'scm',
  'ref',
  'ref_src',
  'source',
  'from',
]);
const DATE_FIELDS: readonly ExtraField[] = ['published_at', 'published_date', 'publishedDate', 'published', 'pubDate', 'date'];
const ERROR_STATUS_CODES: readonly string[] = ['400', '401', '403', '404', '405', '429', '500', '502', '503', '504'];
const ERROR_TITLE_PATTERN =
  /^(?:error\s*)?(?:400|401|403|404|405|429|500|502|503|504)(?:\s+(?:bad request|unauthorized|forbidden|not found|page not found|method not allowed|too many requests|internal server error|bad gateway|service unavailable|gateway timeout))?$/iu;
const ERROR_TITLE_WORDS =
  /^(?:access denied|page not found|not found|forbidden|just a moment|attention required(?:!\s*\|\s*cloudflare)?|verify you are human|checking your browser|request blocked|service unavailable|bad gateway|gateway timeout|too many requests|请先登录|访问被拒绝|页面不存在|页面未找到|人机验证|安全验证|系统繁忙)$/iu;
const ERROR_TITLE_TOKENS = new Set([
  ...ERROR_STATUS_CODES,
  'error',
  'page',
  'not',
  'found',
  'forbidden',
  'bad',
  'gateway',
  'request',
  'unauthorized',
  'method',
  'allowed',
  'too',
  'many',
  'requests',
  'internal',
  'server',
  'service',
  'unavailable',
  'timeout',
  'access',
  'denied',
  'just',
  'a',
  'moment',
  'attention',
  'required',
  'cloudflare',
  'verify',
  'you',
  'are',
  'human',
  'checking',
  'your',
  'browser',
  'before',
  'accessing',
  'enable',
  'javascript',
  'cookies',
  'blocked',
  '页面不存在',
  '页面未找到',
  '访问被拒绝',
  '请先登录',
  '人机验证',
  '安全验证',
  '系统繁忙',
  '禁止访问',
  '错误',
]);
const ERROR_INDICATORS: readonly string[] = [
  'error',
  'not found',
  'page not found',
  'forbidden',
  'access denied',
  'bad gateway',
  'service unavailable',
  'gateway timeout',
  'too many requests',
  'internal server error',
  'request blocked',
  'just a moment',
  'verify you are human',
  'checking your browser',
  'enable javascript',
  'attention required',
  '页面不存在',
  '页面未找到',
  '访问被拒绝',
  '请先登录',
  '人机验证',
  '安全验证',
  '系统繁忙',
  '禁止访问',
  '错误',
];
const ERROR_PHRASES: readonly string[] = [
  '400 bad request',
  '401 unauthorized',
  'page not found',
  '404 not found',
  '403 forbidden',
  '405 method not allowed',
  '500 internal server error',
  '502 bad gateway',
  '503 service unavailable',
  '504 gateway timeout',
  '429 too many requests',
  'just a moment',
  'verify you are human',
  'checking your browser',
  'enable javascript and cookies',
  'attention required',
  '请先登录',
  '访问被拒绝',
  '页面不存在',
  '页面未找到',
  '人机验证',
  '安全验证',
  '系统繁忙',
];
const ERROR_TEXT_PHRASES: readonly string[] = [
  '400 bad request',
  '401 unauthorized',
  'page not found',
  '404 not found',
  '403 forbidden',
  '405 method not allowed',
  '500 internal server error',
  '502 bad gateway',
  '503 service unavailable',
  '504 gateway timeout',
  '429 too many requests',
  'just a moment',
  'verify you are human',
  'checking your browser',
  'enable javascript and cookies',
  'attention required',
  'request blocked',
  '请先登录',
  '访问被拒绝',
  '页面不存在',
  '页面未找到',
  '人机验证',
  '安全验证',
  '系统繁忙',
];
const ERROR_TEXT_GUARDED_PHRASES = new Set(['400 bad request', '401 unauthorized', '405 method not allowed', '502 bad gateway']);
const GENERIC_ERROR_TOKENS = new Set([
  ...ERROR_TITLE_TOKENS,
  ...(
    'detail details please try again later contact administrator support help home back more information something went wrong ' +
    'temporarily currently nginx apache web site website return returned invalid incomplete could cannot understand sent ' +
    'requested the this that and or of to for from in on at with by is was were be ' +
    '详情 错误详情 请稍后 请稍后重试 重试 服务不可用 请求超时 页面错误 出错'
  ).split(' '),
]);
const SPAM_MARKERS: readonly string[] = [
  'casino',
  'viagra',
  'porn',
  '博彩',
  '棋牌',
  '彩票',
  '成人视频',
  '代写论文',
  '刷单',
  '加微信',
  '加qq',
  'qq群',
  '免费领取',
  '点击领取',
  '唯一入口',
];
const ERROR_TEXT_MAX = 160;
const SPAM_TEXT_MAX = 300;

function emptyScore(): SearchScore {
  return {
    top1Official: false,
    top3Useful: false,
    results: 0,
    relevant: 0,
    duplicates: 0,
    noise: 0,
    offSite: 0,
    dated: 0,
    outOfDate: 0,
    unknownDate: 0,
    characters: 0,
    evidenceIndex: null,
  };
}

function extraString(source: WebSearchSource, field: ExtraField): string {
  if (field === 'description') return 'description' in source && typeof source.description === 'string' ? source.description.trim() : '';
  if (field === 'published_at')
    return 'published_at' in source && typeof source.published_at === 'string' ? source.published_at.trim() : '';
  if (field === 'published_date') {
    return 'published_date' in source && typeof source.published_date === 'string' ? source.published_date.trim() : '';
  }
  if (field === 'publishedDate') {
    return 'publishedDate' in source && typeof source.publishedDate === 'string' ? source.publishedDate.trim() : '';
  }
  if (field === 'published') return 'published' in source && typeof source.published === 'string' ? source.published.trim() : '';
  if (field === 'pubDate') return 'pubDate' in source && typeof source.pubDate === 'string' ? source.pubDate.trim() : '';
  return 'date' in source && typeof source.date === 'string' ? source.date.trim() : '';
}

function candidateParts(source: WebSearchSource): string[] {
  const parts: string[] = [];
  const values: readonly unknown[] = [source.title, source.snippet, source.summary, extraString(source, 'description')];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const normalized = value.replace(/\s+/gu, ' ').trim();
    if (normalized.length > 0 && !parts.includes(normalized)) parts.push(normalized);
  }
  return parts;
}

function parseHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.hostname.length === 0) return null;
    return url;
  } catch {
    return null;
  }
}

function normalizeHost(value: string): string {
  return value
    .toLowerCase()
    .replace(/\.$/u, '')
    .replace(/^www\./u, '');
}

function hostMatches(host: string, domain: string): boolean {
  const normalizedDomain = normalizeHost(domain);
  if (normalizedDomain.length === 0) return false;
  return host === normalizedDomain || host.endsWith(`.${normalizedDomain}`);
}

function isOfficial(sample: SearchCase, url: URL): boolean {
  const host = normalizeHost(url.hostname);
  if (!sample.domains.some((domain) => hostMatches(host, domain))) return false;
  return sample.site === undefined || hostMatches(host, sample.site);
}

function canonicalUrl(url: URL): string {
  const params = [...url.searchParams.entries()]
    .filter(([key]) => !/^utm_/iu.test(key) && !TRACKING_PARAMS.has(key.toLowerCase()))
    .sort(([leftKey, leftValue], [rightKey, rightValue]) => leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue));
  const query = params.length === 0 ? '' : `?${new URLSearchParams(params).toString()}`;
  const host = normalizeHost(url.hostname);
  const port = url.port.length === 0 ? '' : `:${url.port}`;
  const path = url.pathname.replace(/\/+$/u, '');
  return `${url.protocol}//${host}${port}${path}${query}`;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/gu, ' ').trim().toLowerCase();
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

const MONTH_NAMES: readonly string[] = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

type ParsedDate = { readonly precision: 'day'; readonly key: string } | { readonly precision: 'month'; readonly key: string };

type DateStatus = 'in' | 'out' | 'unknown';

function dateKeyFromParts(year: number, month: number, day: number): string | undefined {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return undefined;
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return undefined;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function monthKeyFromParts(year: number, month: number): string | undefined {
  if (!Number.isInteger(year) || !Number.isInteger(month)) return undefined;
  if (year < 1000 || year > 9999 || month < 1 || month > 12) return undefined;
  return `${year}-${pad2(month)}`;
}

function monthNumberFromName(value: string): number | undefined {
  const name = value.toLowerCase().replace(/\.$/u, '');
  if (name.length < 3) return undefined;
  const index = MONTH_NAMES.findIndex((month) => month.startsWith(name));
  return index < 0 ? undefined : index + 1;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseDate(value: string): ParsedDate | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0 || /^\d{4}$/u.test(trimmed)) return undefined;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T\s])/u.exec(trimmed);
  if (iso !== null) {
    const key = dateKeyFromParts(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return key === undefined ? undefined : { precision: 'day', key };
  }
  const slash = /^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:$|\s)/u.exec(trimmed);
  if (slash !== null) {
    const key = dateKeyFromParts(Number(slash[1]), Number(slash[2]), Number(slash[3]));
    return key === undefined ? undefined : { precision: 'day', key };
  }
  const zh = /^(\d{4})年(\d{1,2})月(\d{1,2})日/u.exec(trimmed);
  if (zh !== null) {
    const key = dateKeyFromParts(Number(zh[1]), Number(zh[2]), Number(zh[3]));
    return key === undefined ? undefined : { precision: 'day', key };
  }
  const monthIso = /^(\d{4})-(\d{1,2})$/u.exec(trimmed);
  if (monthIso !== null) {
    const key = monthKeyFromParts(Number(monthIso[1]), Number(monthIso[2]));
    return key === undefined ? undefined : { precision: 'month', key };
  }
  const monthZh = /^(\d{4})年(\d{1,2})月$/u.exec(trimmed);
  if (monthZh !== null) {
    const key = monthKeyFromParts(Number(monthZh[1]), Number(monthZh[2]));
    return key === undefined ? undefined : { precision: 'month', key };
  }
  const monthSlash = /^(\d{4})\/(\d{1,2})$/u.exec(trimmed);
  if (monthSlash !== null) {
    const key = monthKeyFromParts(Number(monthSlash[1]), Number(monthSlash[2]));
    return key === undefined ? undefined : { precision: 'month', key };
  }
  const monthNameFirst = /^([A-Za-z]{3,9})\.?\s+(\d{4})$/u.exec(trimmed);
  if (monthNameFirst !== null) {
    const month = monthNumberFromName(monthNameFirst[1]);
    const key = month === undefined ? undefined : monthKeyFromParts(Number(monthNameFirst[2]), month);
    return key === undefined ? undefined : { precision: 'month', key };
  }
  const monthNameLast = /^(\d{4})\s+([A-Za-z]{3,9})\.?$/u.exec(trimmed);
  if (monthNameLast !== null) {
    const month = monthNumberFromName(monthNameLast[2]);
    const key = month === undefined ? undefined : monthKeyFromParts(Number(monthNameLast[1]), month);
    return key === undefined ? undefined : { precision: 'month', key };
  }
  if (!/\d{4}/u.test(trimmed)) return undefined;
  const hasZone = /(?:GMT|UTC|Z|[+-]\d{2}:?\d{2})(?:\b|$)/iu.test(trimmed);
  let stamp = Date.parse(hasZone ? trimmed : `${trimmed} UTC`);
  if (Number.isNaN(stamp)) stamp = Date.parse(trimmed);
  if (Number.isNaN(stamp)) return undefined;
  return { precision: 'day', key: new Date(stamp).toISOString().slice(0, 10) };
}

function boundKey(value: string | undefined, edge: 'start' | 'end'): string | undefined {
  if (value === undefined) return undefined;
  const parsed = parseDate(value);
  if (parsed === undefined) return undefined;
  if (parsed.precision === 'day') return parsed.key;
  if (edge === 'start') return `${parsed.key}-01`;
  const year = Number(parsed.key.slice(0, 4));
  const month = Number(parsed.key.slice(5, 7));
  return `${parsed.key}-${pad2(daysInMonth(year, month))}`;
}

function evaluateDate(parsed: ParsedDate, fromKey: string | undefined, toKey: string | undefined): DateStatus {
  if (parsed.precision === 'day') {
    if (fromKey !== undefined && parsed.key < fromKey) return 'out';
    if (toKey !== undefined && parsed.key > toKey) return 'out';
    return 'in';
  }
  const year = Number(parsed.key.slice(0, 4));
  const month = Number(parsed.key.slice(5, 7));
  const start = `${parsed.key}-01`;
  const end = `${parsed.key}-${pad2(daysInMonth(year, month))}`;
  if (toKey !== undefined && toKey < start) return 'out';
  if (fromKey !== undefined && fromKey > end) return 'out';
  const coversStart = fromKey === undefined || fromKey <= start;
  const coversEnd = toKey === undefined || toKey >= end;
  return coversStart && coversEnd ? 'in' : 'unknown';
}

function sourceDate(source: WebSearchSource): ParsedDate | undefined {
  if (typeof source.publishedAt === 'string') {
    const parsed = parseDate(source.publishedAt);
    if (parsed !== undefined) return parsed;
  }
  for (const field of DATE_FIELDS) {
    const parsed = parseDate(extraString(source, field));
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function isErrorTitle(titleCore: string): boolean {
  const candidates = [titleCore];
  const pipe = titleCore.indexOf('|');
  if (pipe > 0) candidates.push(titleCore.slice(0, pipe).trim());
  const dash = titleCore.lastIndexOf(' - ');
  if (dash > 0) {
    const tail = titleCore.slice(dash + 3).trim();
    if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u.test(tail)) candidates.push(titleCore.slice(0, dash).trim());
  }
  for (const candidate of candidates) {
    if (candidate.length === 0) continue;
    if (ERROR_TITLE_PATTERN.test(candidate) || ERROR_TITLE_WORDS.test(candidate)) return true;
    const tokens = candidate.split(/[^a-z0-9\u3400-\u9fff]+/u).filter((token) => token.length > 0);
    if (tokens.length === 0) continue;
    const hasStatus = tokens.some((token) => ERROR_STATUS_CODES.includes(token));
    const hasIndicator = hasStatus || ERROR_INDICATORS.some((indicator) => candidate.includes(indicator));
    if (hasIndicator && tokens.every((token) => ERROR_TITLE_TOKENS.has(token))) return true;
  }
  return false;
}

function isGenericErrorText(body: string, phrase: string): boolean {
  const tokens = body.replaceAll(phrase, ' ').match(/[a-z0-9]+|[\u3400-\u9fff]+/gu) ?? [];
  return tokens.every((token) => /^\d+$/u.test(token) || GENERIC_ERROR_TOKENS.has(token));
}

function isNoise(title: string, text: string, body: string): boolean {
  if (text.length === 0) return true;
  const lowerBody = body.toLowerCase();
  const titleCore = normalizeText(title)
    .replace(/[\s.!。！…|:：-]+$/u, '')
    .trim();
  if (titleCore.length > 0) {
    const titleLower = titleCore.toLowerCase();
    if (SPAM_MARKERS.some((marker) => titleLower.includes(marker))) return true;
    if (text.length <= ERROR_TEXT_MAX && isErrorTitle(titleCore)) return true;
  }
  if (text.length <= ERROR_TEXT_MAX) {
    if (
      titleCore.length === 0 &&
      (lowerBody === 'access denied' ||
        ERROR_PHRASES.some(
          (phrase) =>
            (lowerBody === phrase || lowerBody.startsWith(`${phrase} `)) &&
            (!ERROR_TEXT_GUARDED_PHRASES.has(phrase) || isGenericErrorText(lowerBody, phrase)),
        ))
    ) {
      return true;
    }
    if (
      ERROR_TEXT_PHRASES.some(
        (phrase) => lowerBody.includes(phrase) && (!ERROR_TEXT_GUARDED_PHRASES.has(phrase) || isGenericErrorText(lowerBody, phrase)),
      )
    ) {
      return true;
    }
  }
  const lowerText = text.toLowerCase();
  if (text.length <= SPAM_TEXT_MAX && SPAM_MARKERS.some((marker) => lowerText.includes(marker))) return true;
  return false;
}

export function scoreSearch(sample: SearchCase, result: WebSearchResult | undefined): SearchScore {
  if (result === undefined) return emptyScore();
  const fromKey = boundKey(sample.from, 'start');
  const toKey = boundKey(sample.to, 'end');
  const dateConstrained = fromKey !== undefined || toKey !== undefined;
  const terms = sample.terms.map(normalizeText).filter((term) => term.length > 0);
  const seen = new Set<string>();
  let top1Official = false;
  let top3Useful = false;
  let relevant = 0;
  let duplicates = 0;
  let noise = 0;
  let offSite = 0;
  let dated = 0;
  let outOfDate = 0;
  let unknownDate = 0;
  let characters = 0;
  let evidenceIndex: number | null = null;
  for (let index = 0; index < result.sources.length; index += 1) {
    const source = result.sources[index];
    const url = parseHttpUrl(source.url);
    if (url === null) {
      noise += 1;
      continue;
    }
    const key = canonicalUrl(url);
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    const title = typeof source.title === 'string' ? source.title.replace(/\s+/gu, ' ').trim() : '';
    const parts = candidateParts(source);
    const text = parts.join(' ');
    const body = parts.filter((part) => part !== title).join(' ');
    characters += text.length;
    const official = isOfficial(sample, url);
    if (!official) offSite += 1;
    const parsedDate = sourceDate(source);
    const dateStatus: DateStatus = parsedDate === undefined ? 'unknown' : dateConstrained ? evaluateDate(parsedDate, fromKey, toKey) : 'in';
    if (parsedDate === undefined || dateStatus === 'unknown') unknownDate += 1;
    else {
      dated += 1;
      if (dateConstrained && dateStatus === 'out') outOfDate += 1;
    }
    if (isNoise(title, text, body)) {
      noise += 1;
      continue;
    }
    if (index === 0 && official) top1Official = true;
    const haystack = normalizeText(text);
    const keyword = terms.some((term) => matchesTerm(haystack, term));
    const useful = official && keyword && (!dateConstrained || dateStatus === 'in');
    if (!useful) continue;
    relevant += 1;
    if (index < 3) top3Useful = true;
    if (evidenceIndex === null) evidenceIndex = index;
  }
  return {
    top1Official,
    top3Useful,
    results: result.sources.length,
    relevant,
    duplicates,
    noise,
    offSite,
    dated,
    outOfDate,
    unknownDate,
    characters,
    evidenceIndex,
  };
}
