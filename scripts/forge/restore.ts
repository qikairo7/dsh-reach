import { arr, idOf, KINDS, REPO, summary, VERSION, type Bundle, type Rec } from './core.ts';
import { writeNewDir } from './io.ts';

function literal(value: unknown) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('[', '&#91;')
    .replaceAll(']', '&#93;')
    .replaceAll('|', '&#124;')
    .replace(/[\r\n]/gu, ' ');
}

export function restore(b: Bundle, archive: Rec, out: string) {
  const files = new Map<string, string>();
  const entries: Rec[] = [];
  const index = [
    '# ' + REPO + ' GitHub 决策档案',
    '采集时间 ' + literal(archive.capturedAt),
    '## 缺项',
    ...arr(archive.gaps, 'gaps').map((g) => '- ' + literal(g)),
    '## 索引',
  ];
  for (const [kind, label, folder, key] of [
    ['pulls', 'PR', 'pulls/pr-', 'pull'],
    ['issues', 'Issue', 'issues/issue-', 'issue'],
    ['discussions', 'Discussion', 'discussions/discussion-', 'discussion'],
  ] as const) {
    for (const item of b[kind]) {
      const file = folder + idOf(item.number, 'number') + '.md';
      const title = label + ' #' + String(item.number) + ' ' + literal(summary(item));
      index.push('- [' + title + '](' + file + ')');
      const parts = ['# ' + title];
      function append(type: string, row: Rec) {
        const pullNumber = kind === 'pulls' ? item.number : null;
        entries.push({
          key: type + ':' + String(row.id),
          kind: type,
          createdAt: row.createdAt ?? row.submittedAt,
          summary: summary(row),
          pullNumber,
          commitSha: row.commitSha ?? item.mergeCommitSha ?? item.headSha ?? null,
          file,
        });
        if (row !== item) parts.push('## ' + type + ' #' + literal(row.id) + ' ' + literal(summary(row)));
        if (type === 'review')
          parts.push('https://github.com/' + REPO + '/pull/' + String(pullNumber) + '#pullrequestreview-' + String(row.id));
        parts.push(
          Object.entries(row)
            .filter(([field, v]) => field !== 'topics' && v != null)
            .map(([field, v]) => '- ' + field + ' ' + literal(v))
            .join('\n'),
        );
      }
      append(key, item);
      for (const c of b.comments) if (c.parentType === key && c.parentNumber === item.number) append('comment', c);
      if (kind === 'pulls') {
        for (const r of b.reviews) if (r.pullNumber === item.number) append('review', r);
        for (const r of b.reviewComments) if (r.pullNumber === item.number) append('reviewComment', r);
      }
      if (kind === 'discussions') {
        const comments = b.discussionComments.filter((c) => c.discussionId === item.id);
        for (const c of comments.filter((x) => x.replyToId === null)) {
          append('discussionComment', c);
          for (const r of comments.filter((x) => x.replyToId === c.id)) append('discussionReply', r);
        }
      }
      files.set(file, parts.join('\n\n') + '\n');
    }
  }
  if (entries.length !== KINDS.reduce((sum, k) => sum + b[k].length, 0)) throw new Error('恢复记录不完整');
  files.set('INDEX.md', index.join('\n\n') + '\n');
  files.set('search-index.json', JSON.stringify({ repository: REPO, version: VERSION, entries }, null, 2) + '\n');
  return writeNewDir(out, files);
}
