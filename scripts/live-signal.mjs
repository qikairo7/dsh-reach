#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAILURE_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);
const SKIP_MARKER = /case\(s\) skipped for a missing key/u;
const WINDOW_DAYS = 14;
const DAY_MS = 86_400_000;
const TITLES = {
  'run-failed': '联调告警：Live E2E 最近一次运行失败',
  'key-skipped': '联调告警：Live E2E 因缺 Key 跳过用例',
  stale: '联调告警：Live E2E 超过 14 天没有运行记录',
};
const ADVICE = {
  'run-failed': '去运行页面看失败用例，修好后下一次运行成功即可，这条议题可以关掉。',
  'key-skipped': '补上仓库密钥 TAVILY_API_KEY，或确认这个用例长期不跑而改写任务单；在那之前每次跳过都会更新这条议题。',
  stale: 'e2e-live.yml 的定时触发可能被关掉或日程失效了：确认它仍在每周三 04:00 UTC 跑，或手动触发一次。',
};

function optionOf(argv, name, fallback = null) {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  if (value === undefined) throw new Error(`${name} needs a value`);
  return value;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function readTextOrNull(path) {
  if (path === null || path === '' || !existsSync(path)) return null;
  return readFileSync(path, 'utf8');
}

export function normalizeRuns(payload) {
  const runs = Array.isArray(payload) ? payload : (payload?.workflow_runs ?? []);
  return runs
    .filter((run) => typeof run?.created_at === 'string')
    .map((run) => ({ id: run.id, conclusion: run.conclusion ?? null, createdAt: Date.parse(run.created_at), url: run.html_url ?? null }))
    .filter((run) => Number.isFinite(run.createdAt))
    .sort((one, other) => other.createdAt - one.createdAt);
}

function withinWindow(now, run) {
  return now - run.createdAt <= WINDOW_DAYS * DAY_MS;
}

export function decisionOf({ trigger, runs, conclusion, log, now, eventRun = null }) {
  const normalized = normalizeRuns(runs);
  const latest = eventRun ?? normalized.find((run) => withinWindow(now, run)) ?? null;
  const newest = eventRun ?? normalized[0] ?? null;
  if (trigger === 'workflow_run') {
    if (typeof conclusion === 'string' && FAILURE_CONCLUSIONS.has(conclusion)) return { reason: 'run-failed', run: newest };
    if (typeof log === 'string' && SKIP_MARKER.test(log)) return { reason: 'key-skipped', run: newest };
    return { reason: null, run: newest };
  }
  if (latest === null) return { reason: 'stale', run: newest };
  return { reason: null, run: newest };
}

export function planOf(input, issues, trigger) {
  const decision = decisionOf(input);
  if (decision.reason === null) return { action: 'none', reason: null, issue: null, title: '', body: '' };
  const title = TITLES[decision.reason];
  const existing = issues.find((issue) => issue.title === title) ?? null;
  const run = decision.run;
  const lines = [
    `原因：${title.replace('联调告警：', '')}。`,
    `触发：${trigger === 'workflow_run' ? '02. Live E2E 跑完后' : '每日巡检'}`,
    `检查时间：${new Date(input.now).toISOString()}`,
    run === null ? '运行记录：最近 14 天内没有' : `运行记录：${run.url ?? '没有链接'}（结论 ${run.conclusion ?? '未知'}）`,
  ];
  if (decision.reason === 'key-skipped') lines.push('日志里的那行：`case(s) skipped for a missing key`');
  if (existing !== null) lines.push('这条议题之前开过，这次只追加，不新开。');
  lines.push('', ADVICE[decision.reason]);
  return {
    action: existing === null ? 'open' : 'comment',
    reason: decision.reason,
    issue: existing?.number ?? null,
    title,
    body: lines.join('\n'),
  };
}

function selfTest() {
  const now = Date.parse('2026-12-08T00:00:00Z');
  const recent = { id: 11, conclusion: 'failure', created_at: '2026-12-07T04:00:00Z', html_url: 'https://example.invalid/run/11' };
  const older = { id: 10, conclusion: 'success', created_at: '2026-11-01T04:00:00Z', html_url: 'https://example.invalid/run/10' };
  const cases = [
    ['a failed run', { trigger: 'workflow_run', runs: [recent], conclusion: 'failure', log: null, now }, [], 'open', 'run-failed'],
    [
      'a failure the runs list has not indexed yet',
      {
        trigger: 'workflow_run',
        runs: [],
        conclusion: 'failure',
        log: null,
        now,
        eventRun: { id: 12, conclusion: 'failure', createdAt: now, url: 'https://example.invalid/run/12' },
      },
      [],
      'open',
      'run-failed',
    ],
    [
      'a green run that skipped a keyed case',
      {
        trigger: 'workflow_run',
        runs: [{ ...recent, conclusion: 'success' }],
        conclusion: 'success',
        log: 'PASS web-search\nSKIP tavily-keyed (needs TAVILY_API_KEY)\ne2e live: 1 case(s) skipped for a missing key\n',
        now,
      },
      [],
      'open',
      'key-skipped',
    ],
    ['no run in 14 days', { trigger: 'schedule', runs: [older], conclusion: '', log: null, now }, [], 'open', 'stale'],
    ['no run at all', { trigger: 'schedule', runs: [], conclusion: '', log: null, now }, [], 'open', 'stale'],
    [
      'a green run without a skip',
      { trigger: 'workflow_run', runs: [{ ...recent, conclusion: 'success' }], conclusion: 'success', log: 'PASS web-search\n', now },
      [],
      'none',
      null,
    ],
    ['a cancelled run', { trigger: 'workflow_run', runs: [recent], conclusion: 'cancelled', log: null, now }, [], 'none', null],
    [
      'a repeated failure with the issue already open',
      { trigger: 'workflow_run', runs: [recent], conclusion: 'failure', log: null, now },
      [{ number: 77, title: TITLES['run-failed'] }],
      'comment',
      'run-failed',
    ],
  ];
  let passed = 0;
  for (const [label, input, issues, action, reason] of cases) {
    const plan = planOf(input, issues, input.trigger);
    if (plan.action !== action || plan.reason !== reason || (plan.action === 'comment' && plan.issue !== 77)) {
      throw new Error(`${label}: expected ${action}/${reason}, got ${plan.action}/${plan.reason} (issue ${plan.issue})`);
    }
    passed += 1;
    console.log(
      `ok: ${label} -> ${plan.action}${plan.reason === null ? '' : ` (${plan.reason})`}${plan.issue === null ? '' : ` on #${plan.issue}`}`,
    );
  }
  console.log(`live signal: ${passed}/${cases.length} decision(s) hold`);
}

function writeOutputs(out, plan) {
  if (out === null) return;
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'body.md'), `${plan.body}\n`, 'utf8');
  writeFileSync(join(out, 'title.txt'), `${plan.title}\n`, 'utf8');
}

