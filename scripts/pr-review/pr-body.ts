#!/usr/bin/env node

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  classifyRisk,
  normalizeRepoPath,
  parseReviewDeclarations,
  type ChangedFile,
  type ReviewDecision,
  type RiskLevel,
} from './policy.ts';
import { runReviewProcess } from './review-process.ts';

type JsonObject = Record<string, unknown>;
type GateDecision = 'GREEN_POLICY' | 'MANUAL_REVIEW' | 'STALE' | 'INVALID';

interface PullRequestMetadata {
  readonly number: number;
  readonly head: string;
  readonly base: string;
  readonly body: string;
  readonly state: string;
  readonly draft: boolean;
}

export interface PrBodyReport {
  readonly schema_version: 'dsh-reach.pr-review/v1';
  readonly trusted_base: { readonly expected: string; readonly repo_head: string; readonly verified: boolean };
  readonly actual: {
    readonly number: number;
    readonly base: string;
    readonly head: string;
    readonly state: string;
    readonly draft: boolean;
    readonly files: readonly string[];
  };
  readonly risk: {
    readonly computed: RiskLevel;
    readonly r3: boolean;
    readonly declared: RiskLevel | null;
    readonly declared_state: string;
    readonly reason: string;
    readonly files: readonly string[];
  };
  readonly review: {
    readonly reviewed_head: string | null;
    readonly declared_decision: ReviewDecision | null;
    readonly head_matches: boolean;
  };
  readonly problems: readonly string[];
  readonly decision: GateDecision;
  readonly trusted_green_zone: boolean;
  readonly body_requires_manual_review: boolean;
  readonly auto_merge_blockers: readonly string[];
  readonly independent_review: 'required';
  readonly manual_review_required: boolean;
  readonly authorization_source: 'none';
  readonly merge_authorized: false;
}

