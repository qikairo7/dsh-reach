import { escapeHtml, page } from './native-shell.ts';
import type { PageName, Snapshot } from './native-model.ts';

export const names = {
  visual: 'Visual Diff',
  behavior: 'Behavior Diff',
  tour: 'Code Tour',
  collision: 'PR Collision Detector',
} satisfies Record<string, PageName>;

export type PageKey = keyof typeof names;
export type Part = { key: PageKey; index: number; body: string };
export type Volume = { body: string; description?: string };
export const budget = 1_900_000;

export function textPages(value: string, draw: (fragment: string) => string): Volume[] {
  const body = draw(value);
  if (Buffer.byteLength(body) <= budget) return [{ body }];
  const middle = Math.floor(value.length / 2);
  const end = middle + Number(/[\udc00-\udfff]/u.test(value.charAt(middle)));
  if (!end || end === value.length) throw new Error('分卷模板缺少正文空间');
  return [...textPages(value.slice(0, end), draw), ...textPages(value.slice(end), draw)];
}

export function splitPages<T>(items: T[], draw: (items: T[]) => string, divide: (item: T) => Volume[]): Volume[] {
  const result: Volume[] = [];
  if (!items.length) return [{ body: draw(items) }];
  let offset = 0;
  let size = 256;
  while (offset < items.length) {
    const remaining = items.length - offset;
    let count = Math.min(remaining, size);
    let fitted: Volume | undefined;
    let consumed = 0;
    while (true) {
      const body = draw(items.slice(offset, offset + count));
      const bytes = Buffer.byteLength(body);
      if (bytes > budget) {
        if (fitted) break;
        if (count === 1) break;
        count = Math.max(1, Math.floor(((count * budget) / bytes) * 0.95));
        continue;
      }
      fitted = { body };
      consumed = count;
      size = Math.max(1, Math.floor(count * Math.min(4, (0.94 * budget) / bytes)));
      if (bytes > 0.8 * budget || count === remaining || size <= count) break;
      count = Math.min(remaining, size);
    }
    if (fitted) {
      result.push(fitted);
      offset += consumed;
    } else {
      result.push(...divide(items[offset]));
      offset++;
      size = 1;
    }
  }
  return result;
}

export function filePages(s: Snapshot, draw: (piece: Snapshot) => string, kind: PageName = 'Behavior Diff') {
  return splitPages(
    s.files,
    (files) => draw({ ...s, files, total: files.length }),
    (file) => {
      const label = file.previous_filename ? file.previous_filename + ' → ' + file.filename : file.filename;
      return textPages(label, (text) =>
        page(
          s,
          kind,
          '文件路径',
          file.status,
          '<section class="panel"><code style="overflow-wrap:anywhere">' + escapeHtml(text) + '</code></section>',
        ),
      );
    },
  );
}

export function localName(key: PageKey, index: number) {
  return names[key].toLowerCase().replaceAll(' ', '-') + (index === 1 ? '' : '-' + index) + '.html';
}

export function volumes(s: Snapshot, summary: string, sets: Partial<Record<PageKey, Volume[]>>) {
  const parts: Part[] = [];
  const first: Partial<Record<PageKey, string>> = {};
  const contents: string[] = [];
  const entries = new Map<string, number>();
  const root = 'https://github.com/' + s.repo + '/pull/' + s.number + '/artifacts';
  function add(key: PageKey) {
    const pages = sets[key];
    if (!pages?.length) return;
    const kind = names[key];
    const count = pages.length;
    if (count > 1) contents.push('### ' + kind + ' · ' + count + ' 卷', '');
    for (const [offset, page] of pages.entries()) {
      const index = offset + 1;
      let body = page.body;
      if (count > 1) {
        const label = kind + (index > 1 ? ' ' + index : '');
        const description = page.description ? ' · ' + page.description : '';
        const href = localName(key, index);
        contents.push('- ' + (s.local ? '[' + label + '](' + href + ')' : label) + description);
        entries.set(label, contents.length - 1);
        const link = (i: number, text: string) =>
          s.local && i >= 1 && i <= count ? '<a href="./' + localName(key, i) + '">' + text + '</a>' : '';
        const nav =
          '<nav aria-label="分卷" style="display:flex;flex-wrap:wrap;gap:12px;padding:8px 0 12px;font-size:14px;align-items:center;width:100%">' +
          '<a href="' +
          (s.local ? './review-summary.md' : root) +
          '">全部产物</a><span>' +
          kind +
          ' · 第 ' +
          index +
          ' / ' +
          count +
          ' 卷' +
          description +
          '</span>' +
          link(index - 1, '上一卷') +
          link(index + 1, '下一卷') +
          '</nav>';
        body = body
          .replace('</head>', '<meta name="dsh-volume" content="' + index + '/' + count + '"></head>')
          .replace(/<main\b[^>]*>/u, (opening) => opening + nav);
      }
      if (index === 1) first[key] = body;
      else parts.push({ key, index, body });
    }
    if (count > 1) contents.push('');
  }
  add('visual');
  add('behavior');
  add('tour');
  add('collision');
  const result = {
    ...first,
    parts,
    get summary() {
      return contents.length ? [summary, '', '## 分卷目录', '', ...contents].join('\n').trimEnd() : summary;
    },
    bindVolume(key: PageKey, index: number, id: number) {
      if (s.local) return;
      const label = names[key] + (index === 1 ? '' : ' ' + index);
      const position = entries.get(label);
      if (position === undefined) return;
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('分卷编号无效');
      const url = root + '/' + id;
      contents[position] = contents[position].replace('- ' + label, '- [' + label + '](' + url + ')');
      const next = parts.find((part) => part.key === key && part.index === index + 1);
      if (next) next.body = next.body.replace('</nav>', '<a href="' + url + '">上一卷</a></nav>');
    },
  };
  return result;
}
