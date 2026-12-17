type Repository = {
  id: number;
  full_name: string;
};

type PullLink = {
  number?: number;
  head?: {
    sha?: string;
    repo?: Repository;
  };
  base?: {
    repo?: Repository;
  };
};

type WorkflowRun = {
  id: number;
  run_attempt: number;
  head_sha: string;
  status: string;
  event: string;
  path: string;
  conclusion?: string | null;
  repository: Repository;
  head_repository: Repository;
  pull_requests?: PullLink[];
};

type JobStep = {
  name: string;
  status?: string;
  conclusion?: string | null;
  started_at?: string;
  completed_at?: string;
};

type Job = {
  name?: string;
  run_id: number;
  run_attempt: number;
  head_sha: string;
  status: string;
  conclusion?: string | null;
  steps?: JobStep[];
};

type EventPayload = {
  workflow_run: WorkflowRun;
  repository: Repository;
};

type JobsResponse = {
  jobs: Job[];
  total_count: number;
};

type WorkflowRunsResponse = {
  workflow_runs: WorkflowRun[];
  total_count: number;
};

type PullRequest = {
  number?: number;
  state?: string;
  base?: {
    repo?: Repository;
  };
  head?: {
    repo?: Repository;
    sha?: string;
  };
};

const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
const { readFileSync } = require('node:fs') as typeof import('node:fs');
const { GITHUB_EVENT_PATH, GITHUB_REPOSITORY: repo, GITHUB_SERVER_URL: server } = process.env as Record<string, string>;
const { workflow_run: run, repository } = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8')) as EventPayload;
const { id, run_attempt: attempt, head_sha: sha } = run;
const number = run.pull_requests?.[0]?.number;
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const skip = (): never => process.exit(0);
const matches = (candidate: WorkflowRun | undefined): candidate is WorkflowRun => {
  const link = candidate?.pull_requests?.[0];
  return (
    candidate?.id === id &&
    candidate.run_attempt === attempt &&
    candidate.status === 'completed' &&
    candidate.event === 'pull_request' &&
    candidate.path === '.github/workflows/check.yml' &&
    candidate.repository?.full_name === repo &&
    candidate.head_repository?.full_name === repo &&
    candidate.head_sha === sha &&
    candidate.pull_requests?.length === 1 &&
    link?.number === number &&
    link!.head?.sha === sha &&
    link!.head.repo?.id === repository.id &&
    link!.base?.repo?.id === repository.id
  );
};
if (
  !positive(id) ||
  !positive(attempt) ||
  !positive(number) ||
  !positive(repository.id) ||
  repository.full_name !== repo ||
  !/^[0-9a-f]{40}$/.test(sha) ||
  !matches(run)
)
  skip();

function api(path: string): unknown;
function api(path: string, payload: unknown): void;
function api(path: string, payload?: unknown): unknown {
  const args = ['api', '-H', 'X-GitHub-Api-Version: 2026-03-10', `repos/${repo}/${path}`];
  if (payload) args.push('--method', 'PUT', '--input', '-', '--silent');
  const output = execFileSync('gh', args, { input: JSON.stringify(payload), encoding: 'utf8', stdio: 'pipe' });
  if (!payload) return JSON.parse(output);
}

const { jobs, total_count } = api(`actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`) as JobsResponse;
if (total_count > 100) throw 'Jobs API total_count exceeds the 100-job page limit';
if (!(jobs instanceof Array) || jobs.length !== total_count || jobs.some((job) => !job?.name)) throw 'Incomplete jobs API response';
const checks = jobs.filter((job) => job.name === 'check');
if (checks.length !== 1) skip();
const [job] = checks;
if (job.run_id !== id || job.run_attempt !== attempt || job.head_sha !== sha || job.status !== 'completed') skip();
if (
  !run.conclusion ||
  !job.conclusion ||
  !(job.steps instanceof Array) ||
  !job.steps.length ||
  job.steps.some((step) => !step?.name || !step.conclusion)
)
  throw 'Incomplete check results';

