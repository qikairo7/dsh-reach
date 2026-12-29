import { escapeText } from 'entities';
import {
  attribute,
  classAttribute,
  classLanguage,
  decodeHtmlEntities,
  headingLevel,
  HTML_BLANK_TAGS,
  HTML_CLASS_LANGUAGE,
  HTML_HIGHLIGHT_LANGUAGE,
  HTML_INLINE_TAGS,
  HTML_LINE_TAGS,
  HTML_LIST_TAGS,
  HTML_TAG,
  singleMathRepresentation,
  withoutArticleNavigation,
} from './cleanHtml.ts';
import {
  articleLocations,
  numberedReference,
  tableSpans,
  withoutSiteMenus,
  type SectionRanges,
  type TableCell,
} from './cleanConvertSupport.ts';
import { cleanMarkdown } from './cleanMarkdown.ts';
import { linkTarget } from './cleanSections.ts';
import { MAX_RESPONSE_BODY_BYTES } from './http.ts';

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
