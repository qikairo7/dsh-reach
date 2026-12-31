import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { allowDelivery, greenZoneAuthorized } from './delivery-policy.ts';
import { revision, verifyReceipt } from './pr-review/independent.ts';
import { verifyRunSources } from './pr-review/check-runs.ts';
import { classifyPullPaths } from './green-zone.ts';

const workflows = ['check.yml', 'e2e-agent.yml', 'wiki.yml'];
const postMergeWorkflows = [...workflows, 'compatibility.yml'];

interface Run {
  path: string;
  id: number;
  run_attempt: number;
  head_branch: string;
  head_sha: string;
  event: string;
  status: string;
  conclusion: string | null;
}

function assess(sha: string, runs: Run[], requiredWorkflows: readonly string[] = workflows) {
  const missing: string[] = [];
  const evidence = requiredWorkflows.map((workflow) => {
    const run = runs
      .filter(
        (row) =>
          row.path === '.github/workflows/' + workflow &&
          row.head_sha === sha &&
          row.head_branch === 'main' &&
          (row.event === 'push' ||
            row.event === 'workflow_dispatch' ||
            (workflow === 'wiki.yml' && ['schedule', 'gollum'].includes(row.event))),
      )
      .sort((a, b) => b.id - a.id || b.run_attempt - a.run_attempt)[0];
    if (!run || run.conclusion === 'cancelled') missing.push(workflow);
    if (!run) return { workflow };
    if (!Number.isSafeInteger(run.id) || run.id <= 0 || !Number.isSafeInteger(run.run_attempt) || run.run_attempt <= 0)
      throw new Error('Invalid execution identity');
    return { workflow, id: run.id, attempt: run.run_attempt, conclusion: run.status === 'completed' ? run.conclusion : null };
  });
  const state = evidence.some((r) => r.conclusion === 'failure' || r.conclusion === 'timed_out')
    ? 'failed'
    : evidence.every((r) => r.conclusion === 'success')
      ? 'ready'
      : 'waiting';
  return { sha, state, missing, evidence };
}

function gh(...args: string[]) {
  return execFileSync('gh', args, { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
}

function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8', timeout: 15000 });
}

function inspect(repo: string, sha: string) {
  return assess(sha, postMergeRuns(repo, sha), postMergeWorkflows);
}

function postMergeRuns(repo: string, sha: string): Run[] {
  return postMergeWorkflows.flatMap(
    (name) => JSON.parse(gh('api', `repos/${repo}/actions/workflows/${name}/runs?branch=main&head_sha=${sha}&per_page=50`)).workflow_runs,
  );
}

function mergeRuns(repo: string, sha: string): Run[] {
  return workflows.flatMap(
    (name) => JSON.parse(gh('api', `repos/${repo}/actions/workflows/${name}/runs?branch=main&head_sha=${sha}&per_page=50`)).workflow_runs,
  );
}

function recovery(repo: string, report: ReturnType<typeof assess>, directory: string) {
  const { sha, evidence } = report;
  const history = git('rev-list', '--parents', '-n', '1', sha).trim().split(' ');
  const parent = history[1];
  const failed = evidence.filter((r) => r.conclusion === 'failure' || r.conclusion === 'timed_out');
  const links = failed
    .map((r) => `- [${r.workflow} · ${r.conclusion}](https://github.com/${repo}/actions/runs/${r.id}/attempts/${r.attempt})`)
    .join('\n');
  const files = history.length === 2 ? git('diff', '--no-renames', '--name-only', '-z', parent, sha).split('\0').filter(Boolean) : [];
  const reversible =
    classifyPullPaths(files).eligible && files.every((path) => /^(?:src\/|tests\/|docs\/|README|CONTRIBUTING)/u.test(path));
  const patch = reversible && failed.every((r) => r.workflow !== 'wiki.yml') && inspect(repo, parent).state === 'ready';
  const current = inspect(repo, sha);
  if (JSON.stringify(current) !== JSON.stringify(report) || gh('api', `repos/${repo}/commits/main`, '--jq', '.sha').trim() !== sha)
    throw new Error('Stale main evidence');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'evidence.json'), JSON.stringify(report, null, 2) + '\n');
  if (patch) writeFileSync(join(directory, 'revert.patch'), execFileSync('git', ['diff', '--binary', '--no-ext-diff', sha, parent]));
  writeFileSync(
    join(directory, 'PR.md'),
    `### 问题与预期

主线 ${sha} 复验失败，自动合并已暂停。运行失败尚未证明代码回归。

${links}

### 方案与影响

${patch ? '提供逆向补丁供审阅。先在父提交与本次提交复现同一场景，确认归因后再采用。' : '请先复现故障，修复最小可验证原因。没有生成逆向补丁。'}

仅处理本次失败，确认运行尝试与主线仍然匹配。

环境故障优先修复环境并重跑。回退可能同时移除有效改动。

### 风险与回退

核对使用者影响和恢复路径。不得直接回退凭据、持久数据或发布。

### 审查要求

按变更范围完成独立审查，禁止直接写入主线。

### 验证结果

提交前补充复现证据、回滚办法与完整门禁结果。
`,
  );
}

