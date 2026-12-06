import { TECHNICAL_MARKERS } from './technical.ts';

function queryTerms(query: unknown): string[] {
  const value = typeof query === 'string' ? query.toLowerCase() : '';
  const terms = value.match(/[a-z0-9]{2,}|[\u4e00-\u9fff]{2}/gu) ?? [];
  return [...new Set(terms)].slice(0, 24);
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

function pickUntilMinChars<Item extends Pickable>(
  items: readonly Item[],
  minChars: number,
  maxChars: number,
): { chosen: Item[]; length: number } {
  const chosen: Item[] = [];
  let length = 0;
  for (const item of [...items].sort((left, right) => right.score - left.score)) {
    if (length >= minChars) break;
    chosen.push(item);
    length += item.text.length;
    if (length >= maxChars) break;
  }
  return { chosen, length };
}

export function summarizeContent(text: unknown, query: string = '', minChars: number = 800, maxChars: number = 1500): string {
  const clean = normalize(text);
  if (clean.length <= maxChars) return clean;

  const sentences = clean
    .split(/(?<=[。！？!?\n])\s*/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
  if (sentences.length === 0) return clean.slice(0, maxChars);

  const terms = queryTerms(query);
  const scored = sentences.map((sentence, index) => ({
    text: sentence,
    index,
    score: sentenceScore(sentence, terms) - index * 0.001,
  }));
  const { chosen } = pickUntilMinChars(scored, minChars, maxChars);
  chosen.sort((left, right) => left.index - right.index);
  const result = chosen.map((item) => item.text).join(' ');
  return result.length > maxChars ? result.slice(0, maxChars) : result;
}

export function summarizeTechnicalContent(text: unknown, query: string = '', minChars: number = 800, maxChars: number = 1500): string {
  const clean = normalize(text);
  if (clean.length <= maxChars) return clean;

  const blocks = clean
    .split(/\n{2,}/u)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
  if (blocks.length === 0) return summarizeContent(clean, query, minChars, maxChars);

  const terms = queryTerms(query);
  const scored = blocks.map((block, index) => {
    let score = sentenceScore(block, terms);
    if (TECHNICAL_MARKERS.test(block)) score += 2;
    if (/^#{1,6}\s/u.test(block)) score += 1;
    return { text: block, index, score: score - index * 0.001 };
  });
  const { chosen, length: pickedLength } = pickUntilMinChars(scored, minChars, maxChars);
  let length = pickedLength;
  const chosenIndexes = new Set(chosen.map((item) => item.index));
  for (const item of scored) {
    if (length >= minChars) break;
    if (chosenIndexes.has(item.index)) continue;
    chosen.push(item);
    length += item.text.length;
  }
  chosen.sort((left, right) => left.index - right.index);
  const result = chosen.map((item) => item.text).join('\n\n');
  return result.length > maxChars ? result.slice(0, maxChars) : result;
}
