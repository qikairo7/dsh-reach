import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  arr,
  BASE_GAPS,
  commentRecord,
  dcRecord,
  discussionItem,
  FORMAT,
  idOf,
  isRec,
  issueItem,
  KINDS,
  listOf,
  pullItem,
  rec,
  REPO,
  reviewCommentRecord,
  reviewRecord,
  s,
  sha,
  tailNum,
  time,
  TOPIC_NAMES,
  VERSION,
  type Bundle,
  type Rec,
} from './core.ts';

export function normalize(raw: Rec): Bundle {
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
      if (!arr(value, 'topics').every((tag) => typeof tag === 'string' && TOPIC_NAMES.has(tag))) throw new Error('未知主题');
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

export function validate(b: Bundle): void {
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
  for (const r of b.reviews)
    if (r.commitSha !== null && !/^[0-9a-f]{40}$/u.test(String(r.commitSha))) throw new Error('Review commitSha 无效');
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

export function pack(b: Bundle, source: string, capturedAt = new Date().toISOString()): string {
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

export function unpack(file: string): { b: Bundle; meta: Rec } {
  const parsed = rec(JSON.parse(readFileSync(file, 'utf8')), 'archive');
  const { sha256: got, ...body } = parsed;
  if (parsed.format !== FORMAT || parsed.version !== VERSION || parsed.repository !== REPO)
    throw new Error('档案 format/version/repository 不受支持');
  if (typeof got !== 'string' || !/^[0-9a-f]{64}$/u.test(got) || sha256(JSON.stringify(body)) !== got)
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
