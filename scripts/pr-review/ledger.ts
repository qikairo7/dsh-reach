import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { renderCallUsage, renderMetrics, type MetricsCall, type MetricsMerged } from './metrics.ts';
import { ghJson, SHA_RE } from './transport.ts';

const REPO = 'qikairo7/dsh-reach';
const BOT_LOGIN = 'github-actions[bot]';
const MARKER = '<!-- dsh-reach-review-ledger -->';
const DATA_MARKER = '<!-- dsh-reach-review-ledger-data:v1';
const CALL_KEYS = ['id', 'pr', 'head', 'role', 'input', 'output', 'usd'] as const;
const ROLES = new Set(['ocr-total', 'ocr', 'regression', 'acceptance', 'security', 'challenge', 'judge']);
const DELIVERY_LABELS = new Set(['delivery:observed', 'delivery:rollback', 'delivery:incident']);
const AUTHOR_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED']);
const SINCE = '2026-12-29T14:10:00Z';
const SINCE_MS = Date.parse(SINCE);
const KNOWN_ERRORS = new Set([
  'Invalid workflow environment',
  'Invalid meter input',
  'Invalid GitHub data',
  'Conflicting ledger record',
  'Mismatched pull request revision',
  'Invalid ledger comment',
  'GitHub API request failed',
  'GitHub data limit exceeded',
  'Invalid ledger arguments',
]);

interface WorkflowEnv {
  pr: number;
  head: string;
  runId: string;
  attempt: string;
}

interface LedgerComment {
  id: number;
  body: string;
}

interface ParsedId {
  runId: string;
  attempt: string;
  sequence: number;
}

type ReviewResult = 'TP' | 'FP' | 'TN' | 'FN';

interface MergedPull {
  pr: number;
  labels: string[];
  headSha: string | null;
  authorId: number | null;
}

interface ReviewLabel {
  pr: number;
  head: string;
  result: ReviewResult;
  evidence: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function fail(message: string): never {
  throw new Error(message);
}

function api<T>(endpoint: string, options: { method?: string; input?: unknown } = {}): T {
  try {
    return ghJson<T>(endpoint, options);
  } catch (error) {
    const status = isRecord(error) && Number.isInteger(error.status) ? error.status : 'unknown';
    console.error('Ledger API', options.method ?? 'GET', endpoint.split('?')[0], status);
    fail('GitHub API request failed');
  }
}

function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    fail('Invalid meter input');
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) fail('Invalid workflow environment');
  return value;
}

function positiveEnv(name: string): { text: string; value: number } {
  const text = requiredEnv(name);
  if (!/^[1-9][0-9]*$/u.test(text)) fail('Invalid workflow environment');
  const value = Number(text);
  if (!Number.isSafeInteger(value)) fail('Invalid workflow environment');
  return { text, value };
}

function checkRepositoryEnv(): void {
  const repository = process.env.GITHUB_REPOSITORY;
  if (repository !== undefined && repository !== REPO) fail('Invalid workflow environment');
}

function parseCallId(id: string): ParsedId | null {
  const match = /^([1-9][0-9]*)\.([1-9][0-9]*)\.([1-9][0-9]*)$/u.exec(id);
  if (!match) return null;
  const run = Number(match[1]);
  const attempt = Number(match[2]);
  const sequence = Number(match[3]);
  if (![run, attempt, sequence].every(Number.isSafeInteger)) return null;
  return { runId: match[1], attempt: match[2], sequence };
}

function parseToken(value: unknown, message: string): number | null {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  fail(message);
}

function parseUsd(value: unknown, message: string): number | null {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  fail(message);
}

function parseCall(raw: unknown, message: string): MetricsCall {
  if (!isRecord(raw) || !hasExactKeys(raw, CALL_KEYS)) fail(message);
  const { id, pr, head, role } = raw;
  if (typeof id !== 'string' || !parseCallId(id)) fail(message);
  if (typeof pr !== 'number' || !Number.isSafeInteger(pr) || pr < 1) fail(message);
  if (typeof head !== 'string' || !SHA_RE.test(head)) fail(message);
  if (typeof role !== 'string' || !ROLES.has(role)) fail(message);
  return {
    id,
    pr,
    head,
    role,
    input: parseToken(raw.input, message),
    output: parseToken(raw.output, message),
    usd: parseUsd(raw.usd, message),
  };
}

