import { spawnSync } from 'node:child_process';

import { arr, idOf, isRec, listOf, n, rec, REPO, s, type Bundle, type Rec, type Run } from './core.ts';
import { normalize } from './model.ts';

const API = '/repos/' + REPO;

export function ghRunner(ghPath: string): Run {
  return (args) => {
    const script = /\.(?:mjs|cjs|js)$/u.test(ghPath);
    const r = spawnSync(script ? process.execPath : ghPath, script ? [ghPath, ...args] : args, {
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
      timeout: 120_000,
      windowsHide: true,
      env: { ...process.env, GH_PAGER: '', PAGER: '' },
    });
    if (r.error || r.status !== 0) throw new Error('gh api 请求失败，状态 ' + String(r.status) + ' ' + (r.error?.name ?? ''));
    return r.stdout;
  };
}

function restPages(run: Run, endpoint: string): Rec[] {
  const pages = arr(JSON.parse(run(['api', '--paginate', '--slurp', '--method', 'GET', endpoint])), 'slurp').map((p, i) =>
    arr(p, 'page ' + i),
  );
  if (!pages.length) throw new Error('REST 响应缺失首页');
  const seen = new Set<number>(),
    items: Rec[] = [];
  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i] ?? [];
    if (page.length > 100 || (i < pages.length - 1 && page.length !== 100))
      throw new Error('疑似漏页（非末页数量不等于 100）: ' + endpoint + ' page ' + String(i + 1));
    for (const entry of page) {
      const row = rec(entry, 'row'),
        id = idOf(row.id, 'row.id');
      if (seen.has(id)) throw new Error('分页出现重复主键（疑似分页漂移）: ' + String(id));
      seen.add(id);
      items.push(row);
    }
  }
  return items;
}

export const D_LIST_Q =
  'query($owner:String!,$name:String!,$cursor:String){repository(owner:$owner,name:$name){discussions(first:100,after:$cursor,orderBy:{field:CREATED_AT,direction:ASC}){totalCount pageInfo{hasNextPage endCursor} nodes{id number title body createdAt updatedAt closedAt closed locked url comments{totalCount}}}}}';
export const D_COM_Q =
  'query($id:ID!,$cursor:String){node(id:$id){... on Discussion{comments(first:100,after:$cursor){totalCount pageInfo{hasNextPage endCursor} nodes{id body createdAt updatedAt url replies(first:100){totalCount pageInfo{hasNextPage endCursor} nodes{id body createdAt updatedAt url replyTo{id}}}}}}}}';
export const D_REP_Q =
  'query($id:ID!,$cursor:String){node(id:$id){... on DiscussionComment{replies(first:100,after:$cursor){totalCount pageInfo{hasNextPage endCursor} nodes{id body createdAt updatedAt url replyTo{id}}}}}';

function gqlAll(run: Run, query: string, vars: Record<string, string>, key: string, label: string): { nodes: Rec[] } {
  const nodes: Rec[] = [],
    seenCursors = new Set<string>();
  let cursor: string | null = null,
    expected: number | null = null;
  for (let page = 0; page < 10_000; page += 1) {
    const args = [
      'api',
      'graphql',
      '-f',
      'query=' + query,
      ...Object.entries(vars).flatMap(([k, v]) => ['-f', k + '=' + v]),
      ...(cursor !== null ? ['-f', 'cursor=' + cursor] : []),
    ];
    const res = rec(JSON.parse(run(args)), 'graphql');
    if (Array.isArray(res.errors) && res.errors.length > 0) throw new Error('GraphQL ' + label + ' 请求失败');
    const data = isRec(res.data) ? res.data : {};
    const holder = key === 'discussions' ? data.repository : data.node;
    const conn = rec(isRec(holder) ? holder[key] : null, label),
      total = n(conn.totalCount),
      pi = rec(conn.pageInfo, label + '.pageInfo');
    if (total === null || total < 0) throw new Error(label + '.totalCount 无效');
    if (expected === null) expected = total;
    else if (expected !== total) throw new Error(label + ' 分页期间 totalCount 变化，拒绝不完整快照');
    for (const e of arr(conn.nodes, label + '.nodes')) {
      const node = rec(e, label + '.node');
      nodes.push(node);
    }
    if (pi.hasNextPage !== true) break;
    const next = s(pi.endCursor);
    if (!next || next === cursor || seenCursors.has(next) || nodes.length === 0) throw new Error(label + ' 游标未推进或漏页');
    seenCursors.add(next);
    cursor = next;
  }
  if (expected === null || nodes.length !== expected) throw new Error(label + ' 漏页：实得 ' + nodes.length + ' 预期 ' + String(expected));
  return { nodes };
}

export function collect(run: Run): Bundle {
  const pulls = restPages(run, API + '/pulls?state=all&per_page=100');
  const issues = restPages(run, API + '/issues?state=all&per_page=100');
  const issueComments = restPages(run, API + '/issues/comments?per_page=100');
  const reviewComments = restPages(run, API + '/pulls/comments?per_page=100'),
    reviews: Rec[] = [];
  for (const p of pulls)
    reviews.push(
      ...restPages(run, API + '/pulls/' + String(p.number) + '/reviews?per_page=100').map((r) => ({ ...r, pull_number: p.number })),
    );
  const [owner, name] = REPO.split('/');
  const list = gqlAll(run, D_LIST_Q, { owner, name }, 'discussions', 'discussions');
  const discussionComments: Rec[] = [];
  for (const d of list.nodes) {
    const did = String(d.id),
      dnum = idOf(d.number, 'd.number');
    const total = n(rec(d.comments, 'discussion.comments').totalCount);
    if (total === null || total < 0) throw new Error('Discussion 评论数量无效');
    if (total === 0) continue;
    const cs = gqlAll(run, D_COM_Q, { id: did }, 'comments', 'discussion ' + dnum + ' comments').nodes;
    if (cs.length !== total) throw new Error('Discussion #' + dnum + ' 评论数与 totalCount 不一致');
    for (const c of cs) {
      const cid = String(c.id),
        rc = isRec(c.replies) ? c.replies : {},
        pi = isRec(rc.pageInfo) ? rc.pageInfo : {};
      const count = n(rc.totalCount);
      if (count === null || count < 0) throw new Error('Discussion 回复数量无效');
      const reps =
        pi.hasNextPage === true || count > arr(rc.nodes, 'replies').length
          ? gqlAll(run, D_REP_Q, { id: cid }, 'replies', 'replies ' + cid).nodes
          : listOf(rc.nodes, 'replies').map((x) => rec(x, 'reply'));
      if (reps.length !== count) throw new Error('Discussion #' + dnum + ' 回复漏页: ' + cid);
      discussionComments.push({ ...c, discussionNumber: dnum, discussionId: did, replyToId: null });
      for (const r of reps) {
        if (isRec(r.replyTo) && s(r.replyTo.id) !== cid) throw new Error('回复 replyTo 指针不匹配: ' + String(r.id));
        discussionComments.push({ ...r, discussionNumber: dnum, discussionId: did, replyToId: cid });
      }
    }
  }
  return normalize({
    pulls,
    issues,
    issueComments,
    reviewComments,
    reviews,
    discussions: list.nodes.map((d) => ({ ...d, comments: [] })),
    discussionComments,
  });
}
