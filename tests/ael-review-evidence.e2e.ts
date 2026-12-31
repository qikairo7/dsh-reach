import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const REPOSITORY = 'qikairo7/dsh-reach';
const CLI = resolve(import.meta.dirname, '../scripts/pr-review/run-evidence.ts');
const CHECK_LOG = 'ael check: 30 entities | 0 active changes | 0 errors, 0 warnings\n';
const WARN_LOG = 'ael check: 30 entities | 0 active changes | 0 errors, 1 warnings\n';
const E2E_SUMMARY = 'Merged E2E: 471 selected, 471 passed, 0 failed, 0 skipped in 123 ms';
const E2E_LOG = ['PASS logic › changed verifier case (12 ms)', 'PASS logic › unchanged verifier case (13 ms)', E2E_SUMMARY, ''].join('\n');
const SAMPLE = 'sk-' + 'sample'.repeat(3);
const OLD_SOURCE = "const fixture = '" + SAMPLE + "';";
const DEMO_SOURCE = "test('changed verifier case', () => {});\n";
const UNCHANGED_SOURCE = "test('unchanged verifier case', () => {});\n";
const ACTIONS_API = 'repos/' + REPOSITORY + '/actions/';
const RUN_202 = ACTIONS_API + 'runs/202';
const JOBS_202 = ACTIONS_API + 'runs/202/attempts/1/jobs?per_page=100';
const CHECK_STEPS = ['Check AEL contracts', 'Vet AEL specification'];
const E2E_STEPS = ['Run E2E with coverage gate'];

const PRELOAD_SOURCE = String.raw`
import cp from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const original = cp.execFileSync;
const fail = (message) => { const error = new Error(message); error.status = 1; error.stderr = 'HTTP 404 ' + message; throw error; };
cp.execFileSync = (command, args, options) => {
  if (command !== 'gh') return original(command, args, options);
  const list = Array.from(args || []).map(String);
  const endpoint = list.find((arg) => arg.startsWith('repos/'));
  if (list[0] !== 'api' || !endpoint) fail('unexpected gh command');
  appendFileSync(process.env.FAKE_GH_LOG, endpoint + '\n');
  const state = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
  const job = /\/actions\/jobs\/(\d+)\/logs$/u.exec(endpoint)?.[1];
  if (job) { const log = state.logs && state.logs[job]; if (typeof log !== 'string') fail('missing job log'); return Buffer.from(log); }
  if (!(endpoint in (state.responses || {}))) fail('unexpected endpoint ' + endpoint);
  return Buffer.from(JSON.stringify(state.responses[endpoint]));
};
syncBuiltinESMExports();
`;
type FakeRun = { run_attempt: number; head_sha: string };
type FakeJob = { head_sha: string } & Record<string, unknown>;
type FakeState = { responses: Record<string, unknown>; logs: Record<string, string> };
type EvidenceRun = { id: number; attempt: number; job: number; workflow: string; head: string };
type EvidenceRecord = {
  kind: string;
  head: string;
  batch?: { index: number; total: number };
  verifiers: { path: string; sha: string; bytes: number; source: string; redacted: boolean }[];
  runs: EvidenceRun[];
};
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function listEndpoint(head: string, workflow: string): string {
  return ACTIONS_API + 'workflows/' + workflow + '/runs?event=pull_request&head_sha=' + head + '&per_page=1';
}

function gitEnvironment(root: string, config: string): NodeJS.ProcessEnv {
  const home = { HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root, TEMP: root, TMP: root, TMPDIR: root };
  const git = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0' };
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? '', ...home, ...git };
  for (const key of ['SystemRoot', 'ComSpec', 'PATHEXT'] as const) if (process.env[key] !== undefined) env[key] = process.env[key];
  return env;
}

function git(cwd: string, env: NodeJS.ProcessEnv, args: readonly string[]): string {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 30_000 }).trim();
}

