type Repository = {
  id: number;
  full_name: string;
};

type PullLink = {
  number: number;
  headSha: string;
  headRepoId: number;
  baseSha: string;
  baseRepoId: number;
};

type WorkflowRun = {
  id: number;
  attempt: number;
  headSha: string;
  status: string;
  event: string;
  path: string;
  conclusion: string | null;
  repository: Repository;
  headRepository: Repository;
  links: PullLink[];
};

type PullState = {
  title: string;
  body: string;
  target: string;
  baseSha: string;
  changed: number;
};

type JobStep = {
  name: string;
  status?: string;
  conclusion: string;
  started_at?: string;
  completed_at?: string;
};

type PullFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
  previous_filename?: string;
};

type RenderInput = {
  title: string;
  body: string;
  target: string;
  checks: string;
  conclusion: string;
  repo: string;
  number: number;
  sha: string;
  base: string;
  files: PullFile[];
  total: number;
  runId: number;
  attempt: number;
};

type PageKey = 'visual' | 'behavior' | 'tour' | 'collision';
type RenderResult = Partial<Record<PageKey, string>> & {
  summary: string;
  bindVolume?: (key: PageKey, index: number, id: number) => void;
  parts: { key: PageKey; index: number; body: string }[];
};
type Renderer = (
  input: RenderInput,
  read: (path: string) => unknown,
  wait: undefined,
  peers: never[],
  smoke: typeof uiSmokeStatus,
) => RenderResult;

const childProcess: typeof import('node:child_process') = require('node:child_process');
const fileSystem: typeof import('node:fs') = require('node:fs');
const env = process.env;
const eventPath = env.GITHUB_EVENT_PATH;
const repo = env.GITHUB_REPOSITORY;
const server = env.GITHUB_SERVER_URL;
const runnerTemp = env.RUNNER_TEMP;
if (env.PR_ARTIFACTS_RENDERER === undefined || env.PR_ARTIFACTS_RENDERER_2 === undefined) throw 'Missing renderer';
const rendererSource = env.PR_ARTIFACTS_RENDERER + env.PR_ARTIFACTS_RENDERER_2;
if (!eventPath || !repo || !server || !runnerTemp || !rendererSource) throw 'Missing workflow environment';
const rendererFile = `${runnerTemp}/pr-artifacts-renderer-${process.pid}.cjs`;
fileSystem.writeFileSync(rendererFile, rendererSource, 'utf8');
const rendererModule: { render?: Renderer } = require(rendererFile);
if (typeof rendererModule.render !== 'function') throw 'Invalid native renderer';
const render = rendererModule.render;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const commit = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
function skip(): never {
  return process.exit(0);
}

function readRepository(value: unknown): Repository | undefined {
  if (!isRecord(value) || !positive(value.id) || typeof value.full_name !== 'string' || !value.full_name) return;
  return { id: value.id, full_name: value.full_name };
}

function readRepoId(value: unknown): number | undefined {
  if (!isRecord(value) || !isRecord(value.repo)) return;
  return positive(value.repo.id) ? value.repo.id : undefined;
}

function readLink(value: unknown): PullLink | undefined {
  if (!isRecord(value) || !positive(value.number) || !isRecord(value.head) || !isRecord(value.base)) return;
  const headRepoId = readRepoId(value.head);
  const baseRepoId = readRepoId(value.base);
  if (!commit(value.head.sha) || !commit(value.base.sha) || headRepoId === undefined || baseRepoId === undefined) return;
  return {
    number: value.number,
    headSha: value.head.sha,
    headRepoId,
    baseSha: value.base.sha,
    baseRepoId,
  };
}

