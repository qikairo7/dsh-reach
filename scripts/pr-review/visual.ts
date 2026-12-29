import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import type { FileChange, RenderContext } from './model.ts';
import { cardHeader, escapeHtml, pageDocument, shortSha } from './html.ts';

function catalog(root: string) {
  const files = new Map<string, string | null>();
  function walk(dir: string) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) walk(path);
      if (item.isFile() && item.name.endsWith('.png')) files.set(item.name, files.has(item.name) ? null : path);
    }
  }
  try {
    if (root && lstatSync(root).isDirectory()) walk(root);
  } catch {
    return new Map<string, string | null>();
  }
  return files;
}

function image(files: Map<string, string | null>, name: string) {
  const file = files.get(basename(name.replaceAll(String.fromCharCode(92), '/')));
  if (!file) return;
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > 240000) return;
    const data = readFileSync(file);
    if (data.length >= 24 && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a')
      return 'data:image/png;base64,' + data.toString('base64');
  } catch {
    return;
  }
}

function comparisons({ head, main }: RenderContext) {
  const previous = catalog(main.imagesDir);
  const current = catalog(head.imagesDir);
  const pairs: string[] = [];
  let identical = 0;
  let budget = 1200000;
  for (const ev of head.evidence) {
    const old = main.evidence.filter((item) => item.name === ev.name);
    if (old.length !== 1 || !ev.screenshot || !old[0].screenshot || head.evidence.filter((item) => item.name === ev.name).length !== 1)
      continue;
    const a = image(previous, old[0].screenshot);
    const b = image(current, ev.screenshot);
    if (!a || !b) continue;
    if (a === b) {
      identical++;
      continue;
    }
    if (a.length + b.length > budget || pairs.length >= 4) continue;
    budget -= a.length + b.length;
    const name = escapeHtml(ev.title || ev.name);
    pairs.push(
      `<div class="shot-box"><strong>${name}</strong><div class="shot-compare"><div>合并基点 <code>${shortSha(main.headSha)}</code><img src="${a}" alt="${name} 修改前"></div><div>当前提交 <code>${shortSha(head.headSha)}</code><img src="${b}" alt="${name} 修改后"></div></div></div>`,
    );
  }
  return `<section class="card stack"><h2>界面截图</h2>${pairs.join('') || '<p>没有可以并排展示的差异截图。截图缺失或超出大小限制时，请查看原始验收记录。</p>'}${identical ? '<p class="muted">已省略 ' + identical + ' 组文件内容相同的截图。</p>' : ''}</section>`;
}

function distribution(files: readonly FileChange[]) {
  const counts = new Map<string, number>();
  for (const { filename } of files) {
    const parts = filename.split('/');
    const name = parts.length === 1 ? '根目录' : parts[0] === 'src' && parts.length > 2 ? parts.slice(0, 2).join('/') : parts[0];
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const rows = [...counts].sort((a, b) => b[1] - a[1]);
  if (rows.length <= 1) return '';
  if (rows.length > 8) rows.splice(7, rows.length - 7, ['其他目录', rows.slice(7).reduce((sum, row) => sum + row[1], 0)]);
  return (
    '<section class="card stack"><h2>变更文件分布</h2>' +
    rows
      .map(
        ([name, n]) =>
          `<div class="distribution"><code>${escapeHtml(name)}</code><progress value="${n}" max="${files.length}" aria-label="${escapeHtml(name)}"></progress><span>${n} 个文件</span></div>`,
      )
      .join('') +
    '</section>'
  );
}

function preview(file: FileChange) {
  const rows = file.patch.split('\n').filter((line) => /^[+-]/u.test(line) && !line.startsWith('+++ ') && !line.startsWith('--- '));
  const shown = rows
    .slice(0, 48)
    .map((line) => `<div class="${line.startsWith('+') ? 'add' : 'del'}">${escapeHtml(line.slice(0, 400))}</div>`)
    .join('');
  const note = !shown
    ? '没有可用的文本差异。'
    : rows.length > 48 || rows.some((s) => s.length > 400)
      ? '仅展示部分变更，完整内容见 PR 的文件差异。'
      : '';
  return `<section class="card stack"><div class="row between"><code>${escapeHtml(file.filename)}</code><span>新增 ${file.additions} 行 · 删除 ${file.deletions} 行</span></div>${shown ? '<div class="patch preview">' + shown + '</div>' : ''}${note ? '<p class="muted">' + note + '</p>' : ''}</section>`;
}

export function renderVisual(ctx: RenderContext) {
  const { pr, files, repo } = ctx;
  const ui = files.filter((f) => [f.filename, f.previousFilename].some((path) => path && /^(?:src\/client|assets)\//u.test(path)));
  const content = [
    cardHeader(
      '变更概览',
      ui.length ? '界面与资源变化' : '文件变化',
      ui.length ? '仅并排展示同一场景中内容不同的截图。' : '本次未改动界面源码或静态资源。以下展示提交中的实际文件差异。',
      `<span class="pill">${files.length} 个文件</span>`,
    ),
    ui.length ? comparisons(ctx) : '',
    distribution(files),
    ...(ui.length ? ui : files).slice(0, 6).map(preview),
    (ui.length || files.length) > 6 ? '<p>仅预览前 6 个文件。其余变更请查看代码导览。</p>' : '',
  ].join('');
  return pageDocument('变更概览', pr.title, pr.headSha, pr.baseSha, repo, pr.number, content);
}
