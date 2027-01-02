export type RiskLevel = 'green' | 'high' | 'unknown';
export type ReviewDecision = 'PASS' | 'FAIL' | 'INCOMPLETE' | 'STALE';
export type DeclarationState = 'ok' | 'missing' | 'invalid' | 'ambiguous';
export type FieldState = DeclarationState;

export interface ChangedFile {
  readonly path: string;
  readonly previousPath?: string;
  readonly status?: string;
}

export interface RiskAssessment {
  readonly level: RiskLevel;
  readonly r3: boolean;
  readonly reason: string;
  readonly files: readonly string[];
}

export interface RiskDeclaration {
  readonly state: DeclarationState;
  readonly level?: RiskLevel;
  readonly r3: boolean;
  readonly raw?: string;
}

export interface ReviewDeclarations {
  readonly risk: RiskDeclaration;
  readonly headState: FieldState;
  readonly decisionState: FieldState;
  readonly reviewedHead?: string;
  readonly decision?: ReviewDecision;
  readonly problems: readonly string[];
}

const R3_PREFIXES = ['.github/', '.ael/', '.githooks/', 'config/', 'scripts/', 'src/', 'tests/'] as const;
const R3_FILES = new Set([
  '.node-version',
  '.oxlintrc.json',
  'AGENTS.md',
  'REVIEW.md',
  'e2e.config.ts',
  'knip.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
]);
const PROTECTED_DOCS = new Set([
  'docs/clash.md',
  'docs/compatibility.md',
  'docs/configuration.en.md',
  'docs/configuration.md',
  'docs/dependencies.md',
  'docs/engineering.md',
  'docs/native-web.md',
]);
const DECISIONS = new Set<ReviewDecision>(['PASS', 'FAIL', 'INCOMPLETE', 'STALE']);

export function normalizeRepoPath(value: string): string | undefined {
  if (value.includes('\0')) return undefined;
  const normalized = value.replaceAll('\\', '/').replace(/^(?:\.\/)+/u, '');
  if (normalized === '' || normalized.startsWith('/') || /^[a-z]:/iu.test(normalized)) return undefined;
  if (normalized.split('/').some((part) => part === '' || part === '.' || part === '..')) return undefined;
  return normalized;
}

function isR3Path(path: string): boolean {
  return R3_FILES.has(path) || R3_PREFIXES.some((prefix) => path.startsWith(prefix)) || PROTECTED_DOCS.has(path);
}

function isGreenDoc(path: string): boolean {
  return /^docs\/(?:[^/]+\/)*[^/]+\.md$/u.test(path) && !PROTECTED_DOCS.has(path);
}

export function classifyRisk(files: readonly ChangedFile[]): RiskAssessment {
  if (files.length === 0) return { level: 'unknown', r3: false, reason: '未发现可分类的变更路径', files: [] };
  const paths: string[] = [];
  let invalidPath = false;
  let r3 = false;
  let green = true;
  for (const file of files) {
    const path = normalizeRepoPath(file.path);
    const previous = file.previousPath === undefined ? undefined : normalizeRepoPath(file.previousPath);
    if (path === undefined || (file.previousPath !== undefined && previous === undefined)) {
      invalidPath = true;
      continue;
    }
    paths.push(path);
    if (previous !== undefined && previous !== path) paths.push(previous);
    if (isR3Path(path) || (previous !== undefined && isR3Path(previous))) r3 = true;
    const status = (file.status ?? 'modified').toLowerCase();
    if (!['added', 'modified', 'changed'].includes(status) || !isGreenDoc(path) || (previous !== undefined && previous !== path))
      green = false;
  }
  const uniquePaths = [...new Set(paths)].sort();
  if (invalidPath) return { level: 'unknown', r3, reason: '存在无效仓库路径', files: uniquePaths };
  if (r3) return { level: 'high', r3: true, reason: '命中 R3 或受保护路径', files: uniquePaths };
  if (green && uniquePaths.length > 0) return { level: 'green', r3: false, reason: '仅修改非受保护 docs Markdown', files: uniquePaths };
  return { level: 'unknown', r3: false, reason: '不在安全绿区白名单', files: uniquePaths };
}

function fieldValues(body: string, pattern: RegExp): string[] {
  return body
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line) => pattern.exec(line)?.[1]?.trim())
    .filter((value): value is string => value !== undefined && value !== '');
}

function stripCodeTicks(value: string): string {
  return value.replace(/^`+|`+$/gu, '').trim();
}

function parseRiskDeclaration(values: readonly string[]): RiskDeclaration {
  if (values.length === 0) return { state: 'missing', r3: false };
  if (values.length > 1) return { state: 'ambiguous', r3: false, raw: 'multiple' };
  const raw = stripCodeTicks(values[0] ?? '');
  const high = /R3|高风险/iu.test(raw);
  const unknown = /未知/u.test(raw);
  const green = /绿区/u.test(raw);
  const matches = Number(high) + Number(unknown) + Number(green);
  if (matches !== 1) return { state: 'invalid', r3: false, raw: raw.slice(0, 80) };
  if (high) return { state: 'ok', level: 'high', r3: true, raw };
  if (unknown) return { state: 'ok', level: 'unknown', r3: false, raw };
  return { state: 'ok', level: 'green', r3: false, raw };
}

export function parseReviewDeclarations(body: string): ReviewDeclarations {
  const problems: string[] = [];
  const risk = parseRiskDeclaration(fieldValues(body, /^\s*(?:[-*]\s+)?风险分类(?:结果)?\s*[:：]\s*(.+?)\s*$/u));
  if (risk.state === 'invalid' || risk.state === 'ambiguous') problems.push(`risk-declaration-${risk.state}`);
  const headValues = fieldValues(body, /^\s*(?:[-*]\s+)?审查头\s*[:：]\s*(.+?)\s*$/u).map(stripCodeTicks);
  let headState: FieldState = 'missing';
  let reviewedHead: string | undefined;
  if (headValues.length > 1) {
    headState = 'ambiguous';
    problems.push('reviewed-head-ambiguous');
  } else if (headValues.length === 1) {
    if (!/^[0-9a-f]{40}$/u.test(headValues[0] ?? '')) {
      headState = 'invalid';
      problems.push('reviewed-head-invalid');
    } else {
      headState = 'ok';
      reviewedHead = headValues[0];
    }
  }
  const decisionValues = fieldValues(body, /^\s*(?:[-*]\s+)?审查决策\s*[:：]\s*(.+?)\s*$/u).map((value) =>
    stripCodeTicks(value).toUpperCase(),
  );
  let decisionState: FieldState = 'missing';
  let decision: ReviewDecision | undefined;
  if (decisionValues.length > 1) {
    decisionState = 'ambiguous';
    problems.push('review-decision-ambiguous');
  } else if (decisionValues.length === 1) {
    if (!DECISIONS.has(decisionValues[0] as ReviewDecision)) {
      decisionState = 'invalid';
      problems.push('review-decision-invalid');
    } else {
      decisionState = 'ok';
      decision = decisionValues[0] as ReviewDecision;
    }
  }
  return { risk, headState, decisionState, reviewedHead, decision, problems };
}
