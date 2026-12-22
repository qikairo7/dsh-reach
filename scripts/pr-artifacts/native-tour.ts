import { coversChanges } from './native-files.ts';
import type { ChangedFile, Overlap, ReadApi, Snapshot } from './native-model.ts';
import { escapeHtml, page } from './native-shell.ts';
import { budget, encodedBytes, localName, splitPages, textPages, type Volume } from './native-volumes.ts';

const SHA_PATTERN = /^[0-9a-f]{40}$/u;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const HUNK_PATTERN = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/mu;
const HIT_PATTERN = /^(.+):(L\d+(?:-\d+)?|L\d+后)×(L\d+(?:-\d+)?|L\d+后)$/u;
const NOTE_PATTERN = /^(.+):(?:未比较（[^）]*）|无相交)$/u;
const DOCUMENT_PATTERN = /\.(?:md|mdx|txt|rst|adoc)$/u;
const DOCUMENT_NAMES = /^(?:LICENSE|NOTICE|AUTHORS|COPYING)$/u;
const PAGE_SIZE = 100;
const MAX_FILE_PAGES = 30;
const API_FILE_LIMIT = MAX_FILE_PAGES * PAGE_SIZE;
const CROSS_VOLUME_LINK_BYTES = 48;
const STATUS_LABELS = new Map([
  ['added', '新增'],
  ['removed', '删除'],
  ['modified', '修改'],
  ['renamed', '重命名'],
  ['copied', '复制'],
  ['changed', '变更'],
  ['unchanged', '未变化'],
]);

type Station = 'host' | 'settings' | 'policy' | 'provider' | 'content' | 'delivery' | 'tests' | 'release' | 'docs' | 'other';

interface StationSpec {
  readonly id: Station;
  readonly label: string;
  readonly verify: string;
  readonly semantic: boolean;
  readonly patterns: readonly RegExp[];
  readonly keywords: readonly string[];
}

interface Hunk {
  readonly oldStart: number;
  readonly oldLength: number;
  readonly newStart: number;
}

interface Range {
  readonly start: number;
  readonly end: number;
}

interface ApiFile {
  readonly filename: string;
  readonly previous?: string;
  readonly patch?: string;
  readonly status: string;
}

interface Pull {
  readonly number: number;
  readonly headSha: string;
  readonly baseSha: string;
  readonly baseRef: string;
  readonly headRepo: string;
  readonly baseRepo: string;
  readonly state: string;
  readonly changedFiles?: number;
}

interface TourStop {
  file: ChangedFile;
  number: number;
  test: boolean;
  watch: boolean;
  links: TourLink[];
  patchView?: PatchView;
}

type PatchKind = 'add' | 'del' | 'hunk' | 'meta' | 'context';

interface PatchLine {
  readonly text: string;
  readonly kind: PatchKind;
}

interface PatchView {
  readonly text: string;
  readonly split: boolean;
  readonly kind?: PatchKind;
}

interface TourChapter {
  station: Station;
  stops: TourStop[];
  related: TourReference[];
}

interface TourLink {
  readonly station: Station;
  readonly index: number;
  readonly reason: string;
}

interface TourReference {
  readonly number: number;
  readonly filename: string;
  readonly reason: string;
}

type TourEntry = {
  readonly chapter: TourChapter;
  readonly chapterIndex: number;
} & ({ readonly stop: TourStop } | { readonly reference: TourReference });

interface TourPart {
  readonly chapter: TourChapter;
  readonly index: number;
}

interface TourDocument {
  readonly chapters: TourChapter[];
  readonly total: number;
  readonly watchCount: number;
}

