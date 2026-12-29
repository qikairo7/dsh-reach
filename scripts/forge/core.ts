export const FORMAT = 'dsh-reach-forge-archive';
export const VERSION = 2;
export const REPO = 'qikairo7/dsh-reach';

export const KINDS = ['pulls', 'issues', 'comments', 'reviews', 'reviewComments', 'discussions', 'discussionComments'] as const;
export type Kind = (typeof KINDS)[number];
export type Rec = Record<string, unknown>;
export type Bundle = Record<Kind, Rec[]>;
export type Run = (args: string[]) => string;

export const BASE_GAPS = [
  '仅保留对象关联、时间、提交引用、结构化状态和固定词表主题。主题用于检索，实际意图及取舍需回查原始 PR。',
  '不保存标题、正文、作者、路径、分支名称、附件或工具轨迹。历史快照可能缺少已删除或无权访问的对象。',
  '主线与标签的 Git 备份不保证包含合入前的 PR 提交。',
];

const SHA_RE = /^[0-9a-f]{40}$/u;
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
export const TOPIC_NAMES = new Set(Object.keys(TOPICS));

export const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
export const rec = (v: unknown, label: string): Rec => {
  if (!isRec(v)) throw new Error(label + ' 必须是对象');
  return v;
};
export const arr = (v: unknown, label: string): unknown[] => {
  if (!Array.isArray(v)) throw new Error(label + ' 必须是数组');
  return v;
};
export const s = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
export const n = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
export const pick = (o: Rec, a: string, b: string) => o[a] ?? o[b];
export const listOf = (v: unknown, label: string) => arr(v ?? [], label);
export const idOf = (v: unknown, label: string): number => {
  const x = n(v);
  if (x === null || x <= 0) throw new Error(label + ' 主键无效');
  return x;
};

export function time(v: unknown, label: string, optional = false): string | null {
  if (v === null || v === undefined || v === '') {
    if (optional) return null;
    throw new Error(label + ' 缺少时间');
  }
  if (typeof v !== 'string' || !ISO_RE.test(v) || Number.isNaN(Date.parse(v))) throw new Error(label + ' 时间无效');
  return v;
}

export function sha(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const x = String(v).toLowerCase();
  if (!SHA_RE.test(x)) throw new Error('SHA 格式无效');
  return x;
}

export const tailNum = (u: unknown, label: string): number => idOf(Number(/\/(\d+)(?:[?#].*)?$/.exec(String(u ?? ''))?.[1]), label);

function topics(r: Rec) {
  const source = s(r.title) ?? s(r.body) ?? '';
  return Object.keys(TOPICS).filter((key) => TOPICS[key].test(source));
}

export function summary(row: Rec) {
  const tags = arr(row.topics, 'topics');
  const state = row.mergedAt ? '已合入' : (row.state ?? '未标注结论');
  return String(state) + ' · ' + (tags.length ? tags.join('、') : '未分类');
}

const common = (r: Rec, kind: string) => ({
  id: kind === 'discussion' ? r.id : idOf(r.id, kind + '.id'),
  topics: topics(r),
  state: s(r.state) ?? 'unknown',
  createdAt: time(pick(r, 'created_at', 'createdAt'), kind + '.createdAt'),
  updatedAt: time(pick(r, 'updated_at', 'updatedAt') ?? pick(r, 'created_at', 'createdAt'), kind + '.updatedAt'),
});

export function pullItem(r: Rec): Rec {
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

export function issueItem(r: Rec): Rec {
  const number = idOf(r.number, 'issue.number');
  return {
    ...common(r, 'issue'),
    number,
    closedAt: time(pick(r, 'closed_at', 'closedAt'), 'issue.closedAt', true),
  };
}

export function discussionItem(r: Rec): Rec {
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

export function commentRecord(r: Rec, parentNumber: number, parentId = 0): Rec {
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

export function reviewRecord(r: Rec): Rec {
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

export function reviewCommentRecord(r: Rec): Rec {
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

export function dcRecord(r: Rec, dNumber: number, dId: string, replyTo: string | null): Rec {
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
