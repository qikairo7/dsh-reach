import { htmlToMarkdown } from './cleanConvert.ts';
import { attribute, headingLevel, HTML_TAG } from './cleanHtml.ts';
import { headingAnchor, headingLink } from './cleanSections.ts';
import { documentTarget } from './turn.ts';

export function sectionOverview(html: string, section: string, url: string, limit: number) {
  const level = Number(/^<h([1-5])\b/iu.exec(section)?.[1]);
  if (!level || !documentTarget(url)?.id) return undefined;
  const links = new Map<string, string>();
  let intro = -1;
  for (const match of section.matchAll(HTML_TAG)) {
    if (match[1] || headingLevel(match[2].toLowerCase()) !== level + 1) continue;
    if (links.size >= 64) return undefined;
    const offset = match.index + match[0].length;
    const heading = /^([\s\S]*?)<\/h([1-6])\s*>/iu.exec(section.slice(offset, offset + 768));
    if (!heading || Number(heading[2]) !== level + 1) return undefined;
    const id = attribute(match[3], 'id') ?? headingAnchor(heading[1]);
    if (!id || links.has(id)) return undefined;
    const line = headingLink(url, id, heading[1]);
    if (!line) return undefined;
    links.set(id, `- [${line.label}](${line.href})`);
    if (intro < 0) intro = match.index;
  }
  if (links.size < 2) return undefined;
  const seen = new Set<string>();
  for (const match of html.matchAll(HTML_TAG)) {
    const id = !match[1] && attribute(match[3], 'id');
    if (!id || !links.has(id)) continue;
    if (seen.has(id)) return undefined;
    seen.add(id);
  }
  if (seen.size !== links.size) return undefined;
  const overview = htmlToMarkdown(section.slice(0, intro), url, limit) + '\n\n' + [...links.values()].join('\n');
  return overview.length <= Math.min(8192, limit) ? overview : undefined;
}