function readRun(value: unknown): WorkflowRun | undefined {
  if (
    !isRecord(value) ||
    !positive(value.id) ||
    !positive(value.run_attempt) ||
    !commit(value.head_sha) ||
    typeof value.status !== 'string' ||
    typeof value.event !== 'string' ||
    typeof value.path !== 'string'
  )
    return;
  const repository = readRepository(value.repository);
  const headRepository = readRepository(value.head_repository);
  if (!repository || !headRepository) return;
  const conclusion = typeof value.conclusion === 'string' ? value.conclusion : null;
  const rawLinks = value.pull_requests;
  const links: PullLink[] = [];
  if (Array.isArray(rawLinks)) {
    for (const raw of rawLinks) {
      const link = readLink(raw);
      if (!link) return;
      links.push(link);
    }
  } else if (rawLinks !== null) return;
  return {
    id: value.id,
    attempt: value.run_attempt,
    headSha: value.head_sha,
    status: value.status,
    event: value.event,
    path: value.path,
    conclusion,
    repository,
    headRepository,
    links,
  };
}

const parsedEvent: unknown = JSON.parse(fileSystem.readFileSync(eventPath, 'utf8'));
if (!isRecord(parsedEvent)) throw 'Incomplete event payload';
const eventRepository = readRepository(parsedEvent.repository);
const eventRun = readRun(parsedEvent.workflow_run);
if (!eventRepository || eventRepository.full_name !== repo || !eventRun || eventRun.links.length !== 1) skip();
const repositoryId = eventRepository.id;
const expectedLink = eventRun.links[0];
const id = eventRun.id;
const attempt = eventRun.attempt;
const sha = eventRun.headSha;
const number = expectedLink.number;
if (expectedLink.headSha !== sha) skip();
if (!positive(eventRepository.id) || !positive(number) || !commit(expectedLink.baseSha)) skip();

function sameLink(left: PullLink, right: PullLink): boolean {
  return (
    left.number === right.number &&
    left.headSha === right.headSha &&
    left.headRepoId === right.headRepoId &&
    left.baseSha === right.baseSha &&
    left.baseRepoId === right.baseRepoId
  );
}

function matches(candidate: WorkflowRun | undefined): candidate is WorkflowRun {
  if (!candidate) return false;
  return (
    candidate.id === id &&
    candidate.attempt === attempt &&
    candidate.status === 'completed' &&
    candidate.event === 'pull_request' &&
    candidate.path === '.github/workflows/check.yml' &&
    candidate.repository.full_name === repo &&
    candidate.headRepository.full_name === repo &&
    candidate.headSha === sha &&
    candidate.links.length === 1 &&
    sameLink(candidate.links[0], expectedLink)
  );
}

if (eventRun.repository.full_name !== repo || eventRun.headRepository.full_name !== repo) skip();
if (eventRun.event !== 'pull_request' || eventRun.path !== '.github/workflows/check.yml') skip();
if (expectedLink.headRepoId !== eventRepository.id || expectedLink.baseRepoId !== eventRepository.id) skip();
if (!matches(eventRun)) skip();

function api(path: string, payload?: unknown): unknown {
  const args = ['api', '-H', 'X-GitHub-Api-Version: 2026-03-10', `repos/${repo}/${path}`];
  if (payload !== undefined) args.push('--method', 'PUT', '--input', '-', '--jq', '.number');
  const input = payload === undefined ? undefined : JSON.stringify(payload);
  const output = childProcess.execFileSync('gh', args, {
    input,
    encoding: 'utf8',
    stdio: 'pipe',
    maxBuffer: 144 * 1024 * 1024,
  });
  const parsed: unknown = JSON.parse(output);
  return parsed;
}

function records(kind: 'jobs' | 'ui' | 'checks') {
  const items: unknown[] = [];
  const seen = new Map<number, boolean>();
  const totals: number[] = [];
  for (let page = 1; ; page++) {
    const suffix = page === 1 ? '' : '&page=' + page;
    const response =
      kind === 'jobs'
        ? api(`actions/runs/${id}/attempts/${attempt}/jobs?per_page=100${suffix}`)
        : kind === 'ui'
          ? api(`actions/workflows/ui-smoke.yml/runs?event=pull_request&head_sha=${sha}&per_page=100${suffix}`)
          : api(`actions/workflows/check.yml/runs?event=pull_request&head_sha=${sha}&per_page=100${suffix}`);
    if (!isRecord(response) || !nonnegative(response.total_count)) throw 'Incomplete GitHub response';
    const rows: unknown = kind === 'jobs' ? response.jobs : response.workflow_runs;
    if (page === 1) totals.push(response.total_count);
    const total = totals[0];
    if (response.total_count !== total || !Array.isArray(rows) || rows.length !== Math.min(100, total - items.length))
      throw 'Incomplete GitHub page';
    for (const item of rows) {
      if (total > 100) {
        if (!isRecord(item) || !positive(item.id) || seen.has(item.id)) throw 'Incomplete or repeated GitHub page';
        seen.set(item.id, true);
      }
      items.push(item);
    }
    if (items.length === total) return items;
  }
}

