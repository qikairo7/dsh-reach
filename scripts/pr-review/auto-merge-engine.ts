import {
  REQUIRED_CHECKS,
  REQUIRED_WORKFLOWS,
  R1_SERVER_APPROVAL_REQUIRED,
  TRUSTED_ASSESSMENT_WORKFLOW,
  classifyRiskTier,
  isSha,
  type TierAssessment,
} from './auto-merge-policy.ts';
import {
  ACTIONS_APP_ID,
  SELF_CHECK,
  fileItems,
  parseChecks,
  parseCommits,
  parseMainBranch,
  parsePermission,
  parsePr,
  parseProtection,
  parseRepository,
  parseReviews,
  parseWorkflowRun,
  sameRepository,
  type ParsedCommit,
  type ParsedPr,
  type ParsedProtection,
  type ParsedReview,
  type ParsedWorkflowRun,
} from './auto-merge-github.ts';
import type { GeneratedProof } from './auto-merge-generated.ts';
import { parseReviewDeclarations } from './policy.ts';
import { decisionProblems } from './pr-body.ts';

export type Decision = 'APPROVED' | 'BLOCKED';

export interface DecisionReport {
  readonly schema_version: 'dsh-reach.auto-merge/v1';
  readonly decision: Decision;
  readonly automatic_merge_enabled: false;
  readonly merge_written: false;
  readonly repository: string;
  readonly default_branch: string | null;
  readonly pr_number: number;
  readonly event_head: string;
  readonly trusted_head: string;
  readonly base: string;
  readonly tier: TierAssessment['tier'] | null;
  readonly files: readonly string[];
  readonly checks: readonly { readonly name: string; readonly state: string }[];
  readonly qualified_reviewers: readonly string[];
  readonly workflow_run_id: number;
  readonly blockers: readonly string[];
  readonly merge_method: 'squash';
}

export interface PullRequestSnapshot {
  readonly repository: unknown;
  readonly main: unknown;
  readonly pull: unknown;
  readonly files: unknown;
  readonly checks: unknown;
  readonly trigger_run: unknown;
  readonly runs: unknown;
  readonly protection: unknown;
  readonly reviews: unknown;
  readonly commits: unknown;
  readonly permissions: Readonly<Record<string, unknown>>;
  readonly live_main: unknown;
  readonly live_pull: unknown;
  readonly proof?: GeneratedProof | null;
}

export interface EvaluateContext {
  readonly repository: string;
  readonly prNumber: number;
  readonly trustedHead: string;
  readonly eventHead: string;
  readonly workflowRunId: number;
}

export interface Evaluation {
  readonly report: DecisionReport;
  readonly pr: ParsedPr | null;
  readonly protection: ParsedProtection | null;
  readonly tier: TierAssessment;
}

const NON_BLOCKING = new Set(['success', 'neutral', 'skipped']);
const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function reportBase(context: EvaluateContext, trustedHead: string): Omit<DecisionReport, 'decision' | 'blockers'> {
  return {
    schema_version: 'dsh-reach.auto-merge/v1',
    automatic_merge_enabled: false,
    merge_written: false,
    repository: context.repository,
    default_branch: null,
    pr_number: context.prNumber,
    event_head: context.eventHead,
    trusted_head: trustedHead,
    base: trustedHead,
    tier: null,
    files: [],
    checks: REQUIRED_CHECKS.map((name) => ({ name, state: 'missing' })),
    qualified_reviewers: [],
    workflow_run_id: context.workflowRunId,
    merge_method: 'squash',
  };
}

export function blocked(
  context: EvaluateContext,
  trustedHead: string,
  blockers: Iterable<string>,
  extra: Partial<DecisionReport> = {},
): DecisionReport {
  return {
    ...reportBase(context, trustedHead),
    decision: 'BLOCKED',
    blockers: [...new Set(blockers)].sort(),
    ...extra,
  };
}

