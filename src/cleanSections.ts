import { isPublicFetchRequest } from './cacheKey.ts';
import { attribute, classAttribute, headingLevel, HTML_TAG, htmlToText, withoutArticleNavigation } from './cleanHtml.ts';
import { requiresDirectFetch } from './host.ts';
import { documentTarget } from './turn.ts';

export function linkTarget(attrs: string, base: string | undefined): string | undefined {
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

export function headingAnchor(heading: string, id?: string, container?: string) {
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

export function headingLink(url: string, id: string, heading: string) {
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