if (eventRun.conclusion === 'cancelled') skip();
const jobs: Record<string, unknown>[] = [];
for (const rawJob of records('jobs')) {
  if (!isRecord(rawJob) || typeof rawJob.name !== 'string' || !rawJob.name) throw 'Incomplete jobs API response';
  jobs.push(rawJob);
}
const checks = jobs.filter((job) => job.name === 'check');
if (checks.length !== 1) skip();
const job = checks[0];
if (job.run_id !== id || job.run_attempt !== attempt || job.head_sha !== sha || job.status !== 'completed') skip();
if (
  typeof eventRun.conclusion !== 'string' ||
  !eventRun.conclusion ||
  typeof job.conclusion !== 'string' ||
  !job.conclusion ||
  !Array.isArray(job.steps) ||
  !job.steps.length
)
  throw 'Incomplete check results';
const steps: JobStep[] = [];
for (const rawStep of job.steps) {
  if (
    !isRecord(rawStep) ||
    typeof rawStep.name !== 'string' ||
    !rawStep.name ||
    typeof rawStep.conclusion !== 'string' ||
    !rawStep.conclusion
  )
    throw 'Incomplete check results';
  steps.push({
    name: rawStep.name,
    status: typeof rawStep.status === 'string' ? rawStep.status : undefined,
    conclusion: rawStep.conclusion,
    started_at: typeof rawStep.started_at === 'string' ? rawStep.started_at : undefined,
    completed_at: typeof rawStep.completed_at === 'string' ? rawStep.completed_at : undefined,
  });
}
const runConclusion = eventRun.conclusion;
const jobConclusion = job.conclusion;

