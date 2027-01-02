import { REQUIRED_CHECKS, isSha } from './auto-merge-policy.ts';

export type JsonObject = Record<string, unknown>;

export interface ParsedRepository {
  readonly id: number;
  readonly fullName: string;
  readonly defaultBranch: string;
}

export interface ParsedPr {
  readonly id: number;
  readonly number: number;
  readonly state: string;
  readonly draft: boolean;
  readonly merged: boolean;
  readonly mergeCommitSha: string | null;
  readonly mergeable: boolean;
  readonly mergeableState: string;
  readonly autoMerge: boolean;
  readonly body: string;
  readonly authorId: number;
  readonly authorType: string;
  readonly headSha: string;
  readonly headRepo: string;
  readonly headRepoId: number;
  readonly baseSha: string;
  readonly baseRef: string;
  readonly baseRepo: string;
  readonly baseRepoId: number;
  readonly changedFiles: number;
  readonly commits: number;
}

export interface ParsedCheck {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly headSha: string;
  readonly appId: number | null;
  readonly appSlug: string | null;
  readonly runId: number | null;
  readonly jobId: number | null;
}

export interface ParsedWorkflowRun {
  readonly id: number;
  readonly path: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly headSha: string;
  readonly headBranch: string | null;
  readonly workflowId: number;
  readonly runAttempt: number;
  readonly pullRequests: readonly number[];
  readonly headRepo: string;
  readonly repository: string;
}

export interface ParsedProtection {
  readonly strict: boolean;
  readonly enforceAdmins: boolean;
  readonly contexts: readonly string[];
  readonly checks: readonly { readonly context: string; readonly appId: number | null }[];
}

export interface ParsedReview {
  readonly id: number;
  readonly state: string;
  readonly commitId: string | null;
  readonly userId: number | null;
  readonly login: string | null;
  readonly userType: string | null;
  readonly submittedAt: number | null;
}

export interface ParsedCommit {
  readonly sha: string;
  readonly message: string;
  readonly authorId: number | null;
  readonly committerId: number | null;
  readonly authorEmail: string | null;
  readonly committerEmail: string | null;
  readonly authors: readonly string[];
}

export interface ParsedCommits {
  readonly commits: readonly ParsedCommit[];
  readonly ids: ReadonlySet<number>;
  readonly logins: ReadonlySet<string>;
  readonly identityIncomplete: boolean;
  readonly blockers: readonly string[];
}

export const ACTIONS_APP_ID = 15368;
export const SELF_CHECK = 'merge-readiness';
export const MERGE_SUBJECT = 'chore: merge verified pull request';
export const MERGE_BODY = 'Merged by the local trusted executor after exact-head verification.';

export const MAX_FILES = 1000;
export const MAX_REVIEWS = 2000;
export const MAX_COMMITS = 1000;
const MAX_CHECKS = 3000;
const MAX_RUNS = 100;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u;
const IDENTIFIER = /^[A-Za-z0-9_.-]+$/u;
const REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING']);
const WRITE_LEVELS: Readonly<Record<string, string>> = { admin: 'admin', maintain: 'write', write: 'write' };

const isObject = (value: unknown): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const sameRepo = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

export function pages(raw: unknown, limit: number): unknown[][] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > limit) return null;
  const result: unknown[][] = [];
  for (const page of raw) {
    if (!Array.isArray(page) || page.length > 100) return null;
    result.push(page);
  }
  return result;
}

export function objectPages(raw: unknown, key: string, label: string, limit = 52): { items: JsonObject[]; blockers: string[] } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > limit) return { items: [], blockers: [`${label}-invalid-or-too-large`] };
  const items: JsonObject[] = [];
  let total: number | null = null;
  for (const page of raw) {
    if (!isObject(page) || !Array.isArray(page[key]) || !isId(page.total_count) || page.total_count > MAX_CHECKS) {
      return { items: [], blockers: [`${label}-invalid`] };
    }
    if (total === null) total = page.total_count;
    else if (total !== page.total_count) return { items: [], blockers: [`${label}-total-mismatch`] };
    if (page.incomplete_results !== undefined && page.incomplete_results !== false) {
      return { items: [], blockers: [`${label}-incomplete`] };
    }
    for (const item of page[key]) {
      if (!isObject(item)) return { items: [], blockers: [`${label}-item-invalid`] };
      items.push(item);
    }
  }
  if (items.length !== total) return { items: [], blockers: [`${label}-incomplete`] };
  return { items, blockers: [] };
}

