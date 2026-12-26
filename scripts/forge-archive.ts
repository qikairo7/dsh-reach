#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export const FORMAT = 'dsh-reach-forge-archive';
export const VERSION = 2;
export const REPO = 'qikairo7/dsh-reach';

const API = '/repos/' + REPO;
const SHA_RE = /^[0-9a-f]{40}$/u;
const HASH_RE = /^[0-9a-f]{64}$/u;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;
const TOPICS: Record<string, RegExp> = {
  '出网安全': /出网|私网|私有网络|SSRF|egress|private network/iu,
  '凭据管理': /密钥|凭据|keyring|credential|api key/iu,
  '请求时限': /超时|timeout/iu,
  '配额': /配额|额度|quota/iu,
  '搜索': /搜索|search/iu,
  '抓取': /抓取|fetch|提取/iu,
  '版本发布': /发版|发布|release|npm/iu,
  '自动合并': /自动合并|绿区|green.zone|auto.merge/iu,
  '持续集成': /\bCI\b|workflow|流水线|github actions/iu,
  '行为验收': /测试|e2e|覆盖率|coverage/iu,
  '文档': /文档|README|wiki/iu,
  '长期维护': /维护|归档|迁移|长期|归因|决策|路线图/iu,
  '设置界面': /设置|配置|交互|界面|UI\b/iu,
  '依赖管理': /依赖|dependabot|dependency/iu,
  '工程规范': /AEL|门禁|规范|lint|审查|review/iu,
};
function topics(r: Rec) {
  const source = s(r.title) ?? s(r.body) ?? '';
  return Object.keys(TOPICS).filter((key) => TOPICS[key].test(source));
}
function summary(row: Rec) {
  const tags = arr(row.topics, 'topics');
  const state = row.mergedAt ? '已合入' : (row.state ?? '未标注结论');
  return String(state) + ' · ' + (tags.length ? tags.join('、') : '未分类');
}
const KINDS = ['pulls', 'issues', 'comments', 'reviews', 'reviewComments', 'discussions', 'discussionComments'] as const;
type Kind = (typeof KINDS)[number];
type Rec = Record<string, unknown>;
type Bundle = Record<Kind, Rec[]>;
type Run = (args: string[]) => string;

const BASE_GAPS = [
  '仅保留对象关联、时间、提交引用、结构化状态和固定词表主题。主题用于检索，实际意图及取舍需回查原始 PR。',
  '不保存标题、正文、作者、路径、分支名称、附件或工具轨迹。历史快照可能缺少已删除或无权访问的对象。',
  '主线与标签的 Git 备份不保证包含合入前的 PR 提交。',
];
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const rec = (v: unknown, label: string): Rec => {
  if (!isRec(v)) throw new Error(label + ' 必须是对象');
  return v;
};
const arr = (v: unknown, label: string): unknown[] => {
  if (!Array.isArray(v)) throw new Error(label + ' 必须是数组');
  return v;
};
const s = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const n = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
const pick = (o: Rec, a: string, b: string) => o[a] ?? o[b];
const listOf = (v: unknown, label: string) => arr(v ?? [], label);
const idOf = (v: unknown, label: string): number => {
  const x = n(v);
  if (x === null || x <= 0) throw new Error(label + ' 主键无效');
  return x;
};

