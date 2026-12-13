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

const POWERSHELL_MARKERS = [
  { pattern: /\$env:/u, name: '$env:' },
  { pattern: /\btaskkill(?:\.exe)?\b/iu, name: 'taskkill' },
  { pattern: /(?<![\w/.-])get-[a-z]\w*/iu, name: 'Get- cmdlet' },
  { pattern: /\bOut-String\b/iu, name: 'Out-String' },
  { pattern: /\|\s*Select-Object\b/iu, name: '| Select-Object' },
];

function powershellHint(text) {
  for (const marker of POWERSHELL_MARKERS) {
    if (marker.pattern.test(text)) return marker.name;
  }
  const ticks = (text.match(/`/gu) ?? []).length;
  return /(?<!`)`\s*$/u.test(text) && ticks % 2 === 1 ? '行尾反引号续行' : null;
}

export function checkFenceLanguage({ files, readText }) {
  const problems = [];
  let fences = 0;
  if (files.length === 0) problems.push({ kind: 'fence', message: '清单里没有文档，一项都没扫到' });
  for (const file of files) {
    const source = readText(file);
    if (typeof source !== 'string') {
      problems.push({ kind: 'fence', message: `清单里的文件读不到：${file}` });
      continue;
    }
    for (const block of fencedBlocks(source)) {
      if (block.info !== 'sh') continue;
      fences += 1;
      for (const line of block.lines) {
        if (/^\s*#/u.test(line.text)) continue;
        const hint = powershellHint(line.text);
        if (hint === null) continue;
        problems.push({
          kind: 'fence',
          message: `${file}:${line.number} \`sh\` 围栏里出现 PowerShell 写法（${hint}）：${line.text.trim()}；把围栏语言改成 \`powershell\` 或 \`pwsh\``,
        });
      }
    }
  }
  return { docs: files.length, fences, problems };
}
