import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import {
  hasArticleBody,
  htmlSection,
  htmlToMarkdown,
  isGitHubHost,
  manualContents,
  publicationTime,
  sectionLinks,
  sectionOverview,
  type SectionRanges,
} from '../clean.ts';
import { documentTarget } from '../turn.ts';
import { githubLinesResult } from './github.ts';
import { rememberDocument } from './httpCache.ts';
import type { HttpRouterSettings } from './httpCache.ts';

export function contentKind(type: string): 'html' | 'text' | undefined {
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html';
  if (
    type.startsWith('text/') ||
    type === 'application/json' ||
    type.endsWith('+json') ||
    type === 'application/xml' ||
    type.endsWith('+xml') ||
    type === 'application/javascript' ||
    type === 'application/x-javascript'
  ) {
    return 'text';
  }
  return undefined;
}

function truncateMarkdown(content: string, limit: number): string {
  const prefix = content.slice(0, limit);
  const boundary = prefix.lastIndexOf('](');
  if (boundary < 0 || prefix.includes(')', boundary)) return prefix;
  if (!content.startsWith('](https://', boundary) && !content.startsWith('](http://', boundary)) return prefix;
  return prefix.slice(0, boundary).replace(/\[((?:\\.|[^[\]\\\n])*)$/u, '$1');
}

type SectionResult = WebFetchResult & { readonly sectionKind: 'section' | 'overview' };

export function readSection(html: string, id: string, url: string, limit: number, retain: () => boolean): SectionResult | undefined {
  const section = htmlSection(html, id);
  if (!section) return undefined;
  const content = htmlToMarkdown(section, url, limit, undefined, html);
  if (!content.trim()) return undefined;
  const truncated = content.length > limit;
  if ((retain() && content.length > 32768) || truncated) {
    const overview = sectionOverview(html, section, url, limit);
    if (overview) return { sectionKind: 'overview', url, statusCode: 200, body: { kind: 'text', content: overview }, truncated: true };
  }
  return {
    sectionKind: 'section',
    url,
    statusCode: 200,
    body: { kind: 'text', content: truncated ? truncateMarkdown(content, limit) : content },
    truncated,
  };
}

export function indexedSection(
  content: string,
  range: { start: number; end: number } | undefined,
  url: string,
  limit: number,
): SectionResult | undefined {
  if (!range || range.end > content.length || range.end - range.start > limit) return undefined;
  return {
    sectionKind: 'section',
    url,
    statusCode: 200,
    body: { kind: 'text', content: content.slice(range.start, range.end) },
    truncated: false,
  };
}

const SPA_VISIBLE_TEXT_MIN_CHARS = 200;

function renderDelayMs(script: string, writeAt: number): number | undefined {
  const timer = script.search(/\bsetTimeout\s*\(/u);
  if (timer < 0 || timer >= writeAt) return undefined;
  const delay = /\}\s*,\s*([\w$]{1,64})\s*\)/u.exec(script.slice(writeAt))?.[1];
  if (!delay) return undefined;
  if (/^\d{4,5}$/u.test(delay)) return Number(delay);
  for (const match of script.slice(0, timer).matchAll(/\b(?:const|let|var)\s+([\w$]{1,64})\s*=\s*(\d{4,5})(?=\s*(?:[;\r\n]|$))/gu)) {
    if (match[1] === delay) return Number(match[2]);
  }
  return undefined;
}

