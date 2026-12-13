import { TECHNICAL_MARKERS } from './technical.ts';

export function queryTerms(query: unknown, endChars: number = Number.POSITIVE_INFINITY): string[] {
  const value = typeof query === 'string' ? query.toLowerCase() : '';
  const terms = new Set<string>();
  const matcher = /(?:[a-z]*\d[a-z0-9]*(?:[._-][a-z0-9]+)*|[a-z0-9]{2,})|(?=([\u4e00-\u9fff]{2}))/gu;
  for (const match of value.matchAll(matcher)) {
    const term = match[1] ?? match[0];
    if ((match.index ?? 0) + term.length > endChars) break;
    terms.add(term);
  }
  return [...terms];
}

function sentenceScore(sentence: string, terms: readonly string[]): number {
  if (terms.length === 0) return 0;
  const lower = sentence.toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (lower.includes(term)) score += 1;
  }
  return score;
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
  readonly score: number;
}

function pickUntilMinChars<Item extends Pickable>(items: readonly Item[], minChars: number, maxChars: number): Item[] {
  const chosen: Item[] = [];
  let length = 0;
  for (const item of [...items].sort((left, right) => right.score - left.score)) {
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

export function summarizeContent(text: unknown, query: string = '', minChars: number = 800, maxChars: number = 1500): string {
  const clean = normalize(text);
  if (clean.length <= maxChars) return clean;

  const sentences = clean
    .split(/(?<=[。！？!?\n])\s*/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
  if (sentences.length === 0) return clean.slice(0, maxChars);

  const terms = queryTerms(query).slice(0, 24);
  const scored = sentences.map((sentence, index) => ({
    text: sentence,
    index,
    score: sentenceScore(sentence, terms) - index * 0.001,
  }));
  const chosen = pickUntilMinChars(scored, minChars, maxChars);
  chosen.sort((left, right) => left.index - right.index);
  const result = chosen.map((item) => item.text).join(' ');
  return result.length > maxChars ? result.slice(0, maxChars) : result;
}

export function summarizeTechnicalContent(text: unknown, query: string = '', minChars: number = 800, maxChars: number = 1500): string {
  const clean = normalize(text);
  if (clean.length <= maxChars) return clean;

  const blocks = clean
    .split(/\n{2,}/u)
    .flatMap((block) => splitTechnicalBlock(block.trim(), minChars, maxChars))
    .filter((block) => block.length > 0);
  if (blocks.length === 0) return summarizeContent(clean, query, minChars, maxChars);

  const terms = queryTerms(query).slice(0, 24);
  const scored = blocks.map((block, index) => {
    let score = sentenceScore(block, terms);
    if (TECHNICAL_MARKERS.test(block)) score += 2;
    if (/^#{1,6}\s/u.test(block)) score += 1;
    return { text: block, index, score: score - index * 0.001 };
  });
  const chosen = pickUntilMinChars(scored, minChars, maxChars);
  chosen.sort((left, right) => left.index - right.index);
  const result = chosen.map((item) => item.text).join('\n\n');
  return result.length > maxChars ? result.slice(0, safeEnd(result, maxChars)) : result;
}
