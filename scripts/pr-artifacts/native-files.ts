import { diff } from 'node:util';
import type { ChangedFile, ReadApi, Snapshot } from './native-model.ts';

type Entry = { sha: string; mode: string; directory: boolean };
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function oid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{40}$/u.test(value);
}

function compareTrees(read: ReadApi, base: string, head: string) {
  if (!oid(base) || !oid(head)) throw new Error('无效的比较范围');
  const comparison = read('compare/' + base + '...' + head + '?per_page=1');
  if (!record(comparison) || !record(comparison.merge_base_commit) || !oid(comparison.merge_base_commit.sha))
    throw new Error('无法核对共同基线');
  const cache = new Map<string, Map<string, Entry>>();
  function entries(sha?: string) {
    if (!sha) return new Map<string, Entry>();
    const existing = cache.get(sha);
    if (existing) return existing;
    const response = read('git/trees/' + sha);
    if (!record(response) || response.sha !== sha || response.truncated !== false || !Array.isArray(response.tree))
      throw new Error('无法核对完整 Git 目录');
    const result = new Map<string, Entry>();
    for (const node of response.tree) {
      if (
        !record(node) ||
        !oid(node.sha) ||
        typeof node.mode !== 'string' ||
        typeof node.path !== 'string' ||
        !node.path ||
        node.path.includes('/') ||
        node.path === '.' ||
        node.path === '..' ||
        result.has(node.path) ||
        !['tree', 'blob', 'commit'].some((type) => type === node.type)
      )
        throw new Error('无效的 Git 目录项');
      result.set(node.path, { sha: node.sha, mode: node.mode, directory: node.type === 'tree' });
    }
    cache.set(sha, result);
    return result;
  }
  return { entries, common: comparison.merge_base_commit.sha };
}

export function treeFiles(read: ReadApi, base: string, head: string): ChangedFile[] {
  const { entries, common } = compareTrees(read, base, head);
  const changes: ChangedFile[] = [];
  function walk(prefix: string, left?: string, right?: string) {
    const before = entries(left),
      after = entries(right);
    for (const name of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(name),
        b = after.get(name);
      if (a && b && a.sha === b.sha && a.mode === b.mode) continue;
      const path = prefix + name;
      if (a?.directory || b?.directory) walk(path + '/', a?.directory ? a.sha : undefined, b?.directory ? b.sha : undefined);
      const oldFile = a && !a.directory,
        newFile = b && !b.directory;
      if (oldFile || newFile)
        changes.push({
          filename: path,
          status: !oldFile ? 'added' : !newFile ? 'removed' : 'modified',
          additions: 0,
          deletions: 0,
          countsKnown: false,
        });
    }
  }
  walk('', common, head);
  return changes.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
}

export function coversChanges(files: readonly ChangedFile[], expected: number) {
  if (files.length < expected || new Set(files.map((file) => file.filename)).size !== files.length) return false;
  const extra = files.length - expected;
  if (extra === 0) return true;
  let added = 0;
  let removed = 0;
  for (const file of files) {
    if (file.countsKnown !== false) continue;
    if (file.status === 'added') added++;
    if (file.status === 'removed') removed++;
  }
  return extra <= Math.min(added, removed);
}

export function completeSnapshot(s: Snapshot, read: ReadApi): Snapshot {
  if (s.files.length === s.total) return s;
  if (s.total <= 3000 || s.files.length !== 3000) throw new Error('变更文件清单不完整');
  const known = new Set(s.files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename])));
  const remainder = treeFiles(read, s.base, s.sha).filter((file) => !known.has(file.filename));
  const files = [...s.files, ...remainder];
  if (!coversChanges(files, s.total)) throw new Error('Git 目录未覆盖全部变更或路径数与变更不符');
  return { ...s, files, total: files.length };
}

function needsSource(file: ChangedFile) {
  if (file.countsKnown === false) return true;
  if (!file.additions && !file.deletions) return false;
  if (!file.patch) return true;
  let added = 0,
    removed = 0;
  for (const line of file.patch.split('\n')) {
    if (line.startsWith('+')) added++;
    if (line.startsWith('-')) removed++;
  }
  return added !== file.additions || removed !== file.deletions;
}

function compareText(before: string, after: string) {
  const rows = (text: string) => text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const left = rows(before),
    right = rows(after);
  const line = (sign: string, text: string) => sign + text + (text.endsWith('\n') ? '' : '\n\\ No newline at end of file\n');
  if (left.length + right.length <= 5000 && left.length && right.length) {
    return {
      kind: 'lines',
      text: diff(left, right)
        .map(([op, text]) => line(op === 1 ? '-' : op === -1 ? '+' : ' ', text))
        .join(''),
    };
  }
  return { kind: 'files', text: left.map((text) => line('-', text)).join('') + right.map((text) => line('+', text)).join('') };
}

export function completeSources(s: Snapshot, read: ReadApi): Snapshot {
  if (s.local || !s.files.some(needsSource)) return s;
  const { entries, common } = compareTrees(read, s.base, s.sha);
  function source(revision: string, path: string) {
    let id = revision;
    const segments = path.split('/');
    for (const [index, segment] of segments.entries()) {
      const node = entries(id).get(segment);
      const directory = index < segments.length - 1;
      if (!node || node.directory !== directory) throw new Error('无法核对文件路径');
      if (node.mode === '160000') return 'Subproject commit ' + node.sha + '\n';
      id = node.sha;
    }
    const blob = read('git/blobs/' + id);
    if (!record(blob) || blob.sha !== id || blob.encoding !== 'base64' || typeof blob.content !== 'string')
      throw new Error('无法核对文件内容');
    const encoded = blob.content.replaceAll('\n', '').replaceAll('\r', '');
    const data = Buffer.from(encoded, 'base64');
    if (data.length !== blob.size || data.toString('base64') !== encoded) throw new Error('文件内容不完整');
    const value = data.toString('utf8');
    return value.includes('\0') || !data.equals(Buffer.from(value, 'utf8')) ? undefined : value;
  }
  const files = s.files.map((file) => {
    if (!needsSource(file)) return file;
    const before = file.status === 'added' ? '' : source(common, file.previous_filename ?? file.filename);
    const after = file.status === 'removed' ? '' : source(s.sha, file.filename);
    if (before === undefined || after === undefined) return { ...file, patch: undefined };
    const result = compareText(before, after);
    return { ...file, patch: undefined, comparison: { base: common, text: result.text, paired: result.kind === 'files' } };
  });
  return { ...s, files };
}
