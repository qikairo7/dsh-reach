import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'e2e';

const cli = resolve(import.meta.dirname, '../scripts/forge-archive.ts');
const sha = (ch: string) => ch.repeat(40);
const at = '2026-01-02T03:04:05Z';

function fixture() {
  return {
    pulls: [
      {
        id: 101,
        number: 1,
        title: '决定：采用安全出网策略',
        body: '保留策略正文 https://private-user-images.githubusercontent.com/u/1.png?sig=secret',
        state: 'closed',
        draft: false,
        user: { login: 'alice' },
        author_association: 'OWNER',
        labels: [{ name: 'decision' }],
        comments: 1,
        created_at: at,
        updated_at: at,
        closed_at: at,
        merged_at: at,
        merge_commit_sha: sha('a'),
        head: { sha: sha('b'), ref: 'feat/x' },
        base: { sha: sha('c'), ref: 'main' },
        html_url: 'https://github.com/qikairo7/dsh-reach/pull/1',
      },
    ],
    issues: [
      {
        id: 202,
        number: 2,
        title: '记录：不支持私有网络回退',
        body: '原因说明',
        state: 'closed',
        user: { login: 'bob' },
        created_at: at,
        updated_at: at,
        closed_at: at,
        labels: [],
        comments: 1,
        html_url: 'https://github.com/qikairo7/dsh-reach/issues/2',
      },
    ],
    issueComments: [
      {
        id: 301,
        issue_url: 'https://api.github.com/repos/qikairo7/dsh-reach/issues/1',
        user: { login: 'carol' },
        body: '同意该决策 ghp_123456789012345678901234',
        created_at: at,
        updated_at: at,
      },
      {
        id: 302,
        issue_url: 'https://api.github.com/repos/qikairo7/dsh-reach/issues/2',
        user: { login: 'bob' },
        body: '补充边界',
        created_at: at,
        updated_at: at,
      },
    ],
    reviews: [
      {
        id: 401,
        pull_number: 1,
        user: { login: 'dave' },
        state: 'APPROVED',
        body: 'LGTM',
        commit_id: sha('b'),
        submitted_at: at,
        html_url: 'https://github.com/qikairo7/dsh-reach/pull/1#pullrequestreview-401',
      },
    ],
    reviewComments: [
      {
        id: 501,
        pull_request_url: 'https://api.github.com/repos/qikairo7/dsh-reach/pulls/1',
        pull_request_review_id: 401,
        in_reply_to_id: null,
        user: { login: 'dave' },
        body: '检查超时\n![外部图片](https://example.invalid/tracker)',
        path: 'src/routes.ts',
        line: 12,
        original_line: 9,
        side: 'RIGHT',
        commit_id: sha('b'),
        original_commit_id: sha('a'),
        created_at: at,
        updated_at: at,
      },
    ],
    discussions: [
      {
        id: 'D_1',
        number: 3,
        title: '路线图讨论',
        body: '长期维护方向',
        closed: false,
        url: 'https://github.com/qikairo7/dsh-reach/discussions/3',
        author: { login: 'alice' },
        authorAssociation: 'OWNER',
        category: { id: 'C1', name: 'Ideas' },
        labels: { nodes: [{ name: 'roadmap' }], pageInfo: { hasNextPage: false } },
        createdAt: at,
        updatedAt: at,
        closedAt: null,
        comments: {
          totalCount: 1,
          nodes: [
            {
              id: 'DC_1',
              body: '顶层意见',
              createdAt: at,
              updatedAt: at,
              url: 'https://github.com/qikairo7/dsh-reach/discussions/3#discussioncomment-1',
              author: { login: 'erin' },
              replies: {
                totalCount: 1,
                nodes: [
                  {
                    id: 'DC_2',
                    body: '回复意见',
                    createdAt: at,
                    updatedAt: at,
                    url: 'https://github.com/qikairo7/dsh-reach/discussions/3#discussioncomment-2',
                    author: { login: 'alice' },
                    replyTo: { id: 'DC_1' },
                  },
                ],
              },
            },
          ],
        },
      },
    ],
  };
}

