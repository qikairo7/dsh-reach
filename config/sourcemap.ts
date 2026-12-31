import { SourceMap } from 'node:module';

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const CHAR_INDEX = new Map([...CHARS].map((char, index) => [char, index]));

function decodeValue(text: string, cursor: { offset: number }): number {
  let result = 0;
  let shift = 0;
  let continuation = 0;
  do {
    const char = text[cursor.offset++];
    const digit = CHAR_INDEX.get(char);
    if (digit === undefined)
      throw new Error(
        `invalid base64 VLQ character ${JSON.stringify(char)} at ${cursor.offset - 1} of ${JSON.stringify(text.slice(0, 80))}`,
      );
    continuation = digit & 32;
    result += (digit & 31) * 2 ** shift;
    shift += 5;
  } while (continuation !== 0);
  const negative = result % 2 === 1;
  const value = Math.floor(result / 2);
  return negative ? -value : value;
}

function encodeValue(value: number): string {
  let remaining = value < 0 ? -value * 2 + 1 : value * 2;
  let out = '';
  do {
    let digit = remaining % 32;
    remaining = Math.floor(remaining / 32);
    if (remaining > 0) digit += 32;
    out += CHARS[digit];
  } while (remaining > 0);
  return out;
}

export function filterSourceMapToProject<T extends { sources: string[]; mappings: string }>(
  map: T,
  keep: (source: string) => boolean,
  generatedCode = '',
): T {
  const generatedLines = generatedCode.split(/\r?\n/u);
  let keptSources = map.sources.map((source, index) => (keep(source) ? index : -1)).filter((index) => index >= 0);
  for (let pass = 0; pass < 3; pass++) {
    const remapped = encodeForIndices(map, keptSources);
    const tracer = new SourceMap({
      ...remapped,
      version: 3,
      file: 'client.js',
      names: [],
      sourceRoot: '',
      sourcesContent: [],
    });
    const anchored = new Set<string>();
    for (let line = 0; line < generatedLines.length; line++) {
      const text = generatedLines[line] as string;
      const first = /\S/u.exec(text);
      if (first === null || text.trimStart().startsWith('//#')) continue;
      const entry = tracer.findEntry(line, first.index);
      if ('originalSource' in entry && entry.generatedLine === line && typeof entry.originalSource === 'string')
        anchored.add(entry.originalSource);
    }
    const nextKept = keptSources.filter((_, position) => anchored.has(remapped.sources[position] as string));
    if (nextKept.length === keptSources.length) return remapped as T;
    keptSources = nextKept;
  }
  return encodeForIndices(map, keptSources) as T;
}

function encodeForIndices<T extends { sources: string[]; mappings: string }>(map: T, keptIndices: number[]) {
  const remap = new Map<number, number>();
  const nextSources: string[] = [];
  for (const sourceIndex of [...keptIndices].sort((left, right) => left - right)) {
    if (sourceIndex < 0 || remap.has(sourceIndex)) continue;
    remap.set(sourceIndex, nextSources.length);
    nextSources.push(map.sources[sourceIndex]);
  }
  let inputSourceIndex = 0;
  let inputLine = 0;
  let inputColumn = 0;
  let lastSource = 0;
  let lastLine = 0;
  let lastColumn = 0;
  const lines: string[] = [];
  for (const rawLine of map.mappings.split(';')) {
    let lastGenerated = 0;
    const cursor = { offset: 0 };
    const encodedSegments: string[] = [];
    let lastMapped = false;
    while (cursor.offset < rawLine.length) {
      if (rawLine[cursor.offset] === ',') {
        cursor.offset++;
        continue;
      }
      const generatedColumn = lastGenerated + decodeValue(rawLine, cursor);
      const colField = encodeValue(generatedColumn - lastGenerated);
      lastGenerated = generatedColumn;
      if (cursor.offset < rawLine.length && rawLine[cursor.offset] !== ',') {
        const sourceDelta = decodeValue(rawLine, cursor);
        const lineDelta = decodeValue(rawLine, cursor);
        const columnDelta = decodeValue(rawLine, cursor);
        if (cursor.offset < rawLine.length && rawLine[cursor.offset] !== ',') decodeValue(rawLine, cursor);
        inputSourceIndex += sourceDelta;
        inputLine += lineDelta;
        inputColumn += columnDelta;
        const target = remap.get(inputSourceIndex);
        if (target !== undefined) {
          encodedSegments.push(
            colField + encodeValue(target - lastSource) + encodeValue(inputLine - lastLine) + encodeValue(inputColumn - lastColumn),
          );
          lastSource = target;
          lastLine = inputLine;
          lastColumn = inputColumn;
          lastMapped = true;
          continue;
        }
      }
      if (lastMapped) encodedSegments.push(colField);
      lastMapped = false;
    }
    lines.push(encodedSegments.join(','));
  }
  return { ...map, sources: nextSources, mappings: lines.join(';') };
}
