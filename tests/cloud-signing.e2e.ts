import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

const REPOSITORY = 'qikairo7/dsh-reach';
const PR_NUMBER = 17;
const RUN_ID = '9001';
const OTHER_SHA = 'f'.repeat(40);
const SCRIPT = resolve(import.meta.dirname, '../scripts/pr-review/cloud-identity.ts');

const PRELOAD_SOURCE = String.raw`
import cp from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const realExecFileSync = cp.execFileSync;

function writeLog(entry) {
  const path = process.env.FAKE_GH_LOG;
  if (!path) throw new Error('Missing FAKE_GH_LOG');
  appendFileSync(path, JSON.stringify(entry) + '\n');
}

function fail(message) {
  const error = new Error(message);
  error.status = 1;
  error.stdout = '';
  error.stderr = 'HTTP 404 ' + message;
  throw error;
}

function respond(text, options) {
  return options && options.encoding && options.encoding !== 'buffer' ? text : Buffer.from(text, 'utf8');
}

function fakeGh(rawArgs, options) {
  const args = Array.from(rawArgs || []).map(String);
  writeLog({ kind: 'gh', args });
  if (args[0] !== 'api') fail('unexpected gh command');
  let method = 'GET';
  let endpoint = '';
  let input = null;
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--method') {
      method = String(args[index + 1] || 'GET').toUpperCase();
      index += 1;
    } else if (arg === '--input') {
      const source = String(args[index + 1] || '');
      input =
        source === '-' ? String(options && options.input !== undefined ? options.input : '') : readFileSync(source, 'utf8');
      index += 1;
    } else if (arg === '-H') {
      index += 1;
    } else if (!arg.startsWith('-')) {
      endpoint = arg;
    }
  }
  const statePath = process.env.FAKE_GH_STATE;
  if (!statePath) fail('Missing FAKE_GH_STATE');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  const clean = endpoint.split('?')[0];
  const pull = 'repos/' + state.repo + '/pulls/' + state.pr.number;
  const list = 'repos/' + state.repo + '/commits/' + state.pr.head.sha + '/pulls';
  const dispatch = 'repos/' + state.repo + '/actions/workflows/green-zone.yml/dispatches';
  if (method === 'GET' && clean === pull) return respond(JSON.stringify(state.pr), options);
  if (method === 'GET' && clean === list) return respond(JSON.stringify([state.pr]), options);
  if (method === 'POST' && clean === dispatch) {
    if (!input) fail('missing dispatch input');
    writeLog({ kind: 'dispatch', endpoint: clean, input: JSON.parse(input) });
    return respond('{}', options);
  }
  return fail('unexpected gh api ' + method + ' ' + endpoint);
}

cp.execFileSync = function patchedExecFileSync(command, args, options) {
  if (command === 'gh') return fakeGh(args, options);
  return realExecFileSync(command, args, options);
};

syncBuiltinESMExports();
`;

interface Fixture {
  root: string;
  dir: string;
  config: string;
  preload: string;
  statePath: string;
  logPath: string;
  outputPath: string;
  baseSha: string;
  headSha: string;
  workflowSha: string;
  redLineSha: string;
  privateKey: string;
  publicKey: string;
  publicKeyObject: KeyObject;
}

interface ExpectedRevision {
  policy: number;
  repo: string;
  pr: number;
  base: string;
  mergeBase: string;
  head: string;
  paths: string[];
  digest: string;
  roles: string[];
  e2e: string;
}

interface CallRecord {
  kind: 'gh' | 'dispatch';
  args?: string[];
  endpoint?: string;
  input?: { ref?: string; inputs?: { pr_number?: string; review_receipt?: string } };
}

