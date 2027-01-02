import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { ROOT, git, makeRepo } from './support/pr-review-fixtures.ts';

const CLI = join(ROOT, 'scripts/pr-review/auto-merge.ts');
export const REPO = 'qikairo7/dsh-reach';
export const PR = 9;
export const MERGE_SHA = 'd'.repeat(40);
export const MAIN_AFTER = 'e'.repeat(40);
export const MERGE_SUBJECT = 'chore: merge verified pull request';
export const MERGE_BODY = 'Merged by the local trusted executor after exact-head verification.';
const ACTIONS_APP = { id: 15368, slug: 'github-actions' };
const CLEARED_ENV = new Set(['github_actions', 'github_repository', 'trusted_head', 'gh_token', 'github_token']);
const CHECKS = [
  { name: 'check', file: 'check.yml', workflowId: 201, runId: 401 },
  { name: 'agent-e2e', file: 'e2e-agent.yml', workflowId: 202, runId: 402 },
  { name: 'host-compatibility', file: 'compatibility.yml', workflowId: 203, runId: 403 },
  { name: 'qa-security', file: 'qa-security.yml', workflowId: 204, runId: 404 },
] as const;

const CONFIG_GENERATOR = String.raw`import { mkdirSync, writeFileSync } from 'node:fs';
if (!process.argv.includes('--write')) process.exit(0);
mkdirSync('docs', { recursive: true });
writeFileSync('docs/configuration.md', 'generated configuration\n');
writeFileSync('docs/configuration.en.md', 'generated configuration en\n');
writeFileSync('docs/dependencies.md', 'generated dependencies\n');
`;

