import assert from 'node:assert/strict';
import test from 'node:test';
import { completeSnapshot, treeFiles } from '../../scripts/pr-artifacts/native-files.ts';
const sha = (value) => value.repeat(40);
const base = sha('a'),
  head = sha('b'),
  common = sha('c'),
  sub = sha('d'),
  same = sha('e');
const tree = (path, oid, type = 'tree') => ({ path, sha: oid, type, mode: type === 'tree' ? '040000' : '100644' });
const read = (path) => {
  if (path === 'compare/' + base + '...' + head + '?per_page=1') return { merge_base_commit: { sha: common } };
  const hash = path.split('/').at(-1);
  assert.ok(![same, base].includes(hash), 'unchanged directories and advanced target are never read');
  const rows = {
    [common]: [tree('docs', same), tree('old', sha('1'), 'blob')],
    [head]: [tree('docs', same), tree('src', sub)],
    [sub]: [tree('client', sha('f'))],
    [sha('f')]: [tree('view.ts', sha('0'), 'blob')],
  };
  return { truncated: false, sha: hash, tree: rows[hash] };
};
test('files beyond the REST PR limit are restored relative to the merge base, without copying unchanged trees', () => {
  const files = Array.from({ length: 3000 }, (_, i) => ({ filename: 'docs/' + i + '.md' }));
  const s = completeSnapshot({ files, total: 3002, base, sha: head }, read);
  assert.equal(s.total, 3002);
  assert.deepEqual(
    s.files.slice(-2).map((f) => [f.filename, f.status, f.countsKnown]),
    [
      ['old', 'removed', false],
      ['src/client/view.ts', 'added', false],
    ],
  );
  assert.throws(() => treeFiles((path) => ({ ...read(path), truncated: true }), base, head), /目录/u);
  assert.throws(() => completeSnapshot({ files, total: 3003, base, sha: head }, read), /未覆盖/u);
  assert.throws(() => completeSnapshot({ files: [], total: 1, base, sha: head }, read), /不完整/u);
});