function gitEnvironment(root: string, config: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    USERPROFILE: root,
    XDG_CONFIG_HOME: root,
    TEMP: root,
    TMP: root,
    TMPDIR: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: config,
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_TERMINAL_PROMPT: '0',
  };
  for (const key of ['SystemRoot', 'ComSpec', 'PATHEXT'] as const) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function cliEnvironment(fixture: Fixture, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...gitEnvironment(fixture.root, fixture.config),
    GH_CONFIG_DIR: fixture.root,
    GH_TOKEN: 'offline-fixture-token',
    GITHUB_REPOSITORY: REPOSITORY,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: fixture.baseSha,
    GITHUB_RUN_ID: RUN_ID,
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_OUTPUT: fixture.outputPath,
    RUNNER_TEMP: fixture.root,
    FAKE_GH_STATE: fixture.statePath,
    FAKE_GH_LOG: fixture.logPath,
    ...extra,
  };
}

function git(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv): string {
  return execFileSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function signingGit(cwd: string, env: NodeJS.ProcessEnv, args: readonly string[]): string {
  return execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', ...args], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function createFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'cloud-signing-'));
  const dir = join(root, 'repo');
  const remote = join(root, 'remote.git');
  const config = join(root, 'empty.gitconfig');
  const preload = join(root, 'fake-gh.mjs');
  const statePath = join(root, 'gh-state.json');
  const logPath = join(root, 'gh-calls.jsonl');
  const outputPath = join(root, 'github-output.txt');
  writeFileSync(config, '');
  writeFileSync(preload, PRELOAD_SOURCE);
  writeFileSync(logPath, '');
  writeFileSync(outputPath, '');
  mkdirSync(dir, { recursive: true });
  const env = gitEnvironment(root, config);
  git(dir, ['init', '-q', '-b', 'main'], env);
  git(dir, ['config', 'user.email', 'cloud-signing@example.invalid'], env);
  git(dir, ['config', 'user.name', 'Cloud Signing Test'], env);
  git(dir, ['config', 'commit.gpgsign', 'false'], env);
  writeFileSync(join(dir, 'base.txt'), 'base\n');
  git(dir, ['add', 'base.txt'], env);
  git(dir, ['commit', '-q', '-m', 'base'], env);
  const baseSha = git(dir, ['rev-parse', 'HEAD'], env);
  git(dir, ['checkout', '-q', '-b', 'review'], env);
  writeFileSync(join(dir, 'README.md'), '# Fixture\n');
  git(dir, ['add', 'README.md'], env);
  git(dir, ['commit', '-q', '-m', 'review change'], env);
  const headSha = git(dir, ['rev-parse', 'HEAD'], env);
  git(dir, ['checkout', '-q', 'main'], env);
  git(dir, ['checkout', '-q', '-b', 'workflow'], env);
  mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(dir, '.github', 'workflows', 'fixture.yml'), 'name: Fixture\n');
  git(dir, ['add', '.github/workflows/fixture.yml'], env);
  git(dir, ['commit', '-q', '-m', 'workflow change'], env);
  const workflowSha = git(dir, ['rev-parse', 'HEAD'], env);
  git(dir, ['checkout', '-q', 'main'], env);
  git(dir, ['checkout', '-q', '-b', 'red-line'], env);
  writeFileSync(join(dir, 'package.json'), '{"name":"fixture"}\n');
  git(dir, ['add', 'package.json'], env);
  git(dir, ['commit', '-q', '-m', 'red-line change'], env);
  const redLineSha = git(dir, ['rev-parse', 'HEAD'], env);
  git(dir, ['checkout', '-q', 'main'], env);
  git(root, ['init', '--bare', '-q', remote], env);
  git(dir, ['remote', 'add', 'origin', remote], env);
  git(dir, ['push', '-q', 'origin', 'main', 'review', 'workflow', 'red-line'], env);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    root,
    dir,
    config,
    preload,
    statePath,
    logPath,
    outputPath,
    baseSha,
    headSha,
    workflowSha,
    redLineSha,
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    publicKeyObject: publicKey,
  };
}

