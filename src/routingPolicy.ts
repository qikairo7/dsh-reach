import type { WebFetchResult, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web/types';
import { alternativeNoticeText, htmlToText } from './clean.ts';
import { preferFastSource } from './attemptPolicy.ts';
import { hostMatchesDomain } from './domains.ts';
import type { SearchIntent } from './intent.ts';
import { isZhihuHost, type QuerySyntax } from './query.ts';
import { specializedSite } from './sitePolicy.ts';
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
const SEARCH_PROVIDER_SET = new Set<string>([...ACTIVE_SEARCH_PROVIDER_IDS, 'x']);
const CLOUD_FETCH_PROVIDER_SET = new Set<string>(ACTIVE_CLOUD_FETCH_PROVIDER_IDS);
const FETCH_PROVIDER_SET = new Set<string>([...ACTIVE_FETCH_PROVIDER_IDS, 'x']);
const CONSTRAINT_CAPABLE = new Set(['keenable', 'zhihu', 'zhihu-site', 'tavily', 'exa', 'firecrawl', 'tinyfish']);
export type AccessGateKind = 'challenge' | 'login' | 'restricted';
const ACCESS_GATE_SCAN_CHARS = 30_000;
const ACCESS_GATE_HTML_SCAN_CHARS = 100_000;
const ACCESS_GATE_SHORT_CHARS = 400;
const ACCESS_GATE_PROSE_LINE_CHARS = 60;
const SCRIPT_PROMPT_MAX_CHARS = 100_000;
const ACCESS_GATE_LINE_PREFIX = /^\s*#{1,6}\s*/u;
const FENCE_LINE = /^\s{0,3}(`{3,}|~{3,})/u;
const CLOUDFLARE_RAY_ID = /\bcloudflare ray id\s*[:#-]?\s*[a-z0-9-]+/giu;
const ACCESS_GATE_ERROR_PATTERN =
  /(?:captcha|cf-chl|challenge-platform|verify (?:that )?you are (?:a )?human|just a moment|enable javascript and cookies|sign in to continue|log in to continue|login required|authentication required|请先登录|请登录后|登录后(?:继续|查看)|人机验证|请输入验证码|请完成验证码|验证码验证|安全验证|访问受限|拒绝访问|访问被拒绝|checking your browser|access denied|bot verification)/iu;
const SCRIPT_PROMPT_UNIT =
  /^(?:(?:please |you (?:need|have) to )?enable javascript(?: (?:to|in|for) [^.!?]{1,120})?|javascript (?:is disabled|must be enabled)(?: [^.!?]{1,120})?|(?:请|需要|请先)?(?:启用|开启|打开)\s*javascript(?:\s*[^。！？]{1,80})?)$/iu;
const SCRIPT_PROMPT_START =
  /(?:please\s+|you (?:need|have) to )?enable javascript|javascript (?:is disabled|must be enabled)|(?:请|需要|请先)?(?:启用|开启|打开)\s*javascript/giu;
const CHALLENGE_UNIT =
  /^(?:(?:please\s+)?verify (?:that )?you are (?:a )?human(?: to continue)?|(?:please\s+)?(?:enable|turn on) javascript and cookies(?: to continue)?|(?:please\s+)?(?:complete|solve|enter) (?:the )?(?:captcha|security check|security code)(?: to continue)?|(?:please\s+)?(?:checking your browser(?: before accessing [^.!?]{1,80})?|just a moment|attention required|bot verification|cloudflare ray id)|captcha|access denied|访问被拒绝|请输入验证码(?:后?继续)?|请完成(?:安全)?验证码(?:后?继续)?|请(?:先)?完成(?:人机验证|安全验证)(?:后?继续)?|(?:人机验证|安全验证|验证码验证)(?:后?继续)?)$/iu;
const LOGIN_UNIT =
  /^(?:(?:sign|log) in to (?:continue(?: (?:to|using) [^.!?]{1,60})?|(?:access|view|read|see|download) [^.!?]{1,60})|please (?:sign|log) in(?: to (?:continue(?: (?:to|using) [^.!?]{1,60})?|(?:access|view|read|see|download) [^.!?]{1,60})| using [^.!?]{1,60})?|(?:login|authentication) required|请先登录(?:后?查看)?|请登录后(?:继续|查看)?|登录后(?:继续|查看)|请登录|账号登录)$/iu;
const RESTRICTED_UNIT = /^(?:访问受限|拒绝访问)$/u;
const NEUTRAL_GATE_SEGMENT = /^(?:cloudflare(?: ray id)?|ray id)$/iu;
const RESTRICTED_NOTICE = /(?:访问受限|拒绝访问)[。.!！,，:：;\s]*(?:当前页面|暂时无法|无法访问|请?(?:联系|稍后再试)|访问权限)/u;
const ACCESS_DENIED_NOTICE =
  /(?:access denied|访问被拒绝)[\s.:;-]*(?:you (?:do not|don't) have permission|permission denied|forbidden|please\s+contact (?:the )?(?:site )?administrator|contact (?:the )?(?:site )?administrator|request blocked|access to this (?:page|resource) is denied)/iu;
const CHALLENGE_SIGNAL =
  /(?:verify (?:that )?you are (?:a )?human|enable javascript and cookies|checking your browser|just a moment|attention required|cloudflare ray id|cf-chl-|challenge-platform|captcha|bot verification|请输入验证码|请完成(?:安全)?验证码|请(?:先)?完成(?:人机验证|安全验证)|人机验证|安全验证|验证码验证)/iu;
const LOGIN_SIGNAL =
  /(?:(?:sign|log) in to (?:continue|access|view|read|see|download)|please (?:sign|log) in|login required|authentication required|请先登录|请登录后|登录后(?:继续|查看)|请登录|账号登录)/iu;
const RESTRICTED_SIGNAL = /(?:访问受限|拒绝访问)/u;
const LOGIN_FORM_SIGNAL = /(?:sign in|log in|login|登录|密码|password)/iu;
const LOGIN_FORM_PROMPT =
  /<(?:title|h[1-6]|button)\b[^>]*>\s*(?:(?:please\s+)?(?:sign|log) in\b[^<]{0,60}|(?:登录|账号登录))\s*<\/(?:title|h[1-6]|button)\s*>/iu;
const LOGIN_LABEL_LINE = /(?:^|\n)[ \t]*(?:sign|log) in[ \t]*(?=\r?\n|$)/iu;
const LOGIN_FORM =
  /<(?:input\b[^>]*type\s*=\s*["']?password\b|form\b[^>]*(?:action|id|class)\s*=\s*["'][^"']*(?:login|signin|sign-in|session)[^"']*["'])/iu;
const CHALLENGE_FORM =
  /<(?:[a-z][a-z0-9:-]*\b[^>]*(?:id|class|name)\s*=\s*["'][^"']*(?:captcha|cf-chl|challenge-platform|turnstile|hcaptcha|recaptcha)[^"']*["']|script\b[^>]*src\s*=\s*["'][^"']*(?:captcha|challenge-platform|cf-chl)[^"']*["'])/iu;
const RAW_LOGIN_GATE =
  /<(title|h[1-6]|button|p|div|span)\b[^>]*>\s*(?:(?:please\s+)?(?:sign|log) in to (?:continue(?: (?:to|using) [^<]{1,60})?|(?:access|view|read|see|download) [^<]{1,60})|please (?:sign|log) in(?: to (?:continue(?: (?:to|using) [^<]{1,60})?|(?:access|view|read|see|download) [^<]{1,60})| using [^<]{1,60})?|(?:login|authentication) required|请先登录(?:后?查看)?|请登录后(?:继续|查看)?|登录后(?:继续|查看)|请登录|账号登录)\s*<\/\1\s*>/iu;
const RAW_CHALLENGE_GATE =
  /<(title|h[1-6]|button|p|div|span)\b[^>]*>\s*(?:(?:please\s+)?verify (?:that )?you are (?:a )?human(?: to continue)?|(?:please\s+)?(?:enable|turn on) javascript and cookies(?: to continue)?|(?:please\s+)?(?:complete|solve|enter) (?:the )?(?:captcha|security check|security code)(?: to continue)?|(?:please\s+)?(?:checking your browser(?: before accessing [^<]{1,80})?|just a moment|attention required|bot verification|cloudflare ray id(?:\s*[:#-]?\s*[a-z0-9-]+)?)|captcha|access denied|访问被拒绝|请输入验证码(?:后?继续)?|请完成(?:安全)?验证码(?:后?继续)?|请(?:先)?完成(?:人机验证|安全验证)(?:后?继续)?|(?:人机验证|安全验证|验证码验证)(?:后?继续)?)\s*<\/\1\s*>/iu;
const RAW_RESTRICTED_GATE = /<(title|h[1-6]|button|p|div|span)\b[^>]*>\s*(?:访问受限|拒绝访问)\s*<\/\1\s*>/iu;
const STRONG_GATE_TAG = /^(?:title|h[1-6]|button)$/iu;
const RAW_GATES: readonly { readonly kind: AccessGateKind; readonly pattern: RegExp; readonly signal: RegExp }[] = [
  { kind: 'challenge', pattern: RAW_CHALLENGE_GATE, signal: CHALLENGE_SIGNAL },
  { kind: 'login', pattern: RAW_LOGIN_GATE, signal: LOGIN_SIGNAL },
  { kind: 'restricted', pattern: RAW_RESTRICTED_GATE, signal: RESTRICTED_SIGNAL },
];
export interface SearchRouteSettings {
  readonly qualityExcludedProviders?: readonly string[];
  readonly fastPrimaryProvider?: string;
  readonly zhihu?: { readonly searchMode?: string };
  readonly xSessionEnabled?: boolean;
  readonly fxEmbedEnabled?: boolean;
}
interface SearchRouteInput {
  readonly query: string;
  readonly intent: SearchIntent;
  readonly syntax: QuerySyntax;
  readonly mode: RouteMode;
  readonly baseOrder: readonly string[];
  readonly settings: SearchRouteSettings;
  readonly applyIntentPriority?: boolean;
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
function zhihuProviders(query: string, intent: SearchIntent, syntax: QuerySyntax, settings: SearchRouteSettings): string[] {
  const site = isZhihuHost(syntax.site);
  if (syntax.site !== undefined && !site) return [];
  if (!site && intent !== 'chinese-community' && !/(?:知乎|zhihu)/iu.test(query)) return [];
  const configured = settings.zhihu?.searchMode;
  if (configured === 'site' || site) return ['zhihu-site', 'zhihu'];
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
function constraintCapableFirst(order: string[]): void {
  order.sort((left, right) => Number(!CONSTRAINT_CAPABLE.has(left)) - Number(!CONSTRAINT_CAPABLE.has(right)));
}
export function searchProviderOrder({ query, intent, syntax, mode, baseOrder, settings, applyIntentPriority }: SearchRouteInput): string[] {
  if (specializedSite(syntax.site) === 'x') {
    return settings.xSessionEnabled === true ? ['x'] : [];
  }
  const order: string[] = [];
  appendUnique(order, zhihuProviders(query, intent, syntax, settings), SEARCH_PROVIDER_SET, settings);
  appendUnique(order, baseOrder, SEARCH_PROVIDER_SET, settings);
  appendUnique(order, ['anysearch', 'keenable'], SEARCH_PROVIDER_SET, settings);
  if (mode !== 'fast') {
    appendUnique(order, specializedProviders(query, intent, syntax), SEARCH_PROVIDER_SET, settings);
  }
  if (mode !== 'quality')
    appendUnique(
      order,
      ACTIVE_SEARCH_PROVIDER_IDS.filter((id) => id !== 'zhihu-site'),
      SEARCH_PROVIDER_SET,
      settings,
    );
  if (hasConstraints(syntax)) constraintCapableFirst(order);
  const primary = typeof settings.fastPrimaryProvider === 'string' ? settings.fastPrimaryProvider.trim() : '';
  let preferred: string | undefined;
  if (preferFastSource(mode, primary.length > 0 && order.includes(primary))) {
    preferred = primary;
  } else if (mode === 'auto' && applyIntentPriority === true) {
    if (syntax.after !== undefined || syntax.before !== undefined) preferred = 'tinyfish';
    else if (intent === 'news') preferred = 'tavily';
  }
  if (preferred !== undefined) {
    const index = order.indexOf(preferred);
    if (index > 0) order.unshift(...order.splice(index, 1));
  }
  if (specializedSite(syntax.site)) return order.filter((name) => name !== 'zhihu' && name !== 'zhihu-site');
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
function normalizedGateLine(value: string): string {
  return value.replace(ACCESS_GATE_LINE_PREFIX, '').replace(/\s+/gu, ' ').trim();
}
interface GateSummary {
  readonly challenge: number;
  readonly login: number;
  readonly restricted: number;
  readonly nonGate: number;
  readonly hasProse: boolean;
}
function summarizeGate(value: string): GateSummary {
  const normalized = normalizedGateLine(value).replace(CLOUDFLARE_RAY_ID, 'cloudflare ray id');
  if (normalized.length === 0) return { challenge: 0, login: 0, restricted: 0, nonGate: 0, hasProse: false };
  const segments = normalized
    .split(/[.!。！?？:;|]+/u)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  let challenge = 0;
  let login = 0;
  let restricted = 0;
  let nonGate = 0;
  let nonGateChars = 0;
  let hasProse = false;
  for (const segment of segments) {
    if (CHALLENGE_UNIT.test(segment)) {
      challenge += 1;
    } else if (LOGIN_UNIT.test(segment)) {
      login += 1;
    } else if (RESTRICTED_UNIT.test(segment)) {
      restricted += 1;
    } else if (!NEUTRAL_GATE_SEGMENT.test(segment)) {
      nonGate += 1;
      nonGateChars += segment.length;
      if (segment.length >= ACCESS_GATE_PROSE_LINE_CHARS) hasProse = true;
    }
  }
  if (!hasProse && nonGate >= 2 && nonGateChars >= 120 && /[.!?。！？]$/u.test(normalized)) hasProse = true;
  return { challenge, login, restricted, nonGate, hasProse };
}
function gateKind(summary: GateSummary): AccessGateKind | undefined {
  if (summary.challenge > 0) return 'challenge';
  if (summary.login > 0) return 'login';
  if (summary.restricted > 0) return 'restricted';
  return undefined;
}
function rawGateKind(raw: string, visible: string, allowWeak: boolean): AccessGateKind | undefined {
  for (const { kind, pattern, signal } of RAW_GATES) {
    if (!signal.test(visible)) continue;
    const match = pattern.exec(raw);
    if (match !== null && (allowWeak || STRONG_GATE_TAG.test(match[1] ?? ''))) return kind;
  }
  return undefined;
}
export function accessGateKind(text: string, html?: string): AccessGateKind | undefined {
  const visible = text.slice(0, ACCESS_GATE_SCAN_CHARS);
  const visibleSource = visible.trim();
  const visibleCompact = visible.replace(/\s+/gu, ' ').trim();
  const visibleSummary = summarizeGate(visibleCompact);
  const alternative =
    html && visibleCompact.length <= ACCESS_GATE_SHORT_CHARS && !visibleSummary.hasProse ? alternativeNoticeText(html) : '';
  const notice = [visibleSource, alternative].filter(Boolean).join('\n');
  if (notice.length === 0) return undefined;
  const source = notice.slice(0, ACCESS_GATE_SCAN_CHARS);
  const compact = source.replace(/\s+/gu, ' ').trim();
  if (compact.length === 0) return undefined;
  if (alternative && !summarizeGate(alternative).hasProse) {
    if (CHALLENGE_SIGNAL.test(alternative)) return 'challenge';
    if (LOGIN_SIGNAL.test(alternative)) return 'login';
    if (RESTRICTED_SIGNAL.test(alternative)) return 'restricted';
  }
  const whole = summarizeGate(compact);
  const wholeKind = gateKind(whole);
  if (wholeKind !== undefined && whole.nonGate === 0) return wholeKind;
  if (whole.restricted >= 2 && whole.restricted >= whole.nonGate && RESTRICTED_NOTICE.test(compact)) return 'restricted';
  if (whole.challenge >= 2 && whole.challenge >= whole.nonGate && ACCESS_DENIED_NOTICE.test(compact)) return 'challenge';
  const raw = html === undefined ? undefined : html.slice(0, ACCESS_GATE_HTML_SCAN_CHARS);
  if (raw !== undefined && LOGIN_FORM.test(raw)) {
    if (
      LOGIN_SIGNAL.test(compact) ||
      LOGIN_FORM_PROMPT.test(raw) ||
      (LOGIN_FORM_SIGNAL.test(compact) && (compact.length <= ACCESS_GATE_SHORT_CHARS || LOGIN_LABEL_LINE.test(source)))
    ) {
      return 'login';
    }
  }
  if (raw !== undefined && CHALLENGE_FORM.test(raw) && CHALLENGE_SIGNAL.test(compact)) return 'challenge';
  if (compact.length <= ACCESS_GATE_SHORT_CHARS) {
    if (ACCESS_DENIED_NOTICE.test(compact)) return 'challenge';
    if (RESTRICTED_NOTICE.test(compact)) return 'restricted';
  }
  let lineKind: AccessGateKind | undefined;
  let hasProse = false;
  let fenceChar: string | undefined;
  let fenceLength = 0;
  for (const line of source.split(/\r?\n/u)) {
    const fence = FENCE_LINE.exec(line)?.[1];
    if (fence !== undefined) {
      const char = fence.slice(0, 1);
      if (fenceChar === undefined) {
        fenceChar = char;
        fenceLength = fence.length;
        continue;
      }
      if (char === fenceChar && fence.length >= fenceLength) {
        fenceChar = undefined;
        fenceLength = 0;
        continue;
      }
    }
    if (fenceChar !== undefined) continue;
    const summary = summarizeGate(line);
    const kind = gateKind(summary);
    if (kind !== undefined && summary.nonGate === 0) {
      if (kind === 'challenge') {
        lineKind = 'challenge';
      } else if (kind === 'login' && lineKind !== 'challenge') {
        lineKind = 'login';
      } else if (kind === 'restricted' && lineKind === undefined) {
        lineKind = 'restricted';
      }
    } else if (summary.hasProse) {
      hasProse = true;
    }
  }
  const acceptedWholeKind = hasProse ? undefined : wholeKind;
  const acceptedLineKind = hasProse ? undefined : lineKind;
  const rawKind = raw === undefined ? undefined : rawGateKind(raw, compact, !hasProse);
  const noticeChallenge = !hasProse && ACCESS_DENIED_NOTICE.test(compact);
  const noticeRestricted = !hasProse && RESTRICTED_NOTICE.test(compact);
  if (rawKind === 'challenge' || acceptedLineKind === 'challenge' || acceptedWholeKind === 'challenge' || noticeChallenge) {
    return 'challenge';
  }
  if (rawKind === 'login' || acceptedLineKind === 'login' || acceptedWholeKind === 'login') return 'login';
  if (rawKind === 'restricted' || acceptedLineKind === 'restricted' || acceptedWholeKind === 'restricted' || noticeRestricted) {
    return 'restricted';
  }
  return undefined;
}
export function isScriptPrompt(text: string): boolean {
  if (text.length === 0 || text.length > SCRIPT_PROMPT_MAX_CHARS) return false;
  const line = text.replace(/[\s#*_>]+/gu, ' ').trim();
  if (line.length === 0) return false;
  if (line.length <= 400) return SCRIPT_PROMPT_UNIT.test(line.replace(/[.!。！]+$/u, ''));
  const segments = line
    .split(/[.!。！?？]+/u)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  if (segments.length >= 2 && segments.every((segment) => SCRIPT_PROMPT_UNIT.test(segment))) return true;
  const starts = [...line.matchAll(SCRIPT_PROMPT_START)];
  if (starts.length < 2 || starts[0]?.index !== 0) return false;
  for (let index = 0; index < starts.length; index += 1) {
    const match = starts[index];
    if (match === undefined || match.index === undefined) return false;
    const next = starts[index + 1]?.index ?? line.length;
    const unit = line
      .slice(match.index, next)
      .replace(/[.!。！\s]+$/u, '')
      .trim();
    if (!SCRIPT_PROMPT_UNIT.test(unit)) return false;
  }
  return true;
}
export function isChallengeOrLoginResult(result: WebFetchResult, precomputedText?: string): boolean {
  if (result.statusCode === 401 || result.statusCode === 403) return true;
  return (
    accessGateKind(precomputedText ?? fetchedText(result), result.body.kind === 'html' ? result.body.content : undefined) !== undefined
  );
}
export function isChallengeOrLoginError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  if (code === 'WEB_BLOCKED_URL') return true;
  const status = 'status' in error && typeof error.status === 'number' ? error.status : undefined;
  if (status === 401 || status === 403) return true;
  const message = error instanceof Error ? error.message : '';
  return ACCESS_GATE_ERROR_PATTERN.test(message);
}
export function activeCloudFetchOrder(
  order: readonly string[],
  _settings: { readonly qualityExcludedProviders?: readonly string[] },
): string[] {
  return [...new Set(order.filter((name) => CLOUD_FETCH_PROVIDER_SET.has(name)))];
}
export function activeFetchOrder(order: readonly string[], _settings: { readonly qualityExcludedProviders?: readonly string[] }): string[] {
  const direct = order.includes('http') ? ['http'] : [];
  const cloud = activeCloudFetchOrder(order, _settings);
  return [...new Set([...direct, ...cloud, ...(order.includes('x') ? ['x'] : [])])].filter((name) => FETCH_PROVIDER_SET.has(name));
}