function samePrState(left: ParsedPr, right: ParsedPr): boolean {
  return (
    left.id === right.id &&
    left.number === right.number &&
    left.state === right.state &&
    left.draft === right.draft &&
    left.merged === right.merged &&
    left.mergeCommitSha === right.mergeCommitSha &&
    left.mergeable === right.mergeable &&
    left.mergeableState === right.mergeableState &&
    left.autoMerge === right.autoMerge &&
    left.authorId === right.authorId &&
    left.authorType === right.authorType &&
    left.headSha === right.headSha &&
    left.headRepo === right.headRepo &&
    left.headRepoId === right.headRepoId &&
    left.baseSha === right.baseSha &&
    left.baseRef === right.baseRef &&
    left.baseRepo === right.baseRepo &&
    left.baseRepoId === right.baseRepoId &&
    left.changedFiles === right.changedFiles &&
    left.commits === right.commits
  );
}

function bodyBlockers(pr: ParsedPr, tier: TierAssessment): string[] {
  const declarations = parseReviewDeclarations(pr.body);
  const blockers: string[] = [];
  if (declarations.risk.state === 'invalid' || declarations.risk.state === 'ambiguous') blockers.push('body-declaration-invalid');
  if (declarations.decisionState === 'invalid' || declarations.decisionState === 'ambiguous') blockers.push('body-decision-invalid');
  if (declarations.decisionState === 'ok' && declarations.decision !== 'PASS') blockers.push('body-declares-not-pass');
  if (declarations.reviewedHead !== undefined && declarations.reviewedHead !== pr.headSha) blockers.push('body-reviewed-head-stale');
  blockers.push(...decisionProblems(pr.body, tier.tier !== 'R0'));
  return blockers;
}

function checkGenerated(tier: TierAssessment, proof: GeneratedProof | null | undefined): string[] {
  if (tier.tier !== 'R0' || tier.mode !== 'r0-deterministic') return [];
  if (!isObject(proof?.expected) || !isObject(proof?.observed) || !isObject(proof?.expected_modes) || !isObject(proof?.observed_modes))
    return ['generated-output-proof-required'];
  if (tier.files.length === 0) return ['generated-output-proof-required'];
  const blockers: string[] = [];
  for (const path of tier.files) {
    const expected = proof.expected[path];
    const observed = proof.observed[path];
    const expectedMode = proof.expected_modes[path];
    const observedMode = proof.observed_modes[path];
    if (typeof expected !== 'string' || typeof observed !== 'string') blockers.push('generated-output-proof-incomplete');
    else if (expected !== observed) blockers.push(`generated-output-mismatch-${path}`);
    if (typeof expectedMode !== 'string' || typeof observedMode !== 'string') blockers.push('generated-output-mode-proof-incomplete');
    else if (expectedMode !== observedMode) blockers.push(`generated-output-mode-mismatch-${path}`);
  }
  return blockers;
}

function parseRunEvidence(rawRuns: unknown): { runs: ParsedWorkflowRun[]; blockers: string[] } {
  if (!Array.isArray(rawRuns) || rawRuns.length > 20) return { runs: [], blockers: ['workflow-run-evidence-invalid'] };
  const runs: ParsedWorkflowRun[] = [];
  const ids = new Set<number>();
  for (const raw of rawRuns) {
    const run = parseWorkflowRun(raw);
    if (run === null || ids.has(run.id)) return { runs: [], blockers: ['workflow-run-evidence-invalid'] };
    ids.add(run.id);
    runs.push(run);
  }
  return { runs, blockers: [] };
}

function workflowRunMatches(run: ParsedWorkflowRun, path: string, head: string, repository: string, prNumber: number): boolean {
  return (
    run.path === path &&
    run.event === 'pull_request' &&
    run.status === 'completed' &&
    run.conclusion === 'success' &&
    run.headSha === head &&
    sameRepository(run.repository, repository) &&
    sameRepository(run.headRepo, repository) &&
    run.pullRequests.includes(prNumber)
  );
}

