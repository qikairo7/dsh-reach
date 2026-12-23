import { MAX_DESKTOP_PIXELS, type Images, type ReadApi, type Snapshot } from './native-model.ts';

export interface CheckSnapshot {
  rows: { name: string; status: string; conclusion: string; url: string }[];
  complete: boolean;
}

type CheckRow = CheckSnapshot['rows'][number];

interface CheckCandidate {
  key: string;
  name: string;
  status: string;
  conclusion: string;
  url: string;
  order: number;
  runId: number;
}

interface ParsedChecks {
  valid: boolean;
  candidates: CheckCandidate[];
}

interface CheckPage {
  candidates: CheckCandidate[];
  ids: number[];
  totalCount: number;
}

const ACTION_APP = 'github-actions';
const ACTION_APP_ID = 15368;
const CODEQL_APP = 'github-advanced-security';
const CODEQL_APP_ID = 57789;
const CHECK = 'check';
const UI_SMOKE = 'ui-smoke';
const AGENT_E2E = 'agent-e2e';
const ANALYZE_ACTIONS = 'Analyze (actions)';
const ANALYZE_TYPESCRIPT = 'Analyze (javascript-typescript)';
const CODEQL = 'CodeQL';
const KNOWN_CHECKS = new Set([CHECK, UI_SMOKE, AGENT_E2E, ANALYZE_ACTIONS, ANALYZE_TYPESCRIPT, CODEQL]);
const STATUSES = new Set(['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending']);
const CONCLUSIONS = new Set([
  'success',
  'failure',
  'neutral',
  'cancelled',
  'skipped',
  'timed_out',
  'action_required',
  'stale',
  'startup_failure',
]);
const UI_PATHS = [
  /^src\/client\/.+$/u,
  /^src\/settings\.ts$/u,
  /^tests\/.+$/u,
  /^e2e\.config\.ts$/u,
  /^scripts\/e2e-.+\.ts$/u,
  /^e2e\/ui-[^/]*\.ts$/u,
  /^e2e\/contracts\/check-ui-contract\.ts$/u,
  /^e2e\/contracts\/helpers\/.+$/u,
  /^scripts\/helpers\/.+$/u,
  /^scripts\/verify-live\/.+$/u,
  /^scripts\/verify-live\.ts$/u,
  /^config\/tsconfig\.tools\.json$/u,
  /^config\/cordis\.patch\.yml$/u,
  /^package\.json$/u,
  /^pnpm-lock\.yaml$/u,
  /^\.github\/workflows\/ui-smoke\.yml$/u,
];
const SHA_PATTERN = /^[0-9a-f]{40}$/u;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const IMAGE_PATH_PATTERN = /^assets\/(?:acceptance\/[\w-]+|settings-overview)\.png$/u;
const BASE64_CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const MAX_IMAGE_BYTES = 100 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function reject(message: string): never {
  throw new Error(message);
}

function validRepository(value: unknown): string {
  if (typeof value !== 'string' || !REPOSITORY_PATTERN.test(value)) return reject('无效的仓库');
  const parts = value.split('/');
  if (parts.some((part) => part === '.' || part === '..')) return reject('无效的仓库');
  return value;
}

function validSha(value: unknown): string {
  return typeof value === 'string' && SHA_PATTERN.test(value) ? value : reject('无效的提交');
}

function detailsIdentity(raw: Record<string, unknown>, snapshot: Snapshot, name: string): { url: string; runId: number } | undefined {
  if (typeof raw.details_url !== 'string') return undefined;
  const [owner, repository] = snapshot.repo.split('/');
  const escape = (value: string) => value.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const prefix = `^https://github\\.com/${escape(owner)}/${escape(repository)}`;
  const match =
    name === CODEQL
      ? new RegExp(`${prefix}/runs/([1-9]\\d*)$`, 'u').exec(raw.details_url)
      : new RegExp(`${prefix}/actions/runs/([1-9]\\d*)/job/([1-9]\\d*)$`, 'u').exec(raw.details_url);
  if (!match || match[0] !== raw.details_url || !positiveInteger(raw.id)) return undefined;
  const expectedId = name === CODEQL ? Number(match[1]) : Number(match[2]);
  if (expectedId !== raw.id || !Number.isSafeInteger(expectedId)) return undefined;
  return { url: raw.details_url, runId: name === CODEQL ? expectedId : Number(match[1]) };
}