const expectedSteps = [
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
  const replays = steps.filter((step) => step.name === 'Run pnpm e2e');
  const summaries = steps.filter((step) => /^E2E summary/u.test(step.name));
  if (replays.length !== 1 || summaries.length !== 1) return '未知';
  const replay = replays[0];
  const summary = summaries[0];
  if (
    replay.status !== 'completed' ||
    summary.status !== 'completed' ||
    summary.conclusion !== 'success' ||
    !steps.some((step, index) => step === replay && steps[index + 1] === summary)
  )
    return '未知';
  const counts = /^E2E summary (0|[1-9]\d{0,4})\/([1-9]\d{0,4})\/([1-9]\d{0,4})$/u.exec(summary.name);
  if (!counts) return '未知';
  const passed = +counts[1];
  const executed = +counts[2];
  const selected = +counts[3];
  if (passed > executed || executed > selected || selected > 10000) return '未知';
  const success = replay.conclusion === 'success' && passed === selected;
  const failure = replay.conclusion === 'failure' && passed < executed && jobConclusion === 'failure' && runConclusion === 'failure';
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
function uiSmokeStatus(): { label: string; link: string } {
  const candidates: WorkflowRun[] = [];
  for (const rawRun of records('ui')) {
    const candidate = readRun(rawRun);
    if (!candidate) throw 'Incomplete UI Smoke runs API response';
    if (
      candidate.event === 'pull_request' &&
      candidate.path === '.github/workflows/ui-smoke.yml' &&
      candidate.headSha === sha &&
      candidate.repository.id === repositoryId &&
      candidate.repository.full_name === repo &&
      candidate.headRepository.id === repositoryId &&
      candidate.headRepository.full_name === repo &&
      candidate.links.length === 1 &&
      sameLink(candidate.links[0], expectedLink)
    )
      candidates.push(candidate);
  }
  if (!candidates.length) return { label: '待定（尚未创建）', link: `${server}/${repo}/commit/${sha}/checks` };
  candidates.sort((left, right) => right.id - left.id || right.attempt - left.attempt);
  const uiSmoke = candidates[0];
  const link = `${server}/${repo}/actions/runs/${uiSmoke.id}/attempts/${uiSmoke.attempt}`;
  if (uiSmoke.status !== 'completed') {
    const label =
      uiSmoke.status === 'in_progress'
        ? '待定（进行中）'
        : ['queued', 'requested', 'waiting', 'pending'].includes(uiSmoke.status)
          ? '待定（排队中）'
          : '待定';
    return { label, link };
  }
  return { label: labels.get(uiSmoke.conclusion) ?? '未知', link };
}
const body = [
  '## 01. Checks',
  '',
  `[查看第 ${attempt} 次运行](${server}/${repo}/actions/runs/${id}/attempts/${attempt}) · ${labels.get(runConclusion) ?? '未知'}`,
  '',
  `离线测试（PR 自报） · ${replayCounts()}`,
  '',
  '| 检查步骤 | 结果 | 耗时 |',
  '| --- | --- | --- |',
  ...expectedSteps.map((name) => {
    const found = steps.filter((step) => step.name === name);
    const step = found.length === 1 ? found[0] : undefined;
    const result = labels.get(step?.conclusion) ?? (found.length ? '未知' : '缺失');
    return `| ${name} | ${result} | ${duration(step)} |`;
  }),
  '',
  '报告仅记录本次检查结果，不授予合并或发布权限。',
].join('\n');

function verifyCurrent(): PullState {
  const workflowRuns: WorkflowRun[] = [];
  for (const rawRun of records('checks')) {
    const parsedRun = readRun(rawRun);
    if (!parsedRun) throw 'Incomplete workflow runs API response';
    workflowRuns.push(parsedRun);
  }
  const latest = workflowRuns
    .filter((candidate) => !candidate.links.length || candidate.links.some((link) => link.number === number))
    .sort((left, right) => right.id - left.id || right.attempt - left.attempt)[0];
  if (!latest || !matches(latest) || latest.conclusion !== runConclusion) skip();
  const prValue = api(`pulls/${number}`);
  if (!isRecord(prValue) || prValue.number !== number || prValue.state !== 'open') skip();
  if (!isRecord(prValue.base) || !isRecord(prValue.head)) skip();
  const baseRepo = readRepository(prValue.base.repo);
  const headRepo = readRepository(prValue.head.repo);
  if (
    !baseRepo ||
    !headRepo ||
    baseRepo.full_name !== repo ||
    headRepo.full_name !== repo ||
    baseRepo.id !== repositoryId ||
    headRepo.id !== repositoryId ||
    !commit(prValue.base.sha) ||
    prValue.base.sha !== expectedLink.baseSha ||
    !commit(prValue.head.sha) ||
    prValue.head.sha !== sha ||
    !nonnegative(prValue.changed_files)
  )
    skip();
  if (
    typeof prValue.title !== 'string' ||
    (typeof prValue.body !== 'string' && prValue.body !== null) ||
    typeof prValue.base.ref !== 'string'
  )
    throw 'Incomplete PR description';
  return {
    baseSha: prValue.base.sha,
    changed: prValue.changed_files,
    title: prValue.title,
    body: prValue.body ?? '',
    target: prValue.base.ref,
  };
}

const initial = verifyCurrent();
const files: PullFile[] = [];
for (let page = 1; (page === 1 || files.length < initial.changed) && page <= 30; page++) {
  const filesValue = api(`pulls/${number}/files?per_page=100&page=${page}`);
  if (!Array.isArray(filesValue) || filesValue.length !== Math.min(100, initial.changed - files.length))
    throw 'Incomplete pull files API response';
  for (const rawFile of filesValue) {
    if (
      !isRecord(rawFile) ||
      typeof rawFile.filename !== 'string' ||
      !rawFile.filename ||
      typeof rawFile.status !== 'string' ||
      !['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'].includes(rawFile.status) ||
      !nonnegative(rawFile.additions) ||
      !nonnegative(rawFile.deletions) ||
      (rawFile.patch !== undefined && typeof rawFile.patch !== 'string') ||
      (rawFile.previous_filename !== undefined && (typeof rawFile.previous_filename !== 'string' || !rawFile.previous_filename))
    )
      throw 'Incomplete pull files API response';
    const file: PullFile = {
      filename: rawFile.filename,
      status: rawFile.status,
      additions: rawFile.additions,
      deletions: rawFile.deletions,
    };
    if (typeof rawFile.patch === 'string') file.patch = rawFile.patch;
    if (typeof rawFile.previous_filename === 'string') file.previous_filename = rawFile.previous_filename;
    files.push(file);
  }
}

function readEvidence(path: string) {
  if (
    !/^(?:commits\/[0-9a-f]{40}\/check-runs\?per_page=100(?:&page=[1-9]\d*)?|contents\/assets\/(?:acceptance\/[\w-]+|settings-overview)\.png\?ref=[0-9a-f]{40}|git\/(?:blobs|trees)\/[0-9a-f]{40}|compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40}\?per_page=1|pulls\?state=open&base=[\w%.-]+&per_page=100&page=[1-9]\d*|pulls\/[1-9]\d*(?:\/files\?per_page=100&page=[1-9]\d*)?)$/u.test(
      path,
    )
  )
    throw 'Invalid evidence path';
  return api(`${path}`);
}

