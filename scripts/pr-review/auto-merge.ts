import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  MERGE_BODY,
  MERGE_SUBJECT,
  MAX_COMMITS,
  MAX_FILES,
  MAX_REVIEWS,
  fileItems,
  isRepositorySlug,
  parseMainBranch,
  parsePr,
  parseReviews,
  parseWorkflowRuns,
  reviewPermissionLogins,
  type ParsedPr,
} from './auto-merge-github.ts';
import { proveGenerated } from './auto-merge-generated.ts';
import {
  REQUIRED_WORKFLOWS,
  R1_SERVER_APPROVAL_REQUIRED,
  TRUSTED_ASSESSMENT_WORKFLOW,
  classifyRiskTier,
  isSha,
} from './auto-merge-policy.ts';
import { assessGitHubSnapshot, blocked, compactBlocker, type EvaluateContext, type PullRequestSnapshot } from './auto-merge-engine.ts';
import { runReviewProcess } from './review-process.ts';

interface GhResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
}

type WriteOutcome = 'APPROVED' | 'BLOCKED' | 'WRITE_UNCERTAIN';

const MAX_BYTES = 32 * 1024 * 1024;
const READ_TIMEOUT = 60_000;
const WRITE_TIMEOUT = 120_000;
const FORBIDDEN_MERGE_FLAGS = ['--admin', '--auto', '--disable-auto', '--merge', '--rebase'];
const MERGE_FIXED_FLAGS = ['--squash', '--match-head-commit', '--subject', '--body', '--delete-branch=false'];
const CLI_REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function insideRepository(repo: string, candidate: string): boolean {
  const contains = (root: string, target: string): boolean => {
    const rel = relative(root, target);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  };
  if (contains(resolve(repo), candidate)) return true;
  let existing = candidate;
  const suffix: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) return false;
    suffix.unshift(relative(parent, existing));
    existing = parent;
  }
  return contains(realpathSync(repo), resolve(realpathSync(existing), ...suffix));
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: false,
    options: {
      repo: { type: 'string', default: process.cwd() },
      pr: { type: 'string' },
      output: { type: 'string' },
      apply: { type: 'boolean', default: false },
      'trusted-head': { type: 'string' },
      'event-head': { type: 'string' },
      'event-pr': { type: 'string' },
      'event-run-id': { type: 'string' },
      'event-name': { type: 'string' },
      'event-workflow': { type: 'string' },
      'event-workflow-sha': { type: 'string' },
      'github-actions': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(
      '用法：node scripts/pr-review/auto-merge.ts --repo <可信main检出> --pr <编号> [--output <报告>] [--apply]；默认只读，--apply 仅限干净本机 main，Actions 拒绝写入。',
    );
    return;
  }
  const repo = resolve(values.repo);
  const output = values.output === undefined ? undefined : resolve(values.output);
  if (output !== undefined && (insideRepository(repo, output) || insideRepository(CLI_REPOSITORY, output)))
    throw new Error('output-inside-repository');
  const emit = (report: unknown, code: number): void => {
    if (output !== undefined) {
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, JSON.stringify(report, null, 2) + '\n', 'utf8');
    }
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = code;
  };
  type OutcomeReport = { readonly decision: string; readonly blockers: readonly string[] };
  const finish = (
    report: OutcomeReport,
    outcome: WriteOutcome,
    writeResult: string,
    written: boolean,
    code: number,
    retry = false,
    extra: Record<string, unknown> = {},
  ): void =>
    emit(
      { ...report, merge_written: written, execution_outcome: outcome, write_result: writeResult, retry_allowed: retry, ...extra },
      code,
    );
  const ref = await runGit(repo, ['rev-parse', 'HEAD']);
  if (!ref.ok || !isSha(ref.stdout.trim())) throw new Error('无法取得可信main HEAD');
  const gitHead = ref.stdout.trim();
  const remote = await runGit(repo, ['config', '--get', 'remote.origin.url']);
  const match = /^(?:https?:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/iu.exec(
    remote.stdout.trim(),
  );
  const origin = match?.[1]?.toLowerCase() ?? null;
  const status = await runGit(repo, ['status', '--porcelain=v1', '--untracked-files=all']);
  const branch = await runGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const env = process.env;
  const actions = env.GITHUB_ACTIONS === 'true' || values['github-actions'] === 'true';
  const raw = (name: string, fallback?: string): string => {
    const supplied = (values as Record<string, unknown>)[name];
    return (typeof supplied === 'string' ? supplied : (fallback ?? env[name.toUpperCase().replaceAll('-', '_')])) ?? '';
  };
  let context: EvaluateContext | null = null;
  let writeAttempted = false;
  if (actions && values.apply) {
    const report = blocked(
      {
        repository: raw('repository', env.GITHUB_REPOSITORY),
        prNumber: Number(raw('event-pr') || 0),
        trustedHead: gitHead,
        eventHead: raw('event-head'),
        workflowRunId: Number(raw('event-run-id') || 0),
      },
      gitHead,
      ['write-forbidden-in-actions'],
    );
    finish(report, 'BLOCKED', 'disabled-in-actions', false, 1);
    return;
  }
  try {
    if (!status.ok || status.stdout.trim() !== '') throw new Error('trusted-checkout-not-clean');
    if (actions) {
      const repository = raw('repository', env.GITHUB_REPOSITORY);
      const eventHead = raw('event-head');
      const rawPr = raw('event-pr');
      const rawRun = raw('event-run-id');
      const issues: string[] = [];
      if (raw('event-name') !== 'workflow_run') issues.push('event-not-workflow-run');
      if (!isRepositorySlug(repository) || (origin !== null && origin !== repository.toLowerCase()))
        issues.push('repository-invalid-or-mismatch');
      if (raw('event-workflow') !== TRUSTED_ASSESSMENT_WORKFLOW) issues.push('workflow-not-trusted-assessment');
      if (raw('trusted-head') !== gitHead || raw('event-workflow-sha') !== gitHead) issues.push('workflow-not-at-trusted-main');
      if (!isSha(eventHead)) issues.push('event-head-invalid');
      if (!/^[1-9][0-9]*$/u.test(rawPr) || (values.pr !== undefined && values.pr !== rawPr)) issues.push('event-pr-invalid-or-mismatch');
      if (!/^[1-9][0-9]*$/u.test(rawRun)) issues.push('event-run-id-invalid');
      if (issues.length > 0) {
        const report = blocked(
          { repository, prNumber: Number(rawPr || 0), trustedHead: gitHead, eventHead, workflowRunId: Number(rawRun || 0) },
          gitHead,
          issues,
        );
        finish(report, 'BLOCKED', 'blocked', false, 1);
        return;
      }
      context = { repository, prNumber: Number(rawPr), trustedHead: gitHead, eventHead, workflowRunId: Number(rawRun) };
    } else {
      if (!branch.ok || branch.stdout.trim() !== 'main') throw new Error('trusted-checkout-not-main');
      if (values['trusted-head'] !== undefined && values['trusted-head'] !== gitHead) throw new Error('trusted-head-mismatch');
      if (values.pr === undefined || !/^[1-9][0-9]*$/u.test(values.pr)) throw new Error('local-pr-required');
      if (origin === null || !isRepositorySlug(origin)) throw new Error('github-origin-required');
      const prNumber = Number(values.pr);
      const pull = parsePr(await ghJson(['api', `repos/${origin}/pulls/${prNumber}`]));
      if (pull === null) throw new Error('pr-unreadable');
      if (values['event-pr'] !== undefined && values['event-pr'] !== values.pr) throw new Error('pr-flag-conflict');
      if (values['event-head'] !== undefined && values['event-head'] !== pull.headSha) throw new Error('event-head-mismatch');
      context = { repository: origin, prNumber, trustedHead: gitHead, eventHead: pull.headSha, workflowRunId: 0 };
    }
    const ctx = context;
    const initialFacts = await readFacts(repo, ctx.repository, ctx.prNumber, ctx.eventHead, ctx.workflowRunId, ctx.trustedHead);
    const initial = assessGitHubSnapshot(ctx, gitHead, initialFacts);
    if (!values.apply) {
      const approved = initial.report.decision === 'APPROVED';
      finish(initial.report, approved ? 'APPROVED' : 'BLOCKED', approved ? 'read-only' : 'blocked', false, approved ? 0 : 1, approved);
      return;
    }
    if (initial.tier.tier === 'R1') {
      finish(
        {
          ...initial.report,
          decision: 'BLOCKED',
          blockers: [...new Set([...initial.report.blockers, R1_SERVER_APPROVAL_REQUIRED])].sort(),
        },
        'BLOCKED',
        'blocked',
        false,
        1,
      );
      return;
    }
    if (initial.pr?.merged === true && initial.pr.mergeCommitSha !== null) {
      finish(initial.report, 'BLOCKED', 'already-merged', false, 0, false, {
        decision: 'BLOCKED',
        blockers: ['pr-already-merged'],
        merge_commit: initial.pr.mergeCommitSha,
      });
      return;
    }
    if (initial.report.decision !== 'APPROVED' || initial.pr === null) {
      finish(initial.report, 'BLOCKED', 'blocked', false, 1);
      return;
    }
    const recheck = assessGitHubSnapshot(
      ctx,
      gitHead,
      await readFacts(repo, ctx.repository, ctx.prNumber, ctx.eventHead, ctx.workflowRunId, ctx.trustedHead),
    );
    if (recheck.report.decision !== 'APPROVED' || recheck.pr === null) {
      finish(recheck.report, 'BLOCKED', 'pre-write-recheck-failed', false, 1);
      return;
    }
    const { buildMergeArgs } = await import('./auto-merge-github.ts');
    const args = buildMergeArgs(ctx.repository, ctx.prNumber, ctx.eventHead);
    if (FORBIDDEN_MERGE_FLAGS.some((flag) => args.includes(flag))) throw new Error('forbidden-merge-flag');
    for (const flag of MERGE_FIXED_FLAGS) if (!args.includes(flag)) throw new Error('missing-fixed-merge-flag');
    if (!args.includes(MERGE_SUBJECT) || !args.includes(MERGE_BODY)) throw new Error('merge-metadata-not-fixed');
    writeAttempted = true;
    const merge = await runProcess('gh', args, WRITE_TIMEOUT);
    let observed = false;
    let postPull: ParsedPr | null = null;
    let postMain: string | null = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        postPull = parsePr(await ghJson(['api', `repos/${ctx.repository}/pulls/${ctx.prNumber}`]));
        postMain = parseMainBranch(await ghJson(['api', `repos/${ctx.repository}/git/ref/heads/main`]), gitHead).sha;
        if (postPull !== null && postMain !== null) {
          observed = true;
          if (postPull.merged && postMain !== gitHead) break;
          if (!merge.ok) break;
        }
      } catch {
        observed = false;
      }
      await new Promise<void>((done) => setTimeout(done, 400));
    }
    if (merge.ok && observed && postPull?.merged === true && postMain !== null && postMain !== gitHead) {
      finish(recheck.report, 'APPROVED', 'merged', true, 0, false, {
        decision: 'APPROVED',
        blockers: [],
        merge_commit: postPull.mergeCommitSha,
        main_after: postMain,
      });
      return;
    }
    if (!merge.ok && observed && postPull !== null && !postPull.merged) {
      finish(recheck.report, 'BLOCKED', 'command-failed', false, 1, false, {
        decision: 'BLOCKED',
        blockers: ['merge-command-failed', 'merge-not-confirmed'],
        main_after: postMain,
      });
      return;
    }
    finish(recheck.report, 'WRITE_UNCERTAIN', 'unknown', false, 2, false, {
      decision: 'BLOCKED',
      blockers: ['merge-outcome-unknown'],
      main_after: postMain,
    });
  } catch (error) {
    const fallback: EvaluateContext = context ?? {
      repository: origin ?? raw('repository', env.GITHUB_REPOSITORY),
      prNumber: Number(raw('event-pr', values.pr ?? '0')),
      trustedHead: gitHead,
      eventHead: raw('event-head'),
      workflowRunId: Number(raw('event-run-id', '0')),
    };
    if (writeAttempted) {
      finish(blocked(fallback, gitHead, ['merge-outcome-unknown']), 'WRITE_UNCERTAIN', 'unknown', false, 2, false, {
        decision: 'BLOCKED',
        blockers: ['merge-outcome-unknown'],
        main_after: null,
      });
      return;
    }
    finish(blocked(fallback, gitHead, [compactBlocker(error)]), 'BLOCKED', 'evaluation-error', false, 1);
  }
}
try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