const SHIM_JS = String.raw`import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const statePath = process.env.DSH_AUTO_MERGE_STATE;
const logPath = process.env.DSH_AUTO_MERGE_LOG;
const state = JSON.parse(readFileSync(statePath, 'utf8'));
appendFileSync(logPath, JSON.stringify(args) + '\n');
const persist = () => writeFileSync(statePath, JSON.stringify(state));
const mode = state.write?.mode ?? 'success';
if (args[0] === 'pr' && args[1] === 'merge') {
  state._writes = (state._writes ?? 0) + 1;
  if (mode === 'success' || mode === 'failed-merged') {
    state.pull.merged = true;
    state.pull.state = 'closed';
    state.pull.mergeable = false;
    state.pull.mergeable_state = 'unknown';
    state.pull.merge_commit_sha = state.write.mergeCommitSha;
    state.mainSha = state.write.mainAfter;
  }
  persist();
  if (mode === 'unknown' || mode === 'failed-merged') {
    process.stderr.write('merge outcome unavailable\n');
    process.exit(mode === 'unknown' ? 0 : 1);
  }
  process.stdout.write('merged\n');
  process.exit(0);
}
const rawIndex = args.findIndex((value) => value.startsWith('repos/') || value.startsWith('users/'));
const raw = args[rawIndex];
if (args[0] !== 'api' || !raw || rawIndex !== args.length - 1) {
  process.stderr.write('unexpected gh call: ' + args.join(' ') + '\n');
  process.exit(2);
}
const url = new URL('https://shim.invalid/' + raw.replace(/^\/+/, ''));
const path = decodeURIComponent(url.pathname);
const page = Number(url.searchParams.get('page') ?? '1');
const slurp = args.includes('--slurp');
const root = '/repos/' + state.repository;
const prefix = root + '/';
const pages = (value) => slurp ? [value] : value;
const send = (value) => process.stdout.write(JSON.stringify(value));
const fail = (message) => { process.stderr.write(message + '\n'); process.exit(1); };
const endpointArgs = args.slice(1, rawIndex);
const methodAt = endpointArgs.findIndex((value) => value === '--method' || value === '-X');
if (methodAt >= 0 && endpointArgs[methodAt + 1] !== 'GET') fail('gh api must use GET only');
const trailing = '/pulls/' + state.prNumber;
if (path === prefix + trailing.slice(1) + '/files') {
  send(pages(page === 1 ? state.files : []));
} else if (path === prefix + trailing.slice(1) + '/reviews') {
  state._reviews = (state._reviews ?? 0) + 1;
  if (state.changeReviewsAt === state._reviews) {
    const latest = state.reviews.at(-1);
    if (latest) state.reviews = [...state.reviews, { ...latest, id: latest.id + 1, state: 'CHANGES_REQUESTED', submitted_at: '2030-01-01T00:00:00Z' }];
  }
  persist();
  send(pages(page === 1 ? state.reviews : []));
} else if (path === prefix + trailing.slice(1) + '/commits') {
  send(pages(page === 1 ? state.commits : []));
} else if (path === prefix + trailing.slice(1)) {
  send(state.pull);
} else if (path.startsWith(prefix + 'commits/') && path.endsWith('/check-runs')) {
  send(slurp ? [{ total_count: state.checks.length, check_runs: page === 1 ? state.checks : [] }] : { total_count: state.checks.length, check_runs: page === 1 ? state.checks : [] });
} else if (path === root + '/git/ref/heads/main') {
  send({ ref: 'refs/heads/main', object: { sha: state.mainSha } });
} else if (path === root + '/branches/main/protection') {
  send(state.protection);
} else if (path.startsWith(root + '/collaborators/') && path.endsWith('/permission')) {
  const login = path.slice((root + '/collaborators/').length, -'/permission'.length).toLowerCase();
  const permission = state.permissions[login];
  if (!permission) fail('permission unavailable');
  send({ permission, role_name: permission });
} else if (path.startsWith('/users/')) {
  const login = path.slice('/users/'.length).toLowerCase();
  const account = state.accounts[login];
  if (!account) fail('account unavailable');
  send(account);
} else if (path === prefix + 'git/trees/' + state.pull.head.sha) {
  const endpoint = prefix.slice(1) + 'git/trees/' + state.pull.head.sha;
  if (url.search !== '' || args.join(' ') !== 'api --method GET -F recursive=1 ' + endpoint) fail('tree proof must use gh api --method GET -F recursive=1 <endpoint>');
  const entries = Object.keys(state.contents).sort().map((file, index) => ({
    path: file,
    mode: '100644',
    type: 'blob',
    sha: (index + 1).toString(16).padStart(40, '0'),
  }));
  send({ sha: state.pull.head.sha, truncated: false, tree: entries });
} else if (path.startsWith(prefix + 'contents/')) {
  const file = path.slice((prefix + 'contents/').length);
  if (url.search !== '' || args.join(' ') !== 'api --method GET -f ref=' + state.pull.head.sha + ' ' + prefix.slice(1) + 'contents/' + file) fail('contents proof must use gh api --method GET -f ref=<head SHA> <endpoint>');
  const content = state.contents[file];
  if (content === undefined) fail('content unavailable');
  send({ encoding: 'base64', content: Buffer.from(content, 'utf8').toString('base64') });
} else if (path.startsWith(prefix + 'actions/workflows/') && path.endsWith('/runs')) {
  const id = Number(path.slice((prefix + 'actions/workflows/').length, -'/runs'.length));
  const workflow = state.workflows.find((item) => item.id === id);
  if (!workflow) fail('workflow unavailable');
  send(slurp ? [{ total_count: 1, workflow_runs: [workflow.run] }] : { total_count: 1, workflow_runs: [workflow.run] });
} else if (path.startsWith(prefix + 'actions/workflows/')) {
  const filename = path.slice((prefix + 'actions/workflows/').length);
  const workflow = state.workflows.find((item) => item.path.endsWith('/' + filename));
  if (!workflow) fail('workflow unavailable');
  send({ id: workflow.id, path: workflow.path });
} else if (path === root) {
  send({ id: 101, full_name: state.repository, default_branch: 'main' });
} else {
  fail('unexpected gh endpoint: ' + path);
}
`;

