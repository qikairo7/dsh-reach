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
  status?: unknown;
  conclusion: string;
  started_at?: unknown;
  completed_at?: unknown;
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
  startedAt: number;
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
  waitForWrite: (error?: unknown) => boolean | null;
  smaller: (body: string, cause: unknown) => RenderResult | null | undefined;
  archive: () => { name: string; body: string }[];
  supplements?: { index: number; body: string }[];
  bindSummary: (index: number, id: number) => void;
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
const startedAt = Date.now();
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
const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const positive = (value: unknown): value is number => nonnegative(value) && value > 0;
const isText = (value: unknown): value is string => typeof value === 'string';
const nonempty = (value: unknown): value is string => isText(value) && value.length > 0;
const commit = (value: unknown): value is string => isText(value) && /^[0-9a-f]{40}$/.test(value);
function skip(): never {
  return process.exit(0);
}

function readRepository(value: unknown): Repository | undefined {
  if (!isRecord(value) || !positive(value.id) || !nonempty(value.full_name)) return;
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
    !isText(value.status) ||
    !isText(value.event) ||
    !isText(value.path)
  )
    return;
  const repository = readRepository(value.repository);
  const headRepository = readRepository(value.head_repository);
  if (!repository || !headRepository) return;
  const conclusion = isText(value.conclusion) ? value.conclusion : null;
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

function sameLink(left: PullLink, right: PullLink): boolean {
  return (
    left.number === right.number &&
    left.headSha === right.headSha &&
    left.headRepoId === right.headRepoId &&
    left.baseSha === right.baseSha &&
    left.baseRepoId === right.baseRepoId
  );
}

function sameRepo(value: Repository | undefined) {
  return !!value && value.id === repositoryId && value.full_name === repo;
}

function forPull(run: WorkflowRun, path: string) {
  return (
    run.event === 'pull_request' &&
    run.path === path &&
    sameRepo(run.repository) &&
    sameRepo(run.headRepository) &&
    run.headSha === sha &&
    run.links.length === 1 &&
    sameLink(run.links[0], expectedLink)
  );
}

function matches(run: WorkflowRun) {
  return run.id === id && run.attempt === attempt && run.status === 'completed' && forPull(run, '.github/workflows/check.yml');
}

if (expectedLink.headRepoId !== repositoryId || expectedLink.baseRepoId !== repositoryId || !matches(eventRun)) skip();