function main(argv) {
  if (argv.includes('--self-test')) {
    selfTest();
    return;
  }
  const trigger = optionOf(argv, '--trigger', 'schedule');
  const runsPath = optionOf(argv, '--runs');
  if (runsPath === null) throw new Error('--runs is required');
  const issuesPath = optionOf(argv, '--issues');
  const issues = issuesPath === null ? [] : readJson(issuesPath);
  const nowText = optionOf(argv, '--now');
  const now = nowText === null ? Date.now() : Date.parse(nowText);
  if (!Number.isFinite(now)) throw new Error(`--now is not a date: ${nowText}`);
  const runUrl = optionOf(argv, '--run-url', null);
  const plan = planOf(
    {
      trigger,
      runs: readJson(runsPath),
      conclusion: optionOf(argv, '--conclusion', null),
      log: readTextOrNull(optionOf(argv, '--log')),
      now,
      eventRun:
        runUrl === null || runUrl === ''
          ? null
          : { id: null, conclusion: optionOf(argv, '--conclusion', null), createdAt: now, url: runUrl },
    },
    Array.isArray(issues) ? issues : [],
    trigger,
  );
  writeOutputs(optionOf(argv, '--out'), plan);
  console.log(`action=${plan.action}`);
  console.log(`reason=${plan.reason ?? 'none'}`);
  console.log(`issue=${plan.issue ?? ''}`);
  console.error(`live signal: ${plan.action}${plan.reason === null ? '' : ` (${plan.reason})`}`);
}

const entry = process.argv[1] === undefined ? null : resolve(process.argv[1]);
if (entry !== null && entry === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