const SHIM_CS = String.raw`using System;
using System.Diagnostics;
using System.IO;
using System.Text;
internal static class Program {
  private static string Quote(string value) {
    var result = new StringBuilder();
    result.Append('"');
    int slashes = 0;
    foreach (char character in value) {
      if (character == '\\') { slashes++; continue; }
      if (character == '"') { result.Append('\\', slashes * 2 + 1); result.Append('"'); slashes = 0; continue; }
      result.Append('\\', slashes); slashes = 0; result.Append(character);
    }
    result.Append('\\', slashes * 2); result.Append('"');
    return result.ToString();
  }
  private static int Main(string[] args) {
    string script = Path.Combine(Path.GetDirectoryName(typeof(Program).Assembly.Location), "gh-shim.mjs");
    var start = new ProcessStartInfo();
    start.FileName = Environment.GetEnvironmentVariable("DSH_AUTO_MERGE_NODE");
    string command = Quote(script);
    foreach (string arg in args) command += " " + Quote(arg);
    start.Arguments = command;
    start.UseShellExecute = false;
    start.WorkingDirectory = Environment.CurrentDirectory;
    using (var process = Process.Start(start)) {
      process.WaitForExit();
      return process.ExitCode;
    }
  }
}`;
type Account = { readonly id: number; readonly login: string; readonly type: string };
interface Review {
  readonly id: number;
  readonly state: string;
  readonly commit_id: string;
  readonly submitted_at: string;
  readonly user: Account;
}
export type ChangedFile = { readonly filename: string; readonly status: string; readonly previous_filename?: string };
interface CheckRun {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly head_sha: string;
  readonly app: { readonly id: number; readonly slug: string };
  readonly details_url: string;
}
interface WorkflowRun {
  readonly id: number;
  readonly workflow_id: number;
  readonly path: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string;
  readonly head_sha: string;
  readonly head_branch: string;
  readonly run_attempt: number;
  readonly head_repository: { readonly full_name: string };
  readonly repository: { readonly full_name: string };
  readonly pull_requests: readonly { readonly number: number }[];
}
type Workflow = { readonly id: number; readonly path: string; readonly run: WorkflowRun };
interface Protection {
  readonly required_status_checks: {
    readonly strict: boolean;
    readonly contexts: readonly string[];
    readonly checks: readonly { readonly context: string; readonly app_id: number }[];
  };
  readonly enforce_admins: { readonly enabled: boolean };
}
interface Pull {
  readonly id: number;
  readonly number: number;
  readonly state: string;
  readonly draft: boolean;
  readonly merged: boolean;
  readonly merge_commit_sha: string | null;
  readonly mergeable: boolean;
  readonly mergeable_state: string;
  readonly auto_merge: null;
  readonly body: string;
  readonly user: Account;
  readonly head: { readonly sha: string; readonly ref: string; readonly repo: { readonly id: number; readonly full_name: string } };
  readonly base: { readonly sha: string; readonly ref: string; readonly repo: { readonly id: number; readonly full_name: string } };
  readonly changed_files: number;
  readonly commits: number;
}
type CommitEntry = {
  readonly sha: string;
  readonly commit: {
    readonly message: string;
    readonly author: { readonly email: string; readonly name: string };
    readonly committer: { readonly email: string; readonly name: string };
  };
  readonly author: Account;
  readonly committer: Account;
};
type WritePlan = {
  readonly mode: 'success' | 'unknown' | 'failed-merged';
  readonly mergeCommitSha?: string;
  readonly mainAfter?: string;
};
export interface Scenario {
  readonly repository: string;
  readonly prNumber: number;
  pull: Pull;
  files: ChangedFile[];
  checks: CheckRun[];
  readonly workflows: Workflow[];
  protection: Protection;
  reviews: Review[];
  commits: CommitEntry[];
  readonly accounts: Record<string, Account>;
  permissions: Record<string, string>;
  readonly contents: Record<string, string>;
  mainSha: string;
  readonly write?: WritePlan;
  changeReviewsAt?: number;
}
export interface Report {
  readonly schema_version: string;
  readonly decision: 'APPROVED' | 'BLOCKED';
  readonly automatic_merge_enabled: boolean;
  readonly merge_written: boolean;
  readonly tier: 'R0' | 'R1' | 'R2' | 'R3' | null;
  readonly files: readonly string[];
  readonly checks: readonly { readonly name: string; readonly state: string }[];
  readonly qualified_reviewers: readonly string[];
  readonly blockers: readonly string[];
  readonly execution_outcome: string;
  readonly write_result: string;
  readonly retry_allowed: boolean;
  readonly merge_commit?: string | null;
  readonly main_after?: string | null;
}
export type Fixture = { readonly repo: string; readonly base: string; readonly head: string };
export type Shim = { readonly directory: string };
export interface Invocation {
  readonly process: SpawnSyncReturns<string>;
  readonly report: Report | undefined;
  readonly calls: readonly string[][];
}
export function review(login: string, id: number, commit: string, state = 'APPROVED', type = 'User'): Review {
  return { id, state, commit_id: commit, submitted_at: '2026-01-02T00:00:00Z', user: { id, login, type } };
}
export function commitEntry(head: string, message: string): CommitEntry {
  const author = { id: 1001, login: 'author', type: 'User' };
  const identity = { email: 'author@example.test', name: 'Author' };
  return { sha: head, commit: { message, author: identity, committer: identity }, author, committer: author };
}
function createFixture(): Fixture {
  const value = makeRepo([
    {
      '.gitignore': 'node_modules/\n',
      'README.md': 'initial\n',
      'docs/configuration.md': 'initial\n',
      'scripts/config-reference.ts': CONFIG_GENERATOR,
      'scripts/dependency-reference.ts': CONFIG_GENERATOR,
    },
    {
      'README.md': 'updated\n',
      'docs/configuration.md': 'generated configuration\n',
    },
  ]);
  const [base, head] = value.shas as [string, string];
  git(value.repo, ['switch', '-C', 'main', base]);
  git(value.repo, ['remote', 'add', 'origin', `https://github.com/${REPO}.git`]);
  mkdirSync(join(value.repo, 'node_modules'), { recursive: true });
  return { repo: value.repo, base, head };
}

