export function passageTokens(text: string) {
  return text.toLowerCase().matchAll(/(?:[a-z]*\d[a-z0-9]*(?:[._-][a-z0-9]+)*|[a-z0-9]{2,})|(?=([\u4e00-\u9fff]{2}))/gu);
}

export function scorePassages(passages: readonly string[], terms: readonly string[], baseScore: (text: string) => number = () => 0) {
  const vocabulary = new Set(terms);
  const documents = new Map<string, number>();
  const indexed = passages.map((text, index) => {
    const counts = new Map<string, number>();
    let length = 0;
    for (const token of passageTokens(text)) {
      const term = token[1] ?? token[0];
      length++;
      if (!vocabulary.has(term)) continue;
      if (!counts.has(term)) documents.set(term, (documents.get(term) ?? 0) + 1);
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
    return { text, index, counts, length: Math.max(1, length) };
  });
  const mean = indexed.reduce((sum, item) => sum + item.length, 0) / indexed.length;
  const k1 = 1.2;
  const b = 0.75;
  return indexed.map(({ text, index, length, counts }) => {
    let score = baseScore(text);
    for (const [term, frequency] of counts) {
      const found = documents.get(term) ?? 0;
      const idf = Math.log(1 + (indexed.length - found + 0.5) / (found + 0.5));
      score += (idf * frequency * (k1 + 1)) / (frequency + k1 * (1 - b + (b * length) / mean));
    }
    return { text, index, score };
  });
}