function parseCandidate(raw: unknown, snapshot: Snapshot): CheckCandidate | undefined {
  if (!isRecord(raw)) return undefined;
  const name = typeof raw.name === 'string' ? raw.name : '';
  if (!KNOWN_CHECKS.has(name)) return undefined;
  const app = isRecord(raw.app) ? raw.app : {};
  const expectedApp = name === CODEQL ? CODEQL_APP : ACTION_APP;
  const expectedAppId = name === CODEQL ? CODEQL_APP_ID : ACTION_APP_ID;
  if (app.slug !== expectedApp) return undefined;
  const id = positiveInteger(raw.id) ? raw.id : 0;
  const identity = detailsIdentity(raw, snapshot, name);
  const status = typeof raw.status === 'string' && STATUSES.has(raw.status) ? raw.status : 'invalid';
  const conclusion = status === 'completed' && typeof raw.conclusion === 'string' && CONCLUSIONS.has(raw.conclusion) ? raw.conclusion : '';
  let valid = identity !== undefined && id > 0 && status !== 'invalid';
  if (app.id !== expectedAppId) valid = false;
  if (raw.head_sha !== snapshot.sha) valid = false;
  if (identity) {
    if (raw.run_id !== undefined && raw.run_id !== null && raw.run_id !== identity.runId) valid = false;
    if (name === CHECK && identity.runId !== snapshot.runId) valid = false;
    if (raw.run_attempt !== undefined && raw.run_attempt !== null && !positiveInteger(raw.run_attempt)) valid = false;
    if (name === CHECK && raw.run_attempt !== undefined && raw.run_attempt !== null && raw.run_attempt !== snapshot.attempt) valid = false;
  }
  const checksUrl = `https://github.com/${snapshot.repo}/commit/${snapshot.sha}/checks`;
  return {
    key: `${name}\u0000${expectedApp}`,
    name,
    status: valid ? status : 'invalid',
    conclusion: valid ? conclusion : '',
    url: identity?.url ?? (id > 0 ? `${checksUrl}/${id}` : checksUrl),
    order: id,
    runId: identity?.runId ?? 0,
  };
}

function parseChecksPage(response: unknown, snapshot: Snapshot): CheckPage | undefined {
  if (
    !isRecord(response) ||
    typeof response.total_count !== 'number' ||
    !Number.isSafeInteger(response.total_count) ||
    response.total_count < 0 ||
    !isUnknownArray(response.check_runs)
  ) {
    return undefined;
  }
  const ids: number[] = [];
  const candidates: CheckCandidate[] = [];
  for (const raw of response.check_runs) {
    if (!isRecord(raw) || !positiveInteger(raw.id)) return undefined;
    ids.push(raw.id);
    const candidate = parseCandidate(raw, snapshot);
    if (candidate) candidates.push(candidate);
  }
  return { candidates, ids, totalCount: response.total_count };
}

function readChecksPages(snapshot: Snapshot, read: ReadApi): ParsedChecks {
  const firstPath = `commits/${snapshot.sha}/check-runs?per_page=100`;
  const candidates: CheckCandidate[] = [];
  const seen = new Set<number>();
  let totalCount: number | undefined;
  let offset = 0;
  let page = 1;
  while (true) {
    const path = page === 1 ? firstPath : `${firstPath}&page=${page}`;
    const parsed = parseChecksPage(read(path), snapshot);
    if (!parsed) return { valid: false, candidates };
    if (totalCount === undefined) totalCount = parsed.totalCount;
    if (parsed.totalCount !== totalCount) return { valid: false, candidates };
    const expectedLength = Math.min(100, parsed.totalCount - offset);
    if (parsed.ids.length !== expectedLength) return { valid: false, candidates };
    for (const id of parsed.ids) {
      if (seen.has(id)) return { valid: false, candidates };
      seen.add(id);
    }
    candidates.push(...parsed.candidates);
    offset += parsed.ids.length;
    if (offset === parsed.totalCount) break;
    if (parsed.ids.length === 0) return { valid: false, candidates };
    page += 1;
  }
  return { valid: true, candidates };
}

function selectLatest(candidates: CheckCandidate[]): Map<string, CheckCandidate> {
  const groups = new Map<string, CheckCandidate[]>();
  for (const candidate of candidates) {
    const group = groups.get(candidate.key);
    if (group) group.push(candidate);
    else groups.set(candidate.key, [candidate]);
  }
  const selected = new Map<string, CheckCandidate>();
  for (const [key, group] of groups) {
    group.sort((left, right) => right.order - left.order || right.runId - left.runId);
    selected.set(key, group[0]);
  }
  return selected;
}

