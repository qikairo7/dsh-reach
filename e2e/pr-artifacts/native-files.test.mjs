import assert from 'node:assert/strict';
import test from 'node:test';
import { tourVolumes } from '../../scripts/pr-artifacts/native-tour.ts';
import { completeSnapshot, completeSources, treeFiles } from '../../scripts/pr-artifacts/native-files.ts';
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
  const moved = completeSnapshot({ files, total: 3001, base, sha: head }, read);
  assert.deepEqual(moved.files, s.files);
  const extra = (path) => {
    const data = read(path);
    if (data.sha === head) data.tree.push(tree('extra.ts', sha('9'), 'blob'));
    return data;
  };
  assert.throws(() => completeSnapshot({ files, total: 3001, base, sha: head }, extra), /未覆盖/u);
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

test('large renamed files keep the full old and new text in successive volumes without a name from the network becoming an endpoint', () => {
  const name = 'a?ref=tag#file.ts';
  const first = '旧行\n'.repeat(5500),
    second = '新行\n'.repeat(5500) + '首' + '汉😀'.repeat(305000) + '尾\n';
  const file = { filename: 'src/' + name, previous_filename: 'old.ts', status: 'renamed', additions: 5501, deletions: 5500 };
  const snapshot = {
    repo: 'test/repo',
    number: 41,
    files: [file],
    total: 1,
    base,
    sha: head,
    runId: 1,
    attempt: 1,
    body: '',
    title: '',
    target: 'main',
  };
  const replies = new Map([['compare/' + base + '...' + head + '?per_page=1', { merge_base_commit: { sha: common } }]]);
  for (const [id, children] of [
    [common, [tree('old.ts', sha('1'), 'blob')]],
    [head, [tree('src', sub)]],
    [sub, [tree(name, sha('2'), 'blob')]],
  ]) {
    replies.set('git/trees/' + id, { sha: id, tree: children, truncated: false });
  }
  for (const [digit, text] of [
    ['1', first],
    ['2', second],
  ]) {
    replies.set('git/blobs/' + sha(digit), {
      sha: sha(digit),
      size: Buffer.byteLength(text),
      encoding: 'base64',
      content: Buffer.from(text).toString('base64'),
    });
  }
  const fetch = (path) => {
    assert.ok(replies.has(path));
    return replies.get(path);
  };
  const restored = completeSources(snapshot, fetch);
  const parts = tourVolumes(restored);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => Buffer.byteLength(p.body) <= 1_900_000 && p.body.includes('共同基线') && !p.body.includes('\ufffd')));
  const rows = parts
    .flatMap((p) => [...p.body.matchAll(/<span class="diff-line diff-\w+">([\s\S]*?)<\/span>/gu)].map((m) => m[1]))
    .join('');
  assert.ok(rows === '-旧行\n'.repeat(5500) + '+新行\n'.repeat(5500) + '+首' + '汉😀'.repeat(305000) + '尾\n');
  assert.ok(parts[0].body.includes('/blob/' + common + '/old.ts'));
  assert.equal(completeSources({ ...snapshot, local: true }, () => assert.fail()).files[0], file);
  const last = replies.get('git/blobs/' + sha('2'));
  last.size++;
  assert.throws(() => completeSources(snapshot, fetch), /文件内容不完整/u);
});