function writeState(fixture: Fixture, overrides: { baseSha?: string; headSha?: string; headRef?: string; state?: string } = {}): void {
  const state = {
    repo: REPOSITORY,
    pr: {
      number: PR_NUMBER,
      state: overrides.state ?? 'open',
      draft: false,
      title: 'Fixture PR',
      body: '',
      changed_files: 1,
      additions: 1,
      deletions: 0,
      mergeable_state: 'clean',
      head: {
        sha: overrides.headSha ?? fixture.headSha,
        ref: overrides.headRef ?? 'review',
        repo: { full_name: REPOSITORY },
      },
      base: {
        sha: overrides.baseSha ?? fixture.baseSha,
        ref: 'main',
      },
      user: { login: 'fixture' },
    },
  };
  writeFileSync(fixture.statePath, JSON.stringify(state));
}

function resetLog(fixture: Fixture): void {
  writeFileSync(fixture.logPath, '');
}

function readCalls(fixture: Fixture): CallRecord[] {
  const raw = readFileSync(fixture.logPath, 'utf8');
  return raw
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CallRecord);
}

function dispatchCalls(fixture: Fixture): CallRecord[] {
  return readCalls(fixture).filter((call) => call.kind === 'dispatch');
}

function expectNoRemoteWrites(fixture: Fixture): void {
  const writes = readCalls(fixture).filter(
    (call) =>
      call.kind !== 'gh' ||
      call.args?.some(
        (arg, index) =>
          /^(?:POST|PUT|PATCH|DELETE)$/iu.test(arg) ||
          ((arg === '-X' || arg === '--method') && !/^GET$/iu.test(call.args?.[index + 1] ?? 'GET')),
      ),
  );
  expect(writes).toEqual([]);
}

function expectedRevision(fixture: Fixture, headSha = fixture.headSha): ExpectedRevision {
  const env = gitEnvironment(fixture.root, fixture.config);
  const mergeBase = signingGit(fixture.dir, env, ['merge-base', '--all', fixture.baseSha, headSha]).trim();
  const diffFlags = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
  const rawPaths = signingGit(fixture.dir, env, [...diffFlags, '--name-only', '-z', mergeBase, headSha]);
  const paths = rawPaths.split('\0').filter(Boolean).sort();
  const formatFlags = ['--no-color', '--full-index', '--binary', '--diff-algorithm=myers', '--src-prefix=a/', '--dst-prefix=b/'];
  const diff = signingGit(fixture.dir, env, [...diffFlags, ...formatFlags, mergeBase, headSha]);
  const redLine = paths.includes('package.json');
  return {
    policy: 2,
    repo: REPOSITORY,
    pr: PR_NUMBER,
    base: fixture.baseSha,
    mergeBase,
    head: headSha,
    paths,
    digest: createHash('sha256').update(diff).digest('hex'),
    roles: redLine ? ['regression', 'acceptance', 'security'] : ['regression'],
    e2e: redLine ? 'incremental' : 'logic',
  };
}

function validVerdict(revision: ExpectedRevision, evidence?: string[]) {
  const items = evidence ?? revision.paths.map((path) => `${path}:1 fixture`);
  return {
    revision,
    reports: revision.roles.map((role) => ({ role, status: 'PASS', evidence: items, missing: [], findings: [], unread: [] })),
    prior: null,
    timestamp: Date.now(),
  };
}

function decisionOf(attempt: string, verdict: ReturnType<typeof validVerdict>): string {
  return Buffer.from(JSON.stringify({ attempt, verdict })).toString('base64url');
}

function runCli(fixture: Fixture, mode: 'resolve' | 'sign', extra: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(fixture.preload).href, SCRIPT, mode], {
    cwd: fixture.dir,
    env: cliEnvironment(fixture, extra),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  return result;
}

function signEnvironment(fixture: Fixture, decision: string, overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    PR_NUMBER: String(PR_NUMBER),
    HEAD_SHA: fixture.headSha,
    REVIEW_SIGNER: fixture.privateKey,
    CLOUD_REVIEW_PUBLIC_KEY: fixture.publicKey,
    DECISION: decision,
    ...overrides,
  };
}