function time(v: unknown, label: string, optional = false): string | null {
  if (v === null || v === undefined || v === '') {
    if (optional) return null;
    throw new Error(label + ' 缺少时间');
  }
  if (typeof v !== 'string' || !ISO_RE.test(v) || Number.isNaN(Date.parse(v))) throw new Error(label + ' 时间无效');
  return v;
}
function sha(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const x = String(v).toLowerCase();
  if (!SHA_RE.test(x)) throw new Error('SHA 格式无效');
  return x;
}
const tailNum = (u: unknown, label: string): number => idOf(Number(/\/(\d+)(?:[?#].*)?$/.exec(String(u ?? ''))?.[1]), label);
const common = (r: Rec, kind: string) => ({
  id: kind === 'discussion' ? r.id : idOf(r.id, kind + '.id'),
  topics: topics(r),
  state: s(r.state) ?? 'unknown',
  createdAt: time(pick(r, 'created_at', 'createdAt'), kind + '.createdAt'),
  updatedAt: time(pick(r, 'updated_at', 'updatedAt') ?? pick(r, 'created_at', 'createdAt'), kind + '.updatedAt'),
});
function pullItem(r: Rec): Rec {
  const head = isRec(r.head) ? r.head : {},
    base = isRec(r.base) ? r.base : {},
    number = idOf(r.number, 'pull.number');
  return {
    ...common(r, 'pull'),
    number,
    draft: Boolean(r.draft),
    closedAt: time(pick(r, 'closed_at', 'closedAt'), 'pull.closedAt', true),
    mergedAt: time(pick(r, 'merged_at', 'mergedAt'), 'pull.mergedAt', true),
    mergeCommitSha: sha(pick(r, 'merge_commit_sha', 'mergeCommitSha')),
    headSha: sha(r.head_sha ?? head.sha ?? r.headSha),
    baseSha: sha(r.base_sha ?? base.sha ?? r.baseSha),
  };
}
function issueItem(r: Rec): Rec {
  const number = idOf(r.number, 'issue.number');
  return {
    ...common(r, 'issue'),
    number,
    closedAt: time(pick(r, 'closed_at', 'closedAt'), 'issue.closedAt', true),
  };
}
function discussionItem(r: Rec): Rec {
  const id = s(r.id);
  if (!id) throw new Error('discussion.id 无效');
  return {
    ...common(r, 'discussion'),
    id,
    number: idOf(r.number, 'discussion.number'),
    state: r.closed === true || r.state === 'closed' ? 'closed' : 'open',
    locked: Boolean(r.locked),
    closedAt: time(pick(r, 'closedAt', 'closed_at'), 'd.closedAt', true),
  };
}
function commentRecord(r: Rec, parentNumber: number, parentId = 0): Rec {
  return {
    id: idOf(r.id, 'comment.id'),
    parentType: '',
    parentNumber,
    parentId,
    topics: topics(r),
    createdAt: time(pick(r, 'created_at', 'createdAt'), 'comment.createdAt'),
    updatedAt: time(pick(r, 'updated_at', 'updatedAt') ?? pick(r, 'created_at', 'createdAt'), 'comment.updatedAt'),
  };
}
function reviewRecord(r: Rec): Rec {
  const pullNumber =
    r.pullNumber !== undefined
      ? idOf(r.pullNumber, 'pullNumber')
      : r.pull_number !== undefined
        ? idOf(r.pull_number, 'pull_number')
        : tailNum(r.pull_request_url, 'review');
  return {
    id: idOf(r.id, 'review.id'),
    pullNumber,
    parentId: 0,
    state: s(r.state) ?? 'UNKNOWN',
    topics: topics(r),
    commitSha: sha(pick(r, 'commit_id', 'commitSha')),
    submittedAt: time(pick(r, 'submitted_at', 'submittedAt'), 'r.submittedAt'),
  };
}
function reviewCommentRecord(r: Rec): Rec {
  const pullNumber = r.pullNumber !== undefined ? idOf(r.pullNumber, 'pullNumber') : tailNum(r.pull_request_url, 'reviewComment');
  return {
    id: idOf(r.id, 'rc.id'),
    pullNumber,
    parentId: 0,
    reviewId: r.pull_request_review_id == null ? null : idOf(r.pull_request_review_id, 'reviewId'),
    inReplyToId: r.in_reply_to_id == null ? null : idOf(r.in_reply_to_id, 'inReplyToId'),
    topics: topics(r),
    line: n(r.line),
    side: s(r.side),
    originalLine: n(r.original_line),
    originalCommitSha: sha(r.original_commit_id),
    commitSha: sha(pick(r, 'commit_id', 'commitSha')),
    createdAt: time(pick(r, 'created_at', 'createdAt'), 'rc.createdAt'),
    updatedAt: time(pick(r, 'updated_at', 'updatedAt') ?? pick(r, 'created_at', 'createdAt'), 'rc.updatedAt'),
  };
}
function dcRecord(r: Rec, dNumber: number, dId: string, replyTo: string | null): Rec {
  const id = s(r.id);
  if (!id) throw new Error('discussionComment.id 无效');
  return {
    id,
    discussionNumber: dNumber,
    discussionId: dId,
    replyToId: replyTo,
    topics: topics(r),
    createdAt: time(pick(r, 'createdAt', 'created_at'), 'dc.createdAt'),
    updatedAt: time(pick(r, 'updatedAt', 'updated_at') ?? pick(r, 'createdAt', 'created_at'), 'dc.updatedAt'),
  };
}

function normalize(raw: Rec): Bundle {
  if (raw.repository !== undefined && raw.repository !== REPO) throw new Error('预载仓库不匹配: ' + String(raw.repository));
  const b: Bundle = { pulls: [], issues: [], comments: [], reviews: [], reviewComments: [], discussions: [], discussionComments: [] };
  for (const e of arr(raw.pulls ?? [], 'pulls')) {
    const r = rec(e, 'pull'),
      item = pullItem(r);
    b.pulls.push(item);
    if (typeof r.comments !== 'number')
      for (const c of listOf(r.comments, 'pull.comments')) b.comments.push(commentRecord(rec(c, 'c'), Number(item.number)));
    for (const rv of listOf(r.reviews, 'pull.reviews')) b.reviews.push(reviewRecord({ ...rec(rv, 'r'), pullNumber: item.number }));
    for (const rc of listOf(r.reviewComments, 'pull.rc'))
      b.reviewComments.push(reviewCommentRecord({ ...rec(rc, 'rc'), pullNumber: item.number }));
  }
  for (const e of arr(raw.issues ?? [], 'issues')) {
    const r = rec(e, 'issue');
    if (r.pull_request !== undefined && r.pull_request !== null) continue;
    const item = issueItem(r);
    b.issues.push(item);
    if (typeof r.comments !== 'number')
      for (const c of listOf(r.comments, 'issue.comments')) b.comments.push(commentRecord(rec(c, 'c'), Number(item.number)));
  }
  for (const e of listOf(raw.issueComments, 'issueComments')) {
    const r = rec(e, 'ic');
    b.comments.push(commentRecord(r, tailNum(r.issue_url, 'issueComment')));
  }
  for (const e of listOf(raw.reviews, 'reviews')) b.reviews.push(reviewRecord(rec(e, 'review')));
  for (const e of listOf(raw.reviewComments, 'reviewComments')) b.reviewComments.push(reviewCommentRecord(rec(e, 'rc')));
  for (const e of listOf(raw.discussions, 'discussions')) {
    const r = rec(e, 'd'),
      item = discussionItem(r);
    b.discussions.push(item);
    const nodes = Array.isArray(r.comments) ? listOf(r.comments, 'dc') : isRec(r.comments) ? listOf(r.comments.nodes, 'dc') : [];
    for (const entry of nodes) {
      const c = rec(entry, 'dc'),
        cid = String(c.id);
      b.discussionComments.push(dcRecord(c, Number(item.number), String(item.id), null));
      const reps = isRec(c.replies) ? listOf(c.replies.nodes, 'replies') : listOf(c.replies, 'replies');
      for (const rep of reps) b.discussionComments.push(dcRecord(rec(rep, 'reply'), Number(item.number), String(item.id), cid));
    }
  }
  for (const e of listOf(raw.discussionComments, 'dcs')) {
    const c = rec(e, 'dc');
    b.discussionComments.push(dcRecord(c, idOf(c.discussionNumber, 'dnum'), String(c.discussionId ?? ''), s(c.replyToId)));
  }
  linkParents(b, true);
  return b;
}

function linkParents(b: Bundle, assign: boolean): void {
  const owners = new Map<number, { id: number; type: string }>();
  for (const p of b.pulls) owners.set(idOf(p.number, 'pr.number'), { id: idOf(p.id, 'pr.id'), type: 'pull' });
  for (const i of b.issues) {
    const num = idOf(i.number, 'issue.number');
    if (owners.has(num)) throw new Error('Issue 与 PR 编号冲突: ' + num);
    owners.set(num, { id: idOf(i.id, 'issue.id'), type: 'issue' });
  }
  for (const c of b.comments) {
    const owner = owners.get(idOf(c.parentNumber, 'c.parentNumber'));
    if (!owner) throw new Error('评论父对象不存在: #' + String(c.parentNumber));
    if (assign) {
      c.parentId = owner.id;
      c.parentType = owner.type;
    } else if (c.parentId !== owner.id || c.parentType !== owner.type) throw new Error('评论 parentId/parentType 不匹配: ' + String(c.id));
  }
  for (const list of [b.reviews, b.reviewComments])
    for (const r of list) {
      const owner = owners.get(idOf(r.pullNumber, 'r.pullNumber'));
      if (!owner || owner.type !== 'pull') throw new Error('PR 子记录父 PR 不存在: #' + String(r.pullNumber));
      if (assign) r.parentId = owner.id;
      else if (r.parentId !== owner.id) throw new Error('PR 子记录 parentId 不匹配: ' + String(r.id));
    }
}

const fields = new Set([
  'id',
  'topics',
  'createdAt',
  'updatedAt',
  'submittedAt',
  'closedAt',
  'mergedAt',
  'number',
  'state',
  'draft',
  'locked',
  'mergeCommitSha',
  'headSha',
  'baseSha',
  'commitSha',
  'originalCommitSha',
  'pullNumber',
  'parentType',
  'parentId',
  'parentNumber',
  'reviewId',
  'inReplyToId',
  'line',
  'originalLine',
  'side',
  'discussionNumber',
  'discussionId',
  'replyToId',
]);
function validateSummary(item: Rec) {
  for (const [key, value] of Object.entries(item)) {
    if (!fields.has(key)) throw new Error('档案出现未批准的字段');
    if (key === 'topics') {
      if (!arr(value, 'topics').every((tag) => typeof tag === 'string' && Object.hasOwn(TOPICS, tag))) throw new Error('未知主题');
    } else if (value !== null) {
      if (key.endsWith('Sha')) sha(value);
      else if (key.endsWith('At')) time(value, key);
      else if (key === 'draft' || key === 'locked') {
        if (typeof value !== 'boolean') throw new Error('无效标志');
      } else if (key === 'state' || key === 'side' || key === 'parentType') {
        if (
          ![
            'LEFT',
            'RIGHT',
            'pull',
            'issue',
            'open',
            'closed',
            'unknown',
            'UNKNOWN',
            'PENDING',
            'APPROVED',
            'REQUEST_CHANGES',
            'CHANGES_REQUESTED',
            'COMMENTED',
            'DISMISSED',
          ].includes(String(value)) ||
          typeof value !== 'string'
        )
          throw new Error('未知状态');
      } else if ((key === 'id' || key === 'discussionId' || key === 'replyToId') && typeof value === 'string') {
        if (!/^(?:D|DC)_[\w-]{1,128}$/u.test(value)) throw new Error('Discussion ID 无效');
      } else idOf(value, key);
    }
  }
  arr(item.topics, 'topics');
}
function validate(b: Bundle): void {
  if (Object.keys(b).length !== KINDS.length) throw new Error('集合范围不一致');
  for (const k of KINDS) {
    if (!Array.isArray(b[k])) throw new Error('集合缺失: ' + k);
    const ids = new Set<unknown>();
    for (const item of b[k]) {
      if (!isRec(item) || (typeof item.id !== 'number' && typeof item.id !== 'string') || ids.has(item.id))
        throw new Error(k + ' 主键缺失或重复');
      validateSummary(item);
      ids.add(item.id);
      time(k === 'reviews' ? item.submittedAt : item.createdAt, k + '.time');
    }
  }
  for (const list of [b.pulls, b.issues, b.discussions]) {
    const nums = new Set<unknown>();
    for (const x of list) {
      if (nums.has(x.number)) throw new Error('编号重复: ' + String(x.number));
      nums.add(x.number);
    }
  }
  linkParents(b, false);
  const reviews = new Map(b.reviews.map((r) => [r.id as number, r])),
    rcs = new Map(b.reviewComments.map((r) => [r.id as number, r]));
  for (const r of b.reviews) if (r.commitSha !== null && !SHA_RE.test(String(r.commitSha))) throw new Error('Review commitSha 无效');
  for (const r of b.reviewComments) {
    if (r.reviewId !== null && reviews.get(r.reviewId as number)?.pullNumber !== r.pullNumber)
      throw new Error('行内评论 reviewId 悬空: ' + String(r.id));
    if (r.inReplyToId !== null && rcs.get(r.inReplyToId as number)?.pullNumber !== r.pullNumber)
      throw new Error('行内评论回复目标无效: ' + String(r.id));
  }
  const dc = new Map(b.discussionComments.map((c) => [c.id as string, c])),
    dById = new Map(b.discussions.map((d) => [d.id, d]));
  for (const c of b.discussionComments) {
    const d = dById.get(c.discussionId);
    if (!d || d.number !== c.discussionNumber) throw new Error('Discussion 评论父对象不存在: ' + String(c.id));
    if (c.replyToId !== null) {
      const p = dc.get(String(c.replyToId));
      if (!p || p.replyToId !== null || p.discussionId !== c.discussionId) throw new Error('Discussion 回复父评论无效: ' + String(c.id));
    }
  }
}

const sortBundle = (b: Bundle): Bundle => {
  const out = { ...b };
  for (const k of KINDS)
    out[k] = [...b[k]].sort((x, y) =>
      k === 'pulls' || k === 'issues' || k === 'discussions'
        ? Number(x.number) - Number(y.number)
        : String(x.id).localeCompare(String(y.id), undefined, { numeric: true }),
    );
  return out;
};
const sha256 = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
function pack(b: Bundle, source: string, capturedAt = new Date().toISOString()): string {
  const ordered = sortBundle(b);
  validate(ordered);
  const body = {
    format: FORMAT,
    version: VERSION,
    repository: REPO,
    capturedAt,
    source,
    counts: Object.fromEntries(KINDS.map((k) => [k, ordered[k].length])),
    gaps: BASE_GAPS,
    records: ordered,
  };
  return JSON.stringify({ ...body, sha256: sha256(JSON.stringify(body)) }, null, 2) + '\n';
}
function unpack(file: string): { b: Bundle; meta: Rec } {
  const parsed = rec(JSON.parse(readFileSync(file, 'utf8')), 'archive');
  const { sha256: got, ...body } = parsed;
  if (parsed.format !== FORMAT || parsed.version !== VERSION || parsed.repository !== REPO)
    throw new Error('档案 format/version/repository 不受支持');
  if (typeof got !== 'string' || !HASH_RE.test(got) || sha256(JSON.stringify(body)) !== got)
    throw new Error('sha256 校验失败，档案已损坏或被篡改');
  if (!isRec(parsed.counts) || !Array.isArray(parsed.gaps) || !isRec(parsed.records)) throw new Error('档案结构损坏');
  time(parsed.capturedAt, 'capturedAt');
  if (
    !['offline-file', 'gh-cli'].includes(String(parsed.source)) ||
    Object.keys(parsed).length !== 9 ||
    Object.keys(parsed.counts).length !== KINDS.length ||
    parsed.gaps.some((g) => !BASE_GAPS.includes(g))
  )
    throw new Error('档案元数据超出许可范围');
  const b = parsed.records as unknown as Bundle;
  for (const k of KINDS) if (!Array.isArray(b[k]) || b[k].length !== parsed.counts[k]) throw new Error('计数不一致: ' + k);
  validate(b);
  return { b, meta: parsed };
}

function ghRunner(ghPath: string): Run {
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
function collect(run: Run): Bundle {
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

function assertAbsent(target: string, label: string): string {
  const abs = resolve(target);
  if (abs === parse(abs).root) throw new Error(label + ' 不能是文件系统根目录');
  if (lstatSync(abs, { throwIfNoEntry: false })) throw new Error(label + ' 已存在，拒绝覆盖: ' + abs);
  return abs;
}
function writeNewFile(target: string, content: string): void {
  const abs = assertAbsent(target, '目标文件');
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, { encoding: 'utf8', flag: 'wx' });
}
async function writeNewDir(target: string, files: Map<string, string>) {
  const abs = assertAbsent(target, '恢复目录');
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = mkdtempSync(join(dirname(abs), '.' + basename(abs) + '-tmp-'));
  try {
    for (const [rel, content] of files) {
      const dest = resolve(tmp, rel);
      if (!dest.startsWith(tmp + sep)) throw new Error('越界写入被拒绝: ' + rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, { encoding: 'utf8', flag: 'wx' });
    }
    for (let attempt = 0; ; attempt++) {
      assertAbsent(abs, '恢复目录');
      try {
        renameSync(tmp, abs);
        return;
      } catch (error) {
        if (process.platform !== 'win32' || !(error instanceof Error) || !('code' in error) || error.code !== 'EPERM' || attempt >= 4)
          throw error;
        await delay(50 * 2 ** attempt);
      }
    }
  } finally {
    if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true });
  }
}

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
function restore(b: Bundle, archive: Rec, out: string) {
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

export async function runCli(args: readonly string[]) {
  const mode = args[0] ?? '';
  if (mode === '--help' || mode === '-h' || mode === 'help') {
    process.stdout.write(
      '用法：node scripts/forge-archive.ts <命令> [选项]\n  capture --out <新JSON文件> [--gh <gh路径或.mjs>] [--from <预载JSON>]\n  verify --in <archive.json>\n  restore --in <archive.json> --out <新目录>\n',
    );
    return;
  }
  if (!['capture', 'verify', 'restore'].includes(mode)) throw new Error('未知子命令: ' + (mode || '(空)'));
  const opts: Record<string, string> = {};
  for (let i = 1; i < args.length; i += 2) {
    const flag = args[i] ?? '',
      val = args[i + 1];
    if (!/^--(in|out|from|gh)$/.test(flag) || val === undefined || val.startsWith('--')) throw new Error('无效选项或缺少值: ' + flag);
    if (opts[flag] !== undefined) throw new Error('选项重复: ' + flag);
    opts[flag] = val;
  }
  if (mode === 'verify') {
    if (!opts['--in'] || Object.keys(opts).length !== 1) throw new Error('verify 只接受 --in');
    const { b } = unpack(opts['--in']);
    process.stdout.write(JSON.stringify({ ok: true, counts: Object.fromEntries(KINDS.map((k) => [k, b[k].length])) }) + '\n');
    return;
  }
  if (mode === 'restore') {
    if (!opts['--in'] || !opts['--out'] || Object.keys(opts).length !== 2) throw new Error('restore 需要 --in 与 --out');
    assertAbsent(opts['--out'], '恢复目录');
    const { b, meta: m } = unpack(opts['--in']);
    await restore(b, m, opts['--out']);
    process.stdout.write(JSON.stringify({ ok: true, out: resolve(opts['--out']) }) + '\n');
    return;
  }
  if (!opts['--out'] || opts['--in']) throw new Error('capture 需要 --out 且不能指定 --in');
  assertAbsent(opts['--out'], '目标文件');
  if (opts['--from'] && opts['--gh']) throw new Error('--from 与 --gh 不能同时指定');
  const live = opts['--from']
    ? normalize(rec(JSON.parse(readFileSync(opts['--from'], 'utf8')), 'input'))
    : collect(ghRunner(opts['--gh'] || process.env.FORGE_ARCHIVE_GH || 'gh'));
  writeNewFile(opts['--out'], pack(live, opts['--from'] ? 'offline-file' : 'gh-cli'));
  process.stdout.write(JSON.stringify({ ok: true, out: resolve(opts['--out']) }) + '\n');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write('forge-archive 失败：' + (error instanceof Error ? error.message : String(error)) + '\n');
    process.exitCode = 1;
  }
}
