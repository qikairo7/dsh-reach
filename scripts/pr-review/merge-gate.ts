#!/usr/bin/env node

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runReviewProcess } from './review-process.ts';

type JsonObject = Record<string, unknown>;
type CheckState = 'success' | 'neutral' | 'skipped' | 'pending' | 'failed' | 'missing';

export interface PrMeta {
  readonly number: number;
  readonly state: string;
  readonly draft: boolean;
  readonly head: string;
  readonly base: string;
  readonly baseRef: string;
  readonly autoMerge: boolean;
}

interface BodyReport {
  readonly schema_version: string;
  readonly decision: string;
  readonly trusted_green_zone: boolean;
  readonly body_requires_manual_review: boolean;
  readonly trusted_base: { readonly expected: string; readonly repo_head: string; readonly verified: boolean };
  readonly actual: {
    readonly number: number;
    readonly head: string;
    readonly base: string;
    readonly state: string;
    readonly draft: boolean;
  };
}

interface CheckRun {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly appId: number | null;
  readonly appSlug: string | null;
}

export interface GateReport {
  readonly schema_version: 'dsh-reach.merge-readiness/v1';
  readonly eligible_for_manual_confirmation: boolean;
  readonly automatic_merge_enabled: false;
  readonly manual_confirmation_required: true;
  readonly pr_number: number | null;
  readonly head: string | null;
  readonly base: string | null;
  readonly trusted_green_zone: boolean;
  readonly body_requires_manual_review: boolean;
  readonly checks: readonly { readonly name: string; readonly state: CheckState }[];
  readonly blockers: readonly string[];
  readonly merge_method: 'squash';
  readonly authorization_source: 'deterministic-policy-and-checks-only';
}

export const REQUIRED_CHECKS = ['check', 'agent-e2e', 'host-compatibility', 'qa-security'] as const;
const REQUIRED = new Set<string>(REQUIRED_CHECKS);
const ACTIONS_APP_ID = 15368;
const SELF_CHECK = 'merge-readiness';
const MAX_BYTES = 8 * 1024 * 1024;
const SHA = /^[0-9a-f]{40}$/u;
const BRANCH = /^[A-Za-z0-9_./-]+$/u;
const NON_BLOCKING = new Set(['success', 'neutral', 'skipped']);

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJson(path: string): unknown {
  const stats = statSync(path);
  if (!stats.isFile() || stats.size > MAX_BYTES) throw new Error(`${path} 无效或过大`);
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

export function parsePr(raw: unknown): PrMeta {
  if (!isObject(raw)) throw new Error('PR 元数据必须是对象');
  const number = raw.number;
  const head = isObject(raw.head) ? raw.head.sha : undefined;
  const base = isObject(raw.base) ? raw.base.sha : undefined;
  const baseRef = isObject(raw.base) ? raw.base.ref : undefined;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) throw new Error('PR 编号无效');
  if (typeof head !== 'string' || !SHA.test(head) || typeof base !== 'string' || !SHA.test(base)) throw new Error('PR head/base 无效');
  if (typeof baseRef !== 'string' || !BRANCH.test(baseRef)) throw new Error('PR base ref 无效');
  if (typeof raw.state !== 'string') throw new Error('PR 状态无效');
  return {
    number,
    state: raw.state,
    draft: raw.draft === true,
    head,
    base,
    baseRef,
    autoMerge: raw.auto_merge !== null && raw.auto_merge !== undefined,
  };
}

function parseReport(raw: unknown): BodyReport {
  if (!isObject(raw) || raw.schema_version !== 'dsh-reach.pr-review/v1') throw new Error('PR 正文报告无效');
  if (!isObject(raw.trusted_base) || !isObject(raw.actual)) throw new Error('PR 正文报告结构无效');
  return raw as unknown as BodyReport;
}

export function parseRuns(raw: unknown): CheckRun[] {
  const pages = Array.isArray(raw) ? raw : [];
  const runs: CheckRun[] = [];
  for (const page of pages) {
    if (!isObject(page) || !Array.isArray(page.check_runs)) throw new Error('check-runs 响应结构无效');
    for (const run of page.check_runs) {
      if (!isObject(run) || typeof run.id !== 'number' || typeof run.name !== 'string' || typeof run.status !== 'string')
        throw new Error('check-run 条目无效');
      const app = isObject(run.app) ? run.app : undefined;
      runs.push({
        id: run.id,
        name: run.name,
        status: run.status,
        conclusion: typeof run.conclusion === 'string' ? run.conclusion : null,
        appId: typeof app?.id === 'number' ? app.id : null,
        appSlug: typeof app?.slug === 'string' ? app.slug : null,
      });
    }
  }
  return runs;
}

export function classifyRuns(runs: readonly CheckRun[]): { states: { name: string; state: CheckState }[]; blockers: string[] } {
  const latest = new Map<string, CheckRun>();
  for (const run of runs) {
    if (run.appId !== ACTIONS_APP_ID || run.appSlug !== 'github-actions' || run.name === SELF_CHECK) continue;
    const previous = latest.get(run.name);
    if (previous === undefined || run.id > previous.id) latest.set(run.name, run);
  }
  const states: { name: string; state: CheckState }[] = [];
  const blockers: string[] = [];
  for (const name of REQUIRED_CHECKS) {
    const run = latest.get(name);
    let state: CheckState = 'missing';
    if (run !== undefined) {
      if (run.status !== 'completed') state = 'pending';
      else if (run.conclusion === 'success') state = 'success';
      else if (run.conclusion === 'neutral' || run.conclusion === 'skipped') state = run.conclusion;
      else state = 'failed';
    }
    states.push({ name, state });
    if (state !== 'success') blockers.push(`required-check-${name}-${state}`);
  }
  for (const [name, run] of latest) {
    if (REQUIRED.has(name)) continue;
    const conclusion = run.conclusion;
    const state: CheckState =
      run.status !== 'completed' ? 'pending' : conclusion !== null && NON_BLOCKING.has(conclusion) ? (conclusion as CheckState) : 'failed';
    states.push({ name, state });
    if (state === 'pending' || state === 'failed') blockers.push(`other-check-${state}`);
  }
  return { states: states.sort((left, right) => left.name.localeCompare(right.name)), blockers };
}

