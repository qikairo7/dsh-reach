import { decodeHTMLStrict } from 'entities';

const ARTICLE_LOADING_TEXT =
  /^(?:loading(?: (?:the )?(?:article|page|content))?(?: please wait)?|please wait|(?:正在)?加载(?:中|文章)?(?: ?请稍候)?|请稍候)$/iu;
const ARTICLE_TITLE_PLACEHOLDER =
  /^(?:untitled|article|title|(?:article|post|page) title|\{\{\s*(?:title|post_title)\s*\}\}|无标题|未命名|文章标题|标题)$/iu;
const HTML_DROP_TAGS: ReadonlySet<string> = new Set(['script', 'style', 'template']);
const HTML_ALTERNATE_BLOCK =
  /<noscript\b[^>]*>([\s\S]*?)(?:<\/noscript\s*>|$)|<svg(?=[\s/>])[^>]*?(?:\/>|>[\s\S]*?(?:<\/svg\s*>|(?=<(?:b|big|blockquote|body|br|center|code|dd|div|dl|dt|em|embed|h[1-6]|head|hr|i|img|li|listing|menu|meta|nobr|ol|p|pre|ruby|s|small|span|strong|strike|sub|sup|table|tt|u|ul|var)(?=[\s/>]))|$))/giu;
export const HTML_TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*(?:"[^"<>]*|'[^'<>]*)?)>/gu;
const HTML_CLASS_ATTR = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/iu;
export const HTML_CLASS_LANGUAGE = /\b(?:language|lang|highlight-source)-([a-z0-9_+#.-]+)/iu;
export const HTML_HIGHLIGHT_LANGUAGE = /\bhighlight-source-([a-z0-9_+#.-]+)/iu;
export const HTML_BLANK_TAGS: ReadonlySet<string> = new Set([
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
export const HTML_LINE_TAGS: ReadonlySet<string> = new Set(['div']);
export const HTML_LIST_TAGS: ReadonlySet<string> = new Set(['dir', 'menu', 'ol', 'ul']);
export const HTML_INLINE_TAGS: ReadonlySet<string> = new Set([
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

export function stripDroppedBlocks(input: string): string {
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
    if (!open[1]) throw new Error('Missing HTML tag name');
    const name = open[1].toLowerCase();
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

export function withoutArticleNavigation(input: string, wholePage = false): string {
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

export function classAttribute(attrs: string): string {
  const match = HTML_CLASS_ATTR.exec(attrs);
  if (match === null) return '';
  return match[1] ?? match[2] ?? match[3] ?? '';
}

export function classLanguage(classes: string, pattern: RegExp): string {
  const match = pattern.exec(classes);
  return match === null ? '' : match[1].toLowerCase();
}

export function attribute(attrs: string, key: string): string | undefined {
  const attributes = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>\x60]+)))?/guy;
  for (const [, name, double, single, bare] of attrs.matchAll(attributes)) {
    if (name.toLowerCase() === key) return decodeHtmlEntities(double ?? single ?? bare ?? '');
  }
  return undefined;
}

export function headingLevel(name: string): number {
  if (name.length !== 2 || name.charAt(0) !== 'h') return 0;
  const digit = name.charAt(1);
  return digit >= '1' && digit <= '6' ? Number(digit) : 0;
}

export function singleMathRepresentation(html: string): string {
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