function assertContiguous(calls: readonly MetricsCall[], message: string): void {
  const groups = new Map<string, number[]>();
  for (const call of calls) {
    const parsed = parseCallId(call.id);
    if (!parsed) fail(message);
    const key = parsed.runId + '.' + parsed.attempt;
    const sequences = groups.get(key) ?? [];
    sequences.push(parsed.sequence);
    groups.set(key, sequences);
  }
  for (const sequences of groups.values()) {
    sequences.sort((left, right) => left - right);
    for (let index = 0; index < sequences.length; index += 1) {
      if (sequences[index] !== index + 1) fail(message);
    }
  }
}

function callOrder(id: string): [number, number, number] {
  const parsed = parseCallId(id);
  if (!parsed) fail('Invalid ledger comment');
  return [Number(parsed.runId), Number(parsed.attempt), parsed.sequence];
}

function sortCalls(calls: readonly MetricsCall[]): MetricsCall[] {
  return [...calls].sort((left, right) => {
    const first = callOrder(left.id);
    const second = callOrder(right.id);
    return first[0] - second[0] || first[1] - second[1] || first[2] - second[2];
  });
}

function normalizeCalls(raw: unknown, message: string, expectedPr?: number): MetricsCall[] {
  if (!Array.isArray(raw)) fail(message);
  const callsById = new Map<string, MetricsCall>();
  for (const item of raw) {
    const call = parseCall(item, message);
    if (expectedPr !== undefined && call.pr !== expectedPr) fail(message);
    const prior = callsById.get(call.id);
    if (prior) {
      if (!isDeepStrictEqual(prior, call)) fail('Conflicting ledger record');
      continue;
    }
    callsById.set(call.id, call);
  }
  const calls = [...callsById.values()];
  assertContiguous(calls, message);
  return sortCalls(calls);
}

function validateMeter(raw: unknown, env: WorkflowEnv): MetricsCall[] {
  if (!Array.isArray(raw)) fail('Invalid meter input');
  const callsById = new Map<string, MetricsCall>();
  const prefix = env.runId + '.' + env.attempt + '.';
  for (const item of raw) {
    const call = parseCall(item, 'Invalid meter input');
    if (!call.id.startsWith(prefix)) fail('Invalid meter input');
    const suffix = call.id.slice(prefix.length);
    if (!/^[1-9][0-9]*$/u.test(suffix) || !Number.isSafeInteger(Number(suffix))) fail('Invalid meter input');
    if (call.pr !== env.pr || call.head !== env.head) fail('Invalid meter input');
    const prior = callsById.get(call.id);
    if (prior) {
      if (!isDeepStrictEqual(prior, call)) fail('Conflicting ledger record');
      continue;
    }
    callsById.set(call.id, call);
  }
  const calls = [...callsById.values()];
  assertContiguous(calls, 'Invalid meter input');
  return sortCalls(calls);
}

function mergeCalls(groups: readonly (readonly MetricsCall[])[]): MetricsCall[] {
  const callsById = new Map<string, MetricsCall>();
  for (const group of groups) {
    for (const call of group) {
      const prior = callsById.get(call.id);
      if (prior) {
        if (!isDeepStrictEqual(prior, call)) fail('Conflicting ledger record');
        continue;
      }
      callsById.set(call.id, call);
    }
  }
  const calls = [...callsById.values()];
  assertContiguous(calls, 'Conflicting ledger record');
  return sortCalls(calls);
}

function assertRunOwnership(calls: readonly MetricsCall[]): void {
  const owners = new Map<string, number>();
  for (const call of calls) {
    const parsed = parseCallId(call.id);
    if (!parsed) fail('Invalid ledger comment');
    const key = parsed.runId + '.' + parsed.attempt;
    const owner = owners.get(key);
    if (owner !== undefined && owner !== call.pr) fail('Conflicting ledger record');
    owners.set(key, call.pr);
  }
}

function renderLedgerComment(calls: readonly MetricsCall[]): string {
  return ['### PR 审查调用统计', '', ...renderCallUsage(calls), '', DATA_MARKER, JSON.stringify(calls), '-->', MARKER, ''].join('\n');
}