async function gitHead(repo: string): Promise<string> {
  const result = await runReviewProcess('git', ['-C', repo, 'rev-parse', 'HEAD'], 30_000);
  if (result.error !== undefined) throw result.error;
  if (result.timedOut || result.overflow || result.status !== 0) throw new Error('无法校验可信检出');
  return result.stdout.trim();
}

function blocked(prNumber: number | null, head: string | null, base: string, blockers: readonly string[]): GateReport {
  return {
    schema_version: 'dsh-reach.merge-readiness/v1',
    eligible_for_manual_confirmation: false,
    automatic_merge_enabled: false,
    manual_confirmation_required: true,
    pr_number: prNumber,
    head,
    base,
    trusted_green_zone: false,
    body_requires_manual_review: true,
    checks: REQUIRED_CHECKS.map((name) => ({ name, state: 'missing' as const })),
    blockers: [...new Set(blockers)].sort(),
    merge_method: 'squash',
    authorization_source: 'deterministic-policy-and-checks-only',
  };
}

function usage(): string {
  return [
    '用法：',
    '  node scripts/pr-review/merge-gate.ts --repo <可信检出> --trusted-base <SHA> --expected-head <SHA> --pr-json <实时 PR> --report <正文报告> --checks-json <check-runs> [--output <报告>] [--github-output <路径>]',
    '',
    '本入口只读，始终不执行合并或启用原生自动合并。报告仅说明确定性绿区与检查是否满足人工确认条件；符合时由维护者人工执行 gh pr merge <编号> --squash --match-head-commit <报告 head>。',
  ].join('\n');
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: false,
    options: {
      repo: { type: 'string', default: process.cwd() },
      'trusted-base': { type: 'string' },
      'expected-head': { type: 'string' },
      'pr-json': { type: 'string' },
      report: { type: 'string' },
      'checks-json': { type: 'string' },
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
  const trustedBase = values['trusted-base'] ?? '';
  const expectedHead = values['expected-head'] ?? '';
  if (!SHA.test(trustedBase) || !SHA.test(expectedHead)) throw new Error('--trusted-base 与 --expected-head 必须是完整 40 位 SHA');
  if (values['pr-json'] === undefined || values.report === undefined || values['checks-json'] === undefined)
    throw new Error('需要 --pr-json、--report 与 --checks-json');
  let pr: PrMeta | undefined;
  let result: GateReport;
  try {
    pr = parsePr(readJson(values['pr-json']));
    const report = parseReport(readJson(values.report));
    const checkRuns = classifyRuns(parseRuns(readJson(values['checks-json'])));
    const checkoutHead = await gitHead(resolve(values.repo));
    const blockers = [...checkRuns.blockers];
    if (checkoutHead !== trustedBase) blockers.push('trusted-checkout-head-mismatch');
    if (expectedHead !== pr.head) blockers.push('event-head-not-current');
    if (report.trusted_base.expected !== trustedBase || report.trusted_base.repo_head !== trustedBase || !report.trusted_base.verified)
      blockers.push('trusted-base-unverified');
    if (
      report.actual.number !== pr.number ||
      report.actual.head !== pr.head ||
      report.actual.base !== trustedBase ||
      pr.base !== trustedBase
    )
      blockers.push('current-metadata-mismatch');
    if (report.actual.state !== pr.state || report.actual.draft !== pr.draft) blockers.push('current-state-mismatch');
    if (pr.baseRef !== 'main') blockers.push('base-ref-not-main');
    if (report.decision !== 'GREEN_POLICY' || !report.trusted_green_zone) blockers.push('trusted-green-policy-required');
    if (report.body_requires_manual_review) blockers.push('body-or-manual-review-blocked');
    if (pr.state !== 'open') blockers.push(`pr-state-${pr.state}`);
    if (pr.draft) blockers.push('pr-draft');
    if (pr.autoMerge) blockers.push('native-auto-merge-present');
    const ready = blockers.length === 0;
    result = {
      schema_version: 'dsh-reach.merge-readiness/v1',
      eligible_for_manual_confirmation: ready,
      automatic_merge_enabled: false,
      manual_confirmation_required: true,
      pr_number: pr.number,
      head: pr.head,
      base: trustedBase,
      trusted_green_zone: report.trusted_green_zone,
      body_requires_manual_review: report.body_requires_manual_review,
      checks: checkRuns.states,
      blockers: [...new Set(blockers)].sort(),
      merge_method: 'squash',
      authorization_source: 'deterministic-policy-and-checks-only',
    };
  } catch (error) {
    result = blocked(pr?.number ?? null, pr?.head ?? null, trustedBase, [error instanceof Error ? error.message : 'invalid input']);
  }
  if (values.output !== undefined) {
    mkdirSync(dirname(resolve(values.output)), { recursive: true });
    writeFileSync(resolve(values.output), JSON.stringify(result, null, 2) + '\n', 'utf8');
  }
  if (values['github-output'] !== undefined) {
    appendFileSync(
      values['github-output'],
      [`eligible_for_manual_confirmation=${result.eligible_for_manual_confirmation}`, `automatic_merge_enabled=false`, ''].join('\n'),
      'utf8',
    );
  }
  console.log(JSON.stringify(result, null, 2));
}

await main();