const STATIONS: readonly StationSpec[] = [
  {
    id: 'host',
    label: '宿主入口与管理路由',
    verify: '两个模型入口的注册、描述、截止时间与管理路由；宿主只看到 web_search 与 web_fetch。',
    semantic: true,
    patterns: [
      /^src\/index\.ts$/u,
      /^src\/client\/host\.ts$/u,
      /^src\/client\/index\.ts$/u,
      /^src\/client\/page\.ts$/u,
      /^src\/routes\.ts$/u,
      /^src\/health\.ts$/u,
      /^src\/trust\.ts$/u,
      /^src\/deadline\.ts$/u,
    ],
    keywords: ['host', 'inject', 'routes', 'health', 'deadline', 'trust'],
  },
  {
    id: 'settings',
    label: '配置与凭据',
    verify: '各服务的启用状态、抓取设置和宿主管理的凭据引用。',
    semantic: true,
    patterns: [
      /^src\/settings\.ts$/u,
      /^src\/credentials\.ts$/u,
      /^src\/keyring\.ts$/u,
      /^src\/catalog\.ts$/u,
      /^src\/quotaIdentity\.ts$/u,
      /^src\/tavilyConfirmation\.ts$/u,
      /^src\/client\/.+$/u,
      /^locale\//u,
    ],
    keywords: ['settings', 'credential', 'keyring', 'catalog', 'locale', 'draft'],
  },
  {
    id: 'policy',
    label: '策略、路由与安全边界',
    verify: '来源选择、请求次数和费用影响。私网、本机和签名地址不得发送给云端服务。',
    semantic: true,
    patterns: [
      /^src\/routing\.ts$/u,
      /^src\/routingPolicy\.ts$/u,
      /^src\/cloudPolicy\.ts$/u,
      /^src\/freeBudget\.ts$/u,
      /^src\/quota\.ts$/u,
      /^src\/quotaStore\.ts$/u,
      /^src\/cache\.ts$/u,
      /^src\/cacheKey\.ts$/u,
      /^src\/domains\.ts$/u,
      /^src\/host\.ts$/u,
      /^src\/authority\.ts$/u,
      /^src\/errors\.ts$/u,
      /^src\/quality\.ts$/u,
      /^src\/keenableFree\.ts$/u,
    ],
    keywords: ['routing', 'policy', 'quota', 'cache', 'budget', 'cloud', 'domain', 'authority'],
  },
  {
    id: 'provider',
    label: '来源与搜索请求',
    verify: '各来源的搜索、正文提取、动态页面能力与凭据、额度口径；失败回退与来源证据。',
    semantic: true,
    patterns: [
      /^src\/providers\//u,
      /^src\/providerRunner\.ts$/u,
      /^src\/news\.ts$/u,
      /^src\/officialDocs\.ts$/u,
      /^src\/realtime\.ts$/u,
      /^src\/pinnedFetch\.ts$/u,
      /^src\/probe\.ts$/u,
      /^src\/query\.ts$/u,
    ],
    keywords: ['provider', 'search', 'news', 'realtime', 'tavily', 'firecrawl', 'exa', 'keenable', 'tinyfish', 'zhihu', 'anysearch'],
  },
  {
    id: 'content',
    label: '正文提取、清洗与摘要',
    verify: '正文清洗与摘要；标题、摘要、正文、来源网址只按文本处理；动态页面后备。',
    semantic: true,
    patterns: [
      /^src\/clean\.ts$/u,
      /^src\/text\.ts$/u,
      /^src\/http\.ts$/u,
      /^src\/technical\.ts$/u,
      /^src\/enrich\.ts$/u,
      /^src\/summarize\.ts$/u,
    ],
    keywords: ['clean', 'extract', 'readability', 'summar', 'enrich'],
  },
  {
    id: 'delivery',
    label: '模型可见契约与结果交付',
    verify: '返回模型的结果结构、去重合并与来源证据；工具描述与状态的中英文。',
    semantic: true,
    patterns: [/^src\/searchResults\.ts$/u, /^src\/tools\//u, /^src\/roles\.ts$/u, /^src\/intent\.ts$/u],
    keywords: ['web-search', 'wire', 'roles', 'intent', 'results'],
  },
  {
    id: 'tests',
    label: '测试与证据',
    verify: '公开入口的正常与失败路径都有能推翻错误实现的断言；回放缺录制、错配或走真实通道时直接失败。',
    semantic: false,
    patterns: [/^e2e\//u, /^tests?\//u, /\.test\.[^.]+$/u, /\.spec\.[^.]+$/u, /^\.ael\//u, /^proofs\//u, /^vitest\.config\./u],
    keywords: [],
  },
  {
    id: 'release',
    label: '工程、工作流与发布',
    verify: '工作流只拿只读权限，发布只走手动 workflow_dispatch；生成区由脚本更新，版本与锁文件一致。',
    semantic: true,
    patterns: [
      /^\.github\/(?!ISSUE_TEMPLATE\/)/u,
      /^\.githooks\//u,
      /^scripts\//u,
      /^config\//u,
      /^package\.json$/u,
      /^pnpm-lock\.yaml$/u,
      /^pnpm-workspace\.yaml$/u,
      /^tsconfig[^/]*\.json$/u,
      /^knip\.json$/u,
      /^lean-toolchain$/u,
      /^patches\//u,
      /^\.opencodereview\//u,
      /^\.worktreeinclude$/u,
      /^\.(?:editorconfig|gitattributes|gitignore|oxlintrc\.json|prettierignore)$/u,
    ],
    keywords: ['workflow', 'release', 'publish', 'package', 'lock'],
  },
  {
    id: 'docs',
    label: '文档',
    verify: '文档与代码一致；生成区已更新，中英文同步。',
    semantic: false,
    patterns: [/^docs\//u, /^references\//u, /^assets\//u, /^README/u, /^\.agents\//u, /^\.github\/ISSUE_TEMPLATE\//u],
    keywords: ['readme', 'docs', 'guide'],
  },
];

const OTHER: StationSpec = {
  id: 'other',
  label: '未归类',
  verify: '未归类路径需人工判断所属链路并补测试。',
  semantic: false,
  patterns: [],
  keywords: [],
};

const LIMITS = [
  '列表取自生成时刻 state=open 且 base 为目标分支的同仓 PR，排除本 PR 与 fork；之后新开、更新、关闭或改基的 PR 不在比较内。读取前后各取一次列表，两次一致才输出。',
  '行范围只在双方 base.sha 相同且文件带 patch 时比较，按 hunk 头的基线行号计算，相交或相邻都列出；缺少 patch 或基线不同会明确标为未比较，并给出完整 GitHub diff 定位。',
  '功能域由路径推断，纯文档、测试与未归类路径不计入语义风险。',
  '在办 PR 列表按页读取并校验重复页，不再限制同分支并行 PR 数量；单个 PR 的普通 API 最多读取 3000 个文件，整页边界按 changed_files 收口。',
  '超过 3000 个文件的 PR 改用 Git tree 还原的文件清单，并按 changed_files 核对数量；缺少还原或数量不一致会拒绝生成，不生成部分报告。',
];

const DIFF_CSS = `
.patch-wrap{min-width:0;max-width:100%}
.diff{max-width:100%;margin:0;padding:10px 12px;overflow:auto;border:1px solid var(--line);border-radius:8px;background:var(--subtle);font-family:var(--font-mono);font-size:14px;font-weight:500;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;tab-size:8}
.diff code{display:block;min-width:0;font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.diff-line{display:block;min-width:0;padding:0 4px;border-radius:4px}
.diff-add{background:color-mix(in srgb,var(--success) 16%,transparent);color:var(--success)}
.diff-del{background:color-mix(in srgb,var(--danger) 16%,transparent);color:var(--danger)}
.diff-hunk{background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--accent)}
.diff-meta{color:var(--muted);background:color-mix(in srgb,var(--muted) 6%,transparent)}`;

const CSS = `
.tour,.report{--purple:#6639ba;--purple-bg:#fbefff;--amber:#7d4e00;--amber-bg:#fff8c5}
@media (prefers-color-scheme: dark){.tour,.report{--purple:#d2a8ff;--purple-bg:#32234b;--amber:#e3b341;--amber-bg:#382a12}}
.count{color:var(--muted);font-variant-numeric:tabular-nums}
.chapter{scroll-margin-top:8px}
.chapter-kicker{color:var(--muted);font-size:14px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;margin-right:7px}
.chapter-note{color:var(--muted)}
.segment label,.filters label{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border:1px solid var(--line);border-radius:999px;font-size:14px;font-weight:600;line-height:1.25;overflow-wrap:anywhere}
.chip--green{border-color:color-mix(in srgb,var(--success) 30%,transparent);background:color-mix(in srgb,var(--success) 12%,var(--card));color:var(--success)}
.chip--red{border-color:color-mix(in srgb,var(--danger) 30%,transparent);background:color-mix(in srgb,var(--danger) 12%,var(--card));color:var(--danger)}
.chip--amber{border-color:color-mix(in srgb,var(--amber) 30%,transparent);background:var(--amber-bg);color:var(--amber)}
.chip--purple{border-color:color-mix(in srgb,var(--purple) 30%,transparent);background:var(--purple-bg);color:var(--purple)}
.diagram{margin:0;padding:12px;border:1px solid var(--line);border-radius:8px;background:var(--subtle)}
.flow{display:flex;flex-wrap:wrap;align-items:stretch;gap:7px 10px}
.node{display:grid;align-content:center;min-width:0;flex:1 1 150px;padding:7px 10px;border:1px solid var(--line);border-radius:8px;background:var(--card)}
.flow a{color:inherit;text-decoration:none}
.flow a:hover strong{color:var(--accent)}
.node strong{font-size:14px;overflow-wrap:anywhere}
.node small{color:var(--muted);overflow-wrap:anywhere}
.node--data{border-color:color-mix(in srgb,var(--accent) 45%,transparent)}
.node--output{border-color:color-mix(in srgb,var(--success) 45%,transparent)}
.node--check{border-color:color-mix(in srgb,var(--amber) 45%,transparent)}
.flow-step{display:flex;align-items:stretch;gap:10px;min-width:0;flex:1 1 150px}
.flow-step .node{flex:1 1 auto}
.arrow{align-self:center;flex:none;color:var(--muted)}
.stop{overflow:hidden;scroll-margin-top:8px}
.stop-title{display:flex;align-items:center;flex-wrap:wrap;gap:6px 9px;padding:10px 14px;background:var(--subtle);list-style:none}
.stop-title::-webkit-details-marker{display:none}
.stop-title::marker{content:""}
.stop-title::before{content:"›";font-size:18px;color:var(--muted)}
.stop[open]>.stop-title::before{transform:rotate(90deg)}
.stop-title strong{flex:1;min-width:0;overflow-wrap:anywhere}
.stop-title code{overflow-wrap:anywhere}
.stop-body{display:grid;gap:9px;padding:12px 14px}
.source{color:var(--muted);font-size:14px;overflow-wrap:anywhere}
${DIFF_CSS}
.reviewed{display:inline-flex;align-items:center;gap:4px;justify-self:start;color:var(--muted)}
.nav{padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.segment,.filters{display:flex;align-items:center;flex-wrap:wrap;gap:4px}
.segment label,.filters label{cursor:pointer;border-radius:6px}
.progress{font-variant-numeric:tabular-nums}
.tour{counter-reset:tour-done}
.tour>.tour{width:100%;min-width:0;margin:0}
.tour [data-tour-check]:checked{counter-increment:tour-done}
.progress::before{content:counter(tour-done)}
input#tour-filter-all:checked~.nav [for=tour-filter-all],input#tour-filter-watch:checked~.nav [for=tour-filter-watch]{border-color:color-mix(in srgb,var(--accent) 30%,transparent);background:color-mix(in srgb,var(--accent) 12%,var(--card));color:var(--accent)}
input#tour-filter-all:focus-visible~.nav [for=tour-filter-all],input#tour-filter-watch:focus-visible~.nav [for=tour-filter-watch]{outline:2px solid var(--accent);outline-offset:2px}
.tour:has(#tour-filter-watch:checked) .stop:not(.watch){display:none}
.tour:has(#tour-filter-watch:checked) .chapter:not(:has(.watch)){display:none}
.legend{display:flex;flex-wrap:wrap;gap:4px;list-style:none;margin:0;padding:0}
.tour-table{min-width:1120px;table-layout:fixed}
.tour-table .col-pr{width:12%}.tour-table .col-status{width:14%}.tour-table .col-path{width:21%}.tour-table .col-lines{width:20%}.tour-table .col-domains{width:13%}.tour-table .col-advice{width:20%}
.tour-table td:nth-child(2) .chip{white-space:nowrap}
.sha-link code{white-space:nowrap}
.graph{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--subtle)}
.graph-node{display:flex;align-items:center;gap:6px;padding:6px 9px;border:1px solid var(--line);border-radius:6px;font-weight:650;text-decoration:none;overflow-wrap:anywhere}
.graph-node:hover{border-color:currentColor}
.graph-node.textual{border-color:color-mix(in srgb,var(--danger) 30%,transparent);background:color-mix(in srgb,var(--danger) 12%,var(--card));color:var(--danger)}
.graph-node.semantic{border-color:color-mix(in srgb,var(--purple) 30%,transparent);background:var(--purple-bg);color:var(--purple)}
.graph-node.shared{border-color:color-mix(in srgb,var(--amber) 30%,transparent);background:var(--amber-bg);color:var(--amber)}
.graph-node.clean{border-color:color-mix(in srgb,var(--success) 30%,transparent);background:color-mix(in srgb,var(--success) 12%,var(--card));color:var(--success)}
.graph-node.subject{border-color:color-mix(in srgb,var(--accent) 30%,transparent);background:color-mix(in srgb,var(--accent) 12%,var(--card));color:var(--accent)}
.callout{padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--subtle)}
input#collision-filter-all:checked~.filters [for=collision-filter-all],input#collision-filter-textual:checked~.filters [for=collision-filter-textual],input#collision-filter-semantic:checked~.filters [for=collision-filter-semantic],input#collision-filter-shared:checked~.filters [for=collision-filter-shared]{border-color:color-mix(in srgb,var(--accent) 30%,transparent);background:color-mix(in srgb,var(--accent) 12%,var(--card));color:var(--accent)}
input#collision-filter-all:focus-visible~.filters [for=collision-filter-all],input#collision-filter-textual:focus-visible~.filters [for=collision-filter-textual],input#collision-filter-semantic:focus-visible~.filters [for=collision-filter-semantic],input#collision-filter-shared:focus-visible~.filters [for=collision-filter-shared]{outline:2px solid var(--accent);outline-offset:2px}
input#collision-filter-textual:checked~.table-wrap tr[data-kinds]:not([data-kinds~=textual]){display:none}
input#collision-filter-semantic:checked~.table-wrap tr[data-kinds]:not([data-kinds~=semantic]){display:none}
input#collision-filter-shared:checked~.table-wrap tr[data-kinds]:not([data-kinds~=shared]){display:none}
@media (max-width:560px){.flow{flex-direction:column}.arrow{transform:rotate(90deg)}table{min-width:460px}}
`;
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRecordArray(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every((item) => isRecord(item));
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function validCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function reject(message: string): never {
  throw new Error(message);
}

function validRepository(value: unknown): string | undefined {
  if (typeof value !== 'string' || !REPOSITORY_PATTERN.test(value)) return undefined;
  const parts = value.split('/');
  return parts.some((part) => part === '.' || part === '..') ? undefined : value;
}

function validSha(value: unknown): string | undefined {
  return typeof value === 'string' && SHA_PATTERN.test(value) ? value : undefined;
}

function validBranch(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255) return reject('无效的目标分支');
  if (value.startsWith('/') || /\s/u.test(value) || hasControlCharacters(value)) return reject('无效的目标分支');
  return value;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function encodeComponent(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*~]/gu, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodePath(path: string): string | undefined {
  if (!path || path.startsWith('/') || path.includes('\\') || hasControlCharacters(path)) return undefined;
  const parts = path.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return undefined;
  try {
    return parts.map(encodeComponent).join('/');
  } catch {
    return undefined;
  }
}

function blobUrl(repo: string | undefined, sha: string | undefined, path: string, anchor = ''): string | undefined {
  const encoded = encodePath(path);
  if (!repo || !sha || encoded === undefined) return undefined;
  return `https://github.com/${repo}/blob/${sha}/${encoded}${anchor}`;
}

function pullFilesUrl(repo: string | undefined, number: number): string | undefined {
  return repo && positiveInteger(number) ? `https://github.com/${repo}/pull/${number}/files` : undefined;
}

function openPullsUrl(repo: string | undefined, target: string): string | undefined {
  if (!repo) return undefined;
  return `https://github.com/${repo}/pulls?q=is%3Apr+is%3Aopen+base%3A${encodeComponent(target)}`;
}

function specFor(station: Station): StationSpec {
  return STATIONS.find((spec) => spec.id === station) ?? OTHER;
}

function stationFor(path: string): Station {
  if (DOCUMENT_PATTERN.test(path) || DOCUMENT_NAMES.test(path)) return 'docs';
  for (const spec of STATIONS) {
    if (spec.patterns.some((pattern) => pattern.test(path))) return spec.id;
  }
  return OTHER.id;
}

function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  for (const match of patch.matchAll(new RegExp(HUNK_PATTERN, 'gmu'))) {
    hunks.push({
      oldStart: Number.parseInt(match[1], 10),
      oldLength: match[2] === undefined ? 1 : Number.parseInt(match[2], 10),
      newStart: Number.parseInt(match[3], 10),
    });
  }
  return hunks;
}

function oldRange(hunk: Hunk): Range {
  if (hunk.oldLength === 0) return { start: hunk.oldStart, end: hunk.oldStart + 1 };
  return { start: hunk.oldStart, end: hunk.oldStart + hunk.oldLength - 1 };
}

function describeOld(hunk: Hunk): string {
  if (hunk.oldLength === 0) return `L${hunk.oldStart}后`;
  const end = hunk.oldStart + hunk.oldLength - 1;
  return end === hunk.oldStart ? `L${hunk.oldStart}` : `L${hunk.oldStart}-${end}`;
}

function intersects(left: Range, right: Range): boolean {
  return left.start <= right.end && right.start <= left.end;
}

function isHit(line: string): boolean {
  return HIT_PATTERN.test(line);
}

function statusLabel(status: string): string {
  return STATUS_LABELS.get(status) ?? '变更';
}

function parseApiFile(raw: unknown, number: number): ApiFile {
  if (!isRecord(raw) || typeof raw.filename !== 'string' || !raw.filename) return reject(`PR #${number} 的文件记录无效`);
  const status = typeof raw.status === 'string' ? raw.status : '';
  const previous = typeof raw.previous_filename === 'string' && raw.previous_filename ? raw.previous_filename : undefined;
  const patch = typeof raw.patch === 'string' && raw.patch ? raw.patch : undefined;
  return { filename: raw.filename, status, previous, patch };
}

function parsePull(raw: unknown): Pull | undefined {
  if (!isRecord(raw) || !positiveInteger(raw.number) || typeof raw.state !== 'string') return undefined;
  if (!isRecord(raw.head) || !isRecord(raw.base)) return undefined;
  if (!isRecord(raw.head.repo) || !isRecord(raw.base.repo)) return undefined;
  const head = raw.head;
  const base = raw.base;
  const headRepo = raw.head.repo;
  const baseRepo = raw.base.repo;
  const headSha = validSha(head.sha);
  const baseSha = validSha(base.sha);
  if (!headSha || !baseSha || typeof base.ref !== 'string' || !base.ref) return undefined;
  if (typeof headRepo.full_name !== 'string' || typeof baseRepo.full_name !== 'string') return undefined;
  const changedFiles =
    typeof raw.changed_files === 'number' && Number.isSafeInteger(raw.changed_files) && raw.changed_files >= 0
      ? raw.changed_files
      : undefined;
  return {
    number: raw.number,
    headSha,
    baseSha,
    baseRef: base.ref,
    headRepo: headRepo.full_name,
    baseRepo: baseRepo.full_name,
    state: raw.state,
    changedFiles,
  };
}

function readPullDetail(read: ReadApi, number: number): Pull {
  const pull = parsePull(read(`pulls/${number}`));
  if (!pull || pull.number !== number) return reject(`PR #${number} 的详情无效`);
  return pull;
}

function readFiles(read: ReadApi, number: number, expected: number): ApiFile[] {
  const files: ApiFile[] = [];
  const seen = new Set<string>();
  for (let pageNumber = 1; pageNumber <= MAX_FILE_PAGES; pageNumber += 1) {
    const response = read(`pulls/${number}/files?per_page=${PAGE_SIZE}&page=${pageNumber}`);
    if (!isRecordArray(response)) return reject(`PR #${number} 的文件列表第 ${pageNumber} 页无效`);
    for (const raw of response) {
      const file = parseApiFile(raw, number);
      if (seen.has(file.filename)) return reject(`PR #${number} 的文件重复`);
      seen.add(file.filename);
      files.push(file);
    }
    if (files.length === expected) return files;
    if (response.length < PAGE_SIZE) {
      return reject(`PR #${number} 的文件数量 ${files.length} 与 changed_files ${expected} 不一致`);
    }
  }
  return reject(`PR #${number} 的文件超过 ${MAX_FILE_PAGES * PAGE_SIZE} 个，无法完整核对`);
}

function readOpenPulls(read: ReadApi, repo: string, target: string): Map<number, Pull> {
  const pulls = new Map<number, Pull>();
  let pageNumber = 1;
  for (;;) {
    const response = read(`pulls?state=open&base=${encodeComponent(target)}&per_page=${PAGE_SIZE}&page=${pageNumber}`);
    if (!isRecordArray(response)) return reject(`在办 PR 列表第 ${pageNumber} 页无效`);
    let fresh = 0;
    for (const raw of response) {
      const pull = parsePull(raw);
      if (!pull || pull.state !== 'open' || pull.baseRepo !== repo || pull.baseRef !== target) {
        return reject(`在办 PR 列表第 ${pageNumber} 页含有无效记录`);
      }
      if (pulls.has(pull.number)) continue;
      pulls.set(pull.number, pull);
      fresh += 1;
    }
    if (response.length < PAGE_SIZE) return pulls;
    if (fresh === 0) return reject(`在办 PR 列表第 ${pageNumber} 页重复，无法继续分页`);
    pageNumber += 1;
  }
}

function apiFileOf(file: ChangedFile): ApiFile {
  if (!isRecord(file) || typeof file.filename !== 'string' || !file.filename) return reject('还原的文件记录无效');
  const previous = typeof file.previous_filename === 'string' && file.previous_filename ? file.previous_filename : undefined;
  const patch = typeof file.patch === 'string' && file.patch ? file.patch : undefined;
  return { filename: file.filename, status: typeof file.status === 'string' ? file.status : '', previous, patch };
}

function restoredFiles(files: readonly ChangedFile[], expected: number): ApiFile[] {
  if (!coversChanges(files, expected)) return reject(`还原的文件数量 ${files.length} 与 changed_files ${expected} 不一致`);
  return files.map(apiFileOf);
}

function readPeerFiles(
  read: ReadApi,
  number: number,
  changedFiles: number,
  base: string,
  head: string,
  largeFiles: ((number: number, base: string, head: string) => ChangedFile[]) | undefined,
): ApiFile[] {
  if (changedFiles <= API_FILE_LIMIT) return readFiles(read, number, changedFiles);
  if (!largeFiles) return reject(`PR #${number} 超过 3000 个文件且未提供 Git tree 还原`);
  return restoredFiles(largeFiles(number, base, head), changedFiles);
}

function readSelfFiles(s: Snapshot, read: ReadApi, number: number, changedFiles: number): ApiFile[] {
  if (changedFiles > API_FILE_LIMIT) return restoredFiles(s.files, changedFiles);
  const files = readFiles(read, number, changedFiles);
  if (!sameFileList(files, s.files)) return reject(`PR #${number} 的文件与快照不一致`);
  return files;
}

function samePulls(before: Map<number, Pull>, after: Map<number, Pull>): boolean {
  if (before.size !== after.size) return false;
  for (const [number, pull] of before) {
    const current = after.get(number);
    if (!current || current.headSha !== pull.headSha || current.baseSha !== pull.baseSha) return false;
  }
  return true;
}

function indexFiles(files: readonly ApiFile[]): Map<string, ApiFile> {
  const index = new Map<string, ApiFile>();
  for (const file of files) {
    index.set(file.filename, file);
    if (file.previous !== undefined) index.set(file.previous, file);
  }
  return index;
}

function sameFileList(api: readonly ApiFile[], snapshot: readonly ChangedFile[]): boolean {
  if (api.length !== snapshot.length) return false;
  return api.every((file, index) => {
    const current = snapshot[index];
    return (
      current !== undefined &&
      current.filename === file.filename &&
      (current.previous_filename ?? undefined) === file.previous &&
      current.status === file.status
    );
  });
}

function domainsOf(files: readonly ApiFile[], shared: ReadonlySet<string>): Set<Station> {
  const domains = new Set<Station>();
  for (const file of files) {
    if (shared.has(file.filename) || (file.previous !== undefined && shared.has(file.previous))) continue;
    const station = stationFor(file.filename);
    if (specFor(station).semantic) domains.add(station);
  }
  return domains;
}

function lineNotes(path: string, ours: ApiFile, theirs: ApiFile, sameBase: boolean): string[] {
  if (ours.patch === undefined || theirs.patch === undefined) return [`${path}:未比较（缺少 patch）`];
  if (!sameBase) return [`${path}:未比较（基线不同）`];
  const ourHunks = parseHunks(ours.patch);
  const theirHunks = parseHunks(theirs.patch);
  if (ourHunks.length === 0 || theirHunks.length === 0) return [`${path}:未比较（patch 无 hunk）`];
  const hits: string[] = [];
  for (const ourHunk of ourHunks) {
    for (const theirHunk of theirHunks) {
      if (intersects(oldRange(ourHunk), oldRange(theirHunk))) {
        hits.push(`${path}:${describeOld(ourHunk)}×${describeOld(theirHunk)}`);
      }
    }
  }
  if (hits.length === 0) return [`${path}:无相交`];
  return hits;
}

function overlapFor(
  peer: Pull,
  peerFiles: readonly ApiFile[],
  ours: readonly ApiFile[],
  oursIndex: ReadonlyMap<string, ApiFile>,
  base: string,
): Overlap | undefined {
  const peerIndex = indexFiles(peerFiles);
  const shared = new Set<string>();
  const compared = new Set<string>();
  const lines: string[] = [];
  for (const [name, theirFile] of peerIndex) {
    const ourFile = oursIndex.get(name);
    if (!ourFile) continue;
    shared.add(name);
    shared.add(ourFile.filename);
    shared.add(theirFile.filename);
    if (ourFile.previous !== undefined) shared.add(ourFile.previous);
    if (theirFile.previous !== undefined) shared.add(theirFile.previous);
    const key = `${ourFile.filename}\u0000${theirFile.filename}`;
    if (compared.has(key)) continue;
    compared.add(key);
    lines.push(...lineNotes(name, ourFile, theirFile, peer.baseSha === base));
  }
  lines.sort();
  const ourDomains = domainsOf(ours, shared);
  const theirDomains = domainsOf(peerFiles, shared);
  const domains = STATIONS.filter((spec) => spec.semantic && ourDomains.has(spec.id) && theirDomains.has(spec.id)).map((spec) => spec.id);
  if (shared.size === 0 && domains.length === 0) return undefined;
  return { number: peer.number, sha: peer.headSha, paths: [...shared].sort(), domains, lines };
}

function severity(overlap: Overlap): number {
  if (overlap.lines.some(isHit)) return 3;
  if (overlap.paths.some((path) => stationFor(path) !== 'docs')) return 2;
  if (overlap.paths.length > 0) return 1;
  return 0;
}

export function findOverlaps(
  s: Snapshot,
  read: ReadApi,
  largeFiles?: (number: number, base: string, head: string) => ChangedFile[],
): Overlap[] {
  const repo = validRepository(s.repo) ?? reject('无效的仓库');
  const sha = validSha(s.sha) ?? reject('无效的提交');
  const base = validSha(s.base) ?? reject('无效的基线提交');
  const number = positiveInteger(s.number) ? s.number : reject('无效的 PR 编号');
  const target = validBranch(s.target);
  if (s.local === true) return reject('本地预览无法核对并行 PR');
  if (!Array.isArray(s.files) || s.files.length !== s.total) return reject('快照文件清单不完整');
  const self = readPullDetail(read, number);
  if (
    self.state !== 'open' ||
    self.headSha !== sha ||
    self.baseSha !== base ||
    self.headRepo !== repo ||
    self.baseRepo !== repo ||
    self.baseRef !== target
  ) {
    return reject(`PR #${number} 的身份与快照不一致`);
  }
  const changedFiles = self.changedFiles ?? reject(`PR #${number} 缺少 changed_files`);
  const ours = readSelfFiles(s, read, number, changedFiles);
  const before = readOpenPulls(read, repo, target);
  if (before.get(number)?.headSha !== sha) return reject(`PR #${number} 不在目标分支的在办列表中`);
  if (before.get(number)?.baseSha !== base) return reject('目标分支在读取期间发生变化，请重新生成');
  const peers = [...before.values()].filter((pull) => pull.number !== number && pull.headRepo === repo);
  const oursIndex = indexFiles(ours);
  const overlaps = peers.flatMap((peer) => {
    const detail = readPullDetail(read, peer.number);
    if (
      detail.state !== 'open' ||
      detail.headSha !== peer.headSha ||
      detail.baseSha !== peer.baseSha ||
      detail.headRepo !== repo ||
      detail.baseRepo !== repo ||
      detail.baseRef !== target
    ) {
      return reject(`PR #${peer.number} 在读取期间发生变化，请重新生成`);
    }
    const peerChanged = detail.changedFiles ?? reject(`PR #${peer.number} 缺少 changed_files`);
    const peerFiles = readPeerFiles(read, peer.number, peerChanged, detail.baseSha, detail.headSha, largeFiles);
    const overlap = overlapFor(detail, peerFiles, ours, oursIndex, base);
    return overlap ? [overlap] : [];
  });
  const after = readOpenPulls(read, repo, target);
  if (!samePulls(before, after)) return reject('在办 PR 列表在读取期间发生变化，请重新生成');
  return overlaps.sort((left, right) => severity(right) - severity(left) || left.number - right.number);
}

function relatedStations(test: ChangedFile, groups: ReadonlyMap<Station, ChangedFile[]>): Map<Station, string> {
  const related = new Map<Station, string>();
  const patch = test.patch ?? '';
  for (const [station, files] of groups) {
    if (!patch || station === 'tests' || station === 'docs' || station === 'other') continue;
    const source = files.findLast(({ filename }) => filename.length <= patch.length && patch.includes(filename));
    if (source) related.set(station, `patch 提到 ${source.filename}`);
  }
  const lower = test.filename.toLowerCase();
  for (const spec of STATIONS) {
    if (spec.id === 'tests' || spec.id === 'docs' || related.has(spec.id)) continue;
    const keyword = spec.keywords.find((word) => lower.includes(word));
    if (keyword !== undefined) related.set(spec.id, `文件名含 ${keyword}`);
  }
  return related;
}

function isWatch(file: ChangedFile): boolean {
  return file.patch === undefined || file.status === 'renamed' || file.status === 'removed';
}

function tourChapters(s: Snapshot): TourChapter[] {
  if (!validCount(s.total)) return reject('快照文件总数无效');
  if (s.files.length !== s.total) return reject(`快照文件清单不完整：${s.files.length} / ${s.total}`);
  for (const file of s.files) {
    if (typeof file.filename !== 'string' || !file.filename) return reject('快照文件记录缺少路径');
    if (file.countsKnown !== false && (!validCount(file.additions) || !validCount(file.deletions))) {
      return reject(`快照文件 ${file.filename} 的行数无效`);
    }
  }
  const groups = new Map<Station, ChangedFile[]>();
  for (const file of s.files) {
    const station = stationFor(file.filename);
    const group = groups.get(station);
    if (group) group.push(file);
    else groups.set(station, [file]);
  }
  const relations = new Map<string, Map<Station, string>>();
  for (const test of groups.get('tests') ?? []) relations.set(test.filename, relatedStations(test, groups));
  const order: readonly Station[] = [...STATIONS.map((spec) => spec.id), OTHER.id];
  const chapters: TourChapter[] = [];
  const testNumbers = new Map<string, number>();
  const chapterIndex = new Map<Station, number>();
  let number = 0;
  for (const station of order) {
    const files = groups.get(station) ?? [];
    if (files.length === 0) continue;
    chapterIndex.set(station, chapters.length + 1);
    const stops: TourStop[] = [];
    for (const file of files) {
      number += 1;
      if (station === 'tests') testNumbers.set(file.filename, number);
      stops.push({ file, number, test: station === 'tests', watch: isWatch(file), links: [] });
    }
    chapters.push({ station, stops, related: [] });
  }
  for (const chapter of chapters) {
    for (const stop of chapter.stops) {
      if (stop.test) stop.links = linksFor(stop.file.filename, relations, chapterIndex);
    }
    if (chapter.station === 'tests') continue;
    const related: TourReference[] = [];
    for (const [filename, stations] of relations) {
      const reason = stations.get(chapter.station);
      const target = testNumbers.get(filename);
      if (reason !== undefined && target !== undefined) related.push({ number: target, filename, reason });
    }
    chapter.related = related;
  }
  return chapters;
}

function linksFor(
  filename: string,
  relations: ReadonlyMap<string, ReadonlyMap<Station, string>>,
  chapterIndex: ReadonlyMap<Station, number>,
): TourLink[] {
  const links: TourLink[] = [];
  const stations = relations.get(filename);
  if (!stations) return links;
  for (const [station, reason] of stations) {
    const index = chapterIndex.get(station);
    if (index !== undefined) links.push({ station, index, reason });
  }
  return links;
}

function patchKind(line: string): PatchKind {
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('\\ No newline')) return 'meta';
  return 'context';
}

function patchLines(patch: string): PatchLine[] {
  return (patch.match(/[^\n]*\n|[^\n]+$/gu) ?? []).map((text) => ({ text, kind: patchKind(text) }));
}

function diffLine(text: string, kind: PatchKind): string {
  return `<span class="diff-line diff-${kind}">${escapeHtml(text)}</span>`;
}

function patchMarkup(patch: string | undefined, split = false, forcedKind?: PatchKind, comparison?: ChangedFile['comparison']): string {
  if (patch === undefined) return '<p class="source">未提供 patch，不生成补丁正文。</p>';
  if (patch === '') return comparison ? '<p class="source">两份文件的正文相同。</p>' : '<p class="source">上游提供的 patch 为空。</p>';
  const content = forcedKind
    ? diffLine(patch, forcedKind)
    : patchLines(patch)
        .map((line) => diffLine(line.text, line.kind))
        .join('');
  const note = comparison
    ? '按共同基线和当前提交的完整文件' +
      (comparison.paired ? '分别列出修改前（−）和修改后（+）的全文。' : '逐行对照，保留未修改行。') +
      (split ? '本卷接续前后文。' : '')
    : split
      ? 'patch 连续分卷，以下为本卷对应的完整原文片段。'
      : '上游提供的 patch，完整列出。';
  return `<div class="patch-wrap"><p class="source">${note}</p><pre class="diff" data-patch="${split ? 'volume' : 'full'}"><code>${content}</code></pre></div>`;
}

function stopMarkup(
  s: Snapshot,
  stop: TourStop,
  repo: string | undefined,
  sha: string | undefined,
  base: string | undefined,
  diffUrl: string | undefined,
): string {
  const file = stop.file;
  const hunk = HUNK_PATTERN.exec(file.patch ?? '');
  const anchor = hunk ? `#L${Math.max(1, Number(hunk[3]))}` : '';
  const basePath = file.status === 'renamed' && file.previous_filename ? file.previous_filename : file.filename;
  const headLink = file.status === 'removed' ? undefined : blobUrl(repo, sha, file.filename, anchor);
  const baseLink = file.status === 'added' ? undefined : blobUrl(repo, file.comparison?.base ?? base, basePath);
  const sourceParts = [
    headLink ? `<a href="${headLink}" target="_blank" rel="noreferrer">当前源码</a>` : '',
    baseLink ? `<a href="${baseLink}" target="_blank" rel="noreferrer">基线源码</a>` : '',
    diffUrl ? `<a href="${diffUrl}" target="_blank" rel="noreferrer">完整 diff</a>` : '',
  ].filter(Boolean);
  const source = sourceParts.length > 0 ? sourceParts.join(' · ') : '查看改动';
  const counts = file.countsKnown === false ? '' : `<span class="count">+${file.additions} −${file.deletions}</span>`;
  const chips = [
    stop.test ? '<span class="chip chip--green">测试</span>' : `<span class="chip">${escapeHtml(statusLabel(file.status))}</span>`,
    file.status === 'removed' ? '<span class="chip chip--amber">删除</span>' : '',
    file.status === 'renamed' ? '<span class="chip chip--amber">重命名</span>' : '',
    file.comparison ? '<span class="chip">文件对照</span>' : '',
    !file.comparison && file.patch === undefined ? '<span class="chip chip--amber">未提供 patch</span>' : '',
    counts,
  ].filter(Boolean);
  const previous = file.status === 'renamed' && file.previous_filename ? file.previous_filename : '';
  const rename = previous
    ? `<p class="source">原 <code data-previous-path="${escapeHtml(previous)}">${escapeHtml(previous)}</code></p>`
    : '';
  const links = stop.links.length
    ? `<p class="source">关联站点：${stop.links
        .map((link) => `<a href="#tour-station-${link.station}">第 ${link.index} 站</a>（${escapeHtml(link.reason)}）`)
        .join('、')}</p>`
    : '';
  const view = stop.patchView;
  const patch = patchMarkup(view ? view.text : (file.comparison?.text ?? file.patch), view?.split === true, view?.kind, file.comparison);
  return `<details class="stop${stop.watch ? ' watch' : ''}" id="tour-stop-${stop.number}" data-path="${escapeHtml(file.filename)}" data-status="${escapeHtml(file.status)}"><summary class="stop-title"><strong>${stop.number}. <code>${escapeHtml(file.filename)}</code></strong>${chips.join('')}</summary><div class="stop-body"><p class="source">${source}</p>${rename}${links}${patch}<label class="reviewed"><input type="checkbox" data-tour-check>已核对</label></div></details>`;
}

function chapterCount(chapter: TourChapter) {
  return chapter.stops.length ? chapter.stops.length + ' 项' : chapter.related.length + ' 条关联测试';
}

function chapterMarkup(
  s: Snapshot,
  chapter: TourChapter,
  index: number,
  repo: string | undefined,
  sha: string | undefined,
  base: string | undefined,
  diffUrl: string | undefined,
): string {
  const spec = specFor(chapter.station);
  const stops = chapter.stops.map((stop) => stopMarkup(s, stop, repo, sha, base, diffUrl)).join('');
  const related = chapter.related.length
    ? `<p class="source">相关测试：${chapter.related
        .map((item) => `<a href="#tour-stop-${item.number}">${escapeHtml(item.filename)}</a>（${escapeHtml(item.reason)}）`)
        .join(' · ')}</p>`
    : '';
  return `<section class="chapter stack" id="tour-station-${chapter.station}" data-station="${chapter.station}"><h2 class="chapter-title"><span class="chapter-kicker">第 ${index} 站</span>${escapeHtml(spec.label)}<span class="muted"> · ${chapterCount(chapter)}</span></h2><p class="chapter-note">应核实：${escapeHtml(spec.verify)}</p>${stops}${related}</section>`;
}

function stationVariant(station: Station): string {
  if (station === 'host') return ' node--data';
  if (station === 'delivery') return ' node--output';
  if (station === 'tests' || station === 'release') return ' node--check';
  return '';
}

function routeDiagram(chapters: readonly TourChapter[], indexes: readonly number[] = chapters.map((_, index) => index + 1)): string {
  const items = chapters.map((chapter, index) => {
    const spec = specFor(chapter.station);
    const node = `<a class="node${stationVariant(chapter.station)}" href="#tour-station-${chapter.station}"><strong>第 ${indexes[index]} 站 · ${escapeHtml(spec.label)}</strong><small>${chapterCount(chapter)}</small></a>`;
    return index === 0 ? node : `<span class="flow-step"><span class="arrow" aria-hidden="true">→</span>${node}</span>`;
  });
  return `<figure class="diagram"><div class="flow">${items.join('')}</div></figure>`;
}

function tourDocument(s: Snapshot): TourDocument {
  const chapters = tourChapters(s);
  return {
    chapters,
    total: chapters.reduce((sum, chapter) => sum + chapter.stops.length, 0),
    watchCount: chapters.reduce((sum, chapter) => sum + chapter.stops.filter((stop) => stop.watch).length, 0),
  };
}

function tourParts(entries: readonly TourEntry[]): TourPart[] {
  const parts: TourPart[] = [];
  for (const entry of entries) {
    let part = parts.at(-1);
    if (part?.chapter.station !== entry.chapter.station) {
      part = { chapter: { station: entry.chapter.station, stops: [], related: [] }, index: entry.chapterIndex };
      parts.push(part);
    }
    if ('stop' in entry) part.chapter.stops.push(entry.stop);
    else part.chapter.related.push(entry.reference);
  }
  return parts;
}

function tourContent(s: Snapshot, parts?: readonly TourPart[], document = tourDocument(s)): string {
  const repo = validRepository(s.repo);
  const sha = validSha(s.sha);
  const base = validSha(s.base);
  const chapters = parts ? parts.map((part) => part.chapter) : document.chapters;
  const indexes = parts ? parts.map((part) => part.index) : chapters.map((_, index) => index + 1);
  const total = document.total;
  const watchCount = parts
    ? parts.reduce((sum, part) => sum + part.chapter.stops.filter((stop) => stop.watch).length, 0)
    : document.watchCount;
  const diffUrl = pullFilesUrl(repo, s.number);
  const prUrl = repo && positiveInteger(s.number) ? `https://github.com/${repo}/pull/${s.number}` : undefined;
  const compareUrl = repo && sha && base ? `https://github.com/${repo}/compare/${base}...${sha}` : undefined;
  const chips = [
    `<span class="chip">${total} 个文件</span>`,
    `<span class="chip">${document.chapters.length} 站</span>`,
    prUrl ? `<a class="chip" href="${prUrl}" target="_blank" rel="noreferrer">打开 PR #${s.number}</a>` : '',
    compareUrl ? `<a class="chip" href="${compareUrl}" target="_blank" rel="noreferrer">对照基线与 head</a>` : '',
  ].filter(Boolean);
  const route = chapters
    .map((chapter, index) => `第 ${indexes[index]} 站 ${specFor(chapter.station).label}（${chapterCount(chapter)}）`)
    .join(' → ');
  const sections = parts
    ? parts.map((part) => chapterMarkup(s, part.chapter, part.index, repo, sha, base, diffUrl)).join('')
    : chapters.map((chapter, index) => chapterMarkup(s, chapter, index + 1, repo, sha, base, diffUrl)).join('');
  const currentCount = parts ? parts.reduce((sum, part) => sum + part.chapter.stops.length, 0) : total;
  const scope = currentCount ? '本卷 ' + currentCount + ' 个文件' : '本卷列出相关测试';
  const note = `<p class="source">「需注意」= 未提供 patch、重命名或删除的文件。测试统一列在测试站，各站只放相关测试链接。</p>${parts ? `<p class="source">${scope} · 全集 ${total} 个文件 · 全集需注意 ${document.watchCount} 个。</p>` : ''}`;
  const progress = parts
    ? `<span class="chip progress"></span> <span class="count">/ ${currentCount} 本卷已核对 · 全集 ${total}</span>`
    : `<span class="chip progress"></span> <span class="count">/ ${total} 已核对</span>`;
  const controls = currentCount
    ? `<input class="sr-only" type="radio" name="tour-filter" id="tour-filter-all" aria-label="显示全部站点" checked><input class="sr-only" type="radio" name="tour-filter" id="tour-filter-watch" aria-label="只看需注意的文件"><nav class="nav row" aria-label="导览控制"><div class="segment"><label for="tour-filter-all">全部站点</label><label for="tour-filter-watch">需注意 <span>${watchCount}</span></label></div><span class="muted">${progress}</span></nav>`
    : '';
  return `<div class="tour"><section class="panel stack" aria-labelledby="tour-route"><div class="row"><h2 class="kicker" id="tour-route">阅读路线</h2><div class="segment">${chips.join('')}</div></div>${chapters.length ? routeDiagram(chapters, indexes) : '<p class="muted">本快照没有可导览的变更文件。</p>'}<details><summary>以文本阅读路线</summary><p class="chapter-note">${escapeHtml(route)}</p></details>${note}</section>${controls}${sections}</div>`;
}

function renderTour(s: Snapshot, parts?: readonly TourPart[], document?: TourDocument): string {
  return page(
    s,
    'Code Tour',
    '代码导览',
    '按站点核对改动。勾选只记录阅读进度，不表示审查通过，也不授予合入或发布权限。',
    tourContent(s, parts, document),
    CSS,
  );
}
function detailVolumes(
  s: Snapshot,
  kind: 'Code Tour' | 'PR Collision Detector',
  title: string,
  intro: string,
  record: string,
  number: number,
  id: string,
) {
  const href = pullFilesUrl(validRepository(s.repo), number);
  const link = href ? `<a href="${href}" target="_blank" rel="noreferrer">查看 PR #${number} 的完整 diff</a>` : '';
  return textPages(
    record,
    (part) =>
      page(
        { ...s, continuation: true },
        kind,
        title,
        intro,
        `<section class="panel stack" id="${id}"><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(part)}</pre>${link}</section>`,
      ),
    s.pageBytes,
  );
}

function entryVolumes(s: Snapshot, entry: TourEntry, document: TourDocument): Volume[] {
  const station = `第 ${entry.chapterIndex} 站 · ${specFor(entry.chapter.station).label}`;
  if ('reference' in entry) {
    const reference = entry.reference;
    return detailVolumes(
      s,
      'Code Tour',
      station,
      '关联测试 · 第 ' + reference.number + ' 处',
      reference.filename + '\n' + reference.reason,
      s.number,
      'tour-station-' + entry.chapter.station,
    );
  }
  const { file, number, links } = entry.stop;
  const title = station + ' · 第 ' + number + ' 处';
  const patch = file.comparison?.text ?? file.patch;
  const full = (text: string, kind?: PatchKind) =>
    renderTour(s, tourParts([{ ...entry, stop: { ...entry.stop, patchView: { text, split: true, kind } } }]), document);
  const separate = !patch || encodedBytes(full('+')) + CROSS_VOLUME_LINK_BYTES * (links.length + 1) > (s.pageBytes ?? budget);
  const metadata = separate
    ? detailVolumes(
        s,
        'Code Tour',
        title,
        specFor(entry.chapter.station).verify,
        [
          statusLabel(file.status) + ' · ' + file.filename,
          file.previous_filename ? '原路径 ' + file.previous_filename : '',
          file.countsKnown === false ? '' : `+${file.additions} −${file.deletions}`,
          ...links.map((link) => `关联第 ${link.index} 站 · ${link.reason}`),
          patch ? '补丁见后续分卷。' : file.comparison ? '两份文件的正文相同。' : '未提供 patch，不生成补丁正文。',
        ]
          .filter(Boolean)
          .join('\n'),
        s.number,
        'tour-stop-' + number,
      )
    : [];
  if (!patch) return metadata;
  const draw = separate
    ? (text: string, kind?: PatchKind) =>
        page(
          { ...s, continuation: true },
          'Code Tour',
          title,
          '文件信息见本处首卷。',
          patchMarkup(text, true, kind, file.comparison),
          DIFF_CSS,
        )
    : full;
  return metadata.concat(
    splitPages(
      patchLines(patch),
      (items) => draw(items.map((item) => item.text).join('')),
      (line) => textPages(line.text, (text) => draw(text, line.kind), s.pageBytes),
      undefined,
      s.pageBytes,
      (line) => Buffer.byteLength(line.text),
    ),
  );
}

export function tourPage(s: Snapshot): string {
  return renderTour(s);
}

function linkTourVolumes(s: Snapshot, volumes: Volume[]): Volume[] {
  const targets = new Map<string, number>();
  for (const [index, volume] of volumes.entries()) {
    for (const match of volume.body.matchAll(/\bid="([^"]+)"/gu)) {
      if (!targets.has(match[1])) targets.set(match[1], index + 1);
    }
  }
  return volumes.map((volume, index) => ({
    ...volume,
    body: volume.body.replace(/<a href="#([^"]+)">([^<]*)<\/a>/gu, (anchor, id: string, label: string) => {
      const target = targets.get(id);
      if (target === index + 1) return anchor;
      if (target === undefined) return `<span>${label}</span>`;
      if (s.local === true) return `<a href="./${localName('tour', target)}#${id}">${label}</a>`;
      return `<span>${label}<span class="muted">（见第 ${target} 卷）</span></span>`;
    }),
  }));
}