const [mode, sha, input, verification] = process.argv.slice(2);
if (!/^[a-f0-9]{40}$/u.test(sha)) throw new Error('Expected exact commit');
if (mode === 'assess' || mode === 'assess-post-merge') {
  const required = mode === 'assess-post-merge' ? postMergeWorkflows : workflows;
  console.log(JSON.stringify(assess(sha, JSON.parse(readFileSync(0, 'utf8')), required)));
} else {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !/^[-\w.]+\/[-\w.]+$/u.test(repo) || !['guard', 'sweep', 'dispatch'].includes(mode)) throw new Error('Invalid gate request');
  const report = mode === 'guard' ? assess(sha, mergeRuns(repo, sha)) : inspect(repo, sha);
  console.log(JSON.stringify(report));
  if (mode === 'guard') {
    const plan = JSON.parse(readFileSync(input, 'utf8'));
    const { PR_NUMBER, HEAD_SHA } = process.env;
    if (!PR_NUMBER || !/^[1-9][0-9]*$/u.test(PR_NUMBER) || !HEAD_SHA || !/^[a-f0-9]{40}$/u.test(HEAD_SHA))
      throw new Error('Invalid PR identity');
    const expected = revision(repo, Number(PR_NUMBER), sha, HEAD_SHA);
    const policy = classifyPullPaths(expected.paths, sha, HEAD_SHA);
    if (expected.paths.some((path) => path.startsWith('.github/workflows/')))
      throw new Error('Changed workflow definitions require explicit verification against the trusted baseline');
    const redLine = policy.redLinePaths.length > 0;
    if (!greenZoneAuthorized(policy.eligible, redLine) || !isDeepStrictEqual(plan, policy))
      throw new Error('Automatic merge not authorized: use the current green-zone plan or request explicit approval.');
    const decision = verifyReceipt(readFileSync(0, 'utf8').trim(), process.env.REVIEW_PUBLIC_KEY ?? '', expected);
    console.log(JSON.stringify(verifyRunSources(repo, HEAD_SHA, expected.e2e === 'full')));
    const pr = JSON.parse(gh('api', 'repos/' + repo + '/pulls/' + PR_NUMBER));
    const current =
      pr.state === 'open' &&
      pr.draft === false &&
      pr.head.repo.full_name === repo &&
      pr.head.sha === HEAD_SHA &&
      pr.base.ref === 'main' &&
      pr.base.sha === sha &&
      pr.mergeable === true &&
      pr.mergeable_state === 'clean' &&
      expected.base === expected.mergeBase;
    if (
      !allowDelivery(
        policy.eligible,
        redLine,
        decision.reports.length === expected.roles.length,
        current,
        expected.e2e === 'full',
        verification === 'full',
        report.state === 'ready',
      )
    )
      throw new Error('Stale PR or incomplete verification. Automatic merge frozen.');
  } else {
    if (mode === 'sweep' && report.state === 'failed') recovery(repo, report, input);
    for (const name of report.missing) {
      try {
        gh('workflow', 'run', name, '--repo', repo, '--ref', 'main', '-f', 'target_sha=' + sha);
      } catch {
        console.error('Dispatch failed for ' + name);
        process.exitCode = 1;
      }
    }
  }
}
