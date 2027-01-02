import { readFileSync, statSync } from 'node:fs';
import { normalizeRepoPath } from './policy.ts';
import { runReviewProcess } from './review-process.ts';

type JsonObject = Record<string, unknown>;
export type Decision = 'COMPLETE' | 'FINDINGS' | 'INCOMPLETE' | 'FAILED' | 'STALE';

export interface Finding {
  readonly path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly severity: string;
  readonly category: string;
  readonly content: string;
}

export interface Failure {
  readonly source: string;
  readonly classification?: string;
  readonly path?: string;
  readonly message?: string;
}

export interface CoverageSummary {
  readonly state: string;
  readonly consistent: boolean;
  readonly actual_paths: readonly string[];
  readonly manifest_paths: readonly string[];
  readonly missing_paths: readonly string[];
  readonly unexpected_paths: readonly string[];
  readonly excluded_paths: readonly string[];
  readonly failed_paths: readonly string[];
}

export interface VerificationReport {
  readonly schema_version: 'dsh-reach.ocr-verification/v1';
  readonly source_manifest_schema: string | null;
  readonly base: { readonly requested: string; readonly resolved: string | null; readonly merge_base: string | null };
  readonly head: { readonly requested: string; readonly resolved: string | null };
  readonly coverage: CoverageSummary;
  readonly model: {
    readonly status: 'ok' | 'failed' | 'rate_limited' | 'incomplete';
    readonly rate_limited: boolean;
    readonly failures: readonly Failure[];
    readonly warnings: readonly Failure[];
    readonly attempt_errors: readonly Failure[];
  };
  readonly findings: readonly Finding[];
  readonly problems: readonly string[];
  readonly decision: Decision;
  readonly independent_review: 'required';
  readonly manual_review: 'required';
  readonly merge_authorized: false;
}

export interface VerifyContext {
  readonly repo: string;
  readonly base: string;
  readonly head: string;
  readonly mergeBase: string;
  readonly cliExitCode?: number;
}

const MAX_JSON_BYTES = 32 * 1024 * 1024;
const TERMINAL_STATES = new Set(['complete', 'partial', 'failed', 'skipped']);
const ATTEMPT_ERROR_CLASSES = new Set([
  'rate_limited',
  'overloaded',
  'authentication',
  'timeout',
  'network',
  'provider',
  'cancelled',
  'unknown',
]);

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

export function assertSha(value: string, label: string): string {
  if (!/^[0-9a-f]{40}$/u.test(value)) throw new Error(`${label} 必须是完整 40 位提交 SHA`);
  return value;
}

async function git(repo: string, args: readonly string[]): Promise<string> {
  const result = await runReviewProcess('git', ['-C', repo, ...args], 30_000);
  if (result.error !== undefined) throw result.error;
  if (result.timedOut || result.overflow || result.status !== 0) throw new Error(`git 执行失败（exit ${result.status ?? 'unknown'}）`);
  return result.stdout;
}

export async function resolveCommit(repo: string, sha: string, label: string): Promise<string> {
  const resolved = (await git(repo, ['rev-parse', '--verify', '--end-of-options', `${sha}^{commit}`])).trim();
  if (resolved !== sha) throw new Error(`${label} 不是仓库中的完整提交`);
  return resolved;
}

export async function computeMergeBase(repo: string, base: string, head: string): Promise<string> {
  return assertSha((await git(repo, ['merge-base', base, head])).trim(), 'merge-base');
}

export async function changedPaths(repo: string, mergeBase: string, head: string): Promise<string[]> {
  const raw = await git(repo, ['diff', '--name-only', '--no-renames', '-z', mergeBase, head, '--']);
  const paths = raw
    .split('\0')
    .filter((value) => value !== '')
    .map((value) => normalizeRepoPath(value))
    .filter((value): value is string => value !== undefined);
  return uniqueSorted(paths);
}

