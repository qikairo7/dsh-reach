import { ghJson } from './transport.ts';

interface Job {
  id: number;
  name: string;
  run_id: number;
  head_sha: string;
  run_attempt: number;
  conclusion: string;
  steps: { name: string; conclusion: string }[];
}

interface Run {
  id: number;
  head_sha: string;
  head_repository: { full_name: string };
  path: string;
  event: string;
  run_attempt: number;
  status: string;
  conclusion: string;
}

const jobs = [
  ['check', 'check.yml'],
  ['agent-e2e', 'e2e-agent.yml'],
  ['green-zone', 'green-zone.yml'],
  ['host-compatibility', 'compatibility.yml'],
  ['qa-security', 'qa-security.yml'],
] as const;

export function verifyRunSources(repo: string, head: string, full: boolean) {
  const confirmed = [];
  for (const [name, file] of jobs) {
    const endpoint = 'repos/' + repo + '/actions/';
    const list = ghJson<{ workflow_runs: Run[] }>(
      endpoint + 'workflows/' + file + '/runs?event=pull_request&head_sha=' + head + '&per_page=1',
    );
    const run = list.workflow_runs[0];
    if (!run || !Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.run_attempt)) throw new Error('Missing ' + name + ' run');
    const path = endpoint + 'runs/' + run.id;
    const results = ghJson<{ jobs: Job[] }>(path + '/attempts/' + run.run_attempt + '/jobs?per_page=100');
    const matching = results.jobs.filter((job) => job.name === name);
    const job = matching[0];
    const latest = ghJson<Run>(path);
    if (
      matching.length !== 1 ||
      !job ||
      job.head_sha !== head ||
      job.run_id !== run.id ||
      job.run_attempt !== run.run_attempt ||
      job.conclusion !== 'success' ||
      latest.head_sha !== head ||
      latest.id !== run.id ||
      latest.run_attempt !== run.run_attempt ||
      latest.head_repository?.full_name !== repo ||
      latest.event !== 'pull_request' ||
      latest.path !== '.github/workflows/' + file ||
      latest.status !== 'completed' ||
      latest.conclusion !== 'success'
    )
      throw new Error('Missing or stale workflow evidence for ' + name);
    if (full && name === 'agent-e2e' && !job.steps.some((s) => s.name === 'Full E2E verified' && s.conclusion === 'success'))
      throw new Error('Missing full E2E evidence');
    confirmed.push({ file, run: run.id, attempt: run.run_attempt, job: job.id });
  }
  return confirmed;
}