function parseCommentCalls(body: string, pr: number): MetricsCall[] {
  if (!body.includes(MARKER)) fail('Invalid ledger comment');
  const markers = body.match(/<!-- dsh-reach-review-ledger-data:v1\r?\n/gu) ?? [];
  const match = /<!-- dsh-reach-review-ledger-data:v1\r?\n([\s\S]*?)\r?\n-->/u.exec(body);
  if (markers.length !== 1 || !match) fail('Invalid ledger comment');
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    fail('Invalid ledger comment');
  }
  return normalizeCalls(parsed, 'Invalid ledger comment', pr);
}

function trustedComment(raw: unknown): LedgerComment | null {
  if (!isRecord(raw)) return null;
  const { id, body, user } = raw;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || typeof body !== 'string' || !isRecord(user)) return null;
  if (user.login !== BOT_LOGIN) return null;
  if (user.type !== undefined && user.type !== 'Bot') return null;
  return { id, body };
}

function listPages(path: string, query = ''): unknown[] {
  const rows: unknown[] = [];
  const base = path + '?' + (query ? query + '&' : '') + 'per_page=100';
  for (let page = 1; page <= 100; page += 1) {
    const endpoint = page === 1 ? base : base + '&page=' + page;
    const batch = api<unknown>(endpoint);
    if (!Array.isArray(batch)) fail('Invalid GitHub data');
    rows.push(...batch);
    if (batch.length < 100) return rows;
  }
  fail('GitHub data limit exceeded');
}

function listComments(pr: number): unknown[] {
  return listPages(`repos/${REPO}/issues/${pr}/comments`);
}

function listReviews(pr: number): unknown[] {
  return listPages(`repos/${REPO}/pulls/${pr}/reviews`);
}

function findLedgerComment(pr: number): LedgerComment | null {
  const matches: LedgerComment[] = [];
  for (const raw of listComments(pr)) {
    const comment = trustedComment(raw);
    if (comment && comment.body.includes(MARKER)) matches.push(comment);
  }
  if (matches.length > 1) fail('Conflicting ledger record');
  return matches[0] ?? null;
}

function mergedPull(raw: unknown): MergedPull | null {
  if (!isRecord(raw)) fail('Invalid GitHub data');
  const { number, base, merged_at: mergedAt, head, user, labels } = raw;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) fail('Invalid GitHub data');
  if (isRecord(base) && base.ref !== 'main') return null;
  if (typeof mergedAt !== 'string') return null;
  const mergedMs = Date.parse(mergedAt);
  if (!Number.isFinite(mergedMs)) fail('Invalid GitHub data');
  if (mergedMs < SINCE_MS) return null;
  const headSha = isRecord(head) && typeof head.sha === 'string' && SHA_RE.test(head.sha) ? head.sha : null;
  const authorId = isRecord(user) && typeof user.id === 'number' && Number.isSafeInteger(user.id) && user.id > 0 ? user.id : null;
  return { pr: number, labels: deliveryLabels(labels), headSha, authorId };
}

function deliveryLabels(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail('Invalid GitHub data');
  const labels: string[] = [];
  for (const item of raw) {
    const name = typeof item === 'string' ? item : isRecord(item) && typeof item.name === 'string' ? item.name : null;
    if (name && DELIVERY_LABELS.has(name)) labels.push(name);
  }
  return [...new Set(labels)].sort();
}

function independentReview(raw: unknown, head: string, authorId: number): { id: number; result: ReviewResult } | null {
  if (!isRecord(raw)) return null;
  const { id, user, state, author_association: association, commit_id: commitId, body } = raw;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || typeof body !== 'string' || commitId !== head) return null;
  if (
    !isRecord(user) ||
    (user.type !== undefined && user.type !== 'User') ||
    typeof user.id !== 'number' ||
    !Number.isSafeInteger(user.id) ||
    user.id < 1
  )
    return null;
  if (user.id === authorId || typeof association !== 'string' || !AUTHOR_ASSOCIATIONS.has(association)) return null;
  if (typeof state !== 'string' || !REVIEW_STATES.has(state)) return null;
  const match = /^DSH-Reach: (?:result[:=]\s*)?(TP|FP|TN|FN)(?:\r?\n|[: \t]+)\S/u.exec(body);
  return match ? { id, result: match[1] as ReviewResult } : null;
}

