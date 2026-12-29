import type { WebFetchProvider, WebFetchResult, WebSearchProvider, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { decodeHTMLStrict, escapeText } from 'entities';
import { isPublicFetchRequest } from './cacheKey.ts';
import { documentTarget, trackDelivery, trackLinks, trackPage, trackQuery } from './turn.ts';
import { requiresDirectFetch } from './host.ts';
import { MAX_RESPONSE_BODY_BYTES } from './http.ts';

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

const NAV_BOILERPLATE_LABEL = 'skip to content|sign in|sign up|navigation menu|reload|dismiss alert';
const ARTICLE_LOADING_TEXT =
  /^(?:loading(?: (?:the )?(?:article|page|content))?(?: please wait)?|please wait|(?:正在)?加载(?:中|文章)?(?: ?请稍候)?|请稍候)$/iu;
const ARTICLE_TITLE_PLACEHOLDER =
  /^(?:untitled|article|title|(?:article|post|page) title|\{\{\s*(?:title|post_title)\s*\}\}|无标题|未命名|文章标题|标题)$/iu;
const NAV_BOILERPLATE_LINK = String.raw`\[(?:${NAV_BOILERPLATE_LABEL})[^\]]*\](?:\([^)]*\))?`;
const BOILERPLATE = new RegExp(
  String.raw`^(?:${NAV_BOILERPLATE_LINK}(?:\s*(?:[|·•]|-)\s*${NAV_BOILERPLATE_LINK})*|(?:${NAV_BOILERPLATE_LABEL}|you signed in with another tab(?: or window)?)\s*[.!]?)$`,
  'iu',
);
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
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const HTML_DROP_TAGS: ReadonlySet<string> = new Set(['script', 'style', 'template']);
const HTML_ALTERNATE_BLOCK =
  /<noscript\b[^>]*>([\s\S]*?)(?:<\/noscript\s*>|$)|<svg(?=[\s/>])[^>]*?(?:\/>|>[\s\S]*?(?:<\/svg\s*>|(?=<(?:b|big|blockquote|body|br|center|code|dd|div|dl|dt|em|embed|h[1-6]|head|hr|i|img|li|listing|menu|meta|nobr|ol|p|pre|ruby|s|small|span|strong|strike|sub|sup|table|tt|u|ul|var)(?=[\s/>]))|$))/giu;
const HTML_TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*(?:"[^"<>]*|'[^'<>]*)?)>/gu;
const HTML_CLASS_ATTR = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/iu;
const HTML_CLASS_LANGUAGE = /\b(?:language|lang|highlight-source)-([a-z0-9_+#.-]+)/iu;
const HTML_HIGHLIGHT_LANGUAGE = /\bhighlight-source-([a-z0-9_+#.-]+)/iu;
const HTML_BLANK_TAGS: ReadonlySet<string> = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'details',
  'dialog',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'header',
  'hgroup',
  'main',
  'nav',
  'p',
  'section',
  'summary',
]);
const HTML_LINE_TAGS: ReadonlySet<string> = new Set(['div']);
const HTML_LIST_TAGS: ReadonlySet<string> = new Set(['dir', 'menu', 'ol', 'ul']);
const HTML_INLINE_TAGS: ReadonlySet<string> = new Set([
  'abbr',
  'b',
  'bdi',
  'bdo',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'i',
  'ins',
  'kbd',
  'mark',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var',
  'wbr',
]);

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
  return value.includes('&') ? decodeHTMLStrict(value).replaceAll('\u00a0', ' ') : value;
}

function htmlTagEnd(input: string, start: number): number {
  let quote = '';
  for (let index = start + 1; index < input.length; index += 1) {
    const ch = input.charAt(index);
    if (quote.length > 0) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return index;
    }
  }
  return input.length;
}

function stripDroppedBlocks(input: string): string {
  let cursor = 0;
  let copyFrom = 0;
  let out = '';
  while (cursor < input.length) {
    if (input.charAt(cursor) !== '<') {
      cursor += 1;
      continue;
    }
    if (input.startsWith('<!--', cursor)) {
      out += `${input.slice(copyFrom, cursor)} `;
      const end = input.indexOf('-->', cursor + 4);
      cursor = end === -1 ? input.length : end + 3;
      copyFrom = cursor;
      continue;
    }
    if (input.startsWith('<!', cursor) || input.startsWith('<?', cursor)) {
      out += `${input.slice(copyFrom, cursor)} `;
      cursor = htmlTagEnd(input, cursor) + 1;
      copyFrom = cursor;
      continue;
    }
    const open = /^<([a-zA-Z][a-zA-Z0-9:-]*)(?=[\s/>])/u.exec(input.slice(cursor, cursor + 64));
    if (open === null) {
      cursor += 1;
      continue;
    }
    const tagEnd = htmlTagEnd(input, cursor);
    const name = open[1]!.toLowerCase();
    if (!HTML_DROP_TAGS.has(name)) {
      cursor = tagEnd + 1;
      continue;
    }
    out += `${input.slice(copyFrom, cursor)} `;
    if (
      input
        .slice(cursor, tagEnd + 1)
        .trimEnd()
        .endsWith('/>')
    ) {
      cursor = tagEnd + 1;
    } else {
      const closePattern = new RegExp(`</${name}\\s*>`, 'giu');
      closePattern.lastIndex = tagEnd + 1;
      const close = closePattern.exec(input);
      cursor = close === null ? input.length : close.index + close[0].length;
    }
    copyFrom = cursor;
  }
  return `${out}${input.slice(copyFrom)}`;
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function hiddenElement(attrs: string) {
  if (attribute(attrs, 'hidden') !== undefined || attribute(attrs, 'aria-hidden')?.trim().toLowerCase() === 'true') return true;
  const style = attribute(attrs, 'style');
  return (
    style !== undefined && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!important\s*)?(?:;|$)/iu.test(style)
  );
}

function visibleHtml(input: string) {
  const html = stripDroppedBlocks(input).replace(HTML_ALTERNATE_BLOCK, ' ');
  if (!/hidden|display\s*:|visibility\s*:/iu.test(html)) return html;
  let hidden = '';
  let depth = 0;
  let cursor = 0;
  let visible = '';
  for (const match of html.matchAll(HTML_TAG)) {
    const name = match[2].toLowerCase();
    if (depth > 0) {
      if (name !== hidden) continue;
      depth += match[1] ? -1 : 1;
      if (depth === 0) cursor = match.index + match[0].length;
    } else if (!match[1] && /hidden|style/iu.test(match[3]) && hiddenElement(match[3])) {
      visible += html.slice(cursor, match.index) + ' ';
      cursor = match.index + match[0].length;
      if (VOID_TAGS.has(name) || match[0].endsWith('/>')) continue;
      hidden = name;
      depth = 1;
    }
  }
  return depth > 0 ? visible : visible + html.slice(cursor);
}

