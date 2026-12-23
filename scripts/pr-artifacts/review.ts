import { execFileSync } from 'node:child_process';

type JsonRecord = Record<string, unknown>;
type ArtifactSpec = readonly [string, string];
type LegacyArtifactName = 'checks' | 'demo' | 'tour';
type RunIdentity = { id: number; attempt: number };
type PullIdentity = { number: number; state: 'open'; title: string; headSha: string; baseSha: string };
type ReviewIdentity = {
  repository: string;
  number: number;
  state: 'open';
  title: string;
  headSha: string;
  baseSha: string;
  runId: number;
  attempt: number;
};
type VerifiedArtifact = { name: string; body: string; commit_oid: string };
type ArtifactRecord = {
  name: string;
  type: string;
  number: number;
  commit: string;
  bytes: number;
  url: string;
};
type PageEvidence = {
  changeSummary: string | null;
  total: number | null;
  shown: number | null;
  localPreview: boolean;
  warnings: string[];
  missingPatches: string[];
};
type PageExtract = PageEvidence & { title: string; sections: string[]; items: string[] };
type LegacyReviewOutput = {
  identity: ReviewIdentity;
  report: string;
  demo: PageExtract;
  tour: PageExtract;
  untrusted: true;
  limitations: string[];
  grantsAuthority: false;
};
type NativeReviewOutput = {
  identity: ReviewIdentity;
  report: string;
  artifacts: ArtifactRecord[];
  files: string[];
  untrusted: true;
  grantsAuthority: false;
  limitations: string[];
};
type ReviewOutput = LegacyReviewOutput | NativeReviewOutput;

const REPOSITORY = 'qikairo7/dsh-reach';
const REPOSITORY_ID = 1495172634;
const REPOSITORY_NAME = 'dsh-reach';
const REPOSITORY_API_URL = `https://api.github.com/repos/${REPOSITORY}`;
const API_VERSION = '2026-03-10';
const BOT = 'github-actions[bot]';
const SHA_PATTERN = /^[0-9a-f]{40}$/u;
const ARTIFACT_SPECS: readonly ArtifactSpec[] = [
  ['checks', 'generic'],
  ['demo', 'embedded_html'],
  ['tour', 'embedded_html'],
];
const MAX_ARTIFACT_BODY = 2 * 1024 * 1024;
const GH_OUTPUT_LIMIT = 64 * 1024 * 1024;