export function readJsonFile(path: string): unknown {
  const stats = statSync(path);
  if (!stats.isFile() || stats.size > MAX_JSON_BYTES) throw new Error(`JSON 输入无效或超过 ${MAX_JSON_BYTES} 字节`);
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function collectCoveragePaths(value: unknown, problems: string[], label: string): string[] {
  if (!Array.isArray(value)) {
    problems.push(`coverage_${label}_missing`);
    return [];
  }
  const paths: string[] = [];
  for (const item of value) {
    if (!isObject(item)) {
      problems.push(`coverage_${label}_invalid_item`);
      continue;
    }
    for (const key of ['path', 'old_path'] as const) {
      const raw = stringValue(item[key]);
      if (raw === undefined || raw === '') continue;
      const normalized = normalizeRepoPath(raw);
      if (normalized === undefined) problems.push(`coverage_${label}_invalid_path`);
      else paths.push(normalized);
    }
  }
  return uniqueSorted(paths);
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function parseFindings(value: unknown, problems: string[]): Finding[] {
  if (!Array.isArray(value)) {
    problems.push('comments_missing');
    return [];
  }
  const findings: Finding[] = [];
  for (const item of value) {
    if (!isObject(item)) {
      problems.push('finding_invalid');
      continue;
    }
    const path = stringValue(item.path);
    const content = stringValue(item.content);
    const start = numberValue(item.start_line);
    const end = numberValue(item.end_line);
    const normalized = path === undefined ? undefined : normalizeRepoPath(path);
    if (content === undefined || start === undefined || end === undefined || normalized === undefined) {
      problems.push('finding_invalid');
      continue;
    }
    findings.push({
      path: normalized,
      start_line: start,
      end_line: end,
      severity: stringValue(item.severity) ?? 'unknown',
      category: stringValue(item.category) ?? 'other',
      content: content.slice(0, 4000),
    });
  }
  return findings;
}

function parseWarnings(value: unknown, problems: string[]): Failure[] {
  if (!Array.isArray(value) || value.length === 0) return [];
  problems.push('ocr_warning_present');
  return value.map((item) => {
    if (!isObject(item)) return { source: 'warning', classification: 'invalid' };
    return {
      source: 'warning',
      classification: stringValue(item.type) ?? 'unknown',
      path: stringValue(item.file),
      message: stringValue(item.message)?.slice(0, 500),
    };
  });
}

function parseRunFailure(value: unknown, problems: string[]): Failure[] {
  if (!isObject(value)) return [];
  problems.push('run_failure_present');
  return [
    {
      source: 'run_failure',
      classification: stringValue(value.classification) ?? 'unknown',
      message: stringValue(value.reason)?.slice(0, 500),
    },
  ];
}

function parseCoverageFailures(value: unknown, problems: string[]): { failures: Failure[]; paths: string[] } {
  if (!Array.isArray(value) || value.length === 0) return { failures: [], paths: [] };
  problems.push('coverage_failed_present');
  const failures: Failure[] = [];
  const paths: string[] = [];
  for (const item of value) {
    if (!isObject(item)) {
      failures.push({ source: 'coverage', classification: 'unknown' });
      continue;
    }
    const path = stringValue(item.path);
    const oldPath = stringValue(item.old_path);
    const normalized = path === undefined ? undefined : normalizeRepoPath(path);
    const normalizedOld = oldPath === undefined ? undefined : normalizeRepoPath(oldPath);
    if (normalized !== undefined) paths.push(normalized);
    if (normalizedOld !== undefined) paths.push(normalizedOld);
    failures.push({
      source: 'coverage',
      classification: stringValue(item.classification) ?? 'unknown',
      path: normalized,
      message: stringValue(item.reason)?.slice(0, 500),
    });
  }
  return { failures, paths: uniqueSorted(paths) };
}

function parseRetryReport(value: unknown, problems: string[]): { failures: Failure[]; attempts: Failure[]; rateLimited: boolean } {
  if (!isObject(value)) return { failures: [], attempts: [], rateLimited: false };
  const failures: Failure[] = [];
  const attempts: Failure[] = [];
  let rateLimited = false;
  const failedRequests = numberValue(value.failed_requests) ?? 0;
  const cancelledRequests = numberValue(value.cancelled_requests) ?? 0;
  if (failedRequests > 0) {
    problems.push('retry_failed_requests');
    failures.push({ source: 'retry_report', classification: 'failed_requests', message: String(failedRequests) });
  }
  if (cancelledRequests > 0) {
    problems.push('retry_cancelled_requests');
    failures.push({ source: 'retry_report', classification: 'cancelled_requests', message: String(cancelledRequests) });
  }
  for (const request of arrayValue(value.requests)) {
    if (!isObject(request)) continue;
    const outcome = stringValue(request.outcome);
    if (outcome === 'failed' || outcome === 'cancelled') {
      problems.push(`retry_request_${outcome}`);
      failures.push({
        source: 'retry_request',
        classification: outcome,
        path: stringValue(request.file_path),
        message: stringValue(request.task_type),
      });
    }
    for (const attempt of arrayValue(request.attempts)) {
      if (!isObject(attempt)) continue;
      const errorClass = stringValue(attempt.error_class);
      const statusCode = numberValue(attempt.status_code);
      if (statusCode === 429 || errorClass === 'rate_limited') {
        rateLimited = true;
        problems.push('http_429_rate_limited');
        attempts.push({ source: 'retry_attempt', classification: 'rate_limited', message: '429' });
      } else if (attempt.outcome === 'error' && errorClass !== undefined && ATTEMPT_ERROR_CLASSES.has(errorClass)) {
        attempts.push({ source: 'retry_attempt', classification: errorClass });
      }
    }
  }
  return { failures, attempts, rateLimited };
}

export function emptyCoverage(actual: readonly string[]): CoverageSummary {
  return {
    state: 'missing',
    consistent: false,
    actual_paths: actual,
    manifest_paths: [],
    missing_paths: actual,
    unexpected_paths: [],
    excluded_paths: [],
    failed_paths: [],
  };
}

export async function missingReport(context: VerifyContext, problems: string[]): Promise<VerificationReport> {
  const actual = await changedPaths(context.repo, context.mergeBase, context.head);
  const failures: Failure[] = [{ source: 'ocr_cli', classification: 'no_manifest' }];
  if (context.cliExitCode !== undefined && context.cliExitCode !== 0) problems.push('ocr_cli_exit_nonzero');
  return {
    schema_version: 'dsh-reach.ocr-verification/v1',
    source_manifest_schema: null,
    base: { requested: context.base, resolved: null, merge_base: context.mergeBase },
    head: { requested: context.head, resolved: null },
    coverage: emptyCoverage(actual),
    model: { status: 'incomplete', rate_limited: false, failures, warnings: [], attempt_errors: [] },
    findings: [],
    problems: uniqueSorted(problems),
    decision: 'INCOMPLETE',
    independent_review: 'required',
    manual_review: 'required',
    merge_authorized: false,
  };
}

export async function verifyPayload(payload: unknown, context: VerifyContext): Promise<VerificationReport> {
  const manifest = isObject(payload) && isObject(payload.manifest) ? payload.manifest : undefined;
  if (manifest === undefined) return await missingReport(context, ['official_manifest_missing']);
  const actualPaths = await changedPaths(context.repo, context.mergeBase, context.head);
  const problems: string[] = [];
  const schema = stringValue(manifest.schema_version);
  if (schema !== 'ocr.run-manifest/v1') problems.push('manifest_schema_unsupported');
  if (stringValue(manifest.operation) !== 'review') problems.push('manifest_operation_not_review');
  const terminalState = stringValue(manifest.terminal_state) ?? 'missing';
  if (!TERMINAL_STATES.has(terminalState)) problems.push('manifest_terminal_state_invalid');
  const input = isObject(manifest.input) ? manifest.input : {};
  const requestedFrom = stringValue(input.requested_from) ?? null;
  const requestedHead = stringValue(input.requested_head) ?? null;
  const resolvedBase = stringValue(input.resolved_base) ?? null;
  const resolvedHead = stringValue(input.resolved_head) ?? null;
  const exactRange = stringValue(input.exact_range) ?? null;
  if (stringValue(input.mode) !== 'range') problems.push('manifest_mode_not_range');
  const stale =
    requestedFrom !== context.base || requestedHead !== context.head || resolvedHead !== context.head || resolvedBase !== context.mergeBase;
  if (stale) problems.push('manifest_base_or_head_stale');
  if (exactRange !== `${context.mergeBase}..${context.head}`) problems.push('manifest_exact_range_invalid');
  const coverage = isObject(manifest.coverage) ? manifest.coverage : {};
  const selected = collectCoveragePaths(coverage.selected, problems, 'selected');
  const completed = collectCoveragePaths(coverage.completed, problems, 'completed');
  const reused = collectCoveragePaths(coverage.reused, problems, 'reused');
  const waived = collectCoveragePaths(coverage.waived, problems, 'waived');
  const excluded = collectCoveragePaths(coverage.excluded, problems, 'excluded');
  const failedCoverage = parseCoverageFailures(coverage.failed, problems);
  const terminalPaths = uniqueSorted([...completed, ...reused, ...waived, ...failedCoverage.paths]);
  const manifestPaths = uniqueSorted([...selected, ...excluded]);
  const missingPaths = actualPaths.filter((path) => !manifestPaths.includes(path));
  const unexpectedPaths = manifestPaths.filter((path) => !actualPaths.includes(path));
  const overlap = selected.some((path) => excluded.includes(path));
  const consistent = sameSet(terminalPaths, selected) && !overlap && missingPaths.length === 0 && unexpectedPaths.length === 0;
  if (!sameSet(terminalPaths, selected)) problems.push('coverage_partition_mismatch');
  if (overlap) problems.push('coverage_selected_excluded_overlap');
  if (missingPaths.length > 0) problems.push('coverage_actual_paths_missing');
  if (unexpectedPaths.length > 0) problems.push('coverage_unexpected_paths');
  const findings = parseFindings(isObject(payload) ? payload.comments : undefined, problems);
  const warnings = parseWarnings(isObject(payload) ? payload.warnings : undefined, problems);
  const runFailures = parseRunFailure(manifest.run_failure, problems);
  const retry = parseRetryReport(isObject(payload) ? payload.retry_report : undefined, problems);
  const failures = [...runFailures, ...failedCoverage.failures, ...retry.failures];
  if (isObject(payload)) {
    const status = stringValue(payload.status);
    if (status !== undefined && status !== terminalState) problems.push('status_manifest_mismatch');
    const reviewStatus = stringValue(payload.review_status);
    if (reviewStatus !== undefined && reviewStatus !== 'completed') problems.push('analysis_review_incomplete');
  }
  if (terminalState !== 'complete') problems.push(`terminal_state_${terminalState}`);
  if (context.cliExitCode !== undefined && context.cliExitCode !== 0) problems.push('ocr_cli_exit_nonzero');
  const uniqueProblems = uniqueSorted(problems);
  const modelStatus = retry.rateLimited
    ? 'rate_limited'
    : failures.length > 0 || terminalState === 'failed'
      ? 'failed'
      : terminalState !== 'complete' || warnings.length > 0 || uniqueProblems.length > 0
        ? 'incomplete'
        : 'ok';
  const decision: Decision = stale
    ? 'STALE'
    : terminalState === 'failed'
      ? 'FAILED'
      : uniqueProblems.length > 0
        ? 'INCOMPLETE'
        : findings.length > 0
          ? 'FINDINGS'
          : 'COMPLETE';
  return {
    schema_version: 'dsh-reach.ocr-verification/v1',
    source_manifest_schema: schema ?? null,
    base: { requested: context.base, resolved: resolvedBase, merge_base: context.mergeBase },
    head: { requested: context.head, resolved: resolvedHead },
    coverage: {
      state: terminalState,
      consistent,
      actual_paths: actualPaths,
      manifest_paths: manifestPaths,
      missing_paths: missingPaths,
      unexpected_paths: unexpectedPaths,
      excluded_paths: excluded,
      failed_paths: failedCoverage.paths,
    },
    model: { status: modelStatus, rate_limited: retry.rateLimited, failures, warnings, attempt_errors: retry.attempts },
    findings,
    problems: uniqueProblems,
    decision,
    independent_review: 'required',
    manual_review: 'required',
    merge_authorized: false,
  };
}