function evaluateChecks(
  rawChecks: unknown,
  runs: readonly ParsedWorkflowRun[],
  protection: ParsedProtection | null,
  repository: string,
  pr: ParsedPr,
): { states: { name: string; state: string }[]; blockers: string[] } {
  const blockers = new Set<string>();
  const parsed = parseChecks(rawChecks, repository, pr.headSha);
  for (const item of parsed.blockers) blockers.add(item);
  const latest = new Map<string, (typeof parsed.checks)[number]>();
  for (const check of parsed.checks) {
    if (check.name === SELF_CHECK && check.appId === ACTIONS_APP_ID && check.appSlug === 'github-actions') continue;
    const previous = latest.get(check.name);
    if (previous === undefined || check.id > previous.id) latest.set(check.name, check);
  }
  const states: { name: string; state: string }[] = [];
  for (const [name, check] of latest) {
    let state = 'failed';
    if (check.status !== 'completed') state = 'pending';
    else if (check.conclusion === 'success') state = 'success';
    else if (check.conclusion === 'neutral' || check.conclusion === 'skipped') state = check.conclusion;
    states.push({ name, state });
  }
  for (const name of REQUIRED_CHECKS) {
    const check = latest.get(name);
    if (check === undefined) {
      blockers.add(`required-check-${name}-missing`);
      continue;
    }
    if (check.appId !== ACTIONS_APP_ID || check.appSlug !== 'github-actions') {
      blockers.add(`required-check-${name}-trusted-app-required`);
      continue;
    }
    if (check.status !== 'completed' || check.conclusion !== 'success') {
      blockers.add(`required-check-${name}-not-success`);
      continue;
    }
    const run = check.runId === null ? undefined : runs.find((item) => item.id === check.runId);
    if (run === undefined || !workflowRunMatches(run, REQUIRED_WORKFLOWS[name] ?? '', pr.headSha, repository, pr.number)) {
      blockers.add(`required-check-${name}-unverified-workflow`);
    }
  }
  const protectedNames = new Set([...(protection?.contexts ?? []), ...(protection?.checks ?? []).map((item) => item.context)]);
  for (const name of protectedNames) {
    const check = latest.get(name);
    if (check === undefined || check.status !== 'completed' || check.conclusion !== 'success') {
      blockers.add('protected-check-not-success');
    }
  }
  for (const [name, check] of latest) {
    if (new Set<string>(REQUIRED_CHECKS).has(name) || protectedNames.has(name)) continue;
    if (!NON_BLOCKING.has(check.conclusion ?? '') || check.status !== 'completed') blockers.add('other-check-failed-or-pending');
  }
  return { states: states.sort((left, right) => left.name.localeCompare(right.name)), blockers: [...blockers].sort() };
}

function commitIdentityBlockers(
  commits: readonly ParsedCommit[],
  ids: ReadonlySet<number>,
  logins: ReadonlySet<string>,
  reviewerId: number,
  login: string,
): string[] {
  const blockers: string[] = [];
  const normalized = login.toLowerCase();
  for (const commit of commits) {
    if (commit.authorId === reviewerId || commit.committerId === reviewerId) blockers.push('reviewer-not-independent');
    const touches = commit.authors.some((identity) => {
      const local = identity.split('@')[0] ?? '';
      return identity === normalized || local === normalized || local.split('+').at(-1) === normalized;
    });
    if (touches) blockers.push('reviewer-not-independent');
    if (commit.authors.some((identity) => !LOGIN_EMAIL.test(identity))) blockers.push('commit-identity-incomplete');
    if (commit.authorId === null || commit.committerId === null || !ids.has(commit.authorId) || !ids.has(commit.committerId)) {
      blockers.push('commit-identity-incomplete');
    }
  }
  if (ids.has(reviewerId) || logins.has(normalized)) blockers.push('reviewer-not-independent');
  return blockers;
}

const LOGIN_EMAIL = /^[^\s@]+@[^\s@]+$/u;