async function runProcess(command: string, args: readonly string[], timeout: number): Promise<GhResult> {
  const result = await runReviewProcess(command, args, timeout, MAX_BYTES);
  return {
    ok: result.error === undefined && !result.timedOut && !result.overflow && result.status === 0,
    stdout: result.stdout,
    stderr: result.stderr || result.error?.message || '',
    status: result.status,
  };
}

async function runGit(repo: string, args: readonly string[], timeout = READ_TIMEOUT): Promise<GhResult> {
  const result = await runReviewProcess('git', ['-C', repo, ...args], timeout, MAX_BYTES);
  return {
    ok: result.error === undefined && !result.timedOut && !result.overflow && result.status === 0,
    stdout: result.stdout,
    stderr: result.stderr || result.error?.message || '',
    status: result.status,
  };
}

async function ghJson(args: readonly ['api', ...string[]]): Promise<unknown> {
  const result = await runProcess('gh', args, READ_TIMEOUT);
  if (!result.ok) throw new Error(`gh ${args.slice(0, 2).join(' ')} 失败（exit ${result.status ?? 'unknown'}）`);
  return JSON.parse(result.stdout) as unknown;
}

function ghApiPath(repository: string, suffix: string, query: string): string {
  return `repos/${repository}/${suffix}${query === '' ? '' : `?${query}`}`;
}

