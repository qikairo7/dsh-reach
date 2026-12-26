import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { Marked, Parser, TextRenderer } from 'marked';
import { gfmHeadingId } from 'marked-gfm-heading-id';

const root = resolve(import.meta.dirname, '..');
const output = resolve('tmp/docs-preview');
const files = [
  'README.md',
  'README.en.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
  '.github/SECURITY.md',
  ...globSync('docs/**/*.md', { cwd: root }),
];
const pages = new Set(files.map((file) => resolve(root, file)));
const styles = readFileSync(join(root, 'docs/typography.css'), 'utf8');
const html = (file: string) => file.replace(/\.md$/u, '.html');

for (const file of files) {
  const source = resolve(root, file);
  const target = join(output, html(file));
  const lang = file.endsWith('.en.md') ? 'en' : 'zh-CN';
  let heading: string | undefined;
  const headingOffset = file === 'CONTRIBUTING.md' ? 2 : 0;
  const markdown = new Marked(gfmHeadingId(), {
    renderer: {
      html({ raw }) {
        const alias = /^<a name="([\p{L}\p{N}：_-]+)">$/u.exec(raw);
        return alias ? `<span id="${alias[1]}"></span>` : '';
      },
      image(token) {
        if (/^(?:https?:)?\/\//iu.test(token.href)) return this.parser.parseInline(token.tokens);
        return false;
      },
    },
    walkTokens(token) {
      if (token.type === 'heading') token.depth = Math.max(1, token.depth - headingOffset);
      if (token.type === 'heading' && token.depth === 1 && token.tokens && heading === undefined)
        heading = new Parser().parseInline(token.tokens, new TextRenderer());
      if (token.type !== 'link' && token.type !== 'image') return;
      if (/^(?:#|https?:\/\/|mailto:)/iu.test(token.href)) return;
      if (/^(?:[\\/]|[a-z][\w+.-]*:)/iu.test(token.href)) throw new Error(`Unsupported link in ${file}`);
      const path = token.href.replace(/[?#].*$/u, '');
      const suffix = token.href.slice(path.length);
      const absolute = resolve(dirname(source), path);
      if (relative(root, absolute).startsWith('..')) throw new Error(`Link outside repository in ${file}`);
      token.href = pages.has(absolute) ? html(path) + suffix : relative(dirname(target), absolute).replaceAll('\\', '/') + suffix;
    },
  });
  const body = markdown.parse(readFileSync(source, 'utf8'), { async: false });
  const title = (heading ?? 'DSH-Reach').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(
    target,
    `<!doctype html>
<html lang="${lang}">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' file:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>${styles}</style>
<main>${body}</main>
</html>\n`,
  );
}
console.log(`Generated ${pages.size} pages in tmp/docs-preview/. Open README.html to start.`);