export function parseRepository(raw: unknown, expected: string): { repository: ParsedRepository | null; blockers: string[] } {
  if (!isObject(raw) || !isId(raw.id) || typeof raw.full_name !== 'string' || typeof raw.default_branch !== 'string') {
    return { repository: null, blockers: ['repository-facts-invalid'] };
  }
  const blockers: string[] = [];
  if (!sameRepo(raw.full_name, expected)) blockers.push('repository-mismatch');
  if (raw.default_branch !== 'main') blockers.push('default-branch-not-main');
  return { repository: { id: raw.id, fullName: raw.full_name, defaultBranch: raw.default_branch }, blockers };
}

export function parseMainBranch(raw: unknown, trustedHead: string): { sha: string | null; blockers: string[] } {
  if (!isObject(raw) || !isObject(raw.object) || raw.ref !== 'refs/heads/main' || !isSha(raw.object.sha)) {
    return { sha: null, blockers: ['main-branch-facts-invalid'] };
  }
  return { sha: raw.object.sha, blockers: raw.object.sha === trustedHead ? [] : ['main-moved'] };
}

export function parsePr(raw: unknown): ParsedPr | null {
  if (!isObject(raw) || !isId(raw.id) || !isId(raw.number)) return null;
  const head = isObject(raw.head) ? raw.head : null;
  const base = isObject(raw.base) ? raw.base : null;
  const user = isObject(raw.user) ? raw.user : null;
  const headRepo = head !== null && isObject(head.repo) ? head.repo : null;
  const baseRepo = base !== null && isObject(base.repo) ? base.repo : null;
  if (
    typeof raw.state !== 'string' ||
    typeof raw.draft !== 'boolean' ||
    typeof raw.merged !== 'boolean' ||
    typeof raw.mergeable !== 'boolean' ||
    typeof raw.mergeable_state !== 'string' ||
    (raw.body !== null && typeof raw.body !== 'string') ||
    head === null ||
    base === null ||
    user === null ||
    headRepo === null ||
    baseRepo === null ||
    !isSha(head.sha) ||
    !isSha(base.sha) ||
    typeof head.ref !== 'string' ||
    typeof base.ref !== 'string' ||
    typeof headRepo.full_name !== 'string' ||
    typeof baseRepo.full_name !== 'string' ||
    !isId(headRepo.id) ||
    !isId(baseRepo.id) ||
    !isId(user.id) ||
    typeof user.type !== 'string' ||
    typeof raw.changed_files !== 'number' ||
    !Number.isSafeInteger(raw.changed_files) ||
    typeof raw.commits !== 'number' ||
    !Number.isSafeInteger(raw.commits)
  )
    return null;
  return {
    id: raw.id,
    number: raw.number,
    state: raw.state,
    draft: raw.draft,
    merged: raw.merged,
    mergeCommitSha: isSha(raw.merge_commit_sha) ? raw.merge_commit_sha : null,
    mergeable: raw.mergeable,
    mergeableState: raw.mergeable_state,
    autoMerge: raw.auto_merge !== null && raw.auto_merge !== undefined,
    body: raw.body ?? '',
    authorId: user.id,
    authorType: user.type,
    headSha: head.sha,
    headRepo: headRepo.full_name,
    headRepoId: headRepo.id,
    baseSha: base.sha,
    baseRef: base.ref,
    baseRepo: baseRepo.full_name,
    baseRepoId: baseRepo.id,
    changedFiles: raw.changed_files,
    commits: raw.commits,
  };
}

export function fileItems(raw: unknown): { items: unknown[]; blockers: string[] } {
  const pageValues = pages(raw, 11);
  if (pageValues === null) return { items: [], blockers: ['files-pages-invalid'] };
  const nonFinal = pageValues.slice(0, -1);
  if (nonFinal.some((page) => page.length !== 100) || pageValues.at(-1)?.length === 100) {
    return { items: [], blockers: ['files-pagination-incomplete-or-too-large'] };
  }
  const items = pageValues.flat();
  if (items.length > MAX_FILES) return { items: [], blockers: ['files-too-many'] };
  return { items, blockers: [] };
}

