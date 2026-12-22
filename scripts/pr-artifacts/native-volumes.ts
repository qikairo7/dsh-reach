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
export const pageSizes = [budget, 950_000, 475_000, 237_500, 118_750, 59_375, 32_768];

export function textPages(value: string, draw: (fragment: string) => string, capacity = budget): Volume[] {
  const body = draw(value);
  if (Buffer.byteLength(body) <= capacity) return [{ body }];
  const middle = Math.floor(value.length / 2);
  let end = middle + Number(/[\udc00-\udfff]/u.test(value.charAt(middle)));
  const amp = value.lastIndexOf('&', end);
  if (amp > 0 && end - amp < 6 && /^&#\d{1,3};/u.test(value.slice(amp, amp + 6)) && !value.slice(amp, end).includes(';')) end = amp;
  if (!end || end === value.length) throw new Error('分卷模板缺少正文空间');
  return [...textPages(value.slice(0, end), draw, capacity), ...textPages(value.slice(end), draw, capacity)];
}

export function splitPages<T>(
  items: T[],
  draw: (items: T[]) => string,
  divide: (item: T) => Volume[],
  measure: (body: string) => number = Buffer.byteLength,
  capacity = budget,
): Volume[] {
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
      const bytes = measure(body);
      if (bytes > capacity) {
        if (fitted) break;
        if (count === 1) break;
        count = Math.max(1, Math.floor(((count * capacity) / bytes) * 0.95));
        continue;
      }
      fitted = { body };
      consumed = count;
      size = Math.max(1, Math.floor(count * Math.min(4, (0.94 * capacity) / bytes)));
      if (bytes > 0.8 * capacity || count === remaining || size <= count) break;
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
      return textPages(
        label,
        (text) =>
          page(
            s,
            kind,
            '文件路径',
            file.status,
            '<section class="panel"><code style="overflow-wrap:anywhere">' + escapeHtml(text) + '</code></section>',
          ),
        s.pageBytes,
      );
    },
    undefined,
    s.pageBytes,
  );
}

export function localName(key: PageKey, index: number) {
  return names[key].toLowerCase().replaceAll(' ', '-') + (index === 1 ? '' : '-' + index) + '.html';
}

type Review = { full: string; core: string; details: string };
type Supplement = { index: number; body: string };

function markdownPages(text: string, capacity: number) {
  const pages: Volume[] = [];
  let body = '';
  let bytes = 0;
  for (const line of text.match(/[^\n]*\n|[^\n]+$/gu) ?? []) {
    for (const piece of textPages(line, (chunk) => chunk, capacity)) {
      const size = Buffer.byteLength(piece.body);
      if (bytes + size > capacity && body.trim() && piece.body.trim()) {
        pages.push({ body });
        body = '';
        bytes = 0;
      }
      body += piece.body;
      bytes += size;
    }
  }
  if (body) pages.push({ body });
  return pages;
}

function paginateSummary(s: Snapshot, review: Review, contents: string[], links: Map<number, string>) {
  const capacity = s.pageBytes ?? budget;
  const directory = contents.length ? ['## 分卷目录', '', ...contents].join('\n').trimEnd() : '';
  const full = directory ? review.full + '\n\n' + directory : review.full;
  const supplements: Supplement[] = [];
  if (Buffer.byteLength(full) <= capacity) return { summary: full, supplements };
  const keepDirectory = Buffer.byteLength(review.core) + Buffer.byteLength(directory) <= capacity;
  const pages = markdownPages(keepDirectory ? review.details : review.details + '\n\n' + directory, capacity);
  const count = pages.length + 1;
  const index = [review.core, '', '## 分卷目录', '', '### Review Summary · ' + count + ' 卷', ''];
  const root = s.local ? 'review-summary.md' : 'https://github.com/' + s.repo + '/pull/' + s.number + '/artifacts';
  const href = (i: number) => (s.local ? 'review-summary-' + i + '.md' : links.get(i));
  for (const [offset, part] of pages.entries()) {
    const number = offset + 2;
    const label = 'Review Summary ' + number;
    const link = href(number);
    index.push('- ' + (link ? '[' + label + '](' + link + ')' : label));
    const nav = ['[全部产物](' + root + ')', '第 ' + number + ' / ' + count + ' 卷'];
    if (!s.local) nav.push(`[第 ${s.attempt} 次检查](https://github.com/${s.repo}/actions/runs/${s.runId}/attempts/${s.attempt})`);
    if (s.local && number > 2) nav.push('[上一卷](' + href(number - 1) + ')');
    if (s.local && number < count) nav.push('[下一卷](' + href(number + 1) + ')');
    const header = ['# Review Summary', '', nav.join(' · '), '', '- 基线 ' + s.base + ' → 提交 ' + s.sha, ''];
    supplements.push({ index: number, body: [...header, part.body].join('\n') });
  }
  if (keepDirectory && directory) index.push('', contents.join('\n').trimEnd());
  return { summary: index.join('\n'), supplements };
}

export function volumes(
  s: Snapshot,
  input: string | ((urls: ReadonlyMap<string, string>) => Review),
  sets: Partial<Record<PageKey, Volume[]>>,
) {
  const urls = new Map<string, string>();
  const review = () => (typeof input === 'string' ? { full: input, core: '# Review Summary', details: input } : input(urls));
  const links = new Map<number, string>();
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
    if (s.local && count === 1) urls.set(kind, localName(key, 1));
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
      return paginateSummary(s, review(), contents, links).summary;
    },
    get supplements() {
      return paginateSummary(s, review(), contents, links).supplements;
    },
    bindSummary(index: number, id: number) {
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('分卷编号无效');
      links.set(index, root + '/' + id);
    },
    bindVolume(key: PageKey, index: number, id: number) {
      if (s.local) return;
      const label = names[key] + (index === 1 ? '' : ' ' + index);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('分卷编号无效');
      const url = root + '/' + id;
      const position = entries.get(label);
      if (position === undefined) {
        if (index === 1) urls.set(names[key], url);
        return;
      }
      contents[position] = contents[position].replace('- ' + label, '- [' + label + '](' + url + ')');
      const next = parts.find((part) => part.key === key && part.index === index + 1);
      if (next) next.body = next.body.replace('</nav>', '<a href="' + url + '">上一卷</a></nav>');
    },
  };
  return result;
}
