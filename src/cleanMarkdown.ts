import { attribute, HTML_TAG, isGitHubHost, stripDroppedBlocks } from './cleanHtml.ts';

const NAV_BOILERPLATE_LABEL = 'skip to content|sign in|sign up|navigation menu|reload|dismiss alert';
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
