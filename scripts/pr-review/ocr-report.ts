import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import config from '../../config/cloud-review.json' with { type: 'json' };
import { required } from './cloud-identity.ts';
import { inspect } from './cloud-model.ts';
import { revision, diffText, callerEvidence, type Revision } from './independent.ts';

export function reviewTarget(includeContext = true) {
  const rev = revision(required('GITHUB_REPOSITORY'), Number(required('PR_NUMBER')), required('GITHUB_SHA'), required('HEAD_SHA'));
  const denied = /(?:^|\/)(?:\.env(?:\.|$)|secrets?\.|credentials\.json|session\.json)|\.(?:pem|key|pfx|log)$/iu;
  if (rev.mergeBase !== rev.base || rev.paths.some((path) => denied.test(path)))
    throw new Error('Only current, public text changes are eligible');
  const diff = diffText(rev.mergeBase, rev.head);
  const context = includeContext ? callerEvidence(rev, rev.mergeBase) : [];
  inspect(JSON.stringify({ rev, diff, ...(includeContext ? { context } : {}) }));
  return { rev, diff, context };
}

function candidateField(item: Record<string, unknown>, key: string): string | number | undefined {
  const value = item[key];
  if (key === 'start_line' || key === 'end_line')
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
  return typeof value === 'string' && value.length > 0 && value.length <= 100 ? value : undefined;
}

function candidateComments(comments: unknown[]) {
  return comments.map((item) => {
    const record = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : {};
    const candidate: Record<string, unknown> = { path: record.path, content: record.content };
    for (const key of ['start_line', 'end_line', 'category', 'severity']) {
      const value = candidateField(record, key);
      if (value !== undefined) candidate[key] = value;
    }
    return candidate;
  });
}

export function officialReview(rev: Revision, usage: (input: unknown, output: unknown) => void): unknown[] {
  const source = readFileSync(join(required('RUNNER_TEMP'), 'official', 'ocr-result.json'), 'utf8');
  const result = JSON.parse(source);
  const { manifest, summary, comments } = result;
  const range = manifest?.input;
  const execution = manifest?.execution;
  if (
    manifest?.schema_version !== 'ocr.run-manifest/v1' ||
    manifest.operation !== 'review' ||
    range?.mode !== 'range' ||
    range.resolved_base !== rev.mergeBase ||
    range.resolved_head !== rev.head ||
    range.requested_from !== rev.mergeBase ||
    range.requested_head !== rev.head ||
    range.exact_range !== rev.mergeBase + '..' + rev.head ||
    execution?.model !== config.model ||
    ![config.version, 'v' + config.version].includes(execution.ocr_version)
  )
    throw new Error('Unexpected OCR version, model or revision');
  usage(summary?.input_tokens, summary?.output_tokens);
  type CoverageItem = { path?: unknown; exclude_reason?: unknown };
  const coverage = (manifest?.coverage ?? {}) as {
    excluded?: CoverageItem[];
    selected?: CoverageItem[];
    completed?: CoverageItem[];
    failed?: unknown[];
    waived?: unknown[];
    reused?: unknown[];
  };
  const excluded: CoverageItem[] = Array.isArray(coverage.excluded) ? coverage.excluded : [];
  const onlyDeletedExclusions = excluded.every((item) => item?.exclude_reason === 'deleted');
  const excludedPaths = new Set(excluded.map((item) => String(item?.path ?? '')));
  const expectedReviewed = rev.paths.filter((path) => !excludedPaths.has(path)).sort();
  const selectedPaths = Array.isArray(coverage.selected) ? coverage.selected.map((item) => item?.path).sort() : [];
  const completedPaths = Array.isArray(coverage.completed) ? coverage.completed.map((item) => item?.path).sort() : [];
  const matchesExpected =
    onlyDeletedExclusions && isDeepStrictEqual(selectedPaths, expectedReviewed) && isDeepStrictEqual(completedPaths, expectedReviewed);
  const emptyBecauseAllExcluded =
    onlyDeletedExclusions &&
    selectedPaths.length === 0 &&
    completedPaths.length === 0 &&
    Number(summary?.files_reviewed ?? -1) === 0 &&
    rev.paths.length > 0 &&
    rev.paths.every((path) => excludedPaths.has(path));
  if (summary?.budget_exceeded !== undefined && summary?.budget_exceeded !== false) throw new Error('Incomplete OCR coverage');
  if (
    (result.status !== 'complete' && !(result.status === 'skipped' && emptyBecauseAllExcluded)) ||
    (manifest.terminal_state !== 'complete' && !(manifest.terminal_state === 'skipped' && emptyBecauseAllExcluded)) ||
    manifest.run_failure ||
    !(matchesExpected || emptyBecauseAllExcluded) ||
    Number(summary?.files_reviewed ?? -1) !== expectedReviewed.length ||
    !Array.isArray(coverage.failed) ||
    coverage.failed.length !== 0 ||
    !Array.isArray(coverage.waived) ||
    coverage.waived.length !== 0 ||
    !Array.isArray(coverage.reused) ||
    coverage.reused.length !== 0 ||
    !excluded.every(
      (item) => item && typeof item === 'object' && typeof item.path === 'string' && typeof item.exclude_reason === 'string',
    ) ||
    result.tool_calls?.failure_by_tool?.code_comment ||
    !Array.isArray(comments) ||
    (summary?.comments ?? 0) !== comments.length ||
    comments.some((item) => !rev.paths.includes(item?.path) || typeof item.content !== 'string' || !item.content.trim())
  )
    throw new Error('Incomplete OCR coverage');
  const candidates = candidateComments(comments);
  inspect(JSON.stringify(candidates));
  return candidates;
}

if (import.meta.main) {
  const { rev } = reviewTarget(false);
  if (process.argv[2] === 'prepare') {
    const prefix = mkdtempSync(join(required('RUNNER_TEMP'), 'ocr-npm-'));
    const bin = process.platform === 'win32' ? prefix : join(prefix, 'bin');
    appendFileSync(required('GITHUB_PATH'), bin + '\n');
    appendFileSync(required('GITHUB_OUTPUT'), 'prefix=' + prefix + '\nsettings=' + JSON.stringify(config) + '\n');
  } else if (process.argv[2] === 'verify') {
    const comments = officialReview(rev, () => undefined);
    console.log(JSON.stringify({ paths: rev.paths, comments: comments.length }));
  } else throw new Error('Expected prepare or verify');
}