function evaluateReviews(
  reviews: readonly ParsedReview[],
  permissions: Readonly<Record<string, unknown>>,
  pr: ParsedPr,
  commits: readonly ParsedCommit[],
  commitIds: ReadonlySet<number>,
  commitLogins: ReadonlySet<string>,
  identityIncomplete: boolean,
  tier: TierAssessment,
): { blockers: string[]; qualified: string[] } {
  const blockers = new Set<string>();
  const qualified = new Set<string>();
  const latest = new Map<number, ParsedReview>();
  const ordered = [...reviews].sort((left, right) => left.id - right.id);
  let previousTime = -Infinity;
  const loginIds = new Map<string, number>();
  for (const review of ordered) {
    if (review.userId === null || review.login === null) {
      blockers.add('review-identity-incomplete');
      continue;
    }
    const key = review.login.toLowerCase();
    const existing = loginIds.get(key);
    if (existing !== undefined && existing !== review.userId) blockers.add('review-login-identity-conflict');
    loginIds.set(key, review.userId);
    if (review.state === 'COMMENTED' || review.state === 'PENDING') continue;
    if (review.submittedAt === null || review.submittedAt < previousTime) {
      blockers.add('review-chronology-unverifiable');
      continue;
    }
    previousTime = review.submittedAt;
    latest.set(review.userId, review);
  }
  for (const review of latest.values()) {
    if (review.state === 'CHANGES_REQUESTED') {
      blockers.add('changes-requested');
      continue;
    }
    if (review.state !== 'APPROVED' || review.userId === null || review.login === null) continue;
    if (review.commitId !== pr.headSha) continue;
    if (review.userType !== 'User') continue;
    if (review.userId === pr.authorId) {
      blockers.add('reviewer-not-independent');
      continue;
    }
    if (identityIncomplete) {
      blockers.add('commit-identity-incomplete');
      continue;
    }
    const identityBlockers = commitIdentityBlockers(commits, commitIds, commitLogins, review.userId, review.login);
    for (const blocker of identityBlockers) blockers.add(blocker);
    if (identityBlockers.length > 0) continue;
    const permission = parsePermission(permissions[String(review.userId)]);
    if (permission === null || !WRITE_PERMISSIONS.has(permission)) {
      blockers.add('reviewer-lacks-write');
      continue;
    }
    qualified.add(review.login);
  }
  if (tier.tier === 'R1') {
    if (qualified.size === 0 || tier.mode !== 'r1-independent-review') blockers.add('independent-current-head-approval-required');
    blockers.add(R1_SERVER_APPROVAL_REQUIRED);
  }
  if (tier.tier === 'R0' && tier.mode !== 'r0-deterministic') blockers.add('r0-manual-review-required');
  return { blockers: [...blockers].sort(), qualified: [...qualified].sort() };
}

function evaluateTrigger(raw: unknown, context: EvaluateContext, repository: string): string[] {
  if (context.workflowRunId === 0) return [];
  const trigger = parseWorkflowRun(raw);
  if (trigger === null) return ['trigger-workflow-run-invalid'];
  const blockers: string[] = [];
  if (trigger.id !== context.workflowRunId) blockers.push('trigger-workflow-run-id-mismatch');
  if (trigger.path !== TRUSTED_ASSESSMENT_WORKFLOW) blockers.push('trigger-not-trusted-assessment');
  if (trigger.event !== 'workflow_run') blockers.push('trigger-not-workflow-run-event');
  if (trigger.headSha !== context.trustedHead) blockers.push('trigger-main-sha-mismatch');
  if (trigger.status !== 'completed' || trigger.conclusion !== 'success') blockers.push('trigger-workflow-not-successful');
  if (!sameRepository(trigger.repository, repository) || !sameRepository(trigger.headRepo, repository)) {
    blockers.push('trigger-repository-mismatch');
  }
  return blockers;
}

