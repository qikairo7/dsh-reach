import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertRepo, assertSha, ghJson, runGh } from './collect.ts';
import { validateDecision } from './feedback.ts';

interface Review {
  id: number;
  user: { id: number; type: string };
  author_association: string;
  state: string;
  commit_id: string;
  body: string | null;
}

interface Run {
  id: number;
  event: string;
  path: string;
  head_sha: string;
  run_attempt: number;
  status: string;
  head_repository: { full_name: string };
}

const [target, id, reviewedHead] = process.argv.slice(2);
const repo = assertRepo(target);
if (!/^[1-9][0-9]*$/u.test(id)) throw new Error('Expected a workflow run ID');
const root = 'repos/' + repo;
const runPath = root + '/actions/runs/' + id;
const run = ghJson<Run>(runPath);
const head = assertSha(reviewedHead ?? run.head_sha, 'head');
if (
  run.id !== Number(id) ||
  run.status !== 'completed' ||
  run.path !== '.github/workflows/green-zone.yml' ||
  run.event !== (reviewedHead ? 'workflow_dispatch' : 'pull_request') ||
  run.head_repository.full_name !== repo ||
  !Number.isSafeInteger(run.run_attempt) ||
  run.run_attempt < 1
)
  throw new Error('Unexpected review run');
const directory = mkdtempSync(join(tmpdir(), 'review-observation-'));
try {
  const name = (reviewedHead ? 'independent-review-' : 'review-decision-') + head + '-' + run.run_attempt;
  const download = runGh(['run', 'download', id, '--repo', repo, '--name', name, '--dir', directory]);
  if (!download.ok) throw new Error('Review artifact missing or expired');
  const raw = JSON.parse(readFileSync(join(directory, 'decision.json'), 'utf8'));
  if (
    reviewedHead &&
    (raw.revision?.repo !== repo ||
      raw.revision.base !== run.head_sha ||
      raw.revision.head !== head ||
      !Number.isSafeInteger(raw.revision.pr) ||
      raw.revision.pr < 1 ||
      !Array.isArray(raw.reports) ||
      !raw.reports.length ||
      !raw.reports.every((row: { status: string }) => row.status === 'PASS'))
  )
    throw new Error('Mismatched independent review');
  const decision = reviewedHead
    ? { run: run.id, attempt: run.run_attempt, pr: raw.revision.pr, base: run.head_sha, head, roles: raw.revision.roles }
    : validateDecision(raw);
  if (decision.run !== run.id || decision.head !== head || decision.attempt !== run.run_attempt) throw new Error('Mismatched decision');
  const path = root + '/pulls/' + decision.pr;
  const pr = ghJson<{ user: { id: number }; base: { ref: string }; head: { repo: { full_name: string } } }>(path);
  const commits = ghJson<{ sha: string }[]>(path + '/commits?per_page=100');
  if (pr.base.ref !== 'main' || pr.head.repo.full_name !== repo || !commits.some((c) => c.sha === head))
    throw new Error('Unverified PR identity');
  const comparison = ghJson<{ merge_base_commit: { sha: string } }>(root + '/compare/' + decision.base + '...' + head);
  if (comparison.merge_base_commit.sha !== decision.base) throw new Error('Unexpected merge base');
  const reviews = ghJson<Review[]>(path + '/reviews?per_page=100');
  const labels = reviews.flatMap((r) => {
    if (
      r.commit_id !== head ||
      !Number.isSafeInteger(r.id) ||
      r.id <= 0 ||
      r.user.type !== 'User' ||
      r.user.id === pr.user.id ||
      !['OWNER', 'MEMBER', 'COLLABORATOR'].includes(r.author_association) ||
      !['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'].includes(r.state)
    )
      return [];
    const marker = /^DSH-Reach: (regression|no-regression)\r?\n\S/u.exec(r.body ?? '');
    return marker ? [{ head, regression: marker[1] === 'regression', evidence: 'review:' + r.id }] : [];
  });
  const latest = ghJson<Run>(runPath);
  if (latest.head_sha !== run.head_sha || latest.status !== 'completed' || latest.run_attempt !== run.run_attempt)
    throw new Error('Stale review evidence');
  const ambiguous = reviews.length >= 100 || new Set(labels.map((label) => label.regression)).size > 1;
  console.log(JSON.stringify({ decision, outcome: ambiguous ? null : (labels[0] ?? null), ambiguous }));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