function createShim(): Shim {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-auto-merge-gh-'));
  writeFileSync(join(directory, 'gh-shim.mjs'), SHIM_JS, 'utf8');
  if (process.platform === 'win32') {
    const source = join(directory, 'gh-shim.cs');
    writeFileSync(source, SHIM_CS, 'utf8');
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    const compiler = ['Framework64', 'Framework']
      .map((name) => join(system, 'Microsoft.NET', name, 'v4.0.30319', 'csc.exe'))
      .find(existsSync);
    if (compiler === undefined) throw new Error('csc.exe unavailable for controlled gh shim');
    execFileSync(compiler, ['/nologo', '/target:exe', `/out:${join(directory, 'gh.exe')}`, source], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60_000,
    });
  } else {
    const path = join(directory, 'gh');
    writeFileSync(path, '#!/bin/sh\nexec "$DSH_AUTO_MERGE_NODE" "$(dirname "$0")/gh-shim.mjs" "$@"\n', 'utf8');
    chmodSync(path, 0o755);
  }
  return { directory };
}

export function createScenario(fixture: Fixture, tier: 'R0' | 'R1' = 'R1'): Scenario {
  const author: Account = { id: 1001, login: 'author', type: 'User' };
  const alice: Account = { id: 2002, login: 'alice', type: 'User' };
  const workflows: Workflow[] = CHECKS.map((item) => ({
    id: item.workflowId,
    path: `.github/workflows/${item.file}`,
    run: {
      id: item.runId,
      workflow_id: item.workflowId,
      path: `.github/workflows/${item.file}`,
      event: 'pull_request',
      status: 'completed',
      conclusion: 'success',
      head_sha: fixture.head,
      head_branch: 'feature',
      run_attempt: 1,
      head_repository: { full_name: REPO },
      repository: { full_name: REPO },
      pull_requests: [{ number: PR }],
    },
  }));
  const files: ChangedFile[] = [{ filename: tier === 'R0' ? 'docs/configuration.md' : 'README.md', status: 'modified' }];
  const body = [
    `风险分类：${tier === 'R0' ? '绿区' : '未知'}`,
    `审查头：${fixture.head}`,
    '审查决策：PASS',
    ...(tier === 'R0' ? [] : ['关键决策：', '- 保持人工合并｜暂不开放自动写入｜双向门：由独立提交回退']),
  ].join('\n');
  return {
    repository: REPO,
    prNumber: PR,
    pull: {
      id: 9001,
      number: PR,
      state: 'open',
      draft: false,
      merged: false,
      merge_commit_sha: null,
      mergeable: true,
      mergeable_state: 'clean',
      auto_merge: null,
      body,
      user: author,
      head: { sha: fixture.head, ref: 'feature', repo: { id: 101, full_name: REPO } },
      base: { sha: fixture.base, ref: 'main', repo: { id: 101, full_name: REPO } },
      changed_files: files.length,
      commits: 1,
    },
    files,
    checks: CHECKS.map((item, index) => ({
      id: index + 1,
      name: item.name,
      status: 'completed',
      conclusion: 'success',
      head_sha: fixture.head,
      app: ACTIONS_APP,
      details_url: `https://github.com/${REPO}/actions/runs/${item.runId}/job/${item.runId + 1000}`,
    })),
    workflows,
    protection: {
      required_status_checks: {
        strict: true,
        contexts: CHECKS.map((item) => item.name),
        checks: CHECKS.map((item) => ({ context: item.name, app_id: 15368 })),
      },
      enforce_admins: { enabled: true },
    },
    reviews: tier === 'R0' ? [] : [review(alice.login, alice.id, fixture.head)],
    commits: [commitEntry(fixture.head, 'docs: update\n')],
    accounts: { author, alice },
    permissions: { author: 'write', alice: 'write' },
    contents: {
      'docs/configuration.md': 'generated configuration\n',
      'docs/configuration.en.md': 'generated configuration en\n',
      'docs/dependencies.md': 'generated dependencies\n',
    },
    mainSha: fixture.base,
  };
}

