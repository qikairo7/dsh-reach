#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface GreenZoneDecision {
  readonly eligible: boolean;
  readonly e2e: 'full' | 'incremental' | 'logic';
  readonly redLinePaths: readonly string[];
  readonly reason: string;
}

const EXACT_RED_LINE_FILES: ReadonlySet<string> = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'e2e.config.ts',
  '.oxlintrc.json',
  'knip.json',
  'config/cordis.patch.yml',
  'config/coverage.ts',
  'tsconfig.json',
  'tsconfig.client.json',
  'tsconfig.tests.json',
  'src/index.ts',
  'src/settings.ts',
  'src/credentials.ts',
  'src/keyring.ts',
  'src/keyRotation.ts',
  'src/http.ts',
  'src/host.ts',
  'src/cloudPolicy.ts',
  'src/webGuidance.ts',
  'src/attemptPolicy.ts',
  'src/freeBudget.ts',
  'src/trust.ts',
  'src/errors.ts',
  'src/roles.ts',
  'src/providerRunner.ts',
  'scripts/publish-release.ts',
  'scripts/release-recovery.ts',
  'scripts/verify-published.ts',
  'scripts/release-notes.ts',
  'scripts/redaction-rules.ts',
  'scripts/green-zone.ts',
  'scripts/main-gate.ts',
  'scripts/check-delivery.ts',
  'scripts/delivery-policy.ts',
  'scripts/pr-review/observations.ts',
  'scripts/pr-review/quality.ts',
  'scripts/pr-review/calibrate.ts',
  'scripts/pr-review/feedback.ts',
  'scripts/topology.ts',
  'scripts/forge-archive.ts',
  'scripts/continuity.ts',
  'scripts/pr-review/jev.ts',
  'scripts/pr-review/merge-policy.ts',
  'scripts/check-review-model.ts',
  'scripts/check-adaptive.ts',
  'scripts/worktree.ts',
  'scripts/pr-review/collect.ts',
  'scripts/check-standards.ts',
  'scripts/source-boundary.ts',
  'scripts/verification.ts',
  'scripts/check-readme.ts',
  'scripts/check-wiki.ts',
  'scripts/config-reference.ts',
  'scripts/check-tla.ts',
  'scripts/check-no-comments.ts',
  'scripts/check-coverage.ts',
  'scripts/check-build.ts',
  'scripts/verify-dshq.ts',
  'scripts/e2e-run.ts',
  'scripts/e2e-host.ts',
  'scripts/coverage-probe.ts',
  'scripts/verify-live.ts',
  'scripts/verify-live/shared.ts',
]);

const RED_LINE_PREFIXES = [
  '.ael/',
  '.github/',
  '.serena/',
  'config/',
  'scripts/',
  'src/settings',
  'src/http',
  'src/sharedCooldown',
  'src/cooldown',
  'src/credential',
  'src/key',
  'src/pinned',
  'src/cloud',
  'src/trust',
  'src/host',
  'src/turn',
  'src/cache',
  'src/entry',
  'src/index',
  'tsconfig.',
  'src/providers/',
  'src/client/',
];

const instructionPaths = [
  /(?:^|\/)(?:(?:AGENTS(?:\.override)?|CLAUDE|GEMINI|SKILL)\.md|\.cursorrules)$/iu,
  /(?:^|\/)\.(?:agents|codex|claude|cursor)\/(?:rules|skills)\//iu,
  /(?:^|\/)\.github\/(?:copilot-instructions\.md$|instructions\/.*\.instructions\.md$|skills\/|agents\/.*\.agent\.md$)/iu,
];

export function isAgentInstruction(path: string): boolean {
  return instructionPaths.some((pattern) => pattern.test(path.replaceAll('\\', '/')));
}