export function parseChecks(raw: unknown, expectedRepo: string, expectedHead: string): { checks: ParsedCheck[]; blockers: string[] } {
  const { items, blockers } = objectPages(raw, 'check_runs', 'checks', 31);
  if (blockers.length > 0) return { checks: [], blockers };
  const checks: ParsedCheck[] = [];
  const ids = new Set<number>();
  const escapedRepo = expectedRepo.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const details = new RegExp(`^https://github\\.com/${escapedRepo}/actions/runs/(\\d+)/job/(\\d+)$`, 'iu');
  const mismatches: string[] = [];
  for (const item of items) {
    if (!isObject(item) || !isId(item.id) || typeof item.name !== 'string' || typeof item.status !== 'string' || !isSha(item.head_sha)) {
      return { checks: [], blockers: ['check-entry-invalid'] };
    }
    if (ids.has(item.id)) return { checks: [], blockers: ['duplicate-check-id'] };
    ids.add(item.id);
    if (item.head_sha !== expectedHead) mismatches.push(`check-head-mismatch-${item.name}`);
    const app = isObject(item.app) ? item.app : null;
    const appId = typeof app?.id === 'number' && Number.isSafeInteger(app.id) ? app.id : null;
    const appSlug = typeof app?.slug === 'string' ? app.slug : null;
    const match = typeof item.details_url === 'string' ? details.exec(item.details_url) : null;
    const runId = match === null ? null : Number(match[1]);
    const jobId = match === null ? null : Number(match[2]);
    checks.push({
      id: item.id,
      name: item.name,
      status: item.status,
      conclusion: typeof item.conclusion === 'string' ? item.conclusion : null,
      headSha: item.head_sha,
      appId,
      appSlug,
      runId: isId(runId) ? runId : null,
      jobId: isId(jobId) ? jobId : null,
    });
  }
  return { checks, blockers: mismatches };
}

export function parseWorkflowRun(raw: unknown): ParsedWorkflowRun | null {
  if (
    !isObject(raw) ||
    !isId(raw.id) ||
    !isId(raw.workflow_id) ||
    typeof raw.path !== 'string' ||
    typeof raw.event !== 'string' ||
    typeof raw.status !== 'string' ||
    !isSha(raw.head_sha) ||
    (raw.head_branch !== null && typeof raw.head_branch !== 'string') ||
    !isObject(raw.head_repository) ||
    typeof raw.head_repository.full_name !== 'string' ||
    !isObject(raw.repository) ||
    typeof raw.repository.full_name !== 'string' ||
    !Array.isArray(raw.pull_requests) ||
    raw.pull_requests.some((item) => !isObject(item) || !isId(item.number))
  )
    return null;
  return {
    id: raw.id,
    workflowId: raw.workflow_id,
    path: raw.path,
    event: raw.event,
    status: raw.status,
    conclusion: typeof raw.conclusion === 'string' ? raw.conclusion : null,
    headSha: raw.head_sha,
    headBranch: typeof raw.head_branch === 'string' ? raw.head_branch : null,
    runAttempt: isId(raw.run_attempt) ? raw.run_attempt : 0,
    pullRequests: raw.pull_requests.map((item) => (item as { number: number }).number),
    headRepo: raw.head_repository.full_name,
    repository: raw.repository.full_name,
  };
}

export function parseWorkflowRuns(raw: unknown, expectedTotal: number): { runs: ParsedWorkflowRun[]; blockers: string[] } {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 5 || expectedTotal < 0 || expectedTotal > MAX_RUNS) {
    return { runs: [], blockers: ['workflow-runs-invalid-or-too-many'] };
  }
  const runs: ParsedWorkflowRun[] = [];
  const ids = new Set<number>();
  let total: number | null = null;
  for (const page of raw) {
    if (!isObject(page) || !Array.isArray(page.workflow_runs) || !isId(page.total_count)) {
      return { runs: [], blockers: ['workflow-runs-invalid'] };
    }
    if (total === null) total = page.total_count;
    else if (total !== page.total_count) return { runs: [], blockers: ['workflow-runs-total-mismatch'] };
    for (const item of page.workflow_runs) {
      const parsed = parseWorkflowRun(item);
      if (parsed === null) return { runs: [], blockers: ['workflow-run-entry-invalid'] };
      if (ids.has(parsed.id)) return { runs: [], blockers: ['duplicate-workflow-run-id'] };
      ids.add(parsed.id);
      runs.push(parsed);
    }
  }
  if (total !== expectedTotal || runs.length !== total) return { runs: [], blockers: ['workflow-runs-incomplete'] };
  return { runs, blockers: [] };
}

