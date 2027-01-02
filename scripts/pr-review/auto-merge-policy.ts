import { normalizeRepoPath } from './policy.ts';

export type AutoMergeTier = 'R0' | 'R1' | 'R2' | 'R3';
export type AutoMergeMode = 'r0-deterministic' | 'r1-independent-review' | 'manual';

export interface TierAssessment {
  readonly tier: AutoMergeTier;
  readonly mode: AutoMergeMode;
  readonly files: readonly string[];
  readonly blockers: readonly string[];
}

export const REQUIRED_CHECKS = ['agent-e2e', 'check', 'host-compatibility', 'qa-security'] as const;
export const REQUIRED_WORKFLOWS: Readonly<Record<string, string>> = {
  'agent-e2e': '.github/workflows/e2e-agent.yml',
  check: '.github/workflows/check.yml',
  'host-compatibility': '.github/workflows/compatibility.yml',
  'qa-security': '.github/workflows/qa-security.yml',
};
export const TRUSTED_ASSESSMENT_WORKFLOW = '.github/workflows/auto-merge.yml';
export const R1_SERVER_APPROVAL_REQUIRED = 'r1-server-approval-required';
export const R0_GENERATED_PATHS = ['docs/configuration.en.md', 'docs/configuration.md', 'docs/dependencies.md'] as const;

const MAX_FILES = 1000;
const SHA = /^[0-9a-f]{40}$/u;
const STATUSES = new Set(['added', 'changed', 'modified']);
const R0_PATHS = new Set<string>(R0_GENERATED_PATHS);
const R1_PATHS = new Set([
  'README.en.md',
  'README.md',
  'docs/clash.md',
  'docs/configuration-guide.md',
  'docs/native-web.md',
  'docs/ui-design.md',
  'docs/usage.md',
]);
const R3_PREFIXES = [
  '.ael/',
  '.agents/',
  '.codebase-memory/',
  '.codegraph/',
  '.codex/',
  '.githooks/',
  '.github/',
  '.serena/',
  'config/',
  'scripts/',
  'src/',
  'tests/',
] as const;
const R3_FILES = new Set([
  '.editorconfig',
  '.gitattributes',
  '.gitignore',
  '.node-version',
  '.oxlintrc.json',
  '.prettierignore',
  '.worktreeinclude',
  'AGENTS.md',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'LICENSE',
  'REVIEW.md',
  'docs/AGENTS.md',
  'docs/compatibility.md',
  'docs/decisions.md',
  'docs/engineering.md',
  'docs/rule-manifest.json',
  'docs/safety.md',
  'docs/security.md',
  'docs/typography.css',
  'e2e.config.ts',
  'knip.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.client.json',
  'tsconfig.json',
  'tsconfig.server.json',
  'tsconfig.tests.json',
]);
const R3_DOC = /(?:^|\/)(?:agents?|governance|policy|review|safety|security|release|engineering|contributing|changelog)[^/]*\.md$/iu;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pathTier(path: string): AutoMergeTier {
  if (R3_FILES.has(path) || R3_PREFIXES.some((prefix) => path.startsWith(prefix)) || R3_DOC.test(path)) return 'R3';
  if (R0_PATHS.has(path)) return 'R0';
  if (R1_PATHS.has(path)) return 'R1';
  return 'R2';
}

export function isSha(value: unknown): value is string {
  return typeof value === 'string' && SHA.test(value);
}

export function classifyRiskTier(rawFiles: unknown): TierAssessment {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0 || rawFiles.length > MAX_FILES) {
    return { tier: 'R2', mode: 'manual', files: [], blockers: ['file-list-missing-or-too-large'] };
  }
  const files = new Set<string>();
  const seen = new Set<string>();
  const problems = new Set<string>();
  let highest: AutoMergeTier = 'R0';
  let hasTier = false;
  for (const item of rawFiles) {
    if (!isObject(item) || typeof item.filename !== 'string') {
      problems.add('invalid-file-entry');
      continue;
    }
    const normalized = normalizeRepoPath(item.filename);
    if (normalized === undefined || normalized !== item.filename) {
      problems.add('invalid-or-unnormalized-path');
      continue;
    }
    if (seen.has(normalized)) problems.add('duplicate-file-path');
    seen.add(normalized);
    files.add(normalized);
    if (item.previous_filename !== undefined && item.previous_filename !== null) problems.add('rename-or-previous-path');
    const status = typeof item.status === 'string' ? item.status : '';
    if (status === '') problems.add('missing-file-status');
    else if (status === 'removed' || status === 'deleted') problems.add('deleted-file');
    else if (status === 'renamed') problems.add('renamed-file');
    else if (!STATUSES.has(status)) problems.add('unsupported-file-status');
    for (const count of ['changes', 'additions', 'deletions']) {
      const value = item[count];
      if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
        problems.add('invalid-file-count');
      }
    }
    const tier = pathTier(normalized);
    if (tier === 'R2') problems.add('unknown-path');
    if (!hasTier || tier > highest) highest = tier;
    hasTier = true;
  }
  const sorted = [...files].sort();
  const tiers = new Set(sorted.map(pathTier));
  if (problems.size > 0) {
    const tier: AutoMergeTier = highest === 'R3' ? 'R3' : 'R2';
    return { tier, mode: 'manual', files: sorted, blockers: [...new Set([...problems, 'file-list-requires-manual-review'])].sort() };
  }
  if (highest === 'R3') return { tier: 'R3', mode: 'manual', files: sorted, blockers: ['risk-r3-manual-authorization'] };
  if (highest === 'R2') return { tier: 'R2', mode: 'manual', files: sorted, blockers: ['risk-r2-manual-review'] };
  if (tiers.size > 1) return { tier: 'R2', mode: 'manual', files: sorted, blockers: ['mixed-risk-tiers', 'risk-r2-manual-review'] };
  if (highest === 'R1') return { tier: 'R1', mode: 'r1-independent-review', files: sorted, blockers: [] };
  return { tier: 'R0', mode: 'r0-deterministic', files: sorted, blockers: [] };
}
