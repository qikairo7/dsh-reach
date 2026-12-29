import { TECHNICAL_MARKERS } from './technical.ts';
import { scorePassages, passageTokens } from './bm25.ts';

export function queryTerms(query: unknown, endChars: number = Number.POSITIVE_INFINITY): string[] {
  const value = typeof query === 'string' ? query.toLowerCase() : '';
  const terms = new Set<string>();
  for (const match of passageTokens(value)) {
    const term = match[1] ?? match[0];
    if ((match.index ?? 0) + term.length > endChars) break;
    terms.add(term);
  }
  return [...terms];
}

function normalize(text: unknown): string {
  return String(text ?? '')
    .replace(/\r\n/gu, '\n')
    .replace(/[ \t]+/gu, ' ')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

interface Pickable {
  readonly text: string;
  readonly index: number;
  readonly score: number;
}

function pickUntilMinChars<Item extends Pickable>(items: readonly Item[], minChars: number, maxChars: number): Item[] {
  if (maxChars <= 0) return [];
  const chosen: Item[] = [];
  let length = 0;
  const ordered = [...items].sort((left, right) => right.score - left.score || left.index - right.index);
  for (const item of ordered) {
    if (length >= minChars) break;
    chosen.push(item);
    length += item.text.length;
    if (length >= maxChars) break;
  }
  return chosen;
}

function safeEnd(text: string, end: number): number {
  end = Math.max(0, Math.floor(end));
  if (end >= text.length) return text.length;
  const before = text.charCodeAt(end - 1);
  const after = text.charCodeAt(end);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? end - 1 : end;
}

function splitTechnicalBlock(block: string, minChars: number, maxChars: number): string[] {
  if (block.length <= maxChars || maxChars < 2) return [block];
  const chunks: string[] = [];
  const target = Math.max(1, Math.floor(Math.min(minChars, maxChars)));
  for (let start = 0; start < block.length;) {
    const limit = Math.min(block.length, start + maxChars);
    let end = Math.min(limit, start + target);
    while (end < limit && !/[\s。！？!?;；]/u.test(block[end])) end += 1;
    end = safeEnd(block, end);
    if (end === start) end += 2;
    chunks.push(block.slice(start, end).trim());
    start = end;
    while (start < block.length && /\s/u.test(block[start])) start += 1;
  }
  return chunks;
}

export function summarizeContent(text: unknown, query: unknown = '', minChars: number = 800, maxChars: number = 1500): string {
  const clean = normalize(text);
  if (clean.length <= maxChars) return clean;

  const sentences = clean
    .split(/(?<=[。！？!?\n])\s*|(?<=\.)\s+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
  if (sentences.length === 0) return clean.slice(0, maxChars);

  const scored = scorePassages(sentences, queryTerms(query).slice(0, 24));
  const chosen = pickUntilMinChars(scored, minChars, maxChars);
  chosen.sort((left, right) => left.index - right.index);
  const result = chosen.map((item) => item.text).join(' ');
  return result.length > maxChars ? result.slice(0, safeEnd(result, maxChars)) : result;
}

export function summarizeTechnicalContent(text: unknown, query: unknown = '', minChars: number = 800, maxChars: number = 1500): string {
  const clean = normalize(text);
  if (clean.length <= maxChars) return clean;

  const blocks = clean
    .split(/\n{2,}/u)
    .flatMap((block) => splitTechnicalBlock(block.trim(), minChars, maxChars))
    .filter((block) => block.length > 0);
  if (blocks.length === 0) return summarizeContent(clean, query, minChars, maxChars);

  const scored = scorePassages(blocks, queryTerms(query).slice(0, 24), (text) => {
    let score = 0;
    if (TECHNICAL_MARKERS.test(text)) score += 2;
    if (/^#{1,6}\s/u.test(text)) score += 1;
    return score;
  });
  const chosen = pickUntilMinChars(scored, minChars, maxChars);
  chosen.sort((left, right) => left.index - right.index);
  const result = chosen.map((item) => item.text).join('\n\n');
  return result.length > maxChars ? result.slice(0, safeEnd(result, maxChars)) : result;
}