function writeRepoFile(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function commit(root: string, env: NodeJS.ProcessEnv, message: string): string {
  git(root, env, ['add', '-A']);
  git(root, env, ['commit', '-q', '-m', message]);
  return git(root, env, ['rev-parse', 'HEAD']);
}

const pins = (e: Record<string, { path: string; hash: string }>) => {
  const entities = Object.fromEntries(Object.entries(e).map(([k, v]) => [k, { verifier_files: { [v.path]: { content_hash: v.hash } } }]));
  return JSON.stringify({ entities });
};

function createFixture(kind: 'change' | 'pin-only' | 'no-pin' | 'traversal') {
  const root = mkdtempSync(join(tmpdir(), 'ael-review-evidence-'));
  const file = (name: string) => join(root, name);
  const dir = file('repo'),
    config = file('empty.gitconfig'),
    preload = file('fake-gh.mjs');
  const statePath = file('gh-state.json'),
    logPath = file('gh-calls.log'),
    outputPath = file('linked-evidence.json');
  writeFileSync(config, '[user]\n\tname = A\n\temail = a@b.c\n[commit]\n\tgpgsign = false\n');
  writeFileSync(preload, PRELOAD_SOURCE);
  mkdirSync(dir, { recursive: true });
  const env = gitEnvironment(root, config);
  git(dir, env, ['init', '-q', '-b', 'main']);
  writeRepoFile(dir, 'REVIEW.md', '# REVIEW policy\n');
  for (const workflow of ['check.yml', 'e2e-agent.yml']) writeRepoFile(dir, '.github/workflows/' + workflow, 'name: ' + workflow + '\n');
  writeRepoFile(dir, 'tests/unchanged.e2e.ts', UNCHANGED_SOURCE);
  const other = { path: 'tests/unchanged.e2e.ts', hash: digest(UNCHANGED_SOURCE) };
  const demo = { path: 'tests/demo.e2e.ts', hash: digest(DEMO_SOURCE) };
  const old = { path: 'tests/removed.e2e.ts', hash: digest(OLD_SOURCE) };
  if (kind === 'change') writeRepoFile(dir, old.path, OLD_SOURCE);
  writeRepoFile(
    dir,
    '.ael/ael.pins',
    kind === 'change' || kind === 'pin-only' ? pins({ 'invariant.other': other, 'invariant.deleted': old }) : pins({}),
  );
  if (kind === 'pin-only') writeRepoFile(dir, old.path, OLD_SOURCE);
  const base = commit(dir, env, 'base');
  git(dir, env, ['checkout', '-q', '-b', 'review']);
  if (kind === 'change') writeRepoFile(dir, '.ael/ael.pins', pins({ 'invariant.other': other, 'invariant.demo': demo }));
  if (kind === 'change') {
    writeRepoFile(dir, 'tests/demo.e2e.ts', DEMO_SOURCE);
    rmSync(join(dir, old.path));
  }
  if (kind === 'no-pin') writeRepoFile(dir, 'README.md', 'updated\n');
  if (kind === 'pin-only') writeRepoFile(dir, '.ael/ael.pins', pins({ 'invariant.other': other }));
  if (kind === 'traversal') writeRepoFile(dir, '.ael/ael.pins', pins({ 'invariant.demo': { ...demo, path: 'tests/../outside.e2e.ts' } }));
  if (kind === 'traversal') writeRepoFile(dir, 'outside.e2e.ts', DEMO_SOURCE);
  const head = commit(dir, env, 'head');
  git(dir, env, ['checkout', '-q', 'main']);
  return { root, dir, config, preload, statePath, logPath, outputPath, base, head };
}

type Fixture = ReturnType<typeof createFixture>;

const RUN_BASE = { event: 'pull_request', head_repository: { full_name: REPOSITORY }, head_branch: 'review' };
const RUN_DONE = { conclusion: 'success', status: 'completed' };
const SUCCESS = (name: string) => ({ name, conclusion: 'success' });

const workflowRun = (id: number, path: string, head: string) =>
  Object.assign({ id, run_attempt: 1, path, head_sha: head }, RUN_BASE, RUN_DONE);

function jobResponse(id: number, runId: number, name: string, head: string, steps: string[]) {
  const common = { id, run_id: runId, run_attempt: 1, head_sha: head, name, labels: ['windows-latest'], conclusion: 'success' };
  return { jobs: [{ ...common, steps: steps.map(SUCCESS) }] };
}

function validState(fixture: Fixture): FakeState {
  const run = (id: number, workflow: string) => workflowRun(id, '.github/workflows/' + workflow, fixture.head);
  return {
    responses: {
      [listEndpoint(fixture.head, 'check.yml')]: { workflow_runs: [run(101, 'check.yml')] },
      [listEndpoint(fixture.head, 'e2e-agent.yml')]: { workflow_runs: [run(202, 'e2e-agent.yml')] },
      [ACTIONS_API + 'runs/101']: run(101, 'check.yml'),
      [ACTIONS_API + 'runs/202']: run(202, 'e2e-agent.yml'),
      [ACTIONS_API + 'runs/101/attempts/1/jobs?per_page=100']: jobResponse(1001, 101, 'check', fixture.head, CHECK_STEPS),
      [ACTIONS_API + 'runs/202/attempts/1/jobs?per_page=100']: jobResponse(2002, 202, 'agent-e2e', fixture.head, E2E_STEPS),
    },
    logs: { '1001': CHECK_LOG, '2002': E2E_LOG },
  };
}

function runCli(fixture: Fixture, state: FakeState) {
  writeFileSync(fixture.statePath, JSON.stringify(state));
  rmSync(fixture.logPath, { force: true });
  rmSync(fixture.outputPath, { force: true });
  const auth = { GH_CONFIG_DIR: fixture.root, GH_TOKEN: 'fixture', GITHUB_REPOSITORY: REPOSITORY, GITHUB_REF: 'refs/heads/main' };
  const target = { GITHUB_SHA: fixture.base, HEAD_SHA: fixture.head, PR_NUMBER: '1', RUNNER_TEMP: fixture.root };
  const fake = { FAKE_GH_STATE: fixture.statePath, FAKE_GH_LOG: fixture.logPath };
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(fixture.preload).href, CLI], {
    cwd: fixture.dir,
    env: { ...gitEnvironment(fixture.root, fixture.config), ...auth, ...target, ...fake },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  const calls = existsSync(fixture.logPath) ? readFileSync(fixture.logPath, 'utf8').split(/\r?\n/u).filter(Boolean) : [];
  const record = existsSync(fixture.outputPath) ? (JSON.parse(readFileSync(fixture.outputPath, 'utf8')) as EvidenceRecord[]) : undefined;
  return { result, calls, record };
}

function withFixture(kind: 'change' | 'pin-only' | 'no-pin' | 'traversal', check: (fixture: Fixture) => void): void {
  const fixture = createFixture(kind);
  try {
    check(fixture);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

function firstJob(state: FakeState): FakeJob {
  const response = state.responses[JOBS_202] as { jobs: FakeJob[] };
  const job = response.jobs[0];
  if (!job) throw new Error('missing job');
  return job;
}

const staleAttempt = (state: FakeState) => Object.assign(state.responses[RUN_202] as FakeRun, { run_attempt: 2 });
const wrongRunSha = (state: FakeState) => Object.assign(state.responses[RUN_202] as FakeRun, { head_sha: 'f'.repeat(40) });
const wrongJobSha = (state: FakeState) => Object.assign(firstJob(state), { head_sha: 'f'.repeat(40) });
const warnAel = (state: FakeState) => Object.assign(state.logs, { '1001': WARN_LOG });

test.describe('AEL 验证器变更取证', { platforms: ['node'], tags: ['smoke', 'review'] }, () => {
  test('从对应提交导出变更与移除的验证器，遮蔽模拟凭据并绑定 Windows 验收', () => {
    withFixture('change', (fixture) => {
      const { result, calls, record } = runCli(fixture, validState(fixture));
      expect(result.status, result.stderr).toBe(0);
      expect(record).toHaveLength(1);
      const item = record?.[0];
      if (!item) throw new Error('missing linked evidence');
      expect(item).toMatchObject({ kind: 'verifier-change', head: fixture.head });
      expect(item.verifiers).toEqual([
        { path: 'tests/demo.e2e.ts', sha: fixture.head, bytes: Buffer.byteLength(DEMO_SOURCE), source: DEMO_SOURCE, redacted: false },
        {
          path: 'tests/removed.e2e.ts',
          sha: fixture.base,
          bytes: Buffer.byteLength(OLD_SOURCE),
          source: OLD_SOURCE.replace(SAMPLE, '[REDACTED]'),
          redacted: true,
        },
      ]);
      expect(JSON.stringify(item)).not.toContain(SAMPLE);
      expect(item.runs).toHaveLength(2);
      const checkRun = item.runs.find((run) => run.workflow === 'check.yml');
      const e2eRun = item.runs.find((run) => run.workflow === 'e2e-agent.yml');
      if (!checkRun || !e2eRun) throw new Error('missing workflow evidence');
      expect(checkRun).toMatchObject({ id: 101, attempt: 1, job: 1001, workflow: 'check.yml', head: fixture.head });
      expect(checkRun).toMatchObject({ contracts: CHECK_LOG.trim(), vet: true });
      expect(e2eRun).toMatchObject({ id: 202, attempt: 1, job: 2002, workflow: 'e2e-agent.yml', head: fixture.head });
      expect(e2eRun).toMatchObject({ summary: E2E_SUMMARY, matchedTestTitles: ['changed verifier case'] });
      expect(calls).toContain(listEndpoint(fixture.head, 'check.yml'));
      expect(calls).toContain(listEndpoint(fixture.head, 'e2e-agent.yml'));
      expect(calls).toContain(ACTIONS_API + 'jobs/1001/logs');
      expect(calls).toContain(ACTIONS_API + 'jobs/2002/logs');
    });
  });

  test('非 pin、越界路径、过期 attempt、错误 SHA 与 AEL 警告均被正确处理', () => {
    withFixture('no-pin', (fixture) => {
      const { result, calls, record } = runCli(fixture, { responses: {}, logs: {} });
      expect(result.status, result.stderr).toBe(0);
      expect(record).toEqual([]);
      expect(calls).toEqual([]);
    });
    withFixture('traversal', (fixture) => {
      const { result, calls, record } = runCli(fixture, { responses: {}, logs: {} });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('Unsupported verifier path');
      expect(record).toBeUndefined();
      expect(calls).toEqual([]);
    });
    withFixture('change', (fixture) => {
      for (const [name, mutate, message] of [
        ['过期 attempt', staleAttempt, /Stale verification run/u],
        ['错误运行 SHA', wrongRunSha, /Stale verification run/u],
        ['错误作业 SHA', wrongJobSha, /Mismatched evidence job/u],
        ['AEL 警告', warnAel, /Missing clean AEL evidence/u],
      ] as const) {
        const state = validState(fixture);
        mutate(state);
        const { result, record } = runCli(fixture, state);
        expect(result.status, name).not.toBe(0);
        expect(result.stderr, name).toMatch(message);
        expect(record, name).toBeUndefined();
      }
    });
  });

  test('仅移除 pin 时保留未修改验证器的基线来源和完整 Windows 验收', () => {
    withFixture('pin-only', (fixture) => {
      const { result, record } = runCli(fixture, validState(fixture));
      expect(result.status, result.stderr).toBe(0);
      expect(record).toHaveLength(1);
      expect(record?.[0]?.verifiers).toEqual([
        {
          path: 'tests/removed.e2e.ts',
          sha: fixture.base,
          bytes: Buffer.byteLength(OLD_SOURCE),
          source: OLD_SOURCE.replace(SAMPLE, '[REDACTED]'),
          redacted: true,
        },
      ]);
      expect(record?.[0]?.runs).toHaveLength(2);
    });
  });

  test('验证器源码超过总预算时按原单批上限分批，保留完整来源与连续编号', () => {
    withFixture('change', (fixture) => {
      git(fixture.dir, gitEnvironment(fixture.root, fixture.config), ['checkout', '-q', 'review']);
      const large = (label: string) => `export const ${label} = "${'x'.repeat(80_000)}";\ntest('large ${label}', () => {});\n`;
      const first = { path: 'tests/large-first.e2e.ts', hash: '' };
      const second = { path: 'tests/large-second.e2e.ts', hash: '' };
      first.hash = digest(large('first'));
      second.hash = digest(large('second'));
      writeRepoFile(fixture.dir, first.path, large('first'));
      writeRepoFile(fixture.dir, second.path, large('second'));
      writeRepoFile(fixture.dir, '.ael/ael.pins', pins({ 'invariant.first': first, 'invariant.second': second }));
      fixture.head = commit(fixture.dir, gitEnvironment(fixture.root, fixture.config), 'large verifiers');
      git(fixture.dir, gitEnvironment(fixture.root, fixture.config), ['checkout', '-q', 'main']);
      const state = validState(fixture);
      state.logs['2002'] = [
        'PASS logic › large first (10 ms)',
        'PASS logic › large second (11 ms)',
        'PASS logic › unchanged verifier case (12 ms)',
        E2E_SUMMARY,
        '',
      ].join('\n');
      const { result, record } = runCli(fixture, state);
      expect(result.status, result.stderr).toBe(0);
      expect(record).toHaveLength(2);
      expect(record?.map((item) => item.batch)).toEqual([
        { index: 0, total: 2 },
        { index: 1, total: 2 },
      ]);
      const verifiers = record?.flatMap((item) => item.verifiers) ?? [];
      expect(verifiers.map((item) => item.path).sort()).toEqual(
        ['tests/large-first.e2e.ts', 'tests/large-second.e2e.ts', 'tests/removed.e2e.ts', 'tests/unchanged.e2e.ts'].sort(),
      );
      expect(verifiers.find((item) => item.path === first.path)?.source).toBe(large('first'));
      expect(verifiers.find((item) => item.path === second.path)?.source).toBe(large('second'));
      expect(verifiers.reduce((total, item) => total + Buffer.byteLength(item.source), 0)).toBeGreaterThan(145_000);
      for (const item of record ?? []) {
        expect(JSON.stringify(item).length).toBeLessThanOrEqual(210_000);
        expect(item.runs).toHaveLength(2);
      }
    });
  });

  test('JSON 转义使真实请求超限时在写入证据前失败', () => {
    withFixture('change', (fixture) => {
      const env = gitEnvironment(fixture.root, fixture.config);
      git(fixture.dir, env, ['checkout', '-q', 'review']);
      const source = `export const quoted = "${"'".repeat(135_000)}";\ntest('quoted verifier case', () => {});\n`;
      const verifier = { path: 'tests/quoted.e2e.ts', hash: digest(source) };
      writeRepoFile(fixture.dir, verifier.path, source);
      writeRepoFile(fixture.dir, '.ael/ael.pins', pins({ 'invariant.quoted': verifier }));
      fixture.head = commit(fixture.dir, env, 'quoted verifier');
      git(fixture.dir, env, ['checkout', '-q', 'main']);
      const state = validState(fixture);
      state.logs['2002'] = ['PASS logic › quoted verifier case (10 ms)', E2E_SUMMARY, ''].join('\n');
      const { result, record } = runCli(fixture, state);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('Review input exceeds the 210000-character limit');
      expect(record).toBeUndefined();
    });
  });
});