async function readRunGroup(
  repository: string,
  path: string,
  head: string,
  pr: number,
): Promise<{ readonly raw: unknown[]; readonly total: number }> {
  const filename = encodeURIComponent(path.split('/').at(-1) ?? '');
  const identity = await ghJson(['api', ghApiPath(repository, 'actions/workflows/' + filename, '')]).catch(() => null);
  if (!identity || typeof identity !== 'object') return { raw: [null], total: -1 };
  const info = identity as Record<string, unknown>;
  if (info.path !== path || typeof info.id !== 'number' || !Number.isSafeInteger(info.id)) return { raw: [null], total: -1 };
  const query = new URLSearchParams({ event: 'pull_request', head_sha: head, per_page: '100' });
  const base = ghApiPath(repository, `actions/workflows/${info.id}/runs`, query.toString());
  const first = await ghJson(['api', base]);
  if (!first || typeof first !== 'object') return { raw: [null], total: -1 };
  const total = (first as { total_count?: unknown }).total_count;
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || total > 100) return { raw: [null], total: -1 };
  const pages: unknown[] = [first];
  for (let page = 2; page <= Math.ceil(total / 100); page += 1) pages.push(await ghJson(['api', `${base}&page=${page}`]));
  const parsed = parseWorkflowRuns(pages, total);
  if (parsed.blockers.length > 0 || parsed.runs.length !== total) return { raw: [null], total: -1 };
  const rawRuns = pages.flatMap((page) => {
    const value = (page as { workflow_runs?: unknown }).workflow_runs;
    return Array.isArray(value) ? value : [];
  });
  const matching = rawRuns.filter((run) => {
    if (!run || typeof run !== 'object') return false;
    const item = run as Record<string, unknown>;
    const refs = Array.isArray(item.pull_requests) ? item.pull_requests : [];
    return (
      item.path === path &&
      item.head_sha === head &&
      refs.some((entry) => entry !== null && typeof entry === 'object' && (entry as { number?: unknown }).number === pr)
    );
  });
  if (matching.length > 20) return { raw: [null], total: -1 };
  return { raw: matching, total: matching.length };
}

