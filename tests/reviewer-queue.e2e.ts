import { execFileSync, spawnSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'e2e';

interface PullFixture {
  state: string;
  draft: boolean;
  headSha: string;
}

interface CodexCall {
  role: string;
  from: string;
  head: string;
  prior: Record<string, unknown> | null;
  envKeys: string[];
  privateKeyLeaked: boolean;
}

interface FixtureState {
  main: string;
  queue: Array<{ number: number; draft: boolean }>;
  pulls: Record<string, PullFixture>;
  codexMode: 'pass' | 'incomplete' | 'malformed';
  requests: Array<{ method: string; endpoint: string }>;
  dispatches: Array<{ endpoint: string; payload: unknown }>;
  codex: CodexCall[];
}

interface ReceiptVerdict {
  revision: {
    repo: string;
    pr: number;
    base: string;
    mergeBase: string;
    head: string;
    paths: string[];
    roles: string[];
  };
  reports: Array<{
    role: string;
    status: string;
    evidence: string[];
    missing: string[];
    findings: string[];
    unread: string[];
  }>;
  prior: string | null;
  timestamp: number;
}

interface DispatchPayload {
  ref: string;
  inputs: {
    pr_number: string;
    review_receipt: string;
  };
}

const fixtureSource = `
  import cp from 'node:child_process';
  import { readFileSync, writeFileSync } from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';

  const actual = cp.execFileSync;
  const statePath = process.env.FIXTURE_STATE;
  const privateKey = process.env.REVIEW_PRIVATE_KEY ?? '';
  const repo = 'qikairo7/dsh-reach';
  const readState = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const writeState = (state) => writeFileSync(statePath, JSON.stringify(state));
  const json = (value) => Buffer.from(JSON.stringify(value));
  const fail = (message) => { throw new Error(message); };

  cp.execFileSync = (command, args = [], options = {}) => {
    const childEnvironment = options.env ?? process.env;
    if (Object.prototype.hasOwnProperty.call(childEnvironment, 'REVIEW_PRIVATE_KEY') ||
      Object.prototype.hasOwnProperty.call(process.env, 'REVIEW_PRIVATE_KEY')) {
      fail('Private key reached a child process');
    }
    if (command === 'git') {
      const blocked = args.some((arg) => {
        const value = String(arg);
        return ['fetch', 'pull', 'push', 'ls-remote', 'clone'].includes(value) ||
          value.includes('https://') || value.includes('git@');
      });
      if (blocked) fail('Blocked network git command');
      return actual(command, args, options);
    }
    const state = readState();
    if (command === 'gh') {
      if (args[0] === 'auth' && args[1] === 'token') return 'fixture-token\\n';
      if (args[0] !== 'api') fail('Unexpected gh command');
      const methodAt = args.indexOf('--method');
      const method = methodAt >= 0 ? args[methodAt + 1] : 'GET';
      const endpoint = args.find((arg) => String(arg).startsWith('repos/' + repo));
      if (!endpoint) fail('Unexpected gh endpoint');
      const payload = options.input ? JSON.parse(String(options.input)) : null;
      state.requests.push({ method, endpoint });
      if (method === 'POST') {
        if (endpoint !== 'repos/' + repo + '/actions/workflows/green-zone.yml/dispatches') {
          fail('Unexpected dispatch endpoint');
        }
        state.dispatches.push({ endpoint, payload });
        writeState(state);
        return json({});
      }
      writeState(state);
      if (endpoint === 'repos/' + repo + '/commits/main') return json({ sha: state.main });
      if (endpoint === 'repos/' + repo) return json({ private: false });
      if (endpoint === 'repos/' + repo + '/pulls?base=main&state=open&per_page=100') return json(state.queue);
      const match = /^repos\\/qikairo7\\/dsh-reach\\/pulls\\/([1-9][0-9]*)$/.exec(endpoint);
      if (match) {
        const pull = state.pulls[match[1]];
        if (!pull) fail('Unexpected pull fetch ' + match[1]);
        return json({
          number: Number(match[1]),
          draft: pull.draft,
          state: pull.state,
          base: { ref: 'main', sha: state.main },
          head: { ref: 'pr-' + match[1], sha: pull.headSha, repo: { full_name: repo } },
        });
      }
      fail('Unexpected gh endpoint ' + endpoint);
    }
    if (command === 'codex') {
      const outputAt = args.indexOf('--output-last-message');
      if (outputAt < 0) fail('Missing codex output path');
      const output = args[outputAt + 1];
      const prompt = String(options.input ?? '');
      const packet = JSON.parse(prompt.trim().split('\\n').at(-1));
      const env = options.env ?? {};
      const privateKeyLeaked = Object.prototype.hasOwnProperty.call(env, 'REVIEW_PRIVATE_KEY') ||
        (privateKey.length > 0 && (
          Object.values(env).some((value) => String(value).includes(privateKey)) ||
          args.some((arg) => String(arg).includes(privateKey)) ||
          prompt.includes(privateKey)
        ));
      state.codex.push({
        role: packet.role,
        from: packet.from,
        head: packet.current.head,
        prior: packet.prior ?? null,
        envKeys: Object.keys(env),
        privateKeyLeaked,
      });
      writeState(state);
      const pass = {
        role: packet.role,
        status: 'PASS',
        evidence: ['src/quota.ts:1 ' + packet.role + ' verified quota behavior'],
        missing: [],
        findings: [],
        unread: [],
      };
      const report = state.codexMode === 'incomplete' && packet.role === 'acceptance'
        ? {
            role: packet.role,
            status: 'INCOMPLETE',
            evidence: [],
            missing: ['src/quota.ts:1 caller evidence missing'],
            findings: [],
            unread: [],
          }
        : pass;
      if (state.codexMode === 'malformed') report.evidence = [42];
      writeFileSync(output, JSON.stringify(report));
      return Buffer.alloc(0);
    }
    fail('Unexpected command ' + command);
  };

  syncBuiltinESMExports();
`;

test('独立审查队列只分发完整签名并复用同提交收据，增量提交重新签发', { platforms: ['node'] }, () => {
  const root = mkdtempSync(join(tmpdir(), 'reviewer-queue-'));
  try {
    const repoDir = join(root, 'repo');
    const fixtureHome = join(root, 'fixture');
    const harnessDir = join(root, 'harness');
    const emptyCodexHome = join(root, 'empty-codex');
    mkdirSync(repoDir);
    mkdirSync(fixtureHome);
    mkdirSync(harnessDir);
    mkdirSync(emptyCodexHome);
    writeFileSync(join(fixtureHome, 'config.toml'), 'model_provider = "review"\n');

    const gitEnv: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1' };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repoDir, env: gitEnv, encoding: 'utf8', windowsHide: true }).trim();
    const commit = (message: string) => {
      git('add', '--', 'src/quota.ts');
      git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
      return git('rev-parse', 'HEAD');
    };

    git('init', '--quiet', '--template=');
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    git('config', 'core.autocrlf', 'false');
    mkdirSync(join(repoDir, 'src'));
    writeFileSync(join(repoDir, 'src/quota.ts'), 'export const quota = 1;\n');
    const base = commit('base');
    git('checkout', '-q', '-b', 'pr-one');
    writeFileSync(join(repoDir, 'src/quota.ts'), 'export const quota = 2;\n');
    const head1 = commit('head one');
    writeFileSync(join(repoDir, 'src/quota.ts'), 'export const quota = 3;\n');
    const head2 = commit('head two');
    git('checkout', '-q', 'main');
    git('checkout', '-q', '-b', 'pr-three');
    writeFileSync(join(repoDir, 'src/quota.ts'), 'export const quota = 9;\n');
    const head3 = commit('head three');
    git('checkout', '-q', 'main');
    expect(git('status', '--porcelain')).toBe('');

    const fixtureScript = join(harnessDir, 'fixture.mjs');
    const stateFile = join(harnessDir, 'state.json');
    writeFileSync(fixtureScript, fixtureSource);
    const initialState: FixtureState = {
      main: base,
      queue: [],
      pulls: {},
      codexMode: 'pass',
      requests: [],
      dispatches: [],
      codex: [],
    };
    writeFileSync(stateFile, JSON.stringify(initialState));

    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const reviewerScript = resolve(import.meta.dirname, '../scripts/pr-review/reviewer.ts');
    const cliEnv: NodeJS.ProcessEnv = {
      ...process.env,
      GH_TOKEN: 'fixture-token',
      GITHUB_TOKEN: '',
      REVIEW_PRIVATE_KEY: privateKeyPem,
      REVIEW_PUBLIC_KEY: publicKeyPem,
      CODEX_HOME: emptyCodexHome,
      REVIEW_CODEX_HOME: fixtureHome,
      FIXTURE_STATE: stateFile,
      GIT_CONFIG_NOSYSTEM: '1',
    };
    const readState = () => JSON.parse(readFileSync(stateFile, 'utf8')) as FixtureState;
    const invoke = (
      queue: FixtureState['queue'],
      pulls: FixtureState['pulls'],
      codexMode: FixtureState['codexMode'],
      target = 'queue',
      options = ['--dispatch'],
    ) => {
      const state = readState();
      state.queue = queue;
      state.pulls = pulls;
      state.codexMode = codexMode;
      state.requests = [];
      state.dispatches = [];
      state.codex = [];
      writeFileSync(stateFile, JSON.stringify(state));
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(fixtureScript).href, reviewerScript, target, ...options], {
        cwd: repoDir,
        env: cliEnv,
        encoding: 'utf8',
        timeout: 30_000,
        windowsHide: true,
      });
      if (result.error) throw result.error;
      return { status: result.status, stdout: result.stdout, stderr: result.stderr, state: readState() };
    };
    const reviewDir = join(repoDir, '.git', 'independent-review');
    const receiptPath = join(reviewDir, '1.receipt');
    const decodeReceipt = (receipt: string) => {
      const [body, signature, ...rest] = receipt.split('.');
      expect(rest).toEqual([]);
      expect(signature).toBeTruthy();
      expect(verify(null, Buffer.from(body), createPublicKey(publicKeyPem), Buffer.from(signature, 'base64url'))).toBe(true);
      return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ReceiptVerdict;
    };
    const noLeak = (calls: CodexCall[]) =>
      expect(calls.every((call) => !call.privateKeyLeaked && !call.envKeys.includes('REVIEW_PRIVATE_KEY'))).toBe(true);

    const invalid = invoke([], { '5': { state: 'open', draft: false, headSha: head3 } }, 'pass', '5', ['--dispatch', '--dry-run']);
    expect(invalid.status).toBe(1);
    expect(invalid.state.requests).toEqual([]);
    expect(invalid.state.codex).toEqual([]);
    expect(invalid.state.dispatches).toEqual([]);
    expect(existsSync(join(reviewDir, '5.receipt'))).toBe(false);

    const malformed = invoke([{ number: 4, draft: false }], { '4': { state: 'open', draft: false, headSha: head3 } }, 'malformed');
    expect(malformed.status).toBe(1);
    expect(malformed.state.codex.map((call) => call.role)).toEqual(['regression']);
    expect(malformed.state.dispatches).toEqual([]);
    expect(existsSync(join(reviewDir, '4.receipt'))).toBe(false);

    const incomplete = invoke(
      [
        { number: 2, draft: true },
        { number: 3, draft: false },
      ],
      { '3': { state: 'open', draft: false, headSha: head3 } },
      'incomplete',
    );
    expect(incomplete.status, incomplete.stderr).toBe(1);
    expect(incomplete.stderr).toContain('PR 3');
    expect(incomplete.state.requests.some((request) => request.endpoint.endsWith('/pulls/2'))).toBe(false);
    expect(incomplete.state.dispatches).toEqual([]);
    expect(incomplete.state.codex.map((call) => call.role)).toEqual(['regression', 'acceptance', 'security']);
    noLeak(incomplete.state.codex);
    expect(existsSync(join(reviewDir, '3.receipt'))).toBe(false);
    const incompleteReport = JSON.parse(readFileSync(join(reviewDir, head3 + '.json'), 'utf8')) as {
      reports: Array<{ role: string; status: string; evidence: string[]; missing: string[] }>;
    };
    expect(incompleteReport.reports.find((report) => report.role === 'acceptance')).toMatchObject({
      status: 'INCOMPLETE',
      evidence: [],
      missing: ['src/quota.ts:1 caller evidence missing'],
    });

    const pass = invoke([{ number: 1, draft: false }], { '1': { state: 'open', draft: false, headSha: head1 } }, 'pass');
    expect(pass.status, pass.stderr).toBe(0);
    expect(pass.state.codex).toHaveLength(3);
    noLeak(pass.state.codex);
    expect(pass.state.dispatches).toHaveLength(1);
    const receipt1 = readFileSync(receiptPath, 'utf8');
    const dispatch1 = pass.state.dispatches[0].payload as DispatchPayload;
    expect(dispatch1).toEqual({
      ref: 'main',
      inputs: { pr_number: '1', review_receipt: receipt1 },
    });
    const verdict1 = decodeReceipt(receipt1);
    expect(verdict1.revision).toMatchObject({
      repo: 'qikairo7/dsh-reach',
      pr: 1,
      base,
      mergeBase: base,
      head: head1,
      paths: ['src/quota.ts'],
      roles: ['regression', 'acceptance', 'security'],
    });
    expect(verdict1.prior).toBe(null);
    expect(verdict1.reports).toHaveLength(3);
    expect(
      verdict1.reports.every((report) => report.status === 'PASS' && report.evidence.some((item) => item.startsWith('src/quota.ts:1'))),
    ).toBe(true);

    const duplicate = invoke([{ number: 1, draft: false }], { '1': { state: 'open', draft: false, headSha: head1 } }, 'pass');
    expect(duplicate.status, duplicate.stderr).toBe(0);
    expect(duplicate.state.codex).toEqual([]);
    expect(duplicate.state.dispatches).toEqual([]);
    const reuse = invoke([{ number: 1, draft: false }], { '1': { state: 'open', draft: false, headSha: head1 } }, 'pass', '1');
    expect(reuse.status, reuse.stderr).toBe(0);
    expect(reuse.state.codex).toEqual([]);
    expect(readFileSync(receiptPath, 'utf8')).toBe(receipt1);
    expect(reuse.state.dispatches).toHaveLength(1);
    expect((reuse.state.dispatches[0].payload as DispatchPayload).inputs.review_receipt).toBe(receipt1);

    const local = invoke([], { '6': { state: 'open', draft: false, headSha: head1 } }, 'pass', '6', []);
    expect(local.status, local.stderr).toBe(0);
    expect(local.state.codex).toHaveLength(3);
    noLeak(local.state.codex);
    expect(local.state.dispatches).toEqual([]);
    expect(local.state.requests.every((request) => request.method === 'GET')).toBe(true);
    expect(decodeReceipt(readFileSync(join(reviewDir, '6.receipt'), 'utf8')).revision.pr).toBe(6);

    const incremental = invoke([{ number: 1, draft: false }], { '1': { state: 'open', draft: false, headSha: head2 } }, 'pass');
    expect(incremental.status, incremental.stderr).toBe(0);
    expect(incremental.state.codex).toHaveLength(3);
    noLeak(incremental.state.codex);
    for (const call of incremental.state.codex) {
      expect(call.from).toBe(head1);
      expect(call.head).toBe(head2);
      expect(call.prior).not.toBeNull();
    }
    const receipt2 = readFileSync(receiptPath, 'utf8');
    expect(receipt2).not.toBe(receipt1);
    const verdict2 = decodeReceipt(receipt2);
    expect(verdict2.revision.head).toBe(head2);
    expect(verdict2.prior).toBe(head1);
    expect(verdict2.reports.every((report) => report.status === 'PASS')).toBe(true);
    expect(incremental.state.dispatches).toHaveLength(1);
    expect((incremental.state.dispatches[0].payload as DispatchPayload).inputs.review_receipt).toBe(receipt2);
    const incrementalReport = JSON.parse(readFileSync(join(reviewDir, head2 + '.json'), 'utf8')) as { prior: string | null };
    expect(incrementalReport.prior).toBe(head1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
