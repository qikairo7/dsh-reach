export function embeddedTagBlocks(html, tagName) {
  const source = html.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
  const name = tagName.toLowerCase();
  const blocks = [];
  let cursor = 0;
  while (cursor < source.length) {
    const open = source.indexOf(`<${name}`, cursor);
    if (open === -1) break;
    const attributesStart = open + name.length + 1;
    const boundary = source[attributesStart] ?? '';
    if (boundary !== '>' && boundary !== '/' && boundary.trim() !== '') {
      cursor = attributesStart;
      continue;
    }
    const openEnd = source.indexOf('>', attributesStart);
    if (openEnd === -1) break;
    const closeStart = source.indexOf(`</${name}`, openEnd + 1);
    if (closeStart === -1) break;
    const closeEnd = source.indexOf('>', closeStart + name.length + 2);
    if (closeEnd === -1) break;
    blocks.push({
      attributes: html.slice(attributesStart, openEnd),
      content: html.slice(openEnd + 1, closeStart),
      start: open,
      end: closeEnd + 1,
    });
    cursor = closeEnd + 1;
  }
  return blocks;
}
