import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface WorkflowRun {
  id: number;
  run_attempt: number;
  status: string;
  conclusion: string | null;
  event: string;
  head_sha: string;
  created_at: string;
}

interface WorkflowJob {
  name: string;
  conclusion: string | null;
  steps: Array<{ name: string; conclusion: string | null }>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function api(path: string): unknown {
  const raw = execFileSync('gh', ['api', path], {
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  return JSON.parse(raw);
}

function assertSha(value: string): string {
  if (!/^[0-9a-f]{40}$/u.test(value)) throw new Error(`Expected full commit SHA, got ${value}`);
  return value;
}

function listRuns(repo: string, workflow: string, sha: string, event?: string): WorkflowRun[] {
  const query = new URLSearchParams({ branch: 'main', head_sha: sha, per_page: '50' });
  if (event) query.set('event', event);
  const data = api(`repos/${repo}/actions/workflows/${workflow}/runs?${query.toString()}`) as { workflow_runs?: WorkflowRun[] };
  return (data.workflow_runs ?? []).filter((run) => run.head_sha === sha).sort((left, right) => right.id - left.id);
}

function findFullRun(repo: string, sha: string): WorkflowRun | undefined {
  for (const candidate of listRuns(repo, 'e2e-agent.yml', sha)) {
    if (candidate.status !== 'completed' || candidate.conclusion !== 'success') continue;
    const jobs = api(`repos/${repo}/actions/runs/${candidate.id}/attempts/${candidate.run_attempt}/jobs?per_page=100`) as {
      jobs?: WorkflowJob[];
    };
    const mergeJob = (jobs.jobs ?? []).find(
      (job) => job.name === 'full-e2e' || (job.name === 'agent-e2e' && job.steps.some((step) => step.name === 'Full E2E verified')),
    );
    if (
      mergeJob?.conclusion === 'success' &&
      mergeJob.steps.some((step) => step.name === 'Full E2E verified' && step.conclusion === 'success')
    ) {
      return candidate;
    }
  }
  return undefined;
}

function findCheckRun(repo: string, sha: string): WorkflowRun | undefined {
  return listRuns(repo, 'check.yml', sha).find(
    (run) => run.status === 'completed' && run.conclusion === 'success' && (run.event === 'push' || run.event === 'workflow_dispatch'),
  );
}

function dispatch(repo: string, workflow: string, extraInputs: string[]) {
  execFileSync('gh', ['workflow', 'run', workflow, '--repo', repo, '--ref', 'main', ...extraInputs], {
    stdio: 'pipe',
    timeout: 30_000,
    windowsHide: true,
  });
}

async function waitForRun(repo: string, runId: number, deadline: number): Promise<WorkflowRun> {
  for (;;) {
    const run = api(`repos/${repo}/actions/runs/${runId}`) as WorkflowRun;
    if (run.status === 'completed') {
      if (run.conclusion !== 'success') throw new Error(`Workflow run ${runId} finished with ${run.conclusion}`);
      return run;
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for workflow run ${runId}`);
    await sleep(15_000);
  }
}

async function ensureFullE2e(repo: string, sha: string, deadline: number): Promise<number> {
  const existing = findFullRun(repo, sha);
  if (existing) {
    console.log(`Verified full E2E run ${existing.id} for ${sha}`);
    return existing.id;
  }
  const since = new Date(Date.now() - 10_000).toISOString();
  dispatch(repo, 'e2e-agent.yml', ['-f', 'full=true']);
  const deadlineRunAppear = Math.min(deadline, Date.now() + 90_000);
  let run: WorkflowRun | undefined;
  for (;;) {
    const candidates = listRuns(repo, 'e2e-agent.yml', sha, 'workflow_dispatch').filter(
      (item) => item.created_at >= since || item.created_at >= new Date(Date.now() - 60_000).toISOString(),
    );
    run = candidates[0];
    if (run) break;
    if (Date.now() > deadlineRunAppear) throw new Error(`Dispatched full E2E workflow did not appear for ${sha}`);
    await sleep(10_000);
  }
  const finished = await waitForRun(repo, run.id, deadline);
  const verified = findFullRun(repo, finished.head_sha)?.id === finished.id;
  if (!verified) throw new Error(`Run ${finished.id} succeeded without passing Full E2E verified`);
  console.log(`Full E2E verified for ${sha} in run ${finished.id}`);
  return finished.id;
}

async function ensureCheck(repo: string, sha: string, isMainHead: boolean, deadline: number): Promise<number> {
  const existing = findCheckRun(repo, sha);
  if (existing) {
    console.log(`Verified check run ${existing.id} for ${sha}`);
    return existing.id;
  }
  if (!isMainHead) throw new Error(`Missing successful check.yml run on main for target commit ${sha}`);
  dispatch(repo, 'check.yml', []);
  const appearDeadline = Math.min(deadline, Date.now() + 90_000);
  let run: WorkflowRun | undefined;
  for (;;) {
    run = listRuns(repo, 'check.yml', sha).find((item) => item.event === 'workflow_dispatch');
    if (run) break;
    if (Date.now() > appearDeadline) throw new Error(`Dispatched check.yml did not appear for ${sha}`);
    await sleep(10_000);
  }
  const finished = await waitForRun(repo, run.id, deadline);
  console.log(`check.yml verified for ${sha} in run ${finished.id}`);
  return finished.id;
}

export async function runReleasePrerequisites(
  repo: string,
  targetSha: string,
  mainSha: string,
  timeoutMs = 30 * 60_000,
): Promise<{ target: number; main: number }> {
  const target = assertSha(targetSha);
  const main = assertSha(mainSha);
  if (!/^[-\w.]+\/[-\w.]+$/u.test(repo)) throw new Error(`Invalid repository ${repo}`);
  const deadline = Date.now() + timeoutMs;
  const targetId = await ensureFullE2e(repo, target, deadline);
  const mainId = target === main ? targetId : await ensureFullE2e(repo, main, deadline);
  await ensureCheck(repo, target, target === main, deadline);
  if (main !== target) await ensureCheck(repo, main, true, deadline);
  return { target: targetId, main: mainId };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.env.PUBLISH_TARGET_SHA ?? process.argv[2] ?? '';
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  try {
    const ref = api(`repos/${repo}/git/ref/heads/main`) as { object?: { sha?: string } };
    const mainSha = ref.object?.sha ?? '';
    const result = await runReleasePrerequisites(repo, target, mainSha);
    console.log(`Release prerequisites ready: target run ${result.target}, main run ${result.main}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