const steps = [
  'Check commit messages and PR title',
  'Check AEL contracts',
  'Vet AEL specification',
  'Check Lean proof',
  'Run pnpm check',
  'Run pnpm e2e',
  'Audit contracts',
  'Preview the release plan',
  'Generate the release preview',
];
const labels = new Map<string | null | undefined, string>([
  ['success', '通过'],
  ['failure', '失败'],
  ['skipped', '跳过'],
  ['cancelled', '取消'],
  ['timed_out', '超时'],
]);
function replayCounts(): string {
  const replays = job.steps!.filter((step) => step.name === 'Run pnpm e2e');
  const summaries = job.steps!.filter((step) => typeof step.name === 'string' && /^E2E summary/u.test(step.name));
  if (replays.length !== 1 || summaries.length !== 1) return '未知';
  const [replay] = replays;
  const [summary] = summaries;
  if (
    replay.status !== 'completed' ||
    summary.status !== 'completed' ||
    summary.conclusion !== 'success' ||
    !job.steps!.some((step, index) => step === replay && job.steps![index + 1] === summary)
  )
    return '未知';
  const counts = /^E2E summary (0|[1-9]\d{0,4})\/([1-9]\d{0,4})\/([1-9]\d{0,4})$/u.exec(summary.name);
  if (!counts) return '未知';
  const passed = +counts[1];
  const executed = +counts[2];
  const selected = +counts[3];
  if (passed > executed || executed > selected || selected > 10000) return '未知';
  const success = replay.conclusion === 'success' && passed === selected;
  const failure = replay.conclusion === 'failure' && passed < executed && job.conclusion === 'failure' && run.conclusion === 'failure';
  if (!success && !failure) return '未知';
  return `通过 ${passed} 项，执行 ${executed} 项，选中 ${selected} 项`;
}
function duration(step: JobStep | undefined): string {
  if (!step || step.conclusion === 'skipped') return '—';
  const timestamp = (value: unknown): number =>
    typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(value) ? Date.parse(value) : NaN;
  const elapsed = timestamp(step.completed_at) - timestamp(step.started_at);
  return elapsed >= 0 ? `${elapsed / 1000} 秒` : '—';
}
const body = [
  '## 01. Checks',
  '',
  `[查看第 ${attempt} 次运行](${server}/${repo}/actions/runs/${id}/attempts/${attempt}) · ${labels.get(run.conclusion) ?? '未知'}`,
  '',
  `离线测试（PR 自报） · ${replayCounts()}`,
  '',
  '| 检查步骤 | 结果 | 耗时 |',
  '| --- | --- | --- |',
  ...steps.map((name) => {
    const found = job.steps!.filter((step) => step.name === name);
    const step = found.length === 1 ? found[0] : undefined;
    const result = labels.get(step?.conclusion) ?? (found.length ? '未知' : '缺失');
    return `| ${name} | ${result} | ${duration(step)} |`;
  }),
  '',
  '报告仅记录本次检查结果，不授予合并或发布权限。',
].join('\n');

const runs = api(`actions/workflows/check.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`) as WorkflowRunsResponse;
if (runs.total_count > 100) throw 'Runs API total_count exceeds the 100-run page limit';
if (
  !(runs.workflow_runs instanceof Array) ||
  runs.workflow_runs.length !== runs.total_count ||
  runs.workflow_runs.some(
    (item) => !positive(item?.id) || !(item.pull_requests instanceof Array) || item.pull_requests.some((pr) => !positive(pr?.number)),
  )
)
  throw 'Incomplete workflow runs API response';
const latest = runs.workflow_runs
  .filter((item) => !item.pull_requests!.length || item.pull_requests!.some((pr) => pr.number === number))
  .sort((left, right) => right.id - left.id)[0];
if (!matches(latest) || latest.conclusion !== run.conclusion) skip();
const pr = api(`pulls/${number}`) as PullRequest;
if (
  pr.number !== number ||
  pr.state !== 'open' ||
  pr.base?.repo?.full_name !== repo ||
  pr.head?.repo?.full_name !== repo ||
  pr.head!.sha !== sha
)
  skip();
api(`pulls/${number}/artifacts/checks`, { type: 'generic', body, commit_oid: pr.head!.sha });