function run(args: string[], mockGh?: string) {
  const command = mockGh ? ['--import', pathToFileURL(mockGh).href, cli, ...args, '--gh', mockGh] : [cli, ...args];
  const result = spawnSync(process.execPath, command, { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status === null) throw new Error('Archive CLI terminated by ' + result.signal);
  return result;
}

function rejected(args: string[], reason: RegExp, mockGh?: string) {
  const result = run(args, mockGh);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, reason);
}

function withTemp(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-archive-test-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeMockGh(dir: string, spec: object) {
  const specPath = join(dir, 'gh-fixture.json');
  const script = join(dir, 'mock-gh.mjs');
  writeFileSync(specPath, JSON.stringify(spec));
  writeFileSync(
    script,
    `
    import cp from 'node:child_process';
    import { readFileSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { fileURLToPath } from 'node:url';
    const spec = JSON.parse(readFileSync(${JSON.stringify(specPath)}, 'utf8'));
    const script = fileURLToPath(import.meta.url);
    if (process.argv[1] === script) {
      const args = process.argv.slice(2);
      const cursor = args.find(a => a.startsWith('cursor='))?.slice(7) ?? '';
      const query = args.find(a => a.startsWith('query=')) ?? '';
      const kind = query.includes('repository(') ? 'list' : query.includes('... on DiscussionComment') ? 'replies' : 'comments';
      const step = spec.gqlPages[kind][cursor];
      if (step.exitCode) process.exit(step.exitCode);
      process.stdout.write(JSON.stringify(step.body));
    } else {
      const spawn = cp.spawnSync;
      cp.spawnSync = (command, [target, ...args], options) => {
        if (command !== process.execPath || target !== script || args[0] !== 'api') throw new Error('Unexpected gh command');
        if (args[1] === 'graphql') return spawn(command, [target, ...args], options);
        if (!args.includes('--paginate') || !args.includes('--slurp')) throw new Error('Missing pagination flags');
        const pages = spec.rest[args.find(a => a.startsWith('/'))];
        if (!pages) throw new Error('Unexpected endpoint');
        return { status: 0, stdout: JSON.stringify(pages) };
      };
      syncBuiltinESMExports();
    }
    `,
  );
  chmodSync(script, 0o755);
  return script;
}

function conn(nodes: unknown[], hasNextPage = false, endCursor: string | null = null, totalCount = nodes.length) {
  return { totalCount, pageInfo: { hasNextPage, endCursor }, nodes };
}

test.describe('GitHub 决策档案离线验收', { platforms: ['node'], tags: ['forge', 'smoke'] }, () => {
  test('预载数据生成单文件 sha256 JSON，脱敏、校验并恢复可检索记录', () => {
    withTemp((dir) => {
      const from = join(dir, 'input.json');
      const archive = join(dir, 'archive.json');
      const restored = join(dir, 'restored');
      writeFileSync(from, JSON.stringify(fixture()));
      const cap = run(['capture', '--from', from, '--out', archive]);
      assert.equal(cap.status, 0, cap.stderr);
      assert.ok(statSync(archive).isFile());
      const raw = readFileSync(archive, 'utf8');
      assert.ok(!raw.includes('ghp_123456789012345678901234') && !raw.includes('sig=secret'));
      for (const text of [
        '采用安全出网策略',
        '保留策略正文',
        'alice',
        '同意该决策',
        '回复意见',
        'LGTM',
        '检查超时',
        'src/routes.ts',
        'feat/x',
        'example.invalid',
        '长期维护方向',
      ])
        assert.ok(!raw.includes(text), text);
      const saved = JSON.parse(raw);
      assert.equal(saved.version, 2);
      assert.equal(saved.repository, 'qikairo7/dsh-reach');
      assert.match(saved.sha256, /^[0-9a-f]{64}$/);
      assert.ok(saved.gaps.length >= 2);
      assert.equal(saved.records.discussionComments.length, 2);
      assert.equal(saved.records.reviewComments[0].originalLine, 9);
      assert.equal(saved.records.reviewComments[0].originalCommitSha, sha('a'));
      assert.equal(saved.records.reviewComments[0].side, 'RIGHT');
      assert.equal(saved.records.discussionComments.find((r: { id: string }) => r.id === 'DC_2')?.replyToId, 'DC_1');
      assert.equal(run(['verify', '--in', archive]).status, 0);

      const restore = run(['restore', '--in', archive, '--out', restored]);
      assert.equal(restore.status, 0, restore.stderr);
      const prMd = readFileSync(join(restored, 'pulls', 'pr-1.md'), 'utf8');
      assert.ok(prMd.includes('出网安全') && prMd.includes('请求时限') && prMd.includes(sha('b')));
      assert.ok(!prMd.includes('![外部图片]('));
      assert.ok(prMd.includes('#pullrequestreview-401'));
      assert.ok(readFileSync(join(restored, 'issues', 'issue-2.md'), 'utf8').includes('comment #302'));
      assert.ok(readFileSync(join(restored, 'discussions', 'discussion-3.md'), 'utf8').includes('discussionReply #DC_2'));
      const search = JSON.parse(readFileSync(join(restored, 'search-index.json'), 'utf8'));
      assert.ok(search.entries.some((e: { summary: string }) => e.summary.includes('长期维护')));
      assert.ok(search.entries.some((e: { pullNumber: number; commitSha: string }) => e.pullNumber === 1 && e.commitSha === sha('b')));
      assert.ok(!JSON.stringify(search).includes('回复意见'));
      assert.ok(existsSync(join(restored, 'INDEX.md')));

      rejected(['capture', '--from', from, '--out', archive], /已存在/u);
      assert.equal(readFileSync(archive, 'utf8'), raw);
      rejected(['restore', '--in', archive, '--out', restored], /已存在/u);

      const broken = JSON.parse(raw);
      broken.records.pulls[0].title = '被篡改';
      writeFileSync(archive, JSON.stringify(broken));
      rejected(['verify', '--in', archive], /sha256 校验失败/u);
      rejected(['restore', '--in', archive, '--out', join(dir, 'bad')], /sha256 校验失败/u);
      const { sha256: _old, ...tampered } = broken;
      writeFileSync(archive, JSON.stringify({ ...tampered, sha256: createHash('sha256').update(JSON.stringify(tampered)).digest('hex') }));
      rejected(['verify', '--in', archive], /未批准的字段/u);
      assert.ok(!existsSync(join(dir, 'bad')));
      const malformed = join(dir, 'malformed.json');
      writeFileSync(malformed, JSON.stringify({ ...fixture(), reviews: {} }));
      rejected(['capture', '--from', malformed, '--out', join(dir, 'incomplete.json')], /reviews 必须是数组/u);

      const badFk = JSON.parse(raw);
      badFk.records.comments[0].parentId = 999999;
      const { sha256: _omit, ...body } = badFk;
      badFk.sha256 = createHash('sha256').update(JSON.stringify(body)).digest('hex');
      writeFileSync(archive, JSON.stringify(badFk));
      rejected(['verify', '--in', archive], /parentId/u);

      const orphan = fixture();
      orphan.issueComments[0].issue_url = 'https://api.github.com/repos/qikairo7/dsh-reach/issues/999';
      const orphanFrom = join(dir, 'orphan.json');
      writeFileSync(orphanFrom, JSON.stringify(orphan));
      rejected(['capture', '--from', orphanFrom, '--out', join(dir, 'orphan.json.out')], /父对象不存在/u);
    });
  });

  test('模拟 gh 用 --paginate --slurp 与 GraphQL cursor 采集，漏页、悬空引用与 GraphQL 错误均拒绝', () => {
    withTemp((dir) => {
      const f = fixture();
      const rest: Record<string, unknown[][]> = {
        '/repos/qikairo7/dsh-reach/pulls?state=all&per_page=100': [f.pulls],
        '/repos/qikairo7/dsh-reach/issues?state=all&per_page=100': [
          [
            ...f.issues,
            {
              ...f.pulls[0],
              pull_request: { url: 'https://api.github.com/repos/qikairo7/dsh-reach/pulls/1' },
            },
          ],
        ],
        '/repos/qikairo7/dsh-reach/issues/comments?per_page=100': [f.issueComments],
        '/repos/qikairo7/dsh-reach/pulls/comments?per_page=100': [f.reviewComments],
        '/repos/qikairo7/dsh-reach/pulls/1/reviews?per_page=100': [f.reviews],
      };
      const d = f.discussions[0];
      interface Page {
        body: Record<string, unknown>;
        exitCode?: number;
      }
      type CursorTable = Record<string, Page>;
      interface Spec {
        rest: Record<string, unknown[][]>;
        gqlPages: { list: CursorTable; comments: CursorTable; replies: CursorTable };
      }
      const discussionsOf = (p: Page) =>
        (p.body as { data: { repository: { discussions: ReturnType<typeof conn> } } }).data.repository.discussions;
      const commentsOf = (p: Page) => (p.body as { data: { node: { comments: ReturnType<typeof conn> } } }).data.node.comments;
      const okSpec: Spec = {
        rest,
        gqlPages: {
          list: {
            '': { body: { data: { repository: { discussions: conn([{ ...d, comments: { totalCount: 1 } }], true, 'C1', 2) } } } },
            C1: {
              body: {
                data: {
                  repository: {
                    discussions: conn([{ ...d, id: 'D_2', number: 4, title: '第二条', comments: { totalCount: 0 } }], false, null, 2),
                  },
                },
              },
            },
          },
          comments: {
            '': { body: { data: { node: { comments: conn(d.comments.nodes, false, null, 1) } } } },
          },
          replies: {
            '': { body: { data: { node: { replies: conn(d.comments.nodes[0].replies.nodes, false, null, 1) } } } },
          },
        },
      };
      const gh = writeMockGh(dir, okSpec);
      const archive = join(dir, 'live.json');
      const cap = run(['capture', '--out', archive], gh);
      assert.equal(cap.status, 0, cap.stderr);
      assert.equal(run(['verify', '--in', archive]).status, 0);
      const saved = JSON.parse(readFileSync(archive, 'utf8'));
      assert.equal(saved.records.pulls.length, 1);
      assert.equal(saved.records.issues.length, 1);
      assert.equal(saved.records.discussions.length, 2);

      const failCase = (name: string, reason: RegExp, mutate: (s: Spec) => void) => {
        const next = structuredClone(okSpec);
        mutate(next);
        writeMockGh(dir, next);
        const out = join(dir, `${name}.json`);
        rejected(['capture', '--out', out], reason, gh);
        assert.ok(!existsSync(out), name);
      };
      failCase('total-mismatch', /totalCount 变化/u, (s) => {
        discussionsOf(s.gqlPages.list.C1).totalCount = 3;
      });
      failCase('stuck-cursor', /游标未推进/u, (s) => {
        discussionsOf(s.gqlPages.list['']).pageInfo.endCursor = '';
      });
      failCase('rest-dup-id', /重复主键/u, (s) => {
        s.rest['/repos/qikairo7/dsh-reach/issues/comments?per_page=100'][0].push({
          ...(s.rest['/repos/qikairo7/dsh-reach/issues/comments?per_page=100'][0][0] as object),
        });
      });
      failCase('gh-exit', /gh api 请求失败，状态 2/u, (s) => {
        s.gqlPages.list[''].exitCode = 2;
      });
      failCase('graphql-errors', /GraphQL discussions 请求失败/u, (s) => {
        s.gqlPages.list = { '': { body: { errors: [{ message: 'rate limit' }], data: { repository: null } } } };
      });
      failCase('reply-too-many', /回复漏页/u, (s) => {
        const nodes = commentsOf(s.gqlPages.comments['']).nodes as Array<{ replies: { totalCount: number } }>;
        nodes[0].replies.totalCount = 5;
      });
    });
  });
});