function reviewLabels(pull: MergedPull): ReviewLabel[] {
  if (!pull.headSha || pull.authorId === null) return [];
  const reviews: Array<{ id: number; result: ReviewResult }> = [];
  for (const raw of listReviews(pull.pr)) {
    const review = independentReview(raw, pull.headSha, pull.authorId);
    if (review) reviews.push(review);
  }
  if (reviews.length === 0) return [];
  reviews.sort((left, right) => left.id - right.id);
  const result = reviews[0].result;
  if (reviews.some((review) => review.result !== result)) fail('Conflicting ledger record');
  return [{ pr: pull.pr, head: pull.headSha, result, evidence: 'review:' + reviews[0].id }];
}

function record(meterPath: string): void {
  checkRepositoryEnv();
  const prEnv = positiveEnv('PR_NUMBER');
  const head = requiredEnv('HEAD_SHA');
  if (!SHA_RE.test(head)) fail('Invalid workflow environment');
  const recovery = Boolean(process.env.RECOVERED_RUN || process.env.RECOVERED_ATTEMPT);
  if (recovery && (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || process.env.GITHUB_REF !== 'refs/heads/main'))
    fail('Invalid workflow environment');
  const run = positiveEnv(recovery ? 'RECOVERED_RUN' : 'GITHUB_RUN_ID');
  const attempt = positiveEnv(recovery ? 'RECOVERED_ATTEMPT' : 'GITHUB_RUN_ATTEMPT');
  const env: WorkflowEnv = { pr: prEnv.value, head, runId: run.text, attempt: attempt.text };
  const incoming = validateMeter(readJsonFile(meterPath), env);
  const pull = api<unknown>(`repos/${REPO}/pulls/${env.pr}`);
  if (!isRecord(pull) || pull.number !== env.pr || !isRecord(pull.head) || pull.head.sha !== env.head) {
    fail('Mismatched pull request revision');
  }
  const existing = findLedgerComment(env.pr);
  const prior = existing ? parseCommentCalls(existing.body, env.pr) : [];
  const calls = mergeCalls([prior, incoming]);
  assertRunOwnership(calls);
  const body = renderLedgerComment(calls);
  if (existing) {
    if (existing.body === body) return;
    api<unknown>(`repos/${REPO}/issues/comments/${existing.id}`, { method: 'PATCH', input: { body } });
    return;
  }
  api<unknown>(`repos/${REPO}/issues/${env.pr}/comments`, { method: 'POST', input: { body } });
}

function summary(): void {
  checkRepositoryEnv();
  const mergedByPr = new Map<number, MergedPull>();
  for (const raw of listPages(`repos/${REPO}/pulls`, 'state=closed&base=main')) {
    const pull = mergedPull(raw);
    if (!pull) continue;
    const prior = mergedByPr.get(pull.pr);
    if (prior) {
      if (!isDeepStrictEqual(prior, pull)) fail('Conflicting ledger record');
      continue;
    }
    mergedByPr.set(pull.pr, pull);
  }
  const pulls = [...mergedByPr.values()].sort((left, right) => left.pr - right.pr);
  const merged: MetricsMerged[] = pulls.map((pull) => ({ pr: pull.pr, labels: pull.labels }));
  const labels: ReviewLabel[] = [];
  const callsById = new Map<string, MetricsCall>();
  for (const pull of pulls) {
    labels.push(...reviewLabels(pull));
    const comment = findLedgerComment(pull.pr);
    if (!comment) continue;
    for (const call of parseCommentCalls(comment.body, pull.pr)) {
      const prior = callsById.get(call.id);
      if (prior) {
        if (!isDeepStrictEqual(prior, call)) fail('Conflicting ledger record');
        continue;
      }
      callsById.set(call.id, call);
    }
  }
  const calls = sortCalls([...callsById.values()]);
  assertContiguous(calls, 'Conflicting ledger record');
  assertRunOwnership(calls);
  process.stdout.write(renderMetrics({ merged, calls, labels }));
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length === 2 && args[0] === 'record') {
    record(args[1]);
    return;
  }
  if (args.length === 1 && args[0] === 'summary') {
    summary();
    return;
  }
  fail('Invalid ledger arguments');
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error && KNOWN_ERRORS.has(error.message) ? error.message : 'Review ledger failed';
    process.stderr.write(message + '\n');
    process.exitCode = 1;
  }
}
