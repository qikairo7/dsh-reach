const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})(.*)$/u;

export function fencedBlocks(source) {
  const blocks = [];
  const lines = source.split(/\r?\n/u);
  let open = null;
  lines.forEach((text, index) => {
    const marker = FENCE_MARKER.exec(text);
    if (marker !== null) {
      if (open === null) {
        open = {
          char: marker[1][0],
          length: marker[1].length,
          info: marker[2].trim(),
          start: index + 1,
          end: lines.length,
          closed: false,
          lines: [],
        };
        return;
      }
      if (marker[1][0] === open.char && marker[1].length >= open.length && marker[2].trim() === '') {
        open.end = index + 1;
        open.closed = true;
        blocks.push(open);
        open = null;
        return;
      }
    }
    if (open !== null) open.lines.push({ number: index + 1, text });
  });
  if (open !== null) blocks.push(open);
  return blocks;
}

export function fencedLines(source) {
  const numbers = new Set();
  for (const block of fencedBlocks(source)) {
    for (let number = block.start; number <= block.end; number += 1) numbers.add(number);
  }
  return numbers;
}