export function tourVolumes(s: Snapshot): Volume[] {
  const document = tourDocument(s);
  const entries = document.chapters.flatMap<TourEntry>((chapter, index) => [
    ...chapter.stops.map((stop) => ({ chapter, chapterIndex: index + 1, stop })),
    ...chapter.related.map((reference) => ({ chapter, chapterIndex: index + 1, reference })),
  ]);
  return linkTourVolumes(
    s,
    splitPages(
      entries,
      (items) => renderTour(s, items.length === entries.length ? undefined : tourParts(items), document),
      (entry) => entryVolumes(s, entry, document),
      (html) => encodedBytes(html) + CROSS_VOLUME_LINK_BYTES * (html.match(/<a href="#tour-(?:stop|station)-/gu)?.length ?? 0),
      s.pageBytes,
      (entry) => {
        if ('reference' in entry) return 0;
        const file = entry.stop.file;
        return Buffer.byteLength(file.comparison?.text ?? file.patch ?? '');
      },
    ),
  );
}

function isOverlap(value: unknown): value is Overlap {
  if (!isRecord(value) || !positiveInteger(value.number) || !validSha(value.sha)) return false;
  return (
    Array.isArray(value.paths) &&
    value.paths.every((path) => typeof path === 'string') &&
    Array.isArray(value.domains) &&
    value.domains.every((domain) => typeof domain === 'string') &&
    Array.isArray(value.lines) &&
    value.lines.every((line) => typeof line === 'string')
  );
}

function isStation(value: string): value is Station {
  return STATIONS.some((spec) => spec.id === value) || value === OTHER.id;
}

function domainLabel(domain: string): string {
  return isStation(domain) ? specFor(domain).label : domain;
}

function hasHits(overlap: Overlap): boolean {
  return overlap.lines.some(isHit);
}

function kindChips(overlap: Overlap): string {
  const chips = [
    hasHits(overlap) ? '<span class="chip chip--red">行范围相交</span>' : '',
    overlap.domains.length > 0 ? '<span class="chip chip--purple">功能域</span>' : '',
    overlap.paths.length > 0 ? '<span class="chip chip--amber">共有文件</span>' : '',
  ].filter(Boolean);
  return chips.length > 0 ? chips.join(' ') : '<span class="chip chip--green">无重合</span>';
}

function lineItem(line: string, repo: string | undefined, base: string | undefined, diffUrl: string | undefined): string {
  const match = HIT_PATTERN.exec(line);
  if (!match) {
    const link = diffUrl ? ` <a class="muted" href="${diffUrl}" target="_blank" rel="noreferrer">完整 diff</a>` : '';
    return `<li class="muted">${escapeHtml(line)}${link}</li>`;
  }
  const path = match[1];
  const [start, end] = match[2]
    .slice(1)
    .split('-')
    .map((part) => Number.parseInt(part, 10));
  const anchor = Number.isSafeInteger(start) ? `#L${start}${end !== undefined && Number.isSafeInteger(end) ? `-L${end}` : ''}` : '';
  const link = blobUrl(repo, base, path, anchor);
  const name = link
    ? `<a href="${link}" target="_blank" rel="noreferrer"><code>${escapeHtml(path)}</code></a>`
    : `<code>${escapeHtml(path)}</code>`;
  return `<li>${name} 本 PR ${escapeHtml(match[2])}，对方 ${escapeHtml(match[3])}</li>`;
}

function collisionRow(
  files: ReadonlyMap<string, ApiFile>,
  overlap: Overlap,
  repo: string | undefined,
  sha: string | undefined,
  base: string | undefined,
): string {
  const prUrl = repo ? `https://github.com/${repo}/pull/${overlap.number}` : undefined;
  const commitUrl = repo ? `https://github.com/${repo}/commit/${overlap.sha}` : undefined;
  const peerDiffUrl = pullFilesUrl(repo, overlap.number);
  const prName = prUrl ? `<a href="${prUrl}" target="_blank" rel="noreferrer">#${overlap.number}</a>` : `#${overlap.number}`;
  const diffTag = peerDiffUrl ? `<br><a class="muted" href="${peerDiffUrl}" target="_blank" rel="noreferrer">完整 diff</a>` : '';
  const revision = commitUrl
    ? `<a class="sha-link" href="${commitUrl}" target="_blank" rel="noreferrer" title="${overlap.sha}" aria-label="提交 ${overlap.sha}"><code>${overlap.sha.slice(0, 7)}</code></a>`
    : `<code title="${overlap.sha}" data-sha="${overlap.sha}">${overlap.sha.slice(0, 7)}</code>`;
  const head = `<th scope="row">${prName}<br>${revision}${diffTag}</th>`;
  const paths = overlap.paths.length
    ? `<ul class="legend">${overlap.paths
        .map((path) => {
          const file = files.get(path);
          const headLink = file && file.status !== 'removed' ? blobUrl(repo, sha, file.filename) : undefined;
          const baseLink = file && file.status !== 'added' ? blobUrl(repo, base, path) : undefined;
          const text = `<code data-path="${escapeHtml(path)}">${escapeHtml(path)}</code>`;
          const name = headLink ? `<a href="${headLink}" target="_blank" rel="noreferrer">${text}</a>` : text;
          const baseTag = baseLink ? ` <a class="muted" href="${baseLink}" target="_blank" rel="noreferrer">基线</a>` : '';
          return `<li>${name}${baseTag}</li>`;
        })
        .join('')}</ul>`
    : '<span class="muted">无</span>';
  const lines = overlap.lines.length
    ? `<ul class="legend">${overlap.lines.map((line) => lineItem(line, repo, base, peerDiffUrl)).join('')}</ul>`
    : '<span class="muted">未比较</span>';
  const domains = overlap.domains.length
    ? overlap.domains.map((domain) => `<span class="chip chip--purple">${escapeHtml(domainLabel(domain))} 推断</span>`).join(' ')
    : '<span class="muted">无</span>';
  return `<tr id="pair-${overlap.number}" data-kinds="${kindsOf(overlap).join(' ')}">${head}<td>${kindChips(overlap)}</td><td>${paths}</td><td>${lines}</td><td>${domains}</td><td>${escapeHtml(adviceFor(overlap))}</td></tr>`;
}

function kindsOf(overlap: Overlap): string[] {
  const kinds: string[] = [];
  if (hasHits(overlap)) kinds.push('textual');
  if (overlap.domains.length > 0) kinds.push('semantic');
  if (overlap.paths.length > 0) kinds.push('shared');
  return kinds;
}

function adviceFor(overlap: Overlap): string {
  const hits = overlap.lines.filter(isHit).length;
  const docsOnly = overlap.paths.length > 0 && overlap.paths.every((path) => stationFor(path) === 'docs');
  if (hits > 0) {
    return `${hits} 处同一文件的同一基线区域都有改动。先对齐两处意图并确定先后顺序；后合入的一方合入前需重新同步目标分支并重跑相关测试。实际是否冲突以合并结果为准。`;
  }
  if (overlap.paths.some((path) => stationFor(path) !== 'docs')) {
    return '同一文件都有改动，但快照里没有可比的行范围。核对两处改动是否相互依赖，例如签名与调用方、默认值与读取方；后合入的一方需重新同步目标分支。';
  }
  if (docsOnly) return '只有文档路径重合。核对两份说明是否描述同一行为，并在合并后重新生成文档。';
  return '推断：两份 PR 触及同一功能域的不同文件。核对行为依赖，例如策略判定顺序、凭据字段与正文清洗链路，再决定合入顺序。';
}

function collisionContent(s: Snapshot, peers: Overlap[]): string {
  const valid: Overlap[] = [];
  for (const peer of peers) {
    if (!isOverlap(peer)) return reject('重合记录无效');
    valid.push(peer);
  }
  const repo = validRepository(s.repo);
  const sha = validSha(s.sha);
  const base = validSha(s.base);
  const number = positiveInteger(s.number) ? s.number : 0;
  const diffUrl = pullFilesUrl(repo, number);
  const prUrl = repo && number > 0 ? `https://github.com/${repo}/pull/${number}` : undefined;
  const sourceUrl = openPullsUrl(repo, validBranch(s.target));
  const textual = valid.filter(hasHits).length;
  const semantic = valid.filter((overlap) => overlap.domains.length > 0).length;
  const shared = valid.filter((overlap) => overlap.paths.length > 0).length;
  const clean = valid.length - valid.filter((overlap) => kindsOf(overlap).length > 0).length;
  const paths = new Set(valid.flatMap((overlap) => overlap.paths));
  const docs = [...paths].filter((path) => stationFor(path) === 'docs').length;
  const hits = valid.reduce((total, overlap) => total + overlap.lines.filter(isHit).length, 0);
  const domains = new Set(valid.flatMap((overlap) => overlap.domains));
  const summary = valid.length
    ? `${valid.length} 个在办 PR 与本 PR 有重合：共有路径 ${paths.size} 个（其中文档 ${docs} 个），基线行范围相交 ${hits} 处，功能域重合 ${domains.size} 类（推断）。`
    : '本次快照没有发现与本 PR 有共有路径或功能域重合的在办 PR。';
  const selfNode = prUrl
    ? `<a class="graph-node subject" href="${prUrl}" target="_blank" rel="noreferrer">本 PR #${number}</a>`
    : '<span class="graph-node subject">本 PR</span>';
  const peerNodes = valid.map((overlap) => {
    const kinds = kindsOf(overlap);
    const kind = kinds[0] ?? 'clean';
    const label = kinds.length > 0 ? kinds.join('、') : '无重合';
    return `<a class="graph-node ${kind}" href="#pair-${overlap.number}" aria-label="PR #${overlap.number}：${label}">#${overlap.number}</a>`;
  });
  const graphBody = peerNodes.length
    ? peerNodes.flatMap((node, index) => (index === 0 ? [node] : ['<span class="arrow" aria-hidden="true">·</span>', node])).join('')
    : '<span class="muted">没有并行 PR</span>';
  const graph = `<section class="stack" aria-labelledby="collision-graph"><h2 class="kicker" id="collision-graph">交集图</h2><div class="graph">${selfNode}${peerNodes.length ? '<span class="arrow" aria-hidden="true">→</span>' : ''}${graphBody}</div><p class="source">节点跳到总表中的对应行，颜色对应重合类型。</p></section>`;
  const files = indexFiles(s.files.map(apiFileOf));
  const rows = valid.map((overlap) => collisionRow(files, overlap, repo, sha, base)).join('');
  const table = `<section class="stack"><h2 class="kicker" id="collision-table">重合总表</h2><input class="sr-only" type="radio" name="collision-filter" id="collision-filter-all" aria-label="显示全部重合" checked><input class="sr-only" type="radio" name="collision-filter" id="collision-filter-textual" aria-label="只看行范围相交"><input class="sr-only" type="radio" name="collision-filter" id="collision-filter-semantic" aria-label="只看功能域重合"><input class="sr-only" type="radio" name="collision-filter" id="collision-filter-shared" aria-label="只看共有文件"><div class="filters" role="group" aria-label="筛选重合类型"><label for="collision-filter-all">全部 <span>${valid.length}</span></label><label for="collision-filter-textual">行范围相交 <span>${textual}</span></label><label for="collision-filter-semantic">功能域 <span>${semantic}</span></label><label for="collision-filter-shared">共有文件 <span>${shared}</span></label></div>${
    valid.length
      ? `<div class="table-wrap" tabindex="0" role="region" aria-label="重合总表，可横向滚动"><table class="tour-table"><colgroup><col class="col-pr"><col class="col-status"><col class="col-path"><col class="col-lines"><col class="col-domains"><col class="col-advice"></colgroup><thead><tr><th scope="col">PR</th><th scope="col">状态</th><th scope="col">共有路径（事实）</th><th scope="col">行范围（事实）</th><th scope="col">功能域（推断）</th><th scope="col">核对与合入建议</th></tr></thead><tbody>${rows}</tbody></table></div><ul class="legend" aria-label="重合类型图例"><li class="chip chip--red">T · 行范围相交</li><li class="chip chip--purple">S · 功能域推断</li><li class="chip chip--amber">F · 共有文件</li><li class="chip chip--green">✓ · 无重合</li></ul><p class="source">行范围相交按同一基线行号比较得出，是观察到的重合，不等于 Git 一定冲突。能否合入以实际合并结果、同一提交的检查和独立复核为准；本页不执行任何 PR 代码。</p>`
      : '<p class="muted">没有需要筛选的重合记录。</p>'
  }</section>`;
  const limits = `<section class="callout stack" aria-labelledby="collision-limits"><h2 class="kicker" id="collision-limits">快照局限</h2><ul class="stack">${LIMITS.map((limit) => `<li>${escapeHtml(limit)}</li>`).join('')}</ul>${sourceUrl ? `<p class="source">列表来源 <a href="${sourceUrl}" target="_blank" rel="noreferrer">同分支在办 PR</a>${diffUrl ? ` · <a href="${diffUrl}" target="_blank" rel="noreferrer">本 PR 完整 diff</a>` : ''}</p>` : ''}</section>`;
  const chips = `<div class="segment" aria-label="重合计数"><span class="chip chip--red">行范围相交 ${textual}</span><span class="chip chip--purple">功能域 ${semantic}</span><span class="chip chip--amber">共有文件 ${shared}</span><span class="chip chip--green">无重合 ${clean}</span></div>`;
  return `<div class="report"><section class="stack" aria-labelledby="collision-summary"><div class="row"><h2 class="kicker" id="collision-summary">结论</h2>${chips}</div><p>${escapeHtml(summary)}</p><p class="muted">重合只描述事实与可验证的推断；缺少 patch、基线不同或上游没有给完整 patch 时只报告能验证的部分，并给出完整 GitHub diff 定位，不把局部结果当完整。</p></section>${graph}${table}${limits}</div>`;
}

export function collisionPage(s: Snapshot, peers: Overlap[]): string {
  return page(
    s,
    'PR Collision Detector',
    '并行 PR 重合核对',
    '同一目标分支在办 PR 的共有路径、行范围相交与功能域重合。相交是观察，冲突以实际合并为准。',
    collisionContent(s, peers),
    CSS,
  );
}

interface PathPart {
  readonly path: string;
  readonly lines: readonly string[];
}

function pathParts(peer: Overlap): PathPart[] {
  const buckets = new Map<string, string[]>();
  for (const path of peer.paths) buckets.set(path, []);
  const extra: string[] = [];
  for (const line of peer.lines) {
    const hit = HIT_PATTERN.exec(line);
    const note = hit === null ? NOTE_PATTERN.exec(line) : null;
    const bucket = hit ? buckets.get(hit[1]) : note ? buckets.get(note[1]) : undefined;
    if (bucket) bucket.push(line);
    else extra.push(line);
  }
  if (peer.paths.length === 0) return peer.lines.length > 0 ? [{ path: '', lines: [...peer.lines] }] : [];
  return peer.paths.map((path, index) => {
    const lines = buckets.get(path) ?? [];
    return index === 0 && extra.length > 0 ? { path, lines: [...lines, ...extra] } : { path, lines };
  });
}

function partOverlap(peer: Overlap, parts: readonly PathPart[]): Overlap {
  return { ...peer, paths: parts.map((part) => part.path), lines: parts.flatMap((part) => part.lines) };
}

function withScope(body: string, scope: string): string {
  return body.replace(/<main id="main-content"[^>]*>/u, (opening) => `${opening}<p class="source">${escapeHtml(scope)}</p>`);
}

function textVolumes(s: Snapshot, peer: Overlap, part: PathPart, line: string): Volume[] {
  const scope = `本卷是 PR #${peer.number} 在 ${part.path} 的一条超长记录，按 Unicode 拆分后逐段原样列出，各段拼接即原文。`;
  return textPages(
    line,
    (fragment) => withScope(collisionPage(s, [partOverlap(peer, [{ path: part.path, lines: [fragment] }])]), scope),
    s.pageBytes,
  );
}

function lineVolumes(s: Snapshot, peer: Overlap, part: PathPart, total: number): Volume[] {
  const scope = (count: number) =>
    `本卷只列 PR #${peer.number} 在 ${part.path} 的 ${count} / ${part.lines.length} 条行交集；该 PR 的其余 ${total - 1} 个路径见其他卷。`;
  const draw = (lines: string[]) => withScope(collisionPage(s, [partOverlap(peer, [{ path: part.path, lines }])]), scope(lines.length));
  if (encodedBytes(draw(['+'])) > (s.pageBytes ?? budget)) {
    const body = [
      peer.sha,
      part.path,
      ...part.lines,
      ...peer.domains.map((domain) => domainLabel(domain) + '（推断）'),
      adviceFor(peer),
    ].join('\n');
    return detailVolumes(
      s,
      'PR Collision Detector',
      '与 PR #' + peer.number + ' 的重合',
      '本卷列出共有路径与行范围。',
      body,
      peer.number,
      'pair-' + peer.number,
    );
  }
  return splitPages([...part.lines], draw, (line) => textVolumes(s, peer, part, line), undefined, s.pageBytes);
}

function peerVolumes(s: Snapshot, peer: Overlap): Volume[] {
  const parts = pathParts(peer);
  const scope = (items: readonly PathPart[]) =>
    `本卷只列 PR #${peer.number} 的 ${items.length} / ${parts.length} 个共有路径及其行交集，其余路径见其他卷。`;
  return splitPages(
    parts,
    (items) => withScope(collisionPage(s, [partOverlap(peer, items)]), scope(items)),
    (part) => lineVolumes(s, peer, part, parts.length),
    undefined,
    s.pageBytes,
  );
}

export function collisionPages(s: Snapshot, peers: Overlap[]): Volume[] {
  return splitPages(
    peers,
    (items) => collisionPage(s, items),
    (peer) => peerVolumes(s, peer),
    undefined,
    s.pageBytes,
  );
}