export function needsUiSmoke(snapshot: Snapshot): boolean {
  const files = snapshot.files;
  if (!Array.isArray(files) || !Number.isSafeInteger(snapshot.total) || snapshot.total !== files.length) {
    return true;
  }
  return files.some((file) => {
    if (!isRecord(file) || typeof file.filename !== 'string') return true;
    if (file.previous_filename !== undefined && file.previous_filename !== null && typeof file.previous_filename !== 'string') {
      return true;
    }
    return UI_PATHS.some(
      (pattern) => pattern.test(file.filename) || (typeof file.previous_filename === 'string' && pattern.test(file.previous_filename)),
    );
  });
}

function checkRows(snapshot: Snapshot, selected: Map<string, CheckCandidate>): CheckRow[] {
  const includeUiSmoke = needsUiSmoke(snapshot) || selected.has(`${UI_SMOKE}\u0000${ACTION_APP}`);
  const names = [CHECK];
  if (includeUiSmoke) names.push(UI_SMOKE);
  names.push(AGENT_E2E);
  names.push(ANALYZE_ACTIONS, ANALYZE_TYPESCRIPT, CODEQL);
  return names.map((name) => {
    const app = name === CODEQL ? CODEQL_APP : ACTION_APP;
    const candidate = selected.get(`${name}\u0000${app}`);
    if (!candidate) {
      return {
        name,
        status: 'missing',
        conclusion: '',
        url: `https://github.com/${snapshot.repo}/commit/${snapshot.sha}/checks`,
      };
    }
    return { name, status: candidate.status, conclusion: candidate.conclusion, url: candidate.url };
  });
}

function collectChecks(snapshot: Snapshot, read: ReadApi, wait: () => boolean): CheckSnapshot {
  const bound: Snapshot = { ...snapshot };
  bound.repo = validRepository(bound.repo);
  bound.sha = validSha(bound.sha);
  if (!positiveInteger(bound.runId) || !positiveInteger(bound.attempt)) return reject('无效的检查批次');
  while (true) {
    const parsed = readChecksPages(bound, read);
    const rows = checkRows(bound, selectLatest(parsed.candidates));
    const complete = parsed.valid && rows.length > 0 && rows.every((row) => row.status === 'completed' && row.conclusion === 'success');
    if (!parsed.valid) return { rows, complete: false };
    if (rows.some((row) => row.status === 'invalid')) return { rows, complete: false };
    if (rows.some((row) => row.status === 'completed' && row.conclusion !== 'success')) {
      return { rows, complete: false };
    }
    if (complete) return { rows, complete: true };
    if (wait() !== true) return { rows, complete: false };
  }
}

function imagePath(body: string, label: string, repository: string, sha: string, files: string[]): string {
  const prefix = `![${label}](https://raw.githubusercontent.com/${repository}/${sha}/`;
  const lines = body.split(/\r\n?|\n/u).filter((line) => line.startsWith(`![${label}](`));
  if (lines.length !== 1) return reject('无效的截图声明');
  const line = lines[0];
  if (!line.startsWith(prefix) || !line.endsWith(')')) return reject('无效的截图声明');
  const path = line.slice(prefix.length, -1);
  if (!IMAGE_PATH_PATTERN.test(path) || !files.includes(path)) return reject('无效的截图声明');
  return path;
}

function decodeBase64(content: string, expectedSize: number): Buffer {
  const compact = content.replaceAll('\r', '').replaceAll('\n', '');
  const expectedChars = 4 * Math.ceil(expectedSize / 3);
  if (compact.length !== expectedChars) return reject('无效的截图响应');
  const padding = compact.indexOf('=');
  if (padding !== -1 && (compact.length - padding > 2 || /[^=]/u.test(compact.slice(padding)))) {
    return reject('无效的截图响应');
  }
  for (const character of compact.slice(0, padding === -1 ? compact.length : padding)) {
    if (!BASE64_CHARACTERS.includes(character)) return reject('无效的截图响应');
  }
  const data = Buffer.from(compact, 'base64');
  if (data.length !== expectedSize || data.toString('base64') !== compact) return reject('无效的截图响应');
  return data;
}