function environment(shim: Shim, statePath: string, logPath: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  let originalPath = '';
  for (const [key, value] of Object.entries(process.env)) {
    const lower = key.toLowerCase();
    if (lower === 'path') {
      originalPath = value ?? '';
      continue;
    }
    if (lower.startsWith('event_') || CLEARED_ENV.has(lower)) continue;
    env[key] = value;
  }
  env.PATH = [shim.directory, dirname(process.execPath), originalPath].filter(Boolean).join(delimiter);
  env.DSH_AUTO_MERGE_NODE = process.execPath;
  env.DSH_AUTO_MERGE_STATE = statePath;
  env.DSH_AUTO_MERGE_LOG = logPath;
  return env;
}

export function readCalls(path: string): string[][] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
}

export function invoke(
  fixture: Fixture,
  shim: Shim,
  statePath: string,
  logPath: string,
  outputPath: string,
  apply: boolean,
  cwd = ROOT,
): Invocation {
  const args = [CLI, '--repo', fixture.repo, '--pr', String(PR), '--output', outputPath, ...(apply ? ['--apply'] : [])];
  const child = spawnSync(process.execPath, args, {
    cwd,
    env: environment(shim, statePath, logPath),
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  const written = resolve(cwd, outputPath);
  const report = existsSync(written) ? (JSON.parse(readFileSync(written, 'utf8')) as Report) : undefined;
  return { process: child, report, calls: readCalls(logPath) };
}

export function runScenario(fixture: Fixture, shim: Shim, state: Scenario, apply: boolean): Invocation {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-auto-merge-case-'));
  try {
    const statePath = join(directory, 'state.json');
    const logPath = join(directory, 'calls.jsonl');
    writeFileSync(statePath, JSON.stringify(state), 'utf8');
    return invoke(fixture, shim, statePath, logPath, join(directory, 'report.json'), apply);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export const isWrite = (args: readonly string[]): boolean =>
  (args[0] === 'pr' && args[1] === 'merge') ||
  (args[0] === 'api' && args.some((value, index) => ['--method', '-X'].includes(value) && args[index + 1] !== 'GET'));

export interface Harness {
  readonly fixture: Fixture;
  readonly shim: Shim;
  dispose(): void;
}

export function createHarness(): Harness {
  const fixture = createFixture();
  const shim = createShim();
  return {
    fixture,
    shim,
    dispose: () =>
      [fixture.repo, shim.directory].forEach((path) => rmSync(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })),
  };
}
