export const REQUIRED_CHECKS: readonly string[] = ['check', 'agent-e2e'];
export const UI_SMOKE_CHECK = 'ui-smoke';
export const UI_PATHS: readonly string[] = [
  'src/client/**',
  'src/settings.ts',
  'e2e/ui-*.ts',
  'e2e/contracts/check-ui-contract.ts',
  'e2e/contracts/helpers/**',
  'scripts/helpers/**',
  'scripts/verify-live/**',
  'scripts/verify-live.ts',
  'config/tsconfig.tools.json',
  'config/cordis.patch.yml',
  'package.json',
  'pnpm-lock.yaml',
  '.github/workflows/ui-smoke.yml',
];

const GLOB_PATTERN = /^[A-Za-z0-9_./*-]+$/u;
const HEAD_REVISION = /^[0-9a-f]{40}$/u;
const REGEX_META = /[.+?^${}()|[\]\\]/gu;

function globPattern(glob: string): RegExp {
  if (!glob || !GLOB_PATTERN.test(glob) || glob.startsWith('/') || glob.endsWith('/')) throw new Error('无效的 UI 路径规则 ' + glob);
  const segments = glob.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) throw new Error('无效的 UI 路径规则 ' + glob);
  let source = '^';
  for (const [index, segment] of segments.entries()) {
    const last = index === segments.length - 1;
    if (segment === '**') {
      source += last ? '.+' : '(?:[^/]+/)*';
      continue;
    }
    if (segment.includes('**')) throw new Error('无效的 UI 路径规则 ' + glob);
    source += segment.replace(REGEX_META, '\\$&').replaceAll('*', '[^/]*');
    if (!last) source += '/';
  }
  return new RegExp(source + '$', 'u');
}

export interface CheckRequirementOptions {
  requireUiSmoke?: boolean;
  headSha?: string;
}

const UI_PATTERNS = UI_PATHS.map(globPattern);

export function matchesUiPath(path: string): boolean {
  return UI_PATTERNS.some((pattern) => pattern.test(path));
}

export function requiresUiSmoke(paths: readonly string[]): boolean {
  return paths.some((path) => matchesUiPath(path));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function headsOf(check: Record<string, unknown>): string[] {
  const values = [check.head_sha, check.headSha, check.commit_oid].filter((value): value is string => typeof value === 'string');
  const link = typeof check.link === 'string' ? /\/commits?\/([0-9a-f]{40})(?:$|[/?#])/u.exec(check.link) : null;
  if (link) values.push(link[1]);
  return values;
}

export function checksSatisfied(checks: unknown, options: CheckRequirementOptions = {}): boolean {
  const headSha = options.headSha;
  if (headSha !== undefined && !HEAD_REVISION.test(headSha)) return false;
  if (!Array.isArray(checks)) return false;
  const matchesHead = (check: Record<string, unknown>) => headSha === undefined || headsOf(check).every((value) => value === headSha);
  const passed = (name: string) =>
    checks.some((check: unknown) => isRecord(check) && check.name === name && check.state === 'SUCCESS' && matchesHead(check));
  const expected = options.requireUiSmoke ? [...REQUIRED_CHECKS, UI_SMOKE_CHECK] : REQUIRED_CHECKS;
  return expected.every(passed) && checks.every((check: unknown) => isRecord(check) && check.state === 'SUCCESS' && matchesHead(check));
}