export function assessGitHubSnapshot(context: EvaluateContext, trustedHead: string, snapshot: PullRequestSnapshot): Evaluation {
  const blockers = new Set<string>();
  const add = (items: Iterable<string>): void => {
    for (const item of items) blockers.add(item);
  };
  const fallbackTier: TierAssessment = { tier: 'R2', mode: 'manual', files: [], blockers: ['not-evaluated'] };
  if (
    !isSha(context.trustedHead) ||
    context.trustedHead !== trustedHead ||
    !isSha(context.eventHead) ||
    !Number.isSafeInteger(context.prNumber) ||
    context.prNumber <= 0
  ) {
    return { report: blocked(context, trustedHead, ['evaluation-context-invalid']), pr: null, protection: null, tier: fallbackTier };
  }
  const repo = parseRepository(snapshot.repository, context.repository);
  add(repo.blockers);
  if (repo.repository === null) return { report: blocked(context, trustedHead, blockers), pr: null, protection: null, tier: fallbackTier };
  const main = parseMainBranch(snapshot.main, trustedHead);
  add(main.blockers);
  const pr = parsePr(snapshot.pull);
  if (pr === null)
    return { report: blocked(context, trustedHead, [...blockers, 'pr-metadata-invalid']), pr: null, protection: null, tier: fallbackTier };
  if (pr.number !== context.prNumber) blockers.add('pr-number-mismatch');
  if (pr.state !== 'open') blockers.add(`pr-state-${pr.state}`);
  if (pr.draft) blockers.add('pr-draft');
  if (pr.merged) blockers.add('pr-already-merged');
  if (!pr.mergeable) blockers.add('pr-not-mergeable');
  if (pr.mergeableState !== 'clean') blockers.add(`mergeable-state-${pr.mergeableState}`);
  if (pr.autoMerge) blockers.add('native-auto-merge-present');
  if (pr.authorType !== 'User') blockers.add('pr-author-not-human');
  if (pr.baseRef !== 'main' || pr.baseSha !== trustedHead) blockers.add('base-not-latest-main');
  if (!sameRepository(pr.baseRepo, repo.repository.fullName) || pr.baseRepoId !== repo.repository.id) blockers.add('base-repo-mismatch');
  if (!sameRepository(pr.headRepo, repo.repository.fullName) || pr.headRepoId !== repo.repository.id)
    blockers.add('fork-or-cross-repo-pr-refused');
  if (pr.headSha !== context.eventHead) blockers.add('pr-head-not-current');
  if (pr.commits < 1) blockers.add('commit-list-invalid');
  const files = fileItems(snapshot.files);
  add(files.blockers);
  const tier = classifyRiskTier(files.items);
  add(bodyBlockers(pr, tier));
  add(tier.blockers);
  if (pr.changedFiles !== tier.files.length) blockers.add('changed-files-count-mismatch');
  if (tier.tier === 'R3') blockers.add('r3-manual-authorization-required');
  if (tier.tier === 'R2') blockers.add('r2-manual-review-required');
  add(checkGenerated(tier, snapshot.proof));
  const protection = parseProtection(snapshot.protection);
  add(protection.blockers);
  const runEvidence = parseRunEvidence(snapshot.runs);
  add(runEvidence.blockers);
  add(evaluateTrigger(snapshot.trigger_run, context, repo.repository.fullName));
  const checkState = evaluateChecks(snapshot.checks, runEvidence.runs, protection.protection, repo.repository.fullName, pr);
  add(checkState.blockers);
  const reviews = parseReviews(snapshot.reviews);
  add(reviews.blockers);
  const commits = parseCommits(snapshot.commits, pr.commits);
  add(commits.blockers);
  const reviewState = evaluateReviews(
    reviews.reviews,
    snapshot.permissions,
    pr,
    commits.commits,
    commits.ids,
    commits.logins,
    commits.identityIncomplete,
    tier,
  );
  add(reviewState.blockers);
  const liveMain = parseMainBranch(snapshot.live_main, trustedHead);
  add(liveMain.blockers.map((value) => `live-${value}`));
  const livePr = parsePr(snapshot.live_pull);
  if (livePr === null || !samePrState(livePr, pr)) blockers.add('pr-changed-during-evaluation');
  return {
    report: {
      ...reportBase(context, trustedHead),
      decision: blockers.size === 0 || (blockers.size === 1 && blockers.has(R1_SERVER_APPROVAL_REQUIRED)) ? 'APPROVED' : 'BLOCKED',
      default_branch: repo.repository.defaultBranch,
      tier: tier.tier,
      files: tier.files,
      checks: checkState.states,
      qualified_reviewers: reviewState.qualified,
      blockers: [...blockers].sort(),
    },
    pr,
    protection: protection.protection,
    tier,
  };
}

export function compactBlocker(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `evaluation-error-${message.replace(/[^A-Za-z0-9_.:-]+/gu, '-').slice(0, 100)}`;
}
