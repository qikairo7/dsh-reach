import type { ChangedFile, ReadApi, Snapshot } from './native-model.ts';

type Entry = { sha: string; mode: string; directory: boolean };
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function oid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{40}$/u.test(value);
}

export function treeFiles(read: ReadApi, base: string, head: string): ChangedFile[] {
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
  walk('', comparison.merge_base_commit.sha, head);
  return changes.sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
}

export function completeSnapshot(s: Snapshot, read: ReadApi): Snapshot {
  if (s.files.length === s.total) return s;
  if (s.total <= 3000 || s.files.length !== 3000) throw new Error('变更文件清单不完整');
  const known = new Set(s.files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename])));
  const remainder = treeFiles(read, s.base, s.sha).filter((file) => !known.has(file.filename));
  const files = [...s.files, ...remainder];
  if (files.length < s.total) throw new Error('Git 目录未覆盖全部变更');
  return { ...s, files, total: files.length };
}