export function parseProtection(raw: unknown): { protection: ParsedProtection | null; blockers: string[] } {
  if (!isObject(raw) || !isObject(raw.required_status_checks)) {
    return { protection: null, blockers: ['branch-protection-unavailable'] };
  }
  const status = raw.required_status_checks;
  const blockers: string[] = [];
  if (status.strict !== true) blockers.push('branch-protection-strict-required');
  const enforceAdmins = isObject(raw.enforce_admins) && raw.enforce_admins.enabled === true;
  if (!enforceAdmins) blockers.push('branch-protection-enforce-admins-required');
  const contexts = Array.isArray(status.contexts) ? status.contexts.filter((value): value is string => typeof value === 'string') : [];
  const checks: { context: string; appId: number | null }[] = [];
  if (Array.isArray(status.checks)) {
    for (const item of status.checks) {
      if (!isObject(item) || typeof item.context !== 'string') {
        blockers.push('branch-protection-checks-invalid');
        continue;
      }
      checks.push({ context: item.context, appId: typeof item.app_id === 'number' ? item.app_id : null });
    }
  }
  for (const name of REQUIRED_CHECKS) {
    const entry = checks.find((item) => item.context === name);
    if (entry === undefined) blockers.push(`branch-protection-missing-${name}`);
    else if (entry.appId !== ACTIONS_APP_ID) blockers.push(`branch-protection-app-mismatch-${name}`);
  }
  return { protection: { strict: status.strict === true, enforceAdmins, contexts, checks }, blockers };
}

export function parsePermission(raw: unknown): string | null {
  if (!isObject(raw)) return null;
  const permission = raw.permission ?? null;
  const role = raw.role_name ?? null;
  if (permission === null && role === null) return null;
  const permissionLevel = typeof permission === 'string' ? WRITE_LEVELS[permission] : undefined;
  const roleLevel = typeof role === 'string' ? WRITE_LEVELS[role] : undefined;
  if ((permission !== null && permissionLevel === undefined) || (role !== null && roleLevel === undefined)) return null;
  if (permission !== null && role !== null && permissionLevel !== roleLevel) return null;
  return typeof permission === 'string' ? permission : typeof role === 'string' ? role : null;
}

export function parseReviews(raw: unknown): { reviews: ParsedReview[]; blockers: string[] } {
  const pageValues = pages(raw, 21);
  if (pageValues === null) return { reviews: [], blockers: ['reviews-invalid'] };
  const nonFinal = pageValues.slice(0, -1);
  if (nonFinal.some((page) => page.length !== 100) || pageValues.at(-1)?.length === 100) {
    return { reviews: [], blockers: ['reviews-incomplete-or-too-many'] };
  }
  const items = pageValues.flat();
  if (items.length > MAX_REVIEWS) return { reviews: [], blockers: ['reviews-too-many'] };
  const reviews: ParsedReview[] = [];
  const ids = new Set<number>();
  for (const item of items) {
    if (!isObject(item) || !isId(item.id) || typeof item.state !== 'string' || !REVIEW_STATES.has(item.state)) {
      return { reviews: [], blockers: ['review-entry-invalid'] };
    }
    if (ids.has(item.id)) return { reviews: [], blockers: ['duplicate-review-id'] };
    ids.add(item.id);
    const user = isObject(item.user) ? item.user : null;
    const submitted = typeof item.submitted_at === 'string' ? Date.parse(item.submitted_at) : NaN;
    reviews.push({
      id: item.id,
      state: item.state,
      commitId: isSha(item.commit_id) ? item.commit_id : null,
      userId: user !== null && isId(user.id) ? user.id : null,
      login: user !== null && typeof user.login === 'string' && LOGIN.test(user.login) ? user.login : null,
      userType: user !== null && typeof user.type === 'string' ? user.type : null,
      submittedAt: Number.isFinite(submitted) ? submitted : null,
    });
  }
  return { reviews, blockers: [] };
}