export function dynamicShell(html: string, visible: string, minChars: number): { renderDelayMs?: number } | undefined {
  if (visible.length >= SPA_VISIBLE_TEXT_MIN_CHARS) return undefined;
  const loadingIds = new Set<string>();
  if (hasArticleBody(html, loadingIds)) return undefined;
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)(?:<\/script\s*>|$)/giu)) {
    const script = match[1];
    if (loadingIds.size && /\bfetch\s*\(/u.test(script)) {
      const writes =
        /\bdocument\.(?:querySelector\(\s*["']#([\w-]{1,128})["']|getElementById\(\s*["']([\w-]{1,128})["'])\s*\)\.textContent\s*=(?!=)/gu;
      for (const write of script.matchAll(writes)) {
        if (loadingIds.has(write[1] ?? write[2])) return { renderDelayMs: renderDelayMs(script, write.index) };
      }
    }
    const writeAt = script.search(/\.(?:innerHTML|outerHTML)\s*\+?=|\.(?:insertAdjacentHTML|replaceChildren|appendChild)\s*\(/u);
    if (writeAt >= 0 && /\b(?:getElementById|querySelector|fetch)\s*\(/u.test(script)) {
      return { renderDelayMs: renderDelayMs(script, writeAt) };
    }
    if (/\bdocument\.write(?:ln)?\s*\(/u.test(script) && /\b(?:for|map|join)\s*\(/u.test(script)) return {};
    if (/\b(?:createApp|createRoot|hydrateRoot)\s*\(/u.test(script) && /\.(?:mount|render)\s*\(/u.test(script)) return {};
  }
  if (html.length >= minChars && !/<script\b[^>]*>[^<]*[^\s<]/iu.test(html)) return undefined;
  if (
    /<script[\s>]/iu.test(html) &&
    /(id=["'](?:root|app|__next|__nuxt)["']|__NEXT_DATA__|__NUXT__|data-reactroot|window\.__INITIAL_STATE__)/iu.test(html)
  )
    return {};
  return undefined;
}

export function formatPage(
  text: string,
  kind: 'text' | 'html',
  status: number,
  current: string,
  original: boolean,
  settings: HttpRouterSettings,
  retention: { at: number; ttl: number },
  sectionId?: string,
): WebFetchResult {
  const unresolved = Boolean(sectionId && original);
  const fallback = unresolved ? { unresolvedSection: true } : {};
  const limit = unresolved && status === 200 ? Math.min(4096, settings.maxFetchChars) : settings.maxFetchChars;
  const github = kind === 'html' && isGitHubHost(current);
  const githubLines = github && status === 200 && original ? githubLinesResult(text, current, status, settings.maxFetchChars) : undefined;
  if (githubLines) {
    rememberDocument(githubLines, retention);
    return githubLines;
  }
  const published = kind === 'html' && status === 200 && !sectionId ? publicationTime(text) : undefined;
  const convertToMarkdown =
    kind === 'html' &&
    !github &&
    status >= 200 &&
    status < 300 &&
    (published !== undefined ||
      text.length > limit ||
      hasArticleBody(text) ||
      /<math[\s>]|<t[dh]\s[^>]*\b(?:colspan|rowspan)\s*=/iu.test(text));
  if (github || convertToMarkdown) {
    const ranges: SectionRanges | undefined =
      !github && status === 200 && original && !sectionId && documentTarget(current) ? new Map() : undefined;
    const pageUrl = unresolved ? current.split('#', 1)[0] : current;
    let content = htmlToMarkdown(text, pageUrl, limit, ranges);
    if (published && content.trim() && !content.includes(published)) {
      const metadata = '\n\ndatePublished: ' + published;
      if (content.length + metadata.length <= limit) content += metadata;
    }
    const truncated = content.length > limit;
    if (github || content.trim().length > 0) {
      if (truncated && status === 200 && original && !sectionId && !github) {
        const index = manualContents(text, pageUrl, Math.min(49152, Math.floor(limit / 3)));
        if (index) {
          const intro = truncateMarkdown(content, 1024)
            .split(/\n\s*- \[/u, 1)[0]
            .replace(/\n-+\s*$/u, '')
            .trim();
          const overview: SectionResult = {
            url: current,
            statusCode: status,
            sectionKind: 'overview',
            body: { kind: 'text', content: intro + '\n\n## 章节目录（正文已截断，可按链接继续读取）\n\n' + index },
            truncated: true,
          };
          rememberDocument(overview, retention);
          return overview;
        }
      }
      const links = truncated && status === 200 && original ? sectionLinks(text, pageUrl, content, limit, sectionId) : '';
      const result: WebFetchResult = {
        ...fallback,
        url: current,
        statusCode: status,
        body: {
          kind: 'text',
          content: truncated ? truncateMarkdown(content, limit - links.length) + links : content,
        },
        truncated,
      };
      rememberDocument(result, { ...retention, ranges: settings.fetchViaHostProxy ? undefined : ranges });
      return result;
    }
  }
  const truncated = text.length > limit;
  const result: WebFetchResult = {
    ...fallback,
    url: current,
    statusCode: status,
    body: { kind, content: truncated ? text.slice(0, limit) : text },
    truncated,
  };
  rememberDocument(result, retention);
  return result;
}