function reject(message: string): never {
  throw new Error(`拒审：${message}`);
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseJson(output: unknown, label: string, path: string): unknown {
  if (typeof output === 'object' && output !== null) return output;
  if (typeof output !== 'string') return reject(`${label} 返回的 JSON 无效：${path}`);
  try {
    const parsed: unknown = JSON.parse(output);
    return parsed;
  } catch {
    return reject(`${label} 返回的 JSON 无效：${path}`);
  }
}

function ghFailure(error: unknown): string {
  if (isRecord(error)) {
    if (error.code === 'ENOBUFS') return 'ENOBUFS';
    if (typeof error.status === 'number' && Number.isSafeInteger(error.status) && error.status !== 0) return 'gh 非零退出';
  }
  return 'gh 调用错误';
}

function ghGet(path: string, paginate = false): string {
  const args = ['api'];
  if (paginate) args.push('--paginate', '--slurp');
  args.push('-H', `X-GitHub-Api-Version: ${API_VERSION}`, `repos/${REPOSITORY}/${path}`);
  try {
    return execFileSync('gh', args, {
      encoding: 'utf8',
      maxBuffer: path.startsWith('git/blobs/') ? 144 * 1024 * 1024 : GH_OUTPUT_LIMIT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error: unknown) {
    return reject(`gh api GET 失败（${ghFailure(error)}）：${path}`);
  }
}

const RUN_GH = ghGet;

function sameRepository(repository: unknown): boolean {
  return isRecord(repository) && repository.id === REPOSITORY_ID && repository.full_name === REPOSITORY;
}

function sameWorkflowRepository(repository: unknown): boolean {
  if (!isRecord(repository) || repository.id !== REPOSITORY_ID) return false;
  if (repository.full_name !== undefined) return repository.full_name === REPOSITORY;
  return repository.url === REPOSITORY_API_URL && repository.name === REPOSITORY_NAME;
}

function verifyPull(pull: unknown, number: number): PullIdentity {
  if (
    !isRecord(pull) ||
    pull.number !== number ||
    pull.state !== 'open' ||
    !isRecord(pull.head) ||
    !isRecord(pull.base) ||
    typeof pull.head.sha !== 'string' ||
    typeof pull.base.sha !== 'string' ||
    !SHA_PATTERN.test(pull.head.sha) ||
    !SHA_PATTERN.test(pull.base.sha) ||
    !sameRepository(pull.head.repo) ||
    !sameRepository(pull.base.repo)
  ) {
    return reject('PR 不是本仓当前开放提交');
  }
  return {
    number,
    state: 'open',
    title: typeof pull.title === 'string' ? pull.title : '',
    headSha: pull.head.sha,
    baseSha: pull.base.sha,
  };
}

function verifyRun(run: unknown, pull: PullIdentity, number: number): RunIdentity {
  const links: unknown = isRecord(run) ? run.pull_requests : undefined;
  const link: unknown = isArray(links) && links.length === 1 ? links[0] : undefined;
  if (
    !isRecord(run) ||
    !positiveInteger(run.id) ||
    !positiveInteger(run.run_attempt) ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    run.event !== 'pull_request' ||
    run.path !== '.github/workflows/check.yml' ||
    run.head_sha !== pull.headSha ||
    !sameRepository(run.repository) ||
    !sameRepository(run.head_repository) ||
    !isArray(links) ||
    links.length !== 1 ||
    !isRecord(link) ||
    link.number !== number ||
    !isRecord(link.head) ||
    link.head.sha !== pull.headSha ||
    !sameWorkflowRepository(link.head.repo) ||
    !isRecord(link.base) ||
    link.base.sha !== pull.baseSha ||
    !sameWorkflowRepository(link.base.repo)
  ) {
    return reject('当前 head 没有唯一的成功 check.yml pull_request run');
  }
  return { id: run.id, attempt: run.run_attempt };
}

function workflowRunOrder(left: JsonRecord, right: JsonRecord): number {
  if (typeof left.id === 'number' && typeof right.id === 'number') return right.id - left.id;
  return 0;
}

function verifyRuns(response: unknown, pull: PullIdentity, number: number): RunIdentity {
  if (
    !isRecord(response) ||
    !isArray(response.workflow_runs) ||
    typeof response.total_count !== 'number' ||
    !Number.isSafeInteger(response.total_count) ||
    response.total_count < 1 ||
    response.workflow_runs.length !== response.total_count
  ) {
    return reject('workflow runs API 响应不完整');
  }
  const candidates = response.workflow_runs.filter((run): run is JsonRecord => {
    if (!isRecord(run) || !isArray(run.pull_requests)) return false;
    const first: unknown = run.pull_requests[0];
    return run.pull_requests.length === 1 && isRecord(first) && first.number === number && run.head_sha === pull.headSha;
  });
  if (candidates.length === 0) return reject('当前 head 没有匹配的 workflow run');
  candidates.sort(workflowRunOrder);
  if (candidates.length > 1 && candidates[0].id === candidates[1].id) return reject('最新 workflow run 不唯一');
  return verifyRun(candidates[0], pull, number);
}

function actorLogin(value: unknown): unknown {
  return isRecord(value) ? value.login : undefined;
}

function verifyArtifact(item: unknown, expectedName: string, expectedType: string, pull: PullIdentity): string {
  if (
    !isRecord(item) ||
    item.name !== expectedName ||
    item.type !== expectedType ||
    item.commit_oid !== pull.headSha ||
    actorLogin(item.creator) !== BOT ||
    actorLogin(item.updated_by_actor) !== BOT ||
    typeof item.body !== 'string' ||
    item.body.length === 0 ||
    Buffer.byteLength(item.body, 'utf8') > MAX_ARTIFACT_BODY
  ) {
    return reject(`${expectedName} Artifact 身份、类型或内容不符`);
  }
  return item.body;
}

function verifyArtifactVersion(response: unknown, item: VerifiedArtifact): void {
  if (!isRecord(response) || typeof response.has_next_page !== 'boolean' || !isArray(response.versions) || response.versions.length === 0) {
    return reject(`${item.name} Artifact 详情响应不完整`);
  }
  const versions = response.versions;
  let previousVersion: number | undefined;
  for (let index = 0; index < versions.length; index += 1) {
    const version = versions[index];
    if (
      !isRecord(version) ||
      !positiveInteger(version.version) ||
      version.name !== item.name ||
      typeof version.body !== 'string' ||
      version.body.length === 0 ||
      (version.commit_oid !== null && (typeof version.commit_oid !== 'string' || !SHA_PATTERN.test(version.commit_oid))) ||
      typeof version.created_at !== 'string' ||
      version.created_at.length === 0 ||
      !isRecord(version.actor) ||
      typeof version.actor.login !== 'string' ||
      version.actor.login.length === 0
    ) {
      return reject(`${item.name} Artifact 版本字段不完整`);
    }
    if (previousVersion !== undefined && version.version >= previousVersion) {
      return reject(`${item.name} Artifact 版本顺序不符`);
    }
    previousVersion = version.version;
  }
  const current = versions[0];
  if (!isRecord(current) || current.body !== item.body || current.commit_oid !== item.commit_oid || actorLogin(current.actor) !== BOT) {
    return reject(`${item.name} Artifact 当前版本与列表不一致`);
  }
}

function verifyArtifacts(response: unknown, pull: PullIdentity): Record<LegacyArtifactName, string>;
function verifyArtifacts<K extends string>(
  response: unknown,
  pull: PullIdentity,
  specs: readonly (readonly [K, string])[],
): Record<K, string>;
function verifyArtifacts(response: unknown, pull: PullIdentity, specs: readonly ArtifactSpec[] = ARTIFACT_SPECS): Record<string, string> {
  if (!isArray(response) || response.length === 0) return reject('PR Artifacts API 分页响应不完整');
  const items: unknown[] = [];
  for (const page of response) {
    if (!isArray(page)) return reject('PR Artifacts API 分页响应不是列表');
    items.push(...page);
  }
  const result: Record<string, string> = {};
  for (const [name, type] of specs) {
    const matches = items.filter((item): item is JsonRecord => isRecord(item) && item.name === name);
    const match = matches[0];
    if (matches.length !== 1 || !positiveInteger(match.number)) return reject(`${name} Artifact 必须恰好一份`);
    const listed = verifyArtifact(match, name, type, pull);
    const detailPath = `pulls/${pull.number}/artifacts/${match.number}` + (specs === ARTIFACT_SPECS ? '' : '?per_page=1');
    const detail = parseJson(RUN_GH(detailPath), `${name} Artifact`, detailPath);
    if (!isRecord(detail)) return reject(`${name} Artifact 详情不是对象`);
    if (specs !== ARTIFACT_SPECS && (!isRecord(detail.artifact) || detail.artifact.number !== match.number)) {
      return reject(`${name} Artifact 详情编号与列表不符`);
    }
    result[name] = verifyArtifact(detail.artifact, name, type, pull);
    if (result[name] !== listed) return reject(`${name} Artifact 列表与详情正文不一致`);
    verifyArtifactVersion(detail, { name, body: listed, commit_oid: pull.headSha });
  }
  return result;
}

function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    '#39': "'",
  };
  return value.replace(/&(amp|lt|gt|quot|apos|#39);/gu, (_match: string, key: string) => named[key]);
}

function textContent(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ' ')
      .replace(/<[^>]*>/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim(),
  );
}

function elementText(html: string, pattern: RegExp): string | null {
  const match = pattern.exec(html);
  return match ? textContent(match[1]) : null;
}

function openingTag(html: string, name: string): string {
  return new RegExp(`<${name}\\b(?:"[^"]*"|'[^']*'|[^'">])*>`, 'iu').exec(html)?.[0] ?? '';
}

function hasAttribute(tag: string, attribute: string): boolean {
  const unquoted = tag.replace(/"[^"]*"|'[^']*'/gu, '""');
  return new RegExp(`\\s${attribute}(?=\\s|=|/?>)`, 'iu').test(unquoted);
}

function withoutCode(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/gu, ' ').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ' ');
}