function decodeImage(response: unknown, path: string, read: ReadApi): Buffer {
  if (!isRecord(response) || response.type !== 'file' || response.path !== path) {
    return reject('无效的截图响应');
  }
  const size = response.size;
  if (!positiveInteger(size) || size <= 32 || size > MAX_IMAGE_BYTES) return reject('无效的截图响应');
  if (response.encoding === 'base64') {
    const content = response.content;
    if (typeof content !== 'string') return reject('无效的截图响应');
    return decodeBase64(content, size);
  }
  if (response.encoding === 'none') {
    const blobSha = response.sha;
    if (typeof blobSha !== 'string' || !SHA_PATTERN.test(blobSha)) return reject('无效的截图响应');
    const blob = read(`git/blobs/${blobSha}`);
    if (!isRecord(blob) || blob.sha !== blobSha || blob.size !== size || blob.encoding !== 'base64') {
      return reject('无效的截图响应');
    }
    const content = blob.content;
    if (typeof content !== 'string') return reject('无效的截图响应');
    return decodeBase64(content, size);
  }
  return reject('无效的截图响应');
}

function pngDimensions(data: Buffer): { width: number; height: number } {
  if (data.length <= 32 || data.length > MAX_IMAGE_BYTES) return reject('无效的截图数据');
  if (!data.subarray(0, 8).equals(PNG_SIGNATURE)) return reject('无效的截图数据');
  if (data.readUInt32BE(8) !== 13 || data.toString('ascii', 12, 16) !== 'IHDR') return reject('无效的截图数据');
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (width < 1024 || height < 600 || width > MAX_DESKTOP_PIXELS || height > MAX_DESKTOP_PIXELS || width * height > MAX_DESKTOP_PIXELS) {
    return reject('无效的截图数据');
  }
  let offset = 8;
  let idatChunks = 0;
  let idatBytes = 0;
  let ended = false;
  while (offset < data.length) {
    if (data.length - offset < 12) return reject('无效的截图数据');
    const length = data.readUInt32BE(offset);
    if (length > data.length - offset - 12) return reject('无效的截图数据');
    const type = data.toString('ascii', offset + 4, offset + 8);
    if (offset === 8 && (type !== 'IHDR' || length !== 13)) return reject('无效的截图数据');
    if (type === 'IDAT') {
      idatChunks += 1;
      idatBytes += length;
    }
    if (type === 'IEND') {
      if (length !== 0 || offset + 12 !== data.length) return reject('无效的截图数据');
      ended = true;
    }
    offset += length + 12;
  }
  if (!ended || idatChunks === 0 || idatBytes === 0) return reject('无效的截图数据');
  return { width, height };
}

function collectImages(snapshot: Snapshot, read: ReadApi): Images {
  const repository = validRepository(snapshot.repo);
  const sha = validSha(snapshot.sha);
  if (typeof snapshot.body !== 'string' || !Array.isArray(snapshot.files)) return reject('无效的截图声明');
  const files = snapshot.files.map((file) => (isRecord(file) && typeof file.filename === 'string' ? file.filename : ''));
  if (files.some((file) => !file)) return reject('无效的截图声明');
  const beforePath = imagePath(snapshot.body, '变更前', repository, sha, files);
  const afterPath = imagePath(snapshot.body, '变更后', repository, sha, files);
  if (beforePath === afterPath) return reject('变更前后截图相同');
  const before = decodeImage(read(`contents/${beforePath}?ref=${sha}`), beforePath, read);
  const after = decodeImage(read(`contents/${afterPath}?ref=${sha}`), afterPath, read);
  const beforeSize = pngDimensions(before);
  const afterSize = pngDimensions(after);
  if (beforeSize.width !== afterSize.width || beforeSize.height !== afterSize.height) return reject('截图视口不一致');
  if (before.equals(after)) return reject('变更前后截图相同');
  return {
    beforePath,
    afterPath,
    before: before.toString('base64'),
    after: after.toString('base64'),
    width: beforeSize.width,
    height: beforeSize.height,
  };
}

export function readChecks(s: Snapshot, read: ReadApi, wait: () => boolean): CheckSnapshot {
  try {
    return collectChecks(s, read, wait);
  } catch {
    throw new Error('无法读取检查');
  }
}

export function readImages(s: Snapshot, read: ReadApi): Images {
  try {
    return collectImages(s, read);
  } catch {
    throw new Error('无法读取截图');
  }
}
