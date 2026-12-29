import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { decodeHTMLStrict } from 'entities';
import { githubFile } from '../sitePolicy.ts';

const GITHUB_LINE_FRAGMENT = /^L([1-9]\d{0,6})(?:-L([1-9]\d{0,6}))?$/u;
const RAW_LINES_KEY = /"rawLines"\s*:/u;

function decodedAttribute(attributes: string, name: string): string | undefined {
  const match = new RegExp(String.raw`(?:^|\s)${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=\x60]+))`, 'iu').exec(attributes);
  if (!match) return undefined;
  const value = match[1] ?? match[2] ?? match[3];
  return value === undefined ? undefined : decodeHTMLStrict(value).replaceAll('\u00a0', ' ');
}

interface GithubSourceLines {
  readonly lines: ReadonlyMap<number, string>;
  readonly maxLine: number;
}

function lineMap(values: readonly string[]): GithubSourceLines {
  return { lines: new Map(values.map((line, index) => [index + 1, line])), maxLine: values.length };
}

function rawLines(html: string): GithubSourceLines | undefined {
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/giu)) {
    if (!RAW_LINES_KEY.test(match[2])) continue;
    try {
      const payload: unknown = JSON.parse(match[2]);
      const visit = (value: unknown, depth: number): string[] | undefined => {
        if (value === null || typeof value !== 'object' || depth > 32) return undefined;
        if (Array.isArray(value)) {
          for (const item of value) {
            const lines = visit(item, depth + 1);
            if (lines) return lines;
          }
          return undefined;
        }
        for (const [key, nested] of Object.entries(value)) {
          if (key !== 'rawLines') continue;
          if (Array.isArray(nested) && nested.length > 0 && nested.every((line) => typeof line === 'string')) return nested;
        }
        for (const nested of Object.values(value)) {
          const lines = visit(nested, depth + 1);
          if (lines) return lines;
        }
        return undefined;
      };
      const lines = visit(payload, 0);
      if (lines) return lineMap(lines);
    } catch {}
  }
  return undefined;
}

function cellText(html: string): string {
  const code = /<code\b[^>]*>([\s\S]*?)<\/code\s*>/giu.exec(html);
  const source = code ? code[1] : html;
  return decodeHTMLStrict(source.replace(/<br\s*\/?\s*>/giu, '\n').replace(/<[^>]*>/gu, '')).replaceAll('\u00a0', ' ');
}

function codeLines(html: string): GithubSourceLines | undefined {
  const lines = new Map<number, string>();
  for (const match of html.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr\s*>/giu)) {
    const cells = [...match[2].matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td\s*>/giu)];
    const lineCell = cells[0];
    const codeCell = cells[1];
    if (!lineCell || !codeCell) continue;
    const rawNumber =
      decodedAttribute(lineCell[1], 'data-line-number') ??
      decodedAttribute(lineCell[1], 'data-line') ??
      decodedAttribute(match[1], 'data-line-number') ??
      decodedAttribute(match[1], 'data-hunk-line-number') ??
      cellText(lineCell[2]).trim();
    if (!/^[1-9]\d{0,6}$/u.test(rawNumber)) continue;
    const number = Number(rawNumber);
    if (!Number.isSafeInteger(number) || number < 1 || number > 1_000_000) continue;
    const lineId = decodedAttribute(lineCell[1], 'id');
    if (lineId !== undefined && lineId !== `L${number}` && lineId !== `LC${number}`) continue;
    const codeId = decodedAttribute(codeCell[1], 'id');
    if (codeId !== undefined && codeId !== `LC${number}`) continue;
    if (lines.has(number)) return undefined;
    lines.set(number, cellText(codeCell[2]));
  }
  let maxLine = 0;
  for (const line of lines.keys()) if (line > maxLine) maxLine = line;
  return lines.size > 0 ? { lines, maxLine } : undefined;
}

export function githubFileLines(html: string): GithubSourceLines | undefined {
  return rawLines(html) ?? codeLines(html);
}

export function githubLineSelection(url: string): { start: number; end: number } | undefined {
  if (!githubFile(new URL(url))) return;
  const hash = url.indexOf('#');
  if (hash < 0) return undefined;
  const match = GITHUB_LINE_FRAGMENT.exec(url.slice(hash + 1));
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2] ?? match[1]);
  return end >= start ? { start, end } : undefined;
}

function codeFence(lines: readonly string[]): string {
  const longest = lines.reduce((max, line) => {
    let longest = max;
    for (const match of line.matchAll(/`+/gu)) longest = Math.max(longest, match[0].length);
    return longest;
  }, 0);
  return '`'.repeat(Math.max(3, longest + 1));
}

export function formatGithubLines(html: string, selection: { start: number; end: number }, limit: number): string | undefined {
  const source = githubFileLines(html);
  if (!source || selection.end > source.maxLine) return undefined;
  const selected: string[] = [];
  for (let lineNumber = selection.start; lineNumber <= selection.end; lineNumber += 1) {
    const line = source.lines.get(lineNumber);
    if (line === undefined) return undefined;
    selected.push(line);
  }
  const fence = codeFence(selected);
  const content = `${fence}\n${selected.join('\n')}\n${fence}`;
  return content.length <= limit ? content : undefined;
}

export function githubLinesResult(
  html: string,
  url: string,
  status: number,
  limit: number,
  selection = githubLineSelection(url),
): WebFetchResult | undefined {
  if (!selection) return undefined;
  const content = formatGithubLines(html, selection, limit);
  if (content === undefined) return undefined;
  return { url, statusCode: status, body: { kind: 'text', content }, truncated: false };
}