function metaContent(html: string, name: string): string | null {
  for (const match of html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^'">])*>/giu)) {
    const tag = match[0];
    const nameMatch = /(?:^|\s)name\s*=\s*(?:"([^"]*)"|'([^']*)')/iu.exec(tag);
    if ((nameMatch?.[1] ?? nameMatch?.[2]) !== name) continue;
    const contentMatch = /(?:^|\s)content\s*=\s*(?:"([^"]*)"|'([^']*)')/iu.exec(tag);
    if (contentMatch) return decodeEntities(contentMatch[1] ?? contentMatch[2]);
  }
  return null;
}

function readRenderData(html: string): JsonRecord | null {
  const opening = '<script type="application/json" id="render-data">';
  const closing = '</script>';
  const prefix = '</script';
  let lower = '';
  for (const character of html) {
    const code = character.charCodeAt(0);
    lower += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : character;
  }
  let cursor = 0;
  while ((cursor = lower.indexOf(prefix, cursor)) >= 0) {
    const next = html[cursor + prefix.length] ?? '';
    if (html.slice(cursor, cursor + closing.length) === closing) {
      cursor += closing.length;
      continue;
    }
    if (next === '>' || next === '/' || next === ' ' || next === '\t' || next === '\n' || next === '\f' || next === '\r') {
      return reject('页面存在歧义脚本结束标记');
    }
    cursor += prefix.length;
  }
  const start = html.indexOf(opening);
  if (start < 0) return null;
  if (html.indexOf(opening, start + opening.length) >= 0) return reject('页面 render-data 数据块不唯一');
  const bodyStart = start + opening.length;
  const end = html.indexOf(closing, bodyStart);
  if (end < 0) return reject('页面 render-data 缺少规范脚本结束标记');
  let data: unknown = null;
  try {
    data = JSON.parse(html.slice(bodyStart, end));
  } catch {
    return reject('页面 render-data JSON 无效');
  }
  if (!isRecord(data)) return reject('页面 render-data 不是对象');
  return data;
}