export function reviewPermissionLogins(reviews: readonly ParsedReview[]): string[] {
  const latest = new Map<number, ParsedReview>();
  for (const review of [...reviews].sort((left, right) => left.id - right.id)) {
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) continue;
    if (review.userId === null || review.login === null) continue;
    latest.set(review.userId, review);
  }
  return [...new Set([...latest.values()].map((review) => review.login).filter((login): login is string => login !== null))].sort();
}

export function parseCommits(raw: unknown, expectedCount: number): ParsedCommits {
  const empty = { commits: [], ids: new Set<number>(), logins: new Set<string>(), identityIncomplete: true };
  const pageValues = pages(raw, 11);
  if (pageValues === null) return { ...empty, blockers: ['commits-invalid'] };
  const nonFinal = pageValues.slice(0, -1);
  if (nonFinal.some((page) => page.length !== 100) || pageValues.at(-1)?.length === 100) {
    return { ...empty, blockers: ['commits-incomplete-or-too-many'] };
  }
  const items = pageValues.flat();
  if (items.length > MAX_COMMITS) return { ...empty, blockers: ['commits-too-many'] };
  if (items.length !== expectedCount) return { ...empty, blockers: ['commit-list-incomplete'] };
  const ids = new Set<number>();
  const logins = new Set<string>();
  const commits: ParsedCommit[] = [];
  let identityIncomplete = false;
  for (const item of items) {
    if (!isObject(item) || !isSha(item.sha) || !isObject(item.commit) || typeof item.commit.message !== 'string') {
      return { ...empty, blockers: ['commit-entry-invalid'] };
    }
    const metadata = item.commit;
    const author = isObject(metadata.author) ? metadata.author : null;
    const committer = isObject(metadata.committer) ? metadata.committer : null;
    const authorEmail = typeof author?.email === 'string' && author.email.includes('@') ? author.email.trim().toLowerCase() : null;
    const committerEmail =
      typeof committer?.email === 'string' && committer.email.includes('@') ? committer.email.trim().toLowerCase() : null;
    if (authorEmail === null || committerEmail === null) identityIncomplete = true;
    const message = typeof metadata.message === 'string' ? metadata.message : '';
    const trailerAuthors = parseTrailers(message);
    if (trailerAuthors.length > 0) identityIncomplete = true;
    const gitAuthors = [...new Set([authorEmail, committerEmail, ...trailerAuthors].filter((email): email is string => email !== null))];
    for (const email of gitAuthors) {
      logins.add(email);
      const local = email.split('@')[0] ?? '';
      logins.add(local);
      logins.add(local.split('+').at(-1) ?? '');
    }
    const authorId = isObject(item.author) && isId(item.author.id) ? item.author.id : null;
    const committerId = isObject(item.committer) && isId(item.committer.id) ? item.committer.id : null;
    if (authorId === null || committerId === null) identityIncomplete = true;
    for (const user of [item.author, item.committer]) {
      if (!isObject(user) || !isId(user.id) || typeof user.login !== 'string' || !LOGIN.test(user.login)) continue;
      ids.add(user.id);
      logins.add(user.login.toLowerCase());
    }
    commits.push({ sha: item.sha, message, authorId, committerId, authorEmail, committerEmail, authors: gitAuthors });
  }
  if (new Set(commits.map((commit) => commit.sha)).size !== commits.length) return { ...empty, blockers: ['duplicate-commit-sha'] };
  return { commits, ids, logins, identityIncomplete, blockers: [] };
}

function parseTrailers(message: string): string[] {
  const emails: string[] = [];
  for (const line of message.split(/\r?\n/u)) {
    if (!/^Co-authored-by:\s+/iu.test(line)) continue;
    const match = /^Co-authored-by:\s+.*<([^<>\s]+@[^<>\s]+)>\s*$/iu.exec(line);
    if (match !== null) emails.push((match[1] ?? '').toLowerCase());
  }
  return emails;
}

export function buildMergeArgs(repo: string, prNumber: number, head: string): string[] {
  return [
    'pr',
    'merge',
    String(prNumber),
    '--repo',
    repo,
    '--squash',
    '--match-head-commit',
    head,
    '--subject',
    MERGE_SUBJECT,
    '--body',
    MERGE_BODY,
    '--delete-branch=false',
  ];
}

export function isRepositorySlug(value: string): boolean {
  const parts = value.split('/');
  return parts.length === 2 && parts.every((part) => IDENTIFIER.test(part));
}

export function sameRepository(left: string, right: string): boolean {
  return sameRepo(left, right);
}