function expectReceipt(fixture: Fixture, receipt: string | undefined, revision: ExpectedRevision) {
  if (!receipt) throw new Error('missing review receipt');
  const parts = receipt.split('.');
  expect(parts).toHaveLength(2);
  const [body, signature] = parts;
  expect(verify(null, Buffer.from(body), fixture.publicKeyObject, Buffer.from(signature, 'base64url'))).toBe(true);
  const decoded: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  const { reports } = validVerdict(revision);
  expect(decoded).toMatchObject({ revision, reports, prior: null });
}

test.describe('云端独立审查身份签发', { platforms: ['node'], tags: ['smoke', 'review'] }, () => {
  test('resolve 与 sign 在隔离仓库完成同仓 PR 正常签发和 dispatch', () => {
    const fixture = createFixture();
    try {
      writeState(fixture);
      resetLog(fixture);
      writeFileSync(fixture.outputPath, '');
      const resolved = runCli(fixture, 'resolve', { HEAD_SHA: fixture.headSha });
      expect(resolved.status, resolved.stderr).toBe(0);
      expect(readFileSync(fixture.outputPath, 'utf8')).toBe(`pr=${PR_NUMBER}\nhead=${fixture.headSha}\n`);
      const resolveCalls = readCalls(fixture);
      expect(
        resolveCalls.some(
          (call) => call.kind === 'gh' && call.args?.includes(`repos/${REPOSITORY}/commits/${fixture.headSha}/pulls?per_page=100`) === true,
        ),
      ).toBe(true);
      expect(
        resolveCalls.some((call) => call.kind === 'gh' && call.args?.includes(`repos/${REPOSITORY}/pulls/${PR_NUMBER}`) === true),
      ).toBe(true);
      expect(dispatchCalls(fixture)).toEqual([]);
      const revision = expectedRevision(fixture);
      const decision = decisionOf(`${RUN_ID}.1`, validVerdict(revision));
      resetLog(fixture);
      const signed = runCli(fixture, 'sign', signEnvironment(fixture, decision));
      expect(signed.status, signed.stderr).toBe(0);
      const dispatches = dispatchCalls(fixture);
      expect(dispatches).toHaveLength(1);
      const payload = dispatches[0]?.input;
      expect(payload?.ref).toBe('main');
      expect(payload?.inputs?.pr_number).toBe(String(PR_NUMBER));
      expectReceipt(fixture, payload?.inputs?.review_receipt, revision);
      expect(existsSync(join(fixture.root, 'review.receipt'))).toBe(false);
      const log = readFileSync(fixture.logPath, 'utf8');
      expect(log).not.toContain('PRIVATE KEY');
      expect(log).not.toContain('offline-fixture-token');
      expect(signed.stdout + signed.stderr).not.toContain('PRIVATE KEY');
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('拒绝过期 attempt、过期 base/head、漏证和 workflow 变更且不触发 dispatch', () => {
    const fixture = createFixture();
    try {
      writeState(fixture);
      const revision = expectedRevision(fixture);
      const decision = decisionOf(`${RUN_ID}.1`, validVerdict(revision));
      const expectRejected = (payload: string, message: string, extra: NodeJS.ProcessEnv = {}) => {
        resetLog(fixture);
        const result = runCli(fixture, 'sign', signEnvironment(fixture, payload, extra));
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain(message);
        expect(dispatchCalls(fixture)).toEqual([]);
        expectNoRemoteWrites(fixture);
      };
      expectRejected(decisionOf(`${RUN_ID}.2`, validVerdict(revision)), 'STALE run');
      writeState(fixture, { baseSha: OTHER_SHA });
      expectRejected(decision, 'STALE or ineligible PR');
      writeState(fixture, { headSha: OTHER_SHA, headRef: 'review' });
      expectRejected(decision, 'STALE or ineligible PR');
      writeState(fixture);
      expectRejected(decisionOf(`${RUN_ID}.1`, validVerdict({ ...revision, base: OTHER_SHA, head: OTHER_SHA })), 'STALE run');
      expectRejected(decisionOf(`${RUN_ID}.1`, validVerdict(revision, [])), 'INCOMPLETE or BLOCKED review');
      writeState(fixture, { headSha: fixture.workflowSha, headRef: 'workflow' });
      expectRejected(decision, 'Requires explicit review or update from main', { HEAD_SHA: fixture.workflowSha });
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('红线 resolve 与 sign 完成含 security 的审查签发回执但不 dispatch，拒绝旧策略和无效安全审查', () => {
    const fixture = createFixture();
    try {
      const headSha = fixture.redLineSha;
      const redEnv = { HEAD_SHA: headSha };
      const prEndpoint = `repos/${REPOSITORY}/pulls/${PR_NUMBER}`;
      writeState(fixture, { headSha, headRef: 'red-line' });
      resetLog(fixture);
      writeFileSync(fixture.outputPath, '');
      const resolved = runCli(fixture, 'resolve', redEnv);
      expect(resolved.status, resolved.stderr).toBe(0);
      expect(readFileSync(fixture.outputPath, 'utf8')).toBe(`pr=${PR_NUMBER}\nhead=${headSha}\n`);
      expect(readCalls(fixture).some((call) => call.args?.includes(prEndpoint))).toBe(true);
      expectNoRemoteWrites(fixture);
      const revision = expectedRevision(fixture, headSha);
      expect(revision).toMatchObject({
        policy: 2,
        paths: ['package.json'],
        roles: ['regression', 'acceptance', 'security'],
        e2e: 'incremental',
      });
      writeFileSync(fixture.outputPath, '');
      resetLog(fixture);
      const signed = runCli(fixture, 'sign', signEnvironment(fixture, decisionOf(`${RUN_ID}.1`, validVerdict(revision)), redEnv));
      expect(signed.status, signed.stderr).toBe(0);
      expect(readCalls(fixture).some((call) => call.args?.includes(prEndpoint))).toBe(true);
      expectNoRemoteWrites(fixture);
      const saved = join(fixture.root, 'review.receipt');
      expect(readFileSync(fixture.outputPath, 'utf8')).toBe('manual_review=true\n');
      const receipt = readFileSync(saved, 'utf8');
      expectReceipt(fixture, receipt, revision);
      expect(signed.stdout + signed.stderr).not.toContain(receipt);
      rmSync(saved);
      expect(signed.stdout.trim().split(/\r?\n/u)).toHaveLength(1);
      expect(signed.stdout + signed.stderr).not.toContain('PRIVATE KEY');
      expect(signed.stdout + signed.stderr).not.toContain('offline-fixture-token');
      const verdict = validVerdict(revision);
      const withoutSecurity = verdict.reports.filter((report) => report.role !== 'security');
      const blockedSecurity = verdict.reports.map((report) => (report.role === 'security' ? { ...report, status: 'BLOCKED' } : report));
      for (const [payload, message] of [
        [decisionOf(`${RUN_ID}.1`, validVerdict({ ...revision, policy: 1 })), 'STALE'],
        [decisionOf(`${RUN_ID}.1`, { ...verdict, reports: withoutSecurity }), 'INCOMPLETE or BLOCKED review'],
        [decisionOf(`${RUN_ID}.1`, { ...verdict, reports: blockedSecurity }), 'INCOMPLETE or BLOCKED review'],
      ]) {
        writeFileSync(fixture.outputPath, '');
        resetLog(fixture);
        const rejected = runCli(fixture, 'sign', signEnvironment(fixture, payload, redEnv));
        expect(rejected.status, rejected.stderr).not.toBe(0);
        expect(rejected.stderr).toContain(message);
        expect(readFileSync(fixture.outputPath, 'utf8')).toBe('');
        expect(existsSync(saved)).toBe(false);
        expectNoRemoteWrites(fixture);
      }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