function visibleWarnings(html: string): string[] {
  const warnings: string[] = [];
  for (const details of html.matchAll(/<details\b[^>]*\bdata-truncation\b[^>]*>([\s\S]*?)<\/details\s*>/giu)) {
    for (const item of details[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/giu)) {
      const warning = textContent(item[1]);
      if (warning) warnings.push(warning);
    }
  }
  return warnings;
}

function recordItems(value: unknown): JsonRecord[] | null {
  if (!isArray(value)) return null;
  const result: JsonRecord[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    result.push(item);
  }
  return result;
}

function stringItems(value: unknown): string[] | null {
  if (!isArray(value)) return null;
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    result.push(item);
  }
  return result;
}

function pageEvidence(html: string, data: JsonRecord | null): PageEvidence {
  let meta: JsonRecord | null = null;
  let dataItems: JsonRecord[] = [];
  let dataWarnings: string[] = [];
  if (data) {
    const rawMeta: unknown = data.meta;
    if (!isRecord(rawMeta)) return reject('页面 render-data 缺少 meta');
    meta = rawMeta;
    const parsedItems = recordItems(data.items);
    if (parsedItems === null) return reject('页面 render-data 缺少有效 items');
    dataItems = parsedItems;
    const parsedWarnings = stringItems(data.warnings);
    if (parsedWarnings === null) return reject('页面 render-data 缺少有效 warnings');
    dataWarnings = parsedWarnings;
  }
  if (meta) {
    if (meta.total !== undefined && !nonNegativeInteger(meta.total)) return reject('页面 total 字段无效');
    if (meta.shown !== undefined && !nonNegativeInteger(meta.shown)) return reject('页面 shown 字段无效');
    if (meta.localPreview !== undefined && typeof meta.localPreview !== 'boolean') return reject('页面 localPreview 字段无效');
  }
  const warnings = [...new Set([...dataWarnings, ...visibleWarnings(html)])];
  const missingPatches = dataItems
    .filter((item) => item.patchMissing === true)
    .map((item) => (typeof item.filename === 'string' && item.filename ? item.filename : '（未提供路径）'));
  const summaryText = meta?.summaryText;
  const total = meta !== null && typeof meta.total === 'number' && Number.isSafeInteger(meta.total) ? meta.total : null;
  const shown = meta !== null && typeof meta.shown === 'number' && Number.isSafeInteger(meta.shown) ? meta.shown : null;
  return {
    changeSummary: metaContent(html, 'dsh-change-summary') ?? (typeof summaryText === 'string' ? summaryText : null),
    total,
    shown,
    localPreview: meta?.localPreview === true,
    warnings,
    missingPatches,
  };
}