function api(path: string, payload?: unknown): unknown {
  const args = ['api', '-H', 'X-GitHub-Api-Version: 2026-03-10', `repos/${repo}/${path}`];
  if (payload !== undefined) args.push('--method', 'PUT', '--input', '-', '--include');
  const input = payload === undefined ? undefined : JSON.stringify(payload);
  const output = childProcess.execFileSync('gh', args, {
    input,
    encoding: 'utf8',
    stdio: 'pipe',
    maxBuffer: 144 * 1024 * 1024,
  });
  const parsed: unknown = JSON.parse(/^HTTP\/.*?\r?\n\r?\n(.*)$/su.exec(output)?.[1] ?? output);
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
for (const item of records('jobs')) {
  if (!isRecord(item) || !nonempty(item.name)) throw 'Incomplete jobs API response';
  jobs.push(item);
}
const checks = jobs.filter((job) => job.name === 'check');
if (checks.length !== 1) skip();
const job = checks[0];
if (job.run_id !== id || job.run_attempt !== attempt || job.head_sha !== sha || job.status !== 'completed') skip();
if (!nonempty(eventRun.conclusion) || !nonempty(job.conclusion) || !Array.isArray(job.steps) || !job.steps.length)
  throw 'Incomplete check results';
function isJobStep(value: unknown): value is JobStep {
  return isRecord(value) && nonempty(value.name) && nonempty(value.conclusion);
}
const steps = job.steps.map((step: unknown) => {
  if (!isJobStep(step)) throw 'Incomplete check results';
  return step;
});
const runConclusion = eventRun.conclusion;
const jobConclusion = job.conclusion;

const expectedSteps = [
  'Check commit messages and PR title',
  'Check AEL contracts',
  'Vet AEL specification',
  'Check Lean proof',
  'Run pnpm check',
  'Run pnpm e2e:replay',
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
  const replays = steps.filter((step) => step.name === 'Run pnpm e2e:replay');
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
    isText(value) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/u.test(value) ? Date.parse(value) : NaN;
  const elapsed = timestamp(step.completed_at) - timestamp(step.started_at);
  return elapsed >= 0 ? `${elapsed / 1000} 秒` : '—';
}
function latestRuns(kind: 'ui' | 'checks') {
  return records(kind)
    .map((raw) => {
      const run = readRun(raw);
      if (!run) throw 'Incomplete workflow runs API response';
      return run;
    })
    .sort((left, right) => right.id - left.id || right.attempt - left.attempt);
}

function uiSmokeStatus(): { label: string; link: string } {
  const candidates = latestRuns('ui').filter((run) => forPull(run, '.github/workflows/ui-smoke.yml'));
  if (!candidates.length) return { label: '待定（尚未创建）', link: `${server}/${repo}/commit/${sha}/checks` };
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
  const latest = latestRuns('checks').filter((run) => !run.links.length || run.links.some((link) => link.number === number))[0];
  if (!latest || !matches(latest) || latest.conclusion !== runConclusion) skip();
  const pr = api(`pulls/${number}`);
  if (!isRecord(pr) || pr.number !== number || pr.state !== 'open') skip();
  if (!isRecord(pr.base) || !isRecord(pr.head)) skip();
  if (
    !sameRepo(readRepository(pr.base.repo)) ||
    !sameRepo(readRepository(pr.head.repo)) ||
    !commit(pr.base.sha) ||
    pr.base.sha !== expectedLink.baseSha ||
    !commit(pr.head.sha) ||
    pr.head.sha !== sha ||
    !nonnegative(pr.changed_files)
  )
    skip();
  if (!isText(pr.title) || (!isText(pr.body) && pr.body !== null) || !isText(pr.base.ref)) throw 'Incomplete PR description';
  return {
    baseSha: pr.base.sha,
    changed: pr.changed_files,
    title: pr.title,
    body: pr.body ?? '',
    target: pr.base.ref,
  };
}

const initial = verifyCurrent();
const files: PullFile[] = [];
for (let page = 1; (page === 1 || files.length < initial.changed) && page <= 30; page++) {
  const rows = api(`pulls/${number}/files?per_page=100&page=${page}`);
  if (!Array.isArray(rows) || rows.length !== Math.min(100, initial.changed - files.length)) throw 'Incomplete pull files API response';
  for (const raw of rows) {
    if (
      !isRecord(raw) ||
      !nonempty(raw.filename) ||
      !isText(raw.status) ||
      !['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'].includes(raw.status) ||
      !nonnegative(raw.additions) ||
      !nonnegative(raw.deletions) ||
      (raw.patch !== undefined && !isText(raw.patch)) ||
      (raw.previous_filename !== undefined && !nonempty(raw.previous_filename))
    )
      throw 'Incomplete pull files API response';
    const file: PullFile = {
      filename: raw.filename,
      status: raw.status,
      additions: raw.additions,
      deletions: raw.deletions,
    };
    if (isText(raw.patch)) file.patch = raw.patch;
    if (isText(raw.previous_filename)) file.previous_filename = raw.previous_filename;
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
    startedAt,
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
const sent = new Map<string, { body: string; number: number }>();

function verifySnapshot() {
  const current = verifyCurrent();
  if (
    current.title !== initial.title ||
    current.body !== initial.body ||
    current.target !== initial.target ||
    current.changed !== initial.changed
  )
    skip();
}

function publish(path: string, payload: { type: string; body: string; commit_oid: string }) {
  const prior = sent.get(path);
  if (prior?.body === payload.body) return prior.number;
  if (sent.size && !rendered.waitForWrite()) throw { rejected: payload.body, deadline: true };
  for (let retries = 0; ; retries++) {
    verifySnapshot();
    try {
      const artifact = api(path, payload);
      if (!isRecord(artifact) || !positive(artifact.number)) throw 'Missing artifact number';
      sent.set(path, { body: payload.body, number: artifact.number });
      return artifact.number;
    } catch (error) {
      const retry = retries < 2 && error !== undefined && rendered.waitForWrite(error);
      if (retry) continue;
      throw { rejected: payload.body, cause: error, deadline: retry === null };
    }
  }
}

function upload(rendered: RenderResult) {
  if (!rendered || !isText(rendered.summary) || !rendered.summary.includes(body) || !Array.isArray(rendered.parts))
    throw 'Incomplete renderer output';

  function page(key: PageKey, html: string | undefined, index: number) {
    if (html === undefined && index === 1) return;
    if (
      !positive(index) ||
      !isText(html) ||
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
  for (const part of rendered.supplements ?? []) {
    if (
      !positive(part.index) ||
      part.index < 2 ||
      !isText(part.body) ||
      !part.body.startsWith('# Review Summary\n') ||
      !part.body.includes(sha) ||
      !part.body.includes(initial.baseSha) ||
      !part.body.includes(`/actions/runs/${id}/attempts/${attempt})`)
    )
      throw 'Invalid summary volume';
    const artifact = publish(`pulls/${number}/artifacts/Review%20Summary%20${part.index}`, {
      type: 'generic',
      body: part.body,
      commit_oid: sha,
    });
    rendered.bindSummary(part.index, artifact);
  }
  publish(`pulls/${number}/artifacts/Review%20Summary`, { type: 'generic', body: rendered.summary, commit_oid: sha });
}

function deliver(result: RenderResult) {
  try {
    upload(result);
  } catch (error) {
    if (!isRecord(error) || !isText(error.rejected)) throw error;
    const next = error.deadline === true ? null : result.smaller(error.rejected, error.cause);
    if (next === null) {
      verifySnapshot();
      if (!env.GITHUB_OUTPUT || !env.GITHUB_STEP_SUMMARY) throw 'Missing archive output';
      fileSystem.mkdirSync(`${runnerTemp}/pr-artifacts`);
      for (const file of rendered.archive()) {
        if (
          !/^(?:review-summary(?:-\d+)?\.md|(?:visual-diff|behavior-diff|code-tour|pr-collision-detector)(?:-\d+)?\.html)$/u.test(file.name)
        )
          throw 'Invalid archive path';
        fileSystem.writeFileSync(`${runnerTemp}/pr-artifacts/${file.name}`, file.body, { flag: 'wx' });
      }
      fileSystem.appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `原生分卷超出容量或上传时间。请下载本次运行的 pr-artifacts 副本，解压后打开 review-summary.md。提交 ${sha} 仍需核对原生产物。\n`,
      );
      fileSystem.appendFileSync(env.GITHUB_OUTPUT, 'archive=true\n');
      if (error.deadline && error.cause) throw 'Rate limit: write refused beyond the time budget. See pr-artifacts.';
      throw 'Artifact upload rejected by size or time limit. See pr-artifacts.';
    }
    if (!next) {
      if (isText(error.cause)) throw error.cause;
      throw isRecord(error.cause) && isText(error.cause.message) ? error.cause.message : 'Artifact upload failed';
    }
    deliver(next);
  }
}

deliver(rendered);
