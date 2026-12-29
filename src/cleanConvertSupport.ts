import { attribute, decodeHtmlEntities, headingLevel, HTML_TAG } from './cleanHtml.ts';
import { cleanMarkdown } from './cleanMarkdown.ts';
import { htmlSection, linkTarget } from './cleanSections.ts';

export interface TableCell {
  tag: string;
  spans: string;
  text: string;
}

export function tableSpans(attrs: string): string {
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

export function articleLocations(url: string, chunks: string[], ranges: SectionRanges, source: string) {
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

export function withoutSiteMenus(html: string): string {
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

export function numberedReference(document: string, alias: string, url: string) {
  const section = htmlSection(document, alias);
  if (!section) return;
  const opening = /^<section\b([^<>]{1,512})>/iu.exec(section);
  const id = opening && attribute(opening[1], 'id');
  if (!id || !/^section-\d+(?:\.\d+){0,12}$/u.test(id) || id.length > 128 || id === alias) return;
  if (htmlSection(document, id) === section) return linkTarget(` href="#${id}"`, url);
}