function withoutArticleNavigation(input: string, wholePage = false): string {
  const html = visibleHtml(input);
  if (!/<nav[\s>]/iu.test(html) || (!wholePage && !/<article[\s>]/iu.test(html))) return html;
  let articles = 0;
  let navigation = 0;
  let start = 0;
  let cursor = 0;
  let text = '';
  for (const match of html.matchAll(HTML_TAG)) {
    const name = match[2].toLowerCase();
    if (match[0].endsWith('/>')) continue;
    if (name === 'article') {
      articles = match[1] ? Math.max(0, articles - 1) : articles + 1;
      if (!wholePage && !articles) navigation = 0;
    } else if ((wholePage || articles) && name === 'nav') {
      if (!match[1]) {
        if (navigation++ === 0) start = match.index;
      } else if (navigation && --navigation === 0) {
        text += html.slice(cursor, start) + ' ';
        cursor = match.index + match[0].length;
      }
    }
  }
  if (wholePage && navigation && !/<(?:main|article)[\s>]/iu.test(html.slice(start))) return text + html.slice(cursor, start);
  return text + html.slice(cursor);
}

export function emptyHtmlBody(input: string, visible: string, sectionId?: string): boolean {
  if (!visible && sectionId) {
    for (const [, closing, , attrs] of visibleHtml(input).matchAll(HTML_TAG)) {
      if (!closing && attribute(attrs, 'id') === sectionId) return false;
    }
  }
  if (!visible) return true;
  const hasNavigation = /<nav[\s>]/iu.test(input);
  const html = hasNavigation ? withoutArticleNavigation(input, true) : input;
  const start = html.search(/<head[\s>]/iu);
  const end = /<\/head\s*>/iu.exec(html);
  if (start < 0 || !end || end.index < start) return hasNavigation && !htmlToText(html);
  const after = end.index + end[0].length;
  if (!hasNavigation) return htmlToText(html.slice(start, after)) === visible;
  return !htmlToText(html.slice(0, start) + html.slice(after));
}

export function hasArticleBody(input: string, loadingIds?: Set<string>): boolean {
  if (!/<article\b/iu.test(input)) return false;
  for (const article of withoutArticleNavigation(input).matchAll(/<article\b[^>]*>([\s\S]*?)(?:<\/article\s*>|$)/giu)) {
    for (const paragraph of article[1].matchAll(/<p\b([^>]*)>([\s\S]*?)(?:<\/p\s*>|$)/giu)) {
      const text = htmlToText(paragraph[2])
        .replace(/[.,!！?？。…，\s]+/gu, ' ')
        .trim();
      if (!text || ARTICLE_TITLE_PLACEHOLDER.test(text)) continue;
      if (!ARTICLE_LOADING_TEXT.test(text)) return true;
      if (loadingIds) {
        const id = attribute(paragraph[1], 'id');
        if (id && id.length <= 128) loadingIds.add(id);
      }
    }
  }
  return false;
}

export function alternativeNoticeText(input: string): string {
  const fragments: string[] = [];
  for (const [block, noscript] of stripDroppedBlocks(input).matchAll(HTML_ALTERNATE_BLOCK)) {
    if (noscript !== undefined) fragments.push(noscript);
    else {
      for (const [, text] of block.matchAll(/<text\b[^>]*>([\s\S]*?)(?:<\/text\s*>|$)/giu)) fragments.push(text);
    }
  }
  return htmlToText(fragments.join('\n'));
}

export function htmlToText(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0) return '';
  const text = singleMathRepresentation(visibleHtml(input)).replace(HTML_TAG, (_, closing: string, tag: string) => {
    const name = tag.toLowerCase();
    if (name === 'br' || (!closing && name === 'table')) return '\n';
    return closing && /^(?:p|div|li|h[1-6]|tr|pre|code)$/u.test(name) ? '\n' : ' ';
  });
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
  let fenceMarker = '';
  let fenceLength = 0;
  let out = '';
  let emptyRun = 0;
  const append = (line: string) => {
    out = out.length === 0 ? line : `${out}\n${line}`;
  };
  for (const line of lines) {
    if (fenceMarker.length > 0) {
      append(line);
      emptyRun = 0;
      if (closesFence(line, fenceMarker, fenceLength)) {
        fenceMarker = '';
        fenceLength = 0;
      }
      continue;
    }
    const opening = FENCE_OPEN.exec(line);
    if (opening !== null) {
      const marker = opening[1];
      if (marker.charAt(0) === '~' || !opening[2].includes('`')) {
        fenceMarker = marker.charAt(0);
        fenceLength = marker.length;
        append(line);
        emptyRun = 0;
        continue;
      }
    }
    const trimmed = line.trim();
    if (trimmed.length > 0 && boilerplateLine(trimmed, github)) continue;
    if (line.length === 0) {
      emptyRun += 1;
      if (emptyRun > 1) continue;
    } else {
      emptyRun = 0;
    }
    append(line);
  }
  return out.trim();
}

function boilerplateLine(trimmed: string, github: boolean): boolean {
  return (
    BOILERPLATE.test(trimmed) ||
    BOILERPLATE_HEADING.test(trimmed) ||
    (github && GITHUB_HEADING.test(trimmed)) ||
    (github && GITHUB_HEADING_TEXT.test(trimmed)) ||
    BOILERPLATE_LABEL.test(trimmed) ||
    (github && GITHUB_NAV_LINE.test(trimmed)) ||
    (github && GITHUB_NAV_LABEL.test(trimmed)) ||
    AVATAR_LINE.test(trimmed)
  );
}

function closesFence(line: string, marker: string, length: number): boolean {
  let index = 0;
  while (index < 3 && index < line.length && line.charAt(index) === ' ') index += 1;
  let count = 0;
  while (index + count < line.length && line.charAt(index + count) === marker) count += 1;
  if (count < length) return false;
  for (let rest = index + count; rest < line.length; rest += 1) {
    const ch = line.charAt(rest);
    if (ch !== ' ' && ch !== '\t') return false;
  }
  return true;
}

function classAttribute(attrs: string): string {
  const match = HTML_CLASS_ATTR.exec(attrs);
  if (match === null) return '';
  return match[1] ?? match[2] ?? match[3] ?? '';
}

function classLanguage(classes: string, pattern: RegExp): string {
  const match = pattern.exec(classes);
  return match === null ? '' : match[1].toLowerCase();
}

function attribute(attrs: string, key: string): string | undefined {
  const attributes = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>\x60]+)))?/guy;
  for (const [, name, double, single, bare] of attrs.matchAll(attributes)) {
    if (name.toLowerCase() === key) return decodeHtmlEntities(double ?? single ?? bare ?? '');
  }
  return undefined;
}

export function publicationTime(html: string): string | undefined {
  const prefix = html.slice(0, 65536);
  if (!/publishdate|datepublished|article:published_time/iu.test(prefix)) return;
  let head = false;
  let published: string | undefined;
  for (const [, closing, tag, attrs] of stripDroppedBlocks(prefix).matchAll(HTML_TAG)) {
    const name = tag.toLowerCase();
    if (name === 'body' || (closing && name === 'head')) break;
    if (name === 'head') head = true;
    if (!head || closing || name !== 'meta') continue;
    if (
      attribute(attrs, 'property')?.toLowerCase() !== 'article:published_time' &&
      attribute(attrs, 'name')?.toLowerCase() !== 'publishdate' &&
      attribute(attrs, 'itemprop')?.toLowerCase() !== 'datepublished'
    )
      continue;
    const value = attribute(attrs, 'content')?.trim();
    if (!value || (published && value !== published)) return;
    if (!/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)?)?$/u.test(value))
      return;
    const day = value.slice(0, 10);
    if (!Number.isFinite(Date.parse(value)) || !new Date(day).toISOString().startsWith(day)) return;
    published = value;
  }
  return published;
}

