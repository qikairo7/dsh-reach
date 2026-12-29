import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import { attribute, content, documentOf, elements, jsonScripts, type HtmlElement, type HtmlPage } from './staticHtml.ts';
import { githubFile } from '../sitePolicy.ts';

const GITHUB_LINE_FRAGMENT = /^L([1-9]\d{0,6})(?:-L([1-9]\d{0,6}))?$/u;
const RAW_LINES_KEY = /"rawLines"\s*:/u;

interface GithubSourceLines {
  readonly lines: ReadonlyMap<number, string>;
  readonly maxLine: number;
}

function lineMap(values: readonly string[]): GithubSourceLines {
  return { lines: new Map(values.map((line, index) => [index + 1, line])), maxLine: values.length };
}

function rawLines(page: HtmlPage): GithubSourceLines | undefined {
  for (const data of jsonScripts(page, 'data-target', 'react-app.embeddedData')) {
    if (!RAW_LINES_KEY.test(data)) continue;
    try {
      const payload: unknown = JSON.parse(data);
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

function cellText(cell: HtmlElement) {
  return content(elements(cell, 'code')[0] ?? cell);
}

function codeLines(page: HtmlPage): GithubSourceLines | undefined {
  const lines = new Map<number, string>();
  for (const row of elements(page, 'tr')) {
    const [lineCell, codeCell] = row.childNodes.filter((cell): cell is HtmlElement => 'tagName' in cell && cell.tagName === 'td');
    if (!lineCell || !codeCell) continue;
    const rawNumber =
      attribute(lineCell, 'data-line-number') ??
      attribute(lineCell, 'data-line') ??
      attribute(row, 'data-line-number') ??
      attribute(row, 'data-hunk-line-number') ??
      cellText(lineCell).trim();
    if (!/^[1-9]\d{0,6}$/u.test(rawNumber)) continue;
    const number = Number(rawNumber);
    if (!Number.isSafeInteger(number) || number < 1 || number > 1_000_000) continue;
    const lineId = attribute(lineCell, 'id');
    if (lineId !== undefined && lineId !== `L${number}` && lineId !== `LC${number}`) continue;
    const codeId = attribute(codeCell, 'id');
    if (codeId !== undefined && codeId !== `LC${number}`) continue;
    if (lines.has(number)) return undefined;
    lines.set(number, cellText(codeCell));
  }
  let maxLine = 0;
  for (const line of lines.keys()) if (line > maxLine) maxLine = line;
  return lines.size > 0 ? { lines, maxLine } : undefined;
}

export function githubFileLines(html: string): GithubSourceLines | undefined {
  const page = documentOf(html);
  return rawLines(page) ?? codeLines(page);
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