const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_FILES = 3000;
const MAX_KEY_DECISIONS = 5;
const DECISION_HEADING = /^\s*(?:#{1,6}\s+)?关键决策\s*(?:[：:]|最多|$)/u;
const DECISION_GATE = /^(?:单向门|双向门)(?:[：:]\s*\S.*)?$/u;
const RISK_RANK: Record<RiskLevel, number> = { green: 0, unknown: 1, high: 2 };

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function assertSha(value: string, label: string): string {
  if (!/^[0-9a-f]{40}$/u.test(value)) throw new Error(`${label} 必须是完整 40 位提交 SHA`);
  return value;
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

export function decisionProblems(body: string, required: boolean): string[] {
  const rows: string[][] = [];
  let inDecisions = false;
  let hasSection = false;
  let fence: { readonly char: string; readonly length: number } | undefined;
  for (const line of body.split(/\r?\n/u)) {
    const trimmed = line.trim();
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence !== undefined) {
      if (marker?.[1]?.[0] === fence.char && marker[1].length >= fence.length && marker[2]?.trim() === '') fence = undefined;
      continue;
    }
    if (marker?.[1] !== undefined && !(marker[1][0] === '`' && marker[2]?.includes('`'))) {
      fence = { char: marker[1][0] ?? '', length: marker[1].length };
      continue;
    }
    if (/^#{1,6}\s/u.test(trimmed)) inDecisions = DECISION_HEADING.test(line);
    else if (DECISION_HEADING.test(line)) inDecisions = true;
    else if (inDecisions && /^(?:问题与预期|方案与影响|风险与回退|审查要求|验证结果)[：:]?$/u.test(trimmed)) {
      inDecisions = false;
    }
    hasSection ||= inDecisions;
    const match = /^\s*[-*]\s+(.+)$/u.exec(line);
    if (match === null) continue;
    const fields = (match[1] ?? '').split('｜').map((field) => field.trim());
    const explicit = fields.length === 3 && DECISION_GATE.test(fields[2] ?? '');
    if (inDecisions || explicit) rows.push(fields);
  }
  const problems: string[] = [];
  if (rows.length === 0 && (required || hasSection)) problems.push('key-decisions-missing');
  if (rows.length > MAX_KEY_DECISIONS) problems.push('key-decisions-exceed-five');
  const malformed = rows.some((fields) => {
    if (fields.length !== 3 || fields.some((field) => field === '')) return true;
    const [decision, alternative, reversal] = fields as [string, string, string];
    if (decision === '填写决策' || alternative === '填写备选') return true;
    if (/^双向门[：:]\s*填写依据、代价与影响$/u.test(reversal)) return true;
    return !DECISION_GATE.test(reversal);
  });
  if (malformed) problems.push('key-decision-malformed');
  return problems;
}

function readJsonFile(path: string): unknown {
  const stats = statSync(path);
  if (!stats.isFile() || stats.size > MAX_JSON_BYTES) throw new Error(`JSON 输入无效或超过 ${MAX_JSON_BYTES} 字节`);
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function parsePullRequest(raw: unknown): PullRequestMetadata {
  if (!isObject(raw)) throw new Error('PR 元数据必须是对象');
  const number = raw.number;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) throw new Error('PR 编号无效');
  const head = isObject(raw.head) ? stringValue(raw.head.sha) : undefined;
  const base = isObject(raw.base) ? stringValue(raw.base.sha) : undefined;
  if (head === undefined || base === undefined) throw new Error('PR 元数据缺少 head.sha 或 base.sha');
  const body = raw.body === null ? '' : stringValue(raw.body);
  if (body === undefined) throw new Error('PR body 必须是字符串或 null');
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) throw new Error('PR body 超过大小上限');
  return {
    number,
    head: assertSha(head, 'head.sha'),
    base: assertSha(base, 'base.sha'),
    body,
    state: stringValue(raw.state) ?? 'unknown',
    draft: raw.draft === true,
  };
}

function parseFiles(raw: unknown): ChangedFile[] {
  const pages = Array.isArray(raw) ? raw : [];
  const items: unknown[] = [];
  if (pages.every(isObject)) items.push(...pages);
  else for (const page of pages) if (Array.isArray(page)) items.push(...page);
  if (items.length > MAX_FILES) throw new Error('PR 文件列表超过上限');
  const files = new Map<string, ChangedFile>();
  for (const item of items) {
    if (!isObject(item)) throw new Error('PR 文件条目必须是对象');
    const filename = stringValue(item.filename);
    if (filename === undefined) throw new Error('PR 文件条目缺少 filename');
    const previous = stringValue(item.previous_filename);
    const status = stringValue(item.status);
    const key = `${filename}\0${previous ?? ''}\0${status ?? ''}`;
    files.set(key, { path: filename, previousPath: previous, status });
  }
  return [...files.values()];
}

async function repoHead(repo: string): Promise<string> {
  const result = await runReviewProcess('git', ['-C', repo, 'rev-parse', 'HEAD'], 30_000);
  if (result.error !== undefined) throw result.error;
  if (result.timedOut || result.overflow || result.status !== 0) throw new Error(`git 执行失败（exit ${result.status ?? 'unknown'}）`);
  return result.stdout.trim();
}

function writeReport(report: PrBodyReport, output?: string): void {
  if (output === undefined) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  mkdirSync(dirname(resolve(output)), { recursive: true });
  writeFileSync(resolve(output), JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`pr-body: ${report.decision}`);
}

function writeGithubOutput(path: string | undefined, report: PrBodyReport): void {
  if (path === undefined) return;
  mkdirSync(dirname(resolve(path)), { recursive: true });
  appendFileSync(
    resolve(path),
    [
      `trusted_green_zone=${report.trusted_green_zone}`,
      `body_requires_manual_review=${report.body_requires_manual_review}`,
      `head=${report.actual.head}`,
      '',
    ].join('\n'),
    'utf8',
  );
}

function usage(): string {
  return [
    '用法：',
    '  node scripts/pr-review/pr-body.ts --repo <可信基准检出> --trusted-base <SHA> --pr-json <PR API JSON> --files-json <PR files JSON> [--output <报告>] [--github-output <路径>]',
    '',
    'PR body 仅作为数据解析，不执行其中的命令，也不采纳其中的授权声明。默认只读，不修改 PR 或远端状态。',
  ].join('\n');
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: false,
    options: {
      repo: { type: 'string', default: process.cwd() },
      'trusted-base': { type: 'string' },
      'pr-json': { type: 'string' },
      'files-json': { type: 'string' },
      output: { type: 'string' },
      'github-output': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(usage());
    return;
  }
  if (positionals.length !== 0) throw new Error('不接受位置参数');
  const repo = resolve(values.repo);
  const trustedBase = assertSha(values['trusted-base'] ?? '', '--trusted-base');
  if (values['pr-json'] === undefined || values['files-json'] === undefined) throw new Error('需要 --pr-json 与 --files-json');
  const pullRequest = parsePullRequest(readJsonFile(values['pr-json']));
  const changed = parseFiles(readJsonFile(values['files-json']));
  const head = await repoHead(repo);
  const baseVerified = head === trustedBase;
  const risk = classifyRisk(changed);
  const declarations = parseReviewDeclarations(pullRequest.body);
  const decisionFormatProblems = decisionProblems(pullRequest.body, changed.length > 0 && risk.level !== 'green');
  const problems: string[] = [];
  const staleProblems: string[] = [];
  if (!baseVerified) problems.push('trusted_base_head_mismatch');
  if (risk.reason === '存在无效仓库路径') problems.push('invalid_changed_path');
  if (pullRequest.base !== trustedBase) staleProblems.push('pr_base_stale');
  if (declarations.reviewedHead !== undefined && declarations.reviewedHead !== pullRequest.head) {
    staleProblems.push('reviewed_head_mismatch');
  }
  problems.push(...declarations.problems, ...staleProblems);
  problems.push(...decisionFormatProblems);
  if (
    declarations.risk.state === 'ok' &&
    declarations.risk.level !== undefined &&
    RISK_RANK[declarations.risk.level] < RISK_RANK[risk.level]
  )
    problems.push('declared_risk_below_trusted');
  const files = uniqueSorted(
    changed.flatMap((file) => {
      const path = normalizeRepoPath(file.path);
      const previous = file.previousPath === undefined ? undefined : normalizeRepoPath(file.previousPath);
      return [path, previous].filter((value): value is string => value !== undefined);
    }),
  );
  const uniqueProblems = uniqueSorted(problems);
  const invalid = uniqueProblems.some((problem) => !staleProblems.includes(problem));
  const stale = staleProblems.length > 0;
  const trustedGreen =
    baseVerified &&
    pullRequest.base === trustedBase &&
    pullRequest.state === 'open' &&
    !pullRequest.draft &&
    risk.level === 'green' &&
    !risk.r3;
  const bodyProblems: string[] = [];
  if (declarations.risk.state === 'ok' && declarations.risk.level !== 'green') bodyProblems.push('declared-risk-not-green');
  if (declarations.decisionState === 'ok' && declarations.decision !== 'PASS')
    bodyProblems.push(`review-declaration-${declarations.decision ?? 'unknown'}`);
  bodyProblems.push(...declarations.problems);
  bodyProblems.push(...decisionFormatProblems);
  if (declarations.headState === 'ok' && declarations.reviewedHead !== pullRequest.head) bodyProblems.push('reviewed-head-stale');
  const trustedBlockers: string[] = [];
  if (!baseVerified) trustedBlockers.push('trusted-base-not-verified');
  if (pullRequest.base !== trustedBase) trustedBlockers.push('pr-base-stale');
  if (pullRequest.state !== 'open') trustedBlockers.push(`pr-state-${pullRequest.state}`);
  if (pullRequest.draft) trustedBlockers.push('pr-draft');
  if (risk.level !== 'green' || risk.r3) trustedBlockers.push(`trusted-risk-${risk.level}`);
  const decision: GateDecision = stale ? 'STALE' : invalid ? 'INVALID' : trustedGreen ? 'GREEN_POLICY' : 'MANUAL_REVIEW';
  const report: PrBodyReport = {
    schema_version: 'dsh-reach.pr-review/v1',
    trusted_base: { expected: trustedBase, repo_head: head, verified: baseVerified },
    actual: {
      number: pullRequest.number,
      base: pullRequest.base,
      head: pullRequest.head,
      state: pullRequest.state,
      draft: pullRequest.draft,
      files,
    },
    risk: {
      computed: risk.level,
      r3: risk.r3,
      declared: declarations.risk.level ?? null,
      declared_state: declarations.risk.state,
      reason: risk.reason,
      files: risk.files,
    },
    review: {
      reviewed_head: declarations.reviewedHead ?? null,
      declared_decision: declarations.decision ?? null,
      head_matches: declarations.reviewedHead !== undefined && declarations.reviewedHead === pullRequest.head,
    },
    problems: uniqueProblems,
    decision,
    auto_merge_blockers: uniqueSorted(trustedBlockers),
    independent_review: 'required',
    manual_review_required: true,
    authorization_source: 'none',
    merge_authorized: false,
    trusted_green_zone: trustedGreen,
    body_requires_manual_review: bodyProblems.length > 0,
  };
  writeReport(report, values.output);
  writeGithubOutput(values['github-output'], report);
  process.exitCode = decision === 'GREEN_POLICY' || decision === 'MANUAL_REVIEW' ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