async function readFacts(
  repo: string,
  repository: string,
  prNumber: number,
  head: string,
  runId: number,
  trustedHead: string,
): Promise<PullRequestSnapshot> {
  if (!isRepositorySlug(repository)) throw new Error('仓库标识无效');
  const base = `repos/${repository}`;
  const readArrayPages = async (suffix: string, maximum: number): Promise<unknown[][]> => {
    const pages: unknown[][] = [];
    for (let page = 1; page <= Math.ceil(maximum / 100); page += 1) {
      const raw = await ghJson(['api', `${base}/${suffix}?per_page=100&page=${page}`]);
      if (!Array.isArray(raw)) return [pages[0] ?? [], [raw]];
      pages.push(raw);
      if (raw.length < 100) break;
    }
    return pages;
  };
  const readCheckPages = async (): Promise<unknown[]> => {
    const pages: unknown[] = [];
    let total: number | null = null;
    let seen = 0;
    for (let page = 1; page <= 31; page += 1) {
      const raw = await ghJson(['api', `${base}/commits/${head}/check-runs?per_page=100&filter=latest&page=${page}`]);
      pages.push(raw);
      if (!raw || typeof raw !== 'object') break;
      const value = raw as { total_count?: unknown; check_runs?: unknown };
      if (typeof value.total_count !== 'number' || !Array.isArray(value.check_runs)) break;
      if (total === null) total = value.total_count;
      else if (total !== value.total_count) break;
      seen += value.check_runs.length;
      if (value.check_runs.length < 100 || seen >= total) break;
    }
    return pages;
  };
  const repositoryRaw = await ghJson(['api', base]);
  const mainRef = await ghJson(['api', `${base}/git/ref/heads/main`]);
  const prRaw = await ghJson(['api', `${base}/pulls/${prNumber}`]);
  const filesRaw = await readArrayPages(`pulls/${prNumber}/files`, MAX_FILES);
  const checksRaw = await readCheckPages();
  const reviewsRaw = await readArrayPages(`pulls/${prNumber}/reviews`, MAX_REVIEWS);
  const reviewsParsed = parseReviews(reviewsRaw);
  const commitsRaw = await readArrayPages(`pulls/${prNumber}/commits`, MAX_COMMITS);
  let triggerRun: unknown = null;
  if (runId > 0) triggerRun = await ghJson(['api', `${base}/actions/runs/${runId}`]);
  const runs: unknown[] = [];
  for (const path of Object.values(REQUIRED_WORKFLOWS)) {
    const group = await readRunGroup(repository, path, head, prNumber);
    if (group.total < 0) runs.push(null);
    else runs.push(...group.raw);
  }
  const protection = await ghJson(['api', `${base}/branches/main/protection`]);
  const permissions: Record<string, unknown> = {};
  for (const login of reviewPermissionLogins(reviewsParsed.reviews)) {
    const matches = reviewsParsed.reviews.filter((review) => review.login?.toLowerCase() === login.toLowerCase());
    const ids = [...new Set(matches.map((review) => review.userId).filter((value): value is number => value !== null))];
    for (const id of ids) permissions[String(id)] = null;
    if (ids.length !== 1) continue;
    try {
      const account = await ghJson(['api', `users/${encodeURIComponent(login)}`]);
      if (!account || typeof account !== 'object' || (account as { id?: unknown }).id !== ids[0]) continue;
      permissions[String(ids[0])] = await ghJson(['api', `${base}/collaborators/${encodeURIComponent(login)}/permission`]);
    } catch {
      permissions[String(ids[0])] = null;
    }
  }
  const liveMain = await ghJson(['api', `${base}/git/ref/heads/main`]);
  const livePull = await ghJson(['api', `${base}/pulls/${prNumber}`]);
  const filesParsed = fileItems(filesRaw);
  const tier = classifyRiskTier(filesParsed.items);
  const proof =
    filesParsed.blockers.length === 0 && tier.tier === 'R0' && tier.mode === 'r0-deterministic' && tier.blockers.length === 0
      ? await proveGenerated({
          repo,
          trustedHead,
          repository,
          head,
          files: tier.files,
          readApi: ghJson,
          run: runProcess,
          timeout: READ_TIMEOUT,
        })
      : null;
  return {
    repository: repositoryRaw,
    main: mainRef,
    pull: prRaw,
    files: filesRaw,
    checks: checksRaw,
    trigger_run: triggerRun,
    runs,
    protection,
    reviews: reviewsRaw,
    commits: commitsRaw,
    permissions,
    live_main: liveMain,
    live_pull: livePull,
    proof,
  };
}