export function isRedLinePath(rawPath: string): boolean {
  const path = rawPath.replaceAll('\\', '/').replace(/^\.\//u, '');
  if (EXACT_RED_LINE_FILES.has(path)) return true;
  if (RED_LINE_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  return isAgentInstruction(path) || /(?:billing|quota|budget|price|pricing|payment|refund|invoice)/iu.test(path);
}

const isCommit = (sha: string) => /^[a-f0-9]{40}$/u.test(sha);

export function classificationArgs(args: readonly string[]) {
  const [file, ...options] = args;
  const explain = args.includes('--explain');
  const refs = options.filter((arg) => arg !== '--explain');
  if (explain && (!file || file === '--explain' || options.length !== 3 || refs.length !== 2 || !refs.every(isCommit)))
    throw new Error('--explain 需要路径清单、基准和待审提交的完整 SHA');
  return { file, explain, base: refs[0], head: refs[1] };
}

function typographyOnly(path: string, base: string, head: string) {
  if (![base, head].every(isCommit)) return false;
  if (!['src/client/style.ts', 'src/client/style-detail.ts', 'src/client/style-responsive.ts'].includes(path)) return false;
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', timeout: 10000 });
  if (![base, head].every((sha) => git('ls-tree', sha, '--', path).startsWith('100644 blob '))) return false;
  const before = git('show', base + ':' + path).split('\n');
  const after = git('show', head + ':' + path).split('\n');
  const size = /^ +font-size: (?:1[2-9]|2[0-4])px;$/u;
  const leading = /^ +line-height: 1[.][3-8][0-9]?;$/u;
  return (
    before.length === after.length &&
    before.every((line, i) => line === after[i] || [size, leading].some((pattern) => pattern.test(line) && pattern.test(after[i])))
  );
}

function sensitiveEdits(paths: readonly string[], base: string, head: string) {
  if (!paths.some((p) => p.startsWith('src/') && !isRedLinePath(p)) || ![base, head].every(isCommit)) return new Set<string>();
  const risk =
    '(https?://|fetch[(]|node:(fs|http|https|net|tls|module)|["\']module["\']|child_process|createRequire|process[.]env|api[_-]?key|credential|authorization|bearer |cookie|session(token|id)|password|billing|payment|quota|writeFile|localStorage)';
  const changed = execFileSync(
    'git',
    [
      '--no-replace-objects',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--name-only',
      '-z',
      '-i',
      '-G',
      risk,
      base + '...' + head,
      '--',
      'src',
    ],
    { encoding: 'utf8', timeout: 30000 },
  );
  return new Set(changed.split(String.fromCharCode(0)));
}

export function classifyPullPaths(paths: readonly string[], base = '', head = ''): GreenZoneDecision {
  const normalized = [...new Set(paths.map((item) => item.replaceAll('\\', '/').replace(/^\.\//u, '')).filter(Boolean))];
  if (normalized.length === 0) {
    return { eligible: false, e2e: 'full', redLinePaths: [], reason: 'PR 没有变更文件，不启用自动合并' };
  }
  const sensitive = sensitiveEdits(normalized, base, head);
  const redLinePaths = normalized.filter((p) => isRedLinePath(p) || sensitive.has(p)).sort();
  if (normalized.length === 1 && typographyOnly(normalized[0] ?? '', base, head)) {
    return { eligible: true, e2e: 'full', redLinePaths, reason: '仅调整设置页字号或行高，须全量验收与审查通过后自动合并' };
  }
  if (normalized.length === 1 && normalized[0] === '.github/repo-metadata.md') {
    return { eligible: true, e2e: 'full', redLinePaths, reason: '仅调整仓库展示信息，须全量验收与审查通过后自动合并' };
  }
  if (redLinePaths.length > 0) {
    return {
      eligible: false,
      e2e: 'full',
      redLinePaths,
      reason: `触及 ${redLinePaths.length} 个红线文件（计费、凭据、出网安全、工作流、门禁规则、依赖锁文件或发布链路），须独立安全审查、行为验收与全量验证通过后自动合并`,
    };
  }
  return {
    eligible: true,
    e2e: normalized.every((path) =>
      /^(?:(?:README|CONTRIBUTING|CHANGELOG|TRADEMARKS|THIRD_PARTY_NOTICES|SECURITY)[^/]*\.md|LICENSE)$/u.test(path),
    )
      ? 'logic'
      : 'incremental',
    redLinePaths: [],
    reason: `全部 ${normalized.length} 个变更文件均位于绿区，必过检查和独立审查通过后可自动合并`,
  };
}

export function classifyPullFilesJson(json: string, base = '', head = ''): GreenZoneDecision {
  const parsed: unknown = JSON.parse(json);
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
    throw new Error('输入必须是字符串数组 JSON');
  }
  return classifyPullPaths(parsed as string[], base, head);
}

interface CheckRun {
  id: number;
  head_sha: string;
  name: string;
  app: { id: number } | null;
  status: string;
  conclusion: string | null;
}

function mergeChecks(head: string, runs: CheckRun[]) {
  if (!/^[a-f0-9]{40}$/u.test(head) || !Array.isArray(runs)) throw new Error('Invalid check run input');
  const current = runs.filter((run) => run.head_sha === head).sort((a, b) => b.id - a.id);
  const actions = current.filter((run) => run.app?.id === 15368);
  const summary = current.find((run) => run.app?.id === 57789 && run.name === 'CodeQL');
  const names = new Set(['check', 'agent-e2e', 'green-zone', 'host-compatibility', 'qa-security']);
  for (const run of actions) if (run.name.startsWith('Analyze (')) names.add(run.name);
  const required = [...names].map((name) => actions.find((run) => run.name === name));
  if (!summary || summary.status !== 'completed' || summary.conclusion === 'neutral') return 'pending';
  if (required.some((run) => run?.status !== 'completed')) return 'pending';
  if (summary.conclusion !== 'success' || required.some((run) => run?.conclusion !== 'success')) return 'failed';
  if (!Number.isSafeInteger(summary.id) || summary.id <= 0) throw new Error('Invalid CodeQL check id');
  return summary.id;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    if (process.argv[2] === '--checks') {
      console.log(mergeChecks(process.argv[3], JSON.parse(readFileSync(0, 'utf8'))));
    } else {
      const { file, base, head, explain } = classificationArgs(process.argv.slice(2));
      const json = file !== undefined ? readFileSync(resolve(file), 'utf8') : (process.env.PR_FILES_JSON ?? '[]');
      const decision = classifyPullFilesJson(json, base, head);
      if (explain) console.log(decision.reason);
      else console.log(JSON.stringify(decision));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