function extractPage(html: string, kind: 'demo' | 'tour', run: RunIdentity): PageExtract {
  const marker = /<meta\s+name="dsh-run"\s+content="([^"]*)">/giu;
  const markers = [...html.matchAll(marker)].map((match) => decodeEntities(match[1]));
  const expected = `${run.id}:${run.attempt}`;
  if (markers.length !== 1 || markers[0] !== expected) return reject(`${kind} 的 dsh-run 绑定不符`);
  const root = kind === 'demo' ? 'data-demo-page' : 'data-tour-page';
  if (!hasAttribute(openingTag(withoutCode(html), 'body'), root)) return reject(`${kind} HTML 类型不符`);
  const title = elementText(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/iu);
  if (!title) return reject(`${kind} HTML 缺少标题`);
  const sectionPattern = /<section\b(?![^>]*\bdata-(?:diff|tour)-item\b)[^>]*>[\s\S]*?<h2\b[^>]*>([\s\S]*?)<\/h2>[\s\S]*?<\/section>/giu;
  const itemPattern =
    /<(article|section)\b[^>]*data-(?:diff|tour)-item\b[^>]*>[\s\S]*?(?:<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>|<span\b[^>]*class="[^"]*\b(?:diff-title|tour-path)\b[^"]*"[^>]*>([\s\S]*?)<\/span>)[\s\S]*?<\/\1>/giu;
  const sections = [...html.matchAll(sectionPattern)].map((match) => textContent(match[1])).filter(Boolean);
  const itemRanges = [...html.matchAll(/<(?:article|section)\b[^>]*data-(?:diff|tour)-item\b[^>]*>[\s\S]*?<\/(?:article|section)>/giu)].map(
    (match) => [match.index, match.index + match[0].length],
  );
  for (const match of html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/giu)) {
    if (itemRanges.some(([start, end]) => match.index >= start && match.index < end)) continue;
    const heading = textContent(match[1]);
    if (heading && !sections.includes(heading)) sections.push(heading);
  }
  const items = [...html.matchAll(itemPattern)].map((match) => textContent(match[2] ?? match[3])).filter(Boolean);
  return { title, sections, items, ...pageEvidence(html, readRenderData(html)) };
}

function verifyChecks(body: string, run: RunIdentity): string {
  const expected = `https://github.com/${REPOSITORY}/actions/runs/${run.id}/attempts/${run.attempt}`;
  const match = /^[ \t]*##[ \t]+01\.[ \t]+Checks[ \t]*\r?\n(?:[ \t]*\r?\n)*[ \t]*\[[^\]\r\n]+\]\(([^)\s]+)\)/u.exec(body);
  if (!match || match[1] !== expected) return reject('checks 报告主运行链接未绑定当前 run attempt');
  return body;
}