export function htmlCharset(prefix: string): string | undefined {
  for (const [, closing, tag, attrs] of stripDroppedBlocks(prefix).matchAll(HTML_TAG)) {
    if (closing || tag.toLowerCase() !== 'meta') continue;
    let label = attribute(attrs, 'charset');
    if (!label && attribute(attrs, 'http-equiv')?.trim().toLowerCase() === 'content-type') {
      label = /(?:^|;)\s*charset\s*=\s*["']?([^"';\s]+)/iu.exec(attribute(attrs, 'content') ?? '')?.[1];
    }
    if (!label) continue;
    try {
      const encoding = new TextDecoder(label.trim()).encoding;
      return encoding.startsWith('utf-16') ? 'utf-8' : encoding;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return undefined;
}

export function unreadableText(text: string): boolean {
  if (!text.includes('\uFFFD') && !text.includes('\0')) return false;
  let damaged = 0;
  for (const char of text) {
    if (char === '\uFFFD' || char === '\0') damaged++;
  }
  return damaged >= 8 && damaged * 10 >= text.length;
}

function linkTarget(attrs: string, base: string | undefined): string | undefined {
  const href = attribute(attrs, 'href')?.trim();
  if (!href || href.length > 8192 || /[\\\r\n\t]|&(?:#\w+|\w+);/u.test(href)) return undefined;
  const target = URL.parse(href, base);
  if (!target || target.href.length > 8192) return undefined;
  const destination = target.href;
  if (target.hash) {
    let fragment: string;
    try {
      fragment = decodeURIComponent(target.hash.slice(1));
    } catch {
      return undefined;
    }
    if (!/^[\p{L}\p{N}_.:~ -]+$/u.test(fragment)) return undefined;
    target.hash = '';
    target.searchParams.append('fragment', fragment);
  }
  if (!isPublicFetchRequest({ url: target.href })) return undefined;
  if (/(?:^|\.)(?:localhost|internal|local)\.?$/iu.test(target.hostname) || requiresDirectFetch(target.origin + target.pathname))
    return undefined;
  for (const key of target.searchParams.keys()) {
    if (/(?:^|[-_])(?:token|ticket|credential|signature|password|secret)$|%/iu.test(key)) return undefined;
  }
  return destination.replaceAll('(', '%28').replaceAll(')', '%29').replaceAll('|', '%7C');
}

function headingLevel(name: string): number {
  if (name.length !== 2 || name.charAt(0) !== 'h') return 0;
  const digit = name.charAt(1);
  return digit >= '1' && digit <= '6' ? Number(digit) : 0;
}

export function sectionParent(id: string | undefined): string | undefined {
  return id?.match(/^(.+)\.\d+$/u)?.[1];
}

function namedHeadings(source: string, requested?: string) {
  const headings = new Map<number, string>();
  if (!/<a\b[^<>]*\sname\s*=/iu.test(source)) return headings;
  const names = new Map<string, number>();
  const ids = new Set<string>();
  let heading = -1;
  let level = 0;
  let pending = '';
  let after = 0;
  for (const match of source.matchAll(HTML_TAG)) {
    if (headings.size + names.size + ids.size >= 4096) return new Map<number, string>();
    const tag = match[2].toLowerCase();
    const rank = headingLevel(tag);
    if (rank) {
      if (match[1]) {
        if (level === rank && heading >= 0) headings.set(heading, '');
        heading = -1;
        level = 0;
      } else {
        heading = match.index;
        level = rank;
        if (pending && /^\s*(?:<\/p\s*>\s*)?$/iu.test(source.slice(after, heading))) names.set(pending, heading);
      }
      pending = '';
    }
    if (match[1]) continue;
    const id = attribute(match[3], 'id');
    if (id && (!requested || id === requested)) ids.add(id);
    if (tag !== 'a') continue;
    pending = '';
    const name = attribute(match[3], 'name');
    if (!name || (requested && name !== requested) || !/^[\p{L}\p{N}_.:~-]{1,128}$/u.test(name)) continue;
    if (names.has(name)) {
      names.set(name, -1);
      continue;
    }
    const end = match.index + match[0].length;
    const close = /^([^<]*)<\/a\s*>/iu.exec(source.slice(end, end + 768));
    names.set(name, close ? heading : -1);
    if (heading < 0 && close && !close[1].trim()) {
      pending = name;
      after = end + close[0].length;
    }
  }
  for (const [name, offset] of names) {
    if (!ids.has(name) && headings.get(offset) === '') headings.set(offset, name);
  }
  return headings;
}

function headingAnchor(heading: string, id?: string, container?: string) {
  for (const match of heading.matchAll(HTML_TAG)) {
    if (match[1] || match[2].toLowerCase() !== 'a') continue;
    const href = attribute(match[3], 'href');
    if (!href?.startsWith('#')) continue;
    const target = href.slice(1);
    if (target && (target === container || target === id)) return target;
    if (
      target &&
      target === attribute(match[3], 'id') &&
      /^\s*[#¶]?\s*<\/a\s*>\s*(?:<\/span\s*>\s*)*$/iu.test(heading.slice(match.index + match[0].length))
    )
      return target;
  }
  return undefined;
}

function headingLink(url: string, id: string, heading: string) {
  if (!/^[\p{L}\p{N}_.:~-]{1,128}$/u.test(id)) return;
  const href = linkTarget(` href="#${id}"`, url);
  if (!href || !documentTarget(href)?.id) return;
  const title = htmlToText(heading)
    .replace(/\s+/gu, ' ')
    .replace(/[¶#]\s*$/u, '')
    .trim();
  if (!title || title.length > 180 || /[<>]/u.test(title)) return;
  const label = title.replaceAll('\\', '\\\\').replaceAll('[', '\\[').replaceAll(']', '\\]');
  return { label, href };
}

export function manualContents(html: string, url: string, budget: number): string | undefined {
  if (budget < 16384 || url.includes('#') || !documentTarget(url)) return;
  const source = withoutArticleNavigation(html);
  const sections: { id?: string; offset: number }[] = [];
  const counts = new Map<string, number>();
  const entries = new Map<string, { heading: string; level: number }>();
  let headings = 0;
  for (const match of source.matchAll(HTML_TAG)) {
    const tag = match[2].toLowerCase();
    if (match[1]) {
      if (tag === 'section') sections.pop();
      continue;
    }
    const id = attribute(match[3], 'id');
    if (id) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      if (counts.size > 16384) return;
    }
    const offset = match.index + match[0].length;
    if (tag === 'section') sections.push({ id, offset });
    if (!headingLevel(tag)) continue;
    headings++;
    const heading = /^([\s\S]*?)<\/h([1-6])\s*>/iu.exec(source.slice(offset, offset + 768));
    if (!heading || Number(heading[2]) !== headingLevel(tag)) continue;
    const section = sections.at(-1);
    const container =
      section && match.index - section.offset < 128 && !source.slice(section.offset, match.index).trim() ? section.id : undefined;
    const target = headingAnchor(heading[1], id, container) ?? (/<a[\s>]/iu.test(heading[1]) ? undefined : id);
    if (target) entries.set(target, { heading: heading[1], level: Number(heading[2]) });
    if (entries.size > 512) return;
  }
  for (const section of sections) if (section.id) entries.delete(section.id);
  if (entries.size < 24) return;
  const links = [];
  for (const [id, { heading, level }] of entries) {
    if (counts.get(id) !== 1) continue;
    const line = headingLink(url, id, heading);
    if (!line) continue;
    links.push({ ...line, level });
  }
  if (links.length < 24 || links.length < headings * 0.75) return;
  const full = links.map(({ label, href }) => `- [${label}](${href})`).join('\n');
  if (full.length <= 16384) return full;
  const top = Math.min(...links.map(({ level }) => level));
  const lines = links.map(({ label, href, level }) => {
    if (level <= top + 1 || !href.startsWith(url + '#')) return `- [${label}](${href})`;
    return `  - ${label} \`${href.slice(url.length)}\``;
  });
  const compact = `子节完整地址为 ${url} 加上对应的 # 片段。\n\n` + lines.join('\n');
  const index = compact.length < full.length ? compact : full;
  return index.length <= budget ? index : undefined;
}

export function sectionLinks(html: string, url: string, content: string, limit: number, unresolvedId?: string): string {
  const budget = Math.min(1200, Math.floor(limit / 12));
  if (budget < 64 || url.includes('#') || !documentTarget(url)) return '';
  const prefix = content.slice(0, limit - budget);
  const source = withoutArticleNavigation(html);
  const region = /<main\b/iu.test(source) ? 'main' : /<article\b/iu.test(source) ? 'article' : undefined;
  let inside = region === undefined;
  const headings = new Map<string, string>();
  const aliases = namedHeadings(source);
  const parent = sectionParent(unresolvedId);
  const seen = new Set<string>();
  const open: (string | undefined)[] = [];
  for (const match of source.matchAll(HTML_TAG)) {
    const tag = match[2].toLowerCase();
    if (tag === region) inside = !match[1];
    if (tag === 'section' && match[1]) open.pop();
    if (match[1]) continue;
    const id = attribute(match[3], 'id') ?? aliases.get(match.index);
    if (tag === 'section') open.push(id);
    if (!id || !/^[\p{L}\p{N}_.:~-]{1,128}$/u.test(id)) continue;
    if (seen.has(id)) {
      headings.delete(id);
      continue;
    }
    if (seen.size >= 4096) continue;
    seen.add(id);
    if (!inside || (headings.size >= 64 && id !== parent) || (!headingLevel(tag) && tag !== 'section')) continue;
    const offset = match.index + match[0].length;
    const next = source.slice(offset, offset + 768);
    const heading = tag === 'section' ? /^\s*<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/iu.exec(next)?.[2] : next.split('</' + tag + '>')[0];
    if (!heading || heading === next) continue;
    const text = htmlToText(heading)
      .replace(/\s+/gu, ' ')
      .replace(/[¶#]\s*$/u, '')
      .trim();
    if (text && text.length <= 96 && !/[[\]<>\\`|]/u.test(text)) headings.set(id, text);
  }
  const links = new Map<string, string>();
  let remaining = budget - 2;
  const candidates = [...headings];
  if (parent) candidates.sort(([a], [b]) => Number(b === parent) - Number(a === parent));
  for (const [id, title] of candidates) {
    if (open.includes(id) || links.has(title) || (id !== parent && prefix.includes(title))) continue;
    const target = linkTarget(` href="#${id}"`, url);
    if (!target || prefix.includes(target)) continue;
    const line = `- [${title}](${target})\n`;
    if (line.length > remaining) continue;
    links.set(title, line);
    remaining -= line.length;
    if (links.size === 6) break;
  }
  return links.size ? '\n\n' + [...links.values()].join('') : '';
}

export function sectionOverview(html: string, section: string, url: string, limit: number) {
  const level = Number(/^<h([1-5])\b/iu.exec(section)?.[1]);
  if (!level || !documentTarget(url)?.id) return undefined;
  const links = new Map<string, string>();
  let intro = -1;
  for (const match of section.matchAll(HTML_TAG)) {
    if (match[1] || headingLevel(match[2].toLowerCase()) !== level + 1) continue;
    if (links.size >= 64) return undefined;
    const offset = match.index + match[0].length;
    const heading = /^([\s\S]*?)<\/h([1-6])\s*>/iu.exec(section.slice(offset, offset + 768));
    if (!heading || Number(heading[2]) !== level + 1) return undefined;
    const id = attribute(match[3], 'id') ?? headingAnchor(heading[1]);
    if (!id || links.has(id)) return undefined;
    const line = headingLink(url, id, heading[1]);
    if (!line) return undefined;
    links.set(id, `- [${line.label}](${line.href})`);
    if (intro < 0) intro = match.index;
  }
  if (links.size < 2) return undefined;
  const seen = new Set<string>();
  for (const match of html.matchAll(HTML_TAG)) {
    const id = !match[1] && attribute(match[3], 'id');
    if (!id || !links.has(id)) continue;
    if (seen.has(id)) return undefined;
    seen.add(id);
  }
  if (seen.size !== links.size) return undefined;
  const overview = htmlToMarkdown(section.slice(0, intro), url, limit) + '\n\n' + [...links.values()].join('\n');
  return overview.length <= Math.min(8192, limit) ? overview : undefined;
}

export function htmlSection(html: string, id: string): string | undefined {
  const source = withoutArticleNavigation(html);
  const aliases = namedHeadings(source, id);
  let container = 'section';
  let start = -1;
  let end = -1;
  let level = 0;
  let depth = 0;
  let wrapperEnd = -1;
  let sibling = -1;
  let openHeading = -1;
  let rank = 0;
  for (const match of source.matchAll(HTML_TAG)) {
    const closing = match[1] === '/';
    const name = match[2].toLowerCase();
    const heading = headingLevel(name);
    if (heading) {
      openHeading = closing ? -1 : match.index;
      rank = heading;
    }
    if (!closing && (attribute(match[3], 'id') === id || aliases.get(match.index) === id)) {
      if (start >= 0 || wrapperEnd >= 0) return undefined;
      if (name === 'a' && openHeading >= 0 && attribute(match[3], 'href') === '#' + id) {
        const tail = source.slice(match.index + match[0].length, match.index + match[0].length + 256);
        const close = /^\s*[#¶]?\s*<\/a\s*>\s*(?:<\/span\s*>\s*)*<\/h([1-6])\s*>/iu.exec(tail);
        if (Number(close?.[1]) !== rank) return undefined;
        start = openHeading;
        level = rank;
        continue;
      }
      if (name === 'div') {
        const classes = classAttribute(match[3]);
        const offset = match.index + match[0].length;
        const titled =
          /(?:^|\s)sect[1-5](?:\s|$)/u.test(classes) &&
          /^\s*<div\s+class=["']titlepage["']>\s*(?:<div>\s*){0,3}<h[1-6]\b/iu.test(source.slice(offset, offset + 256));
        if (titled || /(?:^|\s)ltx_abstract(?:\s|$)/u.test(classes)) {
          container = name;
          start = match.index;
          continue;
        }
        wrapperEnd = match.index + match[0].length;
        continue;
      }
      if (!heading) {
        if (name !== 'section' && name !== 'figure' && name !== 'table' && name !== 'p') return undefined;
        container = name;
      }
      start = match.index;
      level = heading;
      continue;
    }
    if (wrapperEnd >= 0 && start < 0) {
      if (closing || (name !== 'section' && name !== 'p') || source.slice(wrapperEnd, match.index).trim()) return undefined;
      container = name;
      start = match.index;
      continue;
    }
    if (start < 0 || end >= 0) continue;
    if (name === container) {
      if (match.index === sibling) continue;
      if (!closing) depth++;
      else if (depth > 0) depth--;
      else {
        if (level) {
          const offset = match.index + match[0].length;
          const next = /^(\s*)<section>\s*<h([1-6])\b/iu.exec(source.slice(offset, offset + 128));
          if (next && Number(next[2]) > level) {
            sibling = offset + next[1].length;
            continue;
          }
        }
        if (wrapperEnd >= 0 && !/^\s*<\/div\s*>/iu.test(source.slice(match.index + match[0].length))) return undefined;
        end = match.index + match[0].length;
      }
    }
    if (level && depth === 0 && ((!closing && heading && heading <= level) || (closing && ['article', 'main', 'body'].includes(name)))) {
      end = match.index;
    }
  }
  if (start < 0 || (!level && end < 0)) return undefined;
  return source.slice(start, end < 0 ? source.length : end);
}

function singleMathRepresentation(html: string): string {
  if (!/<math\b/iu.test(html) || !/<annotation\b/iu.test(html)) return html;
  let math = -1;
  let content = 0;
  let annotation = -1;
  let cursor = 0;
  let output = '';
  for (const match of html.matchAll(HTML_TAG)) {
    const name = match[2].toLowerCase();
    if (name === 'math' && !match[1]) {
      math = match.index;
      content = math + match[0].length;
      annotation = -1;
    } else if (math >= 0 && !match[1] && annotation < 0 && (name === 'annotation' || name === 'annotation-xml')) {
      annotation = match.index;
    } else if (math >= 0 && name === 'math' && match[1]) {
      if (annotation >= 0) {
        const display = html.slice(content, annotation);
        const alternatives = html.slice(annotation, match.index);
        const tex = /<annotation\s+encoding\s*=\s*["']application\/x-tex["']\s*>([^<]*)<\/annotation\s*>/iu.exec(alternatives)?.[1].trim();
        const structured = /<m(?:sup|sub|subsup|frac|sqrt|root|under|over|underover|table|multiscripts)\b/iu.test(display);
        const useTex =
          structured &&
          tex &&
          !/[\r\n\x60]|<\s*\/?[a-z][^>]*>|\]\(|https?:|\\(?:href|url|includegraphics)\b/iu.test(decodeHtmlEntities(tex));
        output += html.slice(cursor, math) + (useTex ? tex : display.replace(/<\/?semantics\b[^>]*>/giu, ''));
        cursor = match.index + match[0].length;
      }
      math = -1;
    }
  }
  return output + html.slice(cursor);
}

interface TableCell {
  tag: string;
  spans: string;
  text: string;
}

function tableSpans(attrs: string): string {
  let spans = '';
  for (const name of ['rowspan', 'colspan']) {
    const value = attribute(attrs, name)?.trim();
    if (!value || !/^\d{1,5}$/u.test(value)) continue;
    const count = Number(value);
    if (count === 1 || (name === 'colspan' ? count === 0 || count > 1000 : count > 65534)) continue;
    spans += ' ' + name + '="' + count + '"';
  }
  return spans;
}

export type SectionRanges = Map<string, { start: number; end: number }>;

function articleLocations(url: string, chunks: string[], ranges: SectionRanges, source: string) {
  const candidates = new Map<string, { start: number; end: number; link: boolean; wrapper?: string }>();
  const stack: { tag: string; id?: string }[] = [];
  const seen = new Map<string, number>();
  let wrapper: { id: string; end: number } | undefined;
  let paragraphs = 0;
  function visit(tag: string, attrs: string, closing: boolean, eligible: boolean, match: RegExpExecArray) {
    const parent = wrapper;
    wrapper = undefined;
    const id = closing ? undefined : attribute(attrs, 'id');
    if (id && id.length <= 128 && (seen.size < 4096 || seen.has(id))) seen.set(id, (seen.get(id) ?? 0) + 1);
    if (eligible && tag === 'div' && id && seen.get(id) === 1) wrapper = { id, end: match.index + match[0].length };
    if (!eligible || !['section', 'figure', 'table', 'p'].includes(tag)) return;
    if (closing) {
      if (stack.at(-1)?.tag !== tag) {
        stack.length = 0;
        return;
      }
      const key = stack.pop()?.id;
      const range = key && candidates.get(key);
      if (range) {
        range.end = chunks.length;
        if (range.wrapper && !/^\s*<\/div\s*>/iu.test(source.slice(match.index + match[0].length))) delete range.wrapper;
      }
      return;
    }
    const item = { tag, id };
    stack.push(item);
    if (!id || seen.get(id) !== 1 || candidates.size >= 160 || !/^[\p{L}\p{N}_.:~-]{1,128}$/u.test(id)) return;
    if (tag === 'p' && ++paragraphs > 96) return;
    const alias = tag === 'p' && parent && !source.slice(parent.end, match.index).trim() ? parent.id : undefined;
    candidates.set(id, { start: chunks.length, end: -1, link: tag !== 'p' || paragraphs <= 8, wrapper: alias });
  }
  function locate(content: string, limit: number) {
    let budget = Math.min(2400, limit - content.length);
    let work = chunks.length * 4;
    const links: { at: number; text: string }[] = [];
    for (const [id, { start, end, link, wrapper }] of candidates) {
      if (seen.get(id) !== 1 || end <= start || end - start > work) continue;
      work -= end - start;
      const target = linkTarget(` href="#${id}"`, url);
      if (!target) continue;
      const body = cleanMarkdown(chunks.slice(start, end).join(''), url);
      const at = content.indexOf(body);
      if (!body || at < 0 || (at && content[at - 1] !== '\n') || content.lastIndexOf(body) !== at) continue;
      ranges.set(id, { start: at, end: at + body.length });
      if (wrapper && seen.get(wrapper) === 1 && /^[\p{L}\p{N}_.:~-]{1,128}$/u.test(wrapper) && linkTarget(` href="#${wrapper}"`, url)) {
        ranges.set(wrapper, { start: at, end: at + body.length });
      }
      if (!link) continue;
      const text = `[${id}](${target})\n\n`;
      if (text.length > budget || links.some((entry) => entry.at === at)) continue;
      links.push({ at, text });
      budget -= text.length;
    }
    for (const { at, text } of links.sort((a, b) => b.at - a.at)) {
      content = content.slice(0, at) + text + content.slice(at);
      for (const range of ranges.values()) {
        if (range.start >= at) range.start += text.length;
        if (range.end > at) range.end += text.length;
      }
    }
    return content;
  }
  return { visit, locate };
}

function withoutSiteMenus(html: string): string {
  if (!/<(?:header|footer|nav)\b/iu.test(html) || !/<article[\s>]/iu.test(html)) return html;
  let protectedDepth = 0;
  let region: { name: string; start: number; links: number; linkChars: number; chars: number; anchor: boolean; keep: boolean } | undefined;
  let paragraph = false;
  let previous = 0;
  let cursor = 0;
  let result = '';
  for (const match of html.matchAll(HTML_TAG)) {
    const [, closing, tag, attrs] = match;
    const name = tag.toLowerCase();
    const selfClosing = match[0].endsWith('/>');
    if (name === 'article' || name === 'main') {
      if (!selfClosing) protectedDepth = Math.max(0, protectedDepth + (closing ? -1 : 1));
      region = undefined;
      continue;
    }
    if (protectedDepth) continue;
    const end = match.index + match[0].length;
    if (!region) {
      if (!closing && !selfClosing && (name === 'header' || name === 'footer' || name === 'nav')) {
        region = { name, start: match.index, links: 0, linkChars: 0, chars: 0, anchor: false, keep: false };
        paragraph = false;
        previous = end;
      } else continue;
    } else {
      const text = decodeHtmlEntities(html.slice(previous, match.index)).trim();
      const length = text.length;
      region.chars += length;
      if (region.anchor) region.linkChars += length;
      if (
        /\b\d{4}[-年/]\d|^by\s/iu.test(text) ||
        (region.anchor
          ? /^(?:来源|作者|记者|编辑|参考文献|数据|sources?|references?)\s*(?:[:：]|$)/iu.test(text)
          : /[。！？]|^(?:来源|作者|记者|编辑|参考文献|数据|sources?\b|references?\b)/iu.test(text) ||
            (paragraph && /[\p{L}\p{N}]/u.test(text) && !/^©\s*\d{4}$/u.test(text)))
      )
        region.keep = true;
      previous = end;
      if (name === region.name && closing) {
        const linkRatio = region.chars > 0 ? region.linkChars / region.chars : 0;
        if (!region.keep && !region.anchor && region.links >= 3 && linkRatio > 0.6) {
          result += html.slice(cursor, region.start) + ' ';
          cursor = end;
        }
        region = undefined;
        continue;
      }
      if (name === 'p') paragraph = !closing && !selfClosing;
      if (closing && headingLevel(name) && (region.name !== 'footer' || !/^\s*<ul[\s>]/iu.test(html.slice(end, end + 64))))
        region.keep = true;
      if (name === region.name || /^(?:h1|cite|time|table|figure|pre|code|math|address|blockquote)$/u.test(name)) region.keep = true;
    }
    if (closing && name === 'a') region.anchor = false;
    if (closing) continue;
    if (
      (/^(?:h[2-6]|section|p)$/u.test(name) && attribute(attrs, 'id')) ||
      /\b(?:rel|class|id|role|itemprop)\s*=\s*["']?[^"'<>]*(?:author|byline|published|citation|bibliograph|reference|footnote|doc-endnote)/iu.test(
        attrs,
      )
    )
      region.keep = true;
    if (name === 'a' && !selfClosing) {
      const href = attribute(attrs, 'href');
      if (!href || href.includes('#') || region.anchor || attribute(attrs, 'id') || attribute(attrs, 'name')) region.keep = true;
      region.anchor = true;
      region.links++;
    }
  }
  return result + html.slice(cursor);
}

function numberedReference(document: string, alias: string, url: string) {
  const section = htmlSection(document, alias);
  if (!section) return;
  const opening = /^<section\b([^<>]{1,512})>/iu.exec(section);
  const id = opening && attribute(opening[1], 'id');
  if (!id || !/^section-\d+(?:\.\d+){0,12}$/u.test(id) || id.length > 128 || id === alias) return;
  if (htmlSection(document, id) === section) return linkTarget(` href="#${id}"`, url);
}

function articleContinuation(tail: string, url: string): string {
  const html = withoutArticleNavigation(tail, true).trimStart();
  if (!/^<section[\s>]/iu.test(html)) return '';
  const unrelated = /评论|留言|回复|推荐|相关阅读|comments?|replies|discussion|related|recommend|navigation|menu/iu;
  let paragraphs = 0;
  for (const match of html.matchAll(HTML_TAG)) {
    const [, closing, tag, attrs] = match;
    const name = tag.toLowerCase();
    if (name === 'section' && closing) {
      if (paragraphs < 2) return '';
      const extra = htmlToMarkdown(html.slice(0, match.index), url);
      const heading = /^#{2,6} (.+)\n\n/u.exec(extra);
      return heading && !unrelated.test(heading[1]) ? '\n\n' + extra : '';
    }
    if (attrs && ['class', 'id', 'role', 'aria-label'].some((key) => unrelated.test(attribute(attrs, key) ?? ''))) return '';
    if (!match.index || name === 'a' || HTML_INLINE_TAGS.has(name) || headingLevel(name)) continue;
    if (name !== 'p') return '';
    if (!closing && /^\s*[\p{L}\p{N}]/u.test(html.slice(match.index + match[0].length))) paragraphs++;
  }
  return '';
}

export function htmlToMarkdown(
  input: unknown,
  url?: unknown,
  preferMainAbove = Infinity,
  ranges?: SectionRanges,
  referenceDocument?: string,
): string {
  if (typeof input !== 'string' || input.length === 0) return '';
  const visible = withoutArticleNavigation(input);
  const source = singleMathRepresentation(ranges ? withoutSiteMenus(visible) : visible);
  const tags = new RegExp(HTML_TAG);
  const chunks: string[] = [];
  const locations = ranges && typeof url === 'string' ? articleLocations(url, chunks, ranges, source) : undefined;
  const main = { count: 0, start: 0, end: 0, htmlEnd: 0 };
  const article = { count: 0, start: 0, end: 0, htmlEnd: 0 };
  let hasEntryClass = false;
  let link: { start: number; buffer: string[]; target: string | undefined } | undefined;
  let remainingLinkChars = MAX_RESPONSE_BODY_BYTES;
  const references = new Map<string, string | undefined>();
  let preBuffer: string[] | undefined;
  let preDepth = 0;
  let preLanguage = '';
  let inlineCode: string[] | undefined;
  let inTable = false;
  const nestedTables: { rows: number; cells: number }[] = [];
  let tableRows: TableCell[][] = [];
  let tableRow: TableCell[] | undefined;
  let cellTag = '';
  let cellSpans = '';
  let tableCell: string[] | undefined;
  const highlights: { tag: string; language: string; depth: number }[] = [];
  let listItemDepth = 0;
  let adjacentLink = false;

  const trimTrailingSpaces = () => {
    while (chunks.length > 0) {
      const last = chunks[chunks.length - 1];
      const trimmed = last.replace(/[ \t]+$/u, '');
      if (trimmed.length === last.length) break;
      if (trimmed.length === 0) chunks.pop();
      else {
        chunks[chunks.length - 1] = trimmed;
        break;
      }
    }
  };

  const ensureBreak = (count: number) => {
    trimTrailingSpaces();
    if (chunks.length === 0) return;
    let newlines = 0;
    for (let index = chunks.length - 1; index >= 0; index -= 1) {
      const chunk = chunks[index];
      let scan = chunk.length - 1;
      while (scan >= 0 && chunk.charAt(scan) === '\n') {
        newlines += 1;
        scan -= 1;
      }
      if (scan >= 0) break;
    }
    if (newlines < count) chunks.push('\n'.repeat(count - newlines));
  };

  const hardBreak = () => {
    if (chunks.length === 0) return;
    trimTrailingSpaces();
    chunks.push('\n');
  };

  const appendInline = (value: string) => {
    if (value.length === 0) return;
    const last = chunks.length > 0 ? chunks[chunks.length - 1] : '';
    if (last.length === 0 || last.endsWith('\n')) {
      const stripped = value.replace(/^ /u, '');
      if (stripped.length === 0) return;
      chunks.push(stripped);
      return;
    }
    chunks.push(value);
  };

  const appendText = (raw: string) => {
    const collapsed = decodeHtmlEntities(raw).replace(/[\t\n\r\f ]+/gu, ' ');
    if (collapsed.length === 0) return;
    appendInline(collapsed);
  };

  const closeCell = () => {
    if (tableCell === undefined) return;
    const text = tableCell
      .join('')
      .replace(/[\t\n\r\f ]+/gu, ' ')
      .trim();
    tableCell = undefined;
    if (cellTag === 'caption') {
      if (text) {
        chunks.push(text);
        ensureBreak(2);
      }
    } else if (tableRow !== undefined) tableRow.push({ tag: cellTag, spans: cellSpans, text });
  };

  const closeRow = () => {
    closeCell();
    if (tableRow === undefined) return;
    if (tableRow.length > 0) tableRows.push(tableRow);
    tableRow = undefined;
  };

  const flushTable = () => {
    closeRow();
    const rows = tableRows;
    tableRows = [];
    let columns = 0;
    for (const row of rows) if (row.length > columns) columns = row.length;
    if (rows.length === 0 || columns === 0) return;
    ensureBreak(2);
    if (rows.some((row) => row.some((cell) => cell.spans)) || columns * rows.length > MAX_RESPONSE_BODY_BYTES / 4) {
      chunks.push('<table>');
      for (const row of rows) {
        chunks.push('\n<tr>');
        for (const { tag, spans, text } of row) chunks.push('<' + tag + spans + '>' + escapeText(text) + '</' + tag + '>');
        chunks.push('</tr>');
      }
      chunks.push('\n</table>');
      ensureBreak(2);
      return;
    }
    const formatRow = (row: readonly TableCell[]) => {
      const cells: string[] = [];
      for (let index = 0; index < columns; index += 1) cells.push((row[index]?.text ?? '').replace(/[\\|]/gu, '\\$&'));
      return `| ${cells.join(' | ')} |`;
    };
    chunks.push(formatRow(rows[0]));
    chunks.push(`\n| ${Array.from({ length: columns }, () => '---').join(' | ')} |`);
    for (let index = 1; index < rows.length; index += 1) chunks.push(`\n${formatRow(rows[index])}`);
    ensureBreak(2);
  };

  const flushPre = () => {
    if (preBuffer === undefined) return;
    const raw = decodeHtmlEntities(preBuffer.join('')).replace(/\r\n?/gu, '\n');
    const code = raw.replace(/^\n+|\n+$/gu, '');
    const language = preLanguage || highlights.at(-1)?.language || '';
    preBuffer = undefined;
    preDepth = 0;
    preLanguage = '';
    if (code.trim().length === 0) return;
    let longest = 0;
    let run = 0;
    for (let index = 0; index < code.length; index += 1) {
      if (code.charAt(index) === '`') {
        run += 1;
        if (run > longest) longest = run;
      } else run = 0;
    }
    const fence = '`'.repeat(Math.max(3, longest + 1));
    ensureBreak(2);
    chunks.push(`${fence}${language}\n${code}\n${fence}`);
    ensureBreak(2);
  };

  const flushInlineCode = () => {
    if (inlineCode === undefined) return;
    const raw = decodeHtmlEntities(inlineCode.join(''))
      .replace(/[\t\n\r\f ]+/gu, ' ')
      .trim();
    inlineCode = undefined;
    if (raw.length === 0) return;
    let longest = 0;
    let run = 0;
    for (let index = 0; index < raw.length; index += 1) {
      if (raw.charAt(index) === '`') {
        run += 1;
        if (run > longest) longest = run;
      } else run = 0;
    }
    const fence = '`'.repeat(longest + 1);
    const padded = raw.startsWith('`') || raw.endsWith('`') ? ` ${raw} ` : raw;
    appendInline(`${fence}${padded}${fence}`);
  };

  let lastIndex = 0;
  for (;;) {
    const match = tags.exec(source);
    const text = source.slice(lastIndex, match === null ? source.length : match.index);
    if (text.length > 0) {
      adjacentLink = false;
      if (preBuffer !== undefined) preBuffer.push(text);
      else if (inlineCode !== undefined) inlineCode.push(text);
      else if (inTable) {
        if (tableCell !== undefined) tableCell.push(decodeHtmlEntities(text));
      } else appendText(text);
    }
    if (match === null) break;
    lastIndex = tags.lastIndex;
    const closing = match[1].length > 0;
    const name = match[2].toLowerCase();
    const attrs = match[3];
    const selfClosing = attrs.trimEnd().endsWith('/');
    locations?.visit(name, attrs, closing, !selfClosing && !preBuffer && !inlineCode && !link && !inTable, match);

    if (preBuffer !== undefined) {
      if (name === 'br') preBuffer.push('\n');
      else if (name === 'pre') {
        if (closing) {
          if (preDepth <= 1) flushPre();
          else preDepth -= 1;
        } else if (!selfClosing) preDepth += 1;
      } else if (name === 'code' && !closing && preLanguage.length === 0) {
        preLanguage = classLanguage(classAttribute(attrs), HTML_CLASS_LANGUAGE);
      }
      continue;
    }

    if (name === 'a') {
      if (inlineCode !== undefined) continue;
      const buffer = inTable ? tableCell : chunks;
      if (!closing) {
        if (adjacentLink && buffer) buffer.push(' ');
        let target = remainingLinkChars > 0 ? linkTarget(attrs, typeof url === 'string' ? url : undefined) : undefined;
        if (target && referenceDocument && typeof url === 'string' && /(?:^|\s)xref(?:\s|$)/u.test(classAttribute(attrs))) {
          const alias = /^#([a-z][\w.:-]{0,127})$/iu.exec(attribute(attrs, 'href') ?? '')?.[1];
          if (alias && !alias.startsWith('section-') && references.size < 3 && !references.has(alias))
            references.set(alias, numberedReference(referenceDocument, alias, url));
          if (alias) target = references.get(alias) ?? target;
        }
        link = buffer ? { start: buffer.length, buffer, target } : undefined;
      } else if (link && link.buffer === buffer) {
        const label = buffer.slice(link.start).join('');
        if (label.trim()) {
          buffer.length = link.start;
          const escaped = label
            .replace(/[\\[\]]/gu, '\\$&')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;');
          if (link.target && link.target.length <= remainingLinkChars) {
            remainingLinkChars -= link.target.length;
            const gap = buffer.at(-1)?.endsWith('!') ? ' ' : '';
            buffer.push(`${gap}[${escaped}](${link.target})`);
          } else buffer.push(escaped);
        }
      }
      if (closing) link = undefined;
      adjacentLink = closing;
      continue;
    }
    adjacentLink = false;
    if (!HTML_INLINE_TAGS.has(name)) link = undefined;
    if (inTable) {
      const nested = nestedTables.at(-1);
      if (name === 'table') {
        if (closing && !nested) {
          inTable = false;
          flushTable();
          locations?.visit(name, attrs, true, true, match);
        } else if (!selfClosing) {
          tableCell?.push(' ');
          if (closing) nestedTables.pop();
          else nestedTables.push({ rows: 0, cells: 0 });
        }
      } else if (nested && (name === 'tr' || name === 'td' || name === 'th')) {
        if (closing) continue;
        if (name === 'tr') {
          if (nested.rows++ > 0) tableCell?.push(' / ');
          nested.cells = 0;
        } else if (nested.cells++ > 0) tableCell?.push(' · ');
      } else if (name === 'tr') {
        if (closing) closeRow();
        else if (!selfClosing) {
          closeRow();
          tableRow = [];
        }
      } else if (name === 'td' || name === 'th' || (name === 'caption' && !nested)) {
        if (closing) closeCell();
        else if (!selfClosing) {
          closeCell();
          cellTag = name;
          cellSpans = name === 'caption' ? '' : tableSpans(attrs);
          tableCell = [];
        }
      } else if (name === 'br' && tableCell !== undefined) {
        tableCell.push(' ');
      } else if (
        tableCell !== undefined &&
        (HTML_BLANK_TAGS.has(name) ||
          HTML_LINE_TAGS.has(name) ||
          HTML_LIST_TAGS.has(name) ||
          name === 'li' ||
          name === 'pre' ||
          name === 'hr' ||
          headingLevel(name) > 0)
      ) {
        tableCell.push(' ');
      }
      continue;
    }

    const classes = closing ? '' : classAttribute(attrs);
    if (!selfClosing && (HTML_LINE_TAGS.has(name) || HTML_BLANK_TAGS.has(name) || name === 'span')) {
      const active = highlights.at(-1);
      const language = closing ? '' : classLanguage(classes, HTML_HIGHLIGHT_LANGUAGE);
      if (language) highlights.push({ tag: name, language, depth: 1 });
      else if (active?.tag === name) {
        active.depth += closing ? -1 : 1;
        if (active.depth === 0) highlights.pop();
      }
    }

    if (inlineCode !== undefined && name !== 'code' && name !== 'br' && !HTML_INLINE_TAGS.has(name)) flushInlineCode();
    if (name === 'br') {
      if (inlineCode !== undefined) inlineCode.push(' ');
      else hardBreak();
      continue;
    }
    if (name === 'hr') {
      if (!closing) {
        ensureBreak(2);
        chunks.push('---');
        ensureBreak(2);
      }
      continue;
    }
    const level = headingLevel(name);
    if (level > 0) {
      if (closing) ensureBreak(2);
      else if (!selfClosing) {
        ensureBreak(2);
        chunks.push(`${'#'.repeat(level)} `);
      }
      continue;
    }
    if (name === 'pre') {
      if (closing || selfClosing) continue;
      ensureBreak(2);
      preBuffer = [];
      preDepth = 1;
      preLanguage = classLanguage(classes, HTML_CLASS_LANGUAGE);
      adjacentLink = false;
      continue;
    }
    if (name === 'code') {
      if (closing) flushInlineCode();
      else if (!selfClosing) {
        flushInlineCode();
        inlineCode = [];
      }
      continue;
    }
    if (name === 'table') {
      if (closing || selfClosing) continue;
      ensureBreak(2);
      inTable = true;
      tableRows = [];
      tableRow = undefined;
      tableCell = undefined;
      adjacentLink = false;
      continue;
    }
    if (name === 'li') {
      if (closing) {
        if (listItemDepth > 0) listItemDepth -= 1;
        ensureBreak(1);
      } else if (!selfClosing) {
        ensureBreak(1);
        chunks.push('- ');
        listItemDepth += 1;
      }
      continue;
    }
    if (HTML_LIST_TAGS.has(name) || HTML_BLANK_TAGS.has(name)) {
      if (listItemDepth > 0) {
        if (name !== 'p' || closing) ensureBreak(1);
      } else ensureBreak(2);
      if ((name === 'main' || name === 'article') && !selfClosing) {
        const region = name === 'main' ? main : article;
        if (closing) {
          region.end = chunks.length;
          region.htmlEnd = lastIndex;
        } else {
          region.count += 1;
          region.start = chunks.length;
          if (name === 'article') hasEntryClass = /(?:^|\s)hentry(?:\s|$)/iu.test(classes);
        }
      }
      continue;
    }
    if (HTML_LINE_TAGS.has(name)) ensureBreak(1);
  }
  flushInlineCode();
  flushPre();
  if (inTable) flushTable();
  if (
    locations &&
    hasEntryClass &&
    article.count === 1 &&
    article.end > article.start &&
    !/<(?:table|math)\b|<(?:section|figure|p)\b[^>]*\sid\s*=/iu.test(source)
  ) {
    const body = cleanMarkdown(chunks.slice(article.start, article.end).join(''), url);
    const heading = /^# .+$/mu.exec(body);
    if (heading && body.length <= preferMainAbove) {
      const afterTitle = body.slice(heading.index + heading[0].length);
      const date =
        /^(?:日期[：:]\s*\[?)?(?:\d{4}年\d{1,2}月\d{1,2}日|\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4})(?=\]|\s|$)/mu;
      const published = date.exec(afterTitle);
      if (published && published.index < 320 && afterTitle.includes('\n\n', published.index)) {
        if (main.count !== 1 || main.start > article.start || main.end <= article.end || typeof url !== 'string') return body;
        return body + articleContinuation(source.slice(article.htmlEnd, main.htmlEnd), url);
      }
    }
  }
  const document = cleanMarkdown(chunks.join(''), url);
  if (locations && document.length <= preferMainAbove) return locations.locate(document, preferMainAbove);
  const { count, start, end } = main.count > 0 ? main : article;
  if (document.length <= preferMainAbove || count !== 1 || start === 0 || end <= start) return document;
  const body = chunks.slice(start, end).join('');
  if (!body.trim()) return document;
  return cleanMarkdown([body, chunks.slice(0, start).join(''), chunks.slice(end).join('')].join('\n\n'), url);
}