const rendered = render(
  {
    repo,
    number,
    sha,
    base: initial.baseSha,
    files,
    total: initial.changed,
    runId: id,
    attempt,
    title: initial.title,
    body: initial.body,
    target: initial.target,
    checks: body,
    conclusion: runConclusion,
  },
  readEvidence,
  undefined,
  [],
  uiSmokeStatus,
);
if (!rendered || typeof rendered.summary !== 'string' || !rendered.summary.includes(body) || !Array.isArray(rendered.parts))
  throw 'Incomplete renderer output';

function publish(path: string, payload: unknown) {
  const current = verifyCurrent();
  if (
    current.title !== initial.title ||
    current.body !== initial.body ||
    current.target !== initial.target ||
    current.changed !== initial.changed
  )
    skip();
  const artifact = api(path, payload);
  if (!positive(artifact)) throw 'Missing artifact number';
  return artifact;
}

function page(key: PageKey, html: string | undefined, index: number) {
  if (html === undefined && index === 1) return;
  if (
    !positive(index) ||
    typeof html !== 'string' ||
    !html.startsWith('<!doctype html>') ||
    !html.includes(`<meta name="dsh-run" content="${id}:${attempt}">`) ||
    !html.includes(`<meta name="dsh-head" content="${sha}">`) ||
    !html.includes(`<meta name="dsh-base" content="${initial.baseSha}">`) ||
    html.length > 2097152
  )
    throw 'Incomplete renderer output';
  const suffix = index === 1 ? '' : `%20${index}`;
  const payloadId =
    key === 'visual'
      ? publish(`pulls/${number}/artifacts/Visual%20Diff${suffix}`, { type: 'embedded_html', body: html, commit_oid: sha })
      : key === 'behavior'
        ? publish(`pulls/${number}/artifacts/Behavior%20Diff${suffix}`, { type: 'embedded_html', body: html, commit_oid: sha })
        : key === 'tour'
          ? publish(`pulls/${number}/artifacts/Code%20Tour${suffix}`, { type: 'embedded_html', body: html, commit_oid: sha })
          : key === 'collision'
            ? publish(`pulls/${number}/artifacts/PR%20Collision%20Detector${suffix}`, {
                type: 'embedded_html',
                body: html,
                commit_oid: sha,
              })
            : undefined;
  if (!payloadId) throw 'Invalid page name';
  if (rendered.bindVolume) rendered.bindVolume(key, index, payloadId);
}

page('visual', rendered.visual, 1);
page('behavior', rendered.behavior, 1);
page('tour', rendered.tour, 1);
page('collision', rendered.collision, 1);
for (const part of rendered.parts) {
  if (!part || !positive(part.index) || part.index < 2 || !rendered[part.key]) throw 'Invalid volume';
  page(part.key, part.body, part.index);
}
publish(`pulls/${number}/artifacts/Review%20Summary`, { type: 'generic', body: rendered.summary, commit_oid: sha });