async function review(number: number, archive: boolean): Promise<ReviewOutput> {
  const pullPath = `pulls/${number}`;
  const fetchPage = (path: string): unknown => parseJson(RUN_GH(path), 'GitHub', path);
  const read = (path: string): unknown => {
    const response = fetchPage(path);
    if (!path.startsWith('actions/') || !isRecord(response) || typeof response.total_count !== 'number' || response.total_count <= 100) {
      return response;
    }
    const key = path.includes('/jobs?') ? 'jobs' : 'workflow_runs';
    const rows: JsonRecord[] = [];
    const ids = new Set<number>();
    for (let index = 1; rows.length < response.total_count; index += 1) {
      const page = index === 1 ? response : fetchPage(path + '&page=' + index);
      if (!isRecord(page) || page.total_count !== response.total_count) return reject('检查记录分页不完整');
      const pageRows: unknown = page[key];
      if (!isArray(pageRows) || pageRows.length !== Math.min(100, response.total_count - rows.length)) {
        return reject('检查记录分页不完整');
      }
      for (const item of pageRows) {
        if (!isRecord(item) || !positiveInteger(item.id)) return reject('检查记录分页重复或无效');
        if (ids.has(item.id)) return reject('检查记录分页重复或无效');
        ids.add(item.id);
        rows.push(item);
      }
    }
    return { ...response, [key]: rows };
  };
  const rawResponse = read(pullPath);
  if (!isRecord(rawResponse)) return reject('PR 不是本仓当前开放提交');
  const raw: JsonRecord = rawResponse;
  const pull = verifyPull(raw, number);
  const runsPath = `actions/workflows/check.yml/runs?event=pull_request&head_sha=${pull.headSha}&per_page=100`;
  const runs = read(runsPath);
  const run = verifyRuns(runs, pull, number);
  const artifactsPath = `pulls/${number}/artifacts?per_page=100`;
  const identity: ReviewIdentity = {
    repository: REPOSITORY,
    number,
    state: pull.state,
    title: pull.title,
    headSha: pull.headSha,
    baseSha: pull.baseSha,
    runId: run.id,
    attempt: run.attempt,
  };
  if (!archive) {
    const { expectedArtifacts } = await import('./native-review.ts');
    const pages: JsonRecord[][] = [];
    const seen = new Set<number>();
    for (let index = 1; ; index += 1) {
      const pageResponse = read('pulls/' + number + '/artifacts?per_page=4&page=' + index);
      if (!isArray(pageResponse) || pageResponse.length > 4) return reject('产物分页无效');
      const page: JsonRecord[] = [];
      for (const item of pageResponse) {
        if (!isRecord(item) || !positiveInteger(item.number)) return reject('产物分页无效');
        if (seen.has(item.number)) return reject('产物分页无效');
        seen.add(item.number);
        page.push(item);
      }
      pages.push(page);
      if (page.length < 4) break;
    }
    const all = pages.flat();
    const numbers = new Map<string, number>();
    for (const item of all) {
      if (typeof item.name !== 'string' || !positiveInteger(item.number)) return reject('产物分页无效');
      if (numbers.has(item.name)) return reject(`${item.name} Artifact 必须恰好一份`);
      numbers.set(item.name, item.number);
    }
    const summary = all.find((item) => item.name === 'Review Summary');
    if (!summary || typeof summary.body !== 'string') return reject('未收到 Review Summary');
    const report = summary.body;
    const rawBase: unknown = raw.base;
    if (
      typeof raw.title !== 'string' ||
      typeof raw.body !== 'string' ||
      !isRecord(rawBase) ||
      typeof rawBase.ref !== 'string' ||
      !nonNegativeInteger(raw.changed_files)
    ) {
      return reject('PR 字段不完整');
    }
    const { expected, files } = expectedArtifacts(
      {
        repo: REPOSITORY,
        repositoryId: REPOSITORY_ID,
        number,
        sha: pull.headSha,
        base: pull.baseSha,
        runId: run.id,
        attempt: run.attempt,
        title: raw.title,
        body: raw.body,
        target: rawBase.ref,
        total: raw.changed_files,
      },
      read,
      report,
      numbers,
    );
    const specs: ArtifactSpec[] = Array.from(expected.keys(), (name): ArtifactSpec => [
      name,
      /^Review Summary(?: [0-9]+)?$/u.test(name) ? 'generic' : 'embedded_html',
    ]);
    const verified = verifyArtifacts(pages, pull, specs);
    const records: ArtifactRecord[] = [];
    for (const [name, content] of expected) {
      if (verified[name] !== content) return reject(name + ' 内容有缺失或与当前提交不一致');
      const item = all.find((value) => value.name === name);
      if (!item || typeof item.type !== 'string' || !positiveInteger(item.number) || typeof item.commit_oid !== 'string') {
        return reject(name + ' Artifact 记录不完整');
      }
      records.push({
        name,
        type: item.type,
        number: item.number,
        commit: item.commit_oid,
        bytes: Buffer.byteLength(content),
        url: 'https://github.com/' + REPOSITORY + '/pull/' + number + '/artifacts/' + item.number,
      });
    }
    for (const item of all) {
      if (
        item.commit_oid === pull.headSha &&
        typeof item.name === 'string' &&
        /^(?:Review Summary|Visual Diff|Behavior Diff|Code Tour|PR Collision Detector)(?: [0-9]+)?$/u.test(item.name) &&
        !expected.has(item.name)
      ) {
        return reject('同一提交混入额外或旧分卷');
      }
    }
    const finalResponse = read(pullPath);
    if (!isRecord(finalResponse)) return reject('PR 不是本仓当前开放提交');
    const final: JsonRecord = finalResponse;
    const current = verifyPull(final, number);
    const latest = verifyRuns(read(runsPath), current, number);
    const finalBase: unknown = final.base;
    if (
      current.headSha !== pull.headSha ||
      current.baseSha !== pull.baseSha ||
      current.title !== pull.title ||
      raw.body !== final.body ||
      !isRecord(finalBase) ||
      rawBase.ref !== finalBase.ref ||
      raw.changed_files !== final.changed_files ||
      latest.id !== run.id ||
      latest.attempt !== run.attempt
    ) {
      return reject('复核期间 PR 或检查发生变化');
    }
    return {
      identity,
      report,
      artifacts: records,
      files,
      untrusted: true,
      grantsAuthority: false,
      limitations: ['仅用可信生成器和只读证据核对内容，未执行产物中的脚本'],
    };
  }
  const artifacts = verifyArtifacts(parseJson(RUN_GH(artifactsPath, true), 'PR Artifacts', artifactsPath), pull);
  return {
    identity,
    report: verifyChecks(artifacts.checks, run),
    demo: extractPage(artifacts.demo, 'demo', run),
    tour: extractPage(artifacts.tour, 'tour', run),
    untrusted: true,
    limitations: ['HTML 仅作不可信文本解析，未执行脚本、加载资源或跟随链接'],
    grantsAuthority: false,
  };
}

async function main(args: string[]): Promise<void> {
  const archive = args.length === 2 && args[1] === '--legacy';
  const identityOnly = args.length === 2 && args[1] === '--identity';
  if ((!archive && !identityOnly && args.length !== 1) || !/^[1-9]\d*$/u.test(args[0] ?? '') || !Number.isSafeInteger(Number(args[0]))) {
    throw new Error('用法：node scripts/pr-artifacts/review.ts PR号');
  }
  const output = await review(Number(args[0]), archive);
  process.stdout.write(`${JSON.stringify(identityOnly ? { identity: output.identity } : output)}\n`);
}

try {
  await main(process.argv.slice(2));
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message.startsWith('用法：') || message.startsWith('拒审：') ? message : `拒审：${message}`}\n`);
  process.exitCode = 1;
}
