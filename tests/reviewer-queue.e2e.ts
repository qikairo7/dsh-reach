import { execFileSync, spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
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
  codexMode: 'pass' | 'incomplete' | 'malformed' | 'security-blocked';
  requests: Array<{ method: string; endpoint: string }>;
  dispatches: Array<{ endpoint: string; payload: unknown }>;
  codex: CodexCall[];
}

interface ReceiptVerdict {
  revision: {
    policy: number;
    repo: string;
    pr: number;
    base: string;
    mergeBase: string;
    head: string;
    digest: string;
    paths: string[];
    roles: string[];
    e2e: string;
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
        if (endpoint !== 'repos/' + repo + '/actions/workflows/green-zone.yml/dispatches') fail('Unexpected dispatch endpoint');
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
          ...pull,
          number: Number(match[1]),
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
      state.codex.push({ role: packet.role, from: packet.from, head: packet.current.head, prior: packet.prior ?? null, envKeys: Object.keys(env), privateKeyLeaked });
      writeState(state);
      const pass = { role: packet.role, status: 'PASS', evidence: packet.current.paths.map((path) => path + ':1 ' + packet.role + ' verified changed behavior'), missing: [], findings: [], suggestions: [], unread: [] };
      const report = state.codexMode === 'incomplete' && packet.role === 'acceptance'
        ? { ...pass, status: 'INCOMPLETE', evidence: [], missing: [packet.current.paths[0] + ':1 caller evidence missing'] }
        : state.codexMode === 'security-blocked' && packet.role === 'security'
          ? { ...pass, status: 'BLOCKED', findings: [packet.current.paths[0] + ':1 permission boundary bypassed'] }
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
      git('add', '--', 'src', ...(message === 'base' ? ['REVIEW.md'] : []));
      git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
      return git('rev-parse', 'HEAD');
    };

    git('init', '--quiet', '--template=');
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    git('config', 'core.autocrlf', 'false');
    mkdirSync(join(repoDir, 'src'));
    writeFileSync(join(repoDir, 'REVIEW.md'), '# REVIEW policy\n');
    writeFileSync(join(repoDir, 'src/quota.ts'), 'export const quota = 1;\n');
    writeFileSync(join(repoDir, 'src/green.ts'), 'export const green = 1;\n');
    writeFileSync(join(repoDir, 'src/tokens.ts'), 'export const tokenLabel = 1;\n');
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
    git('checkout', '-q', '-b', 'pr-green', 'main');
    writeFileSync(join(repoDir, 'src/green.ts'), 'export const green = 2;\n');
    const greenHead1 = commit('green one');
    writeFileSync(join(repoDir, 'src/green.ts'), 'export const green = 3;\n');
    const greenHead2 = commit('green two');
    git('checkout', '-q', '-b', 'pr-content-red', 'main');
    writeFileSync(join(repoDir, 'src/tokens.ts'), 'export const tokenLabel = process.env.TOKEN_LABEL;\n');
    const contentRedHead = commit('content red');
    git('checkout', '-q', '-b', 'pr-near-miss', 'main');
    writeFileSync(join(repoDir, 'src/tokens.ts'), 'export const tokenLabel = "bearerLabel";\n');
    const nearMissHead = commit('near miss');
    git('checkout', '-q', '-b', 'pr-security', 'main');
    writeFileSync(join(repoDir, 'src/quota.ts'), 'export const quota = 5;\n');
    const securityHead = commit('security blocked');
    git('checkout', '-q', 'main');
    expect(git('status', '--porcelain')).toBe('');

    const fixtureScript = join(harnessDir, 'fixture.mjs');
    const stateFile = join(harnessDir, 'state.json');
    writeFileSync(fixtureScript, fixtureSource);
    const initialState: FixtureState = { main: base, queue: [], pulls: {}, codexMode: 'pass', requests: [], dispatches: [], codex: [] };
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
    const THREE = ['regression', 'acceptance', 'security'];
    const TWO = ['regression', 'acceptance'];
    const pull = (headSha: string) => ({ state: 'open', draft: false, headSha });
    const item = (number: number, draft = false) => ({ number, draft });
    const roles = (state: FixtureState) => state.codex.map((call) => call.role);
    const noDispatches = (result: { state: FixtureState }) => expect(result.state.dispatches).toEqual([]);
    const readReceipt = (pr: number) => readFileSync(join(reviewDir, pr + '.receipt'), 'utf8');
    const readReport = (head: string) => JSON.parse(readFileSync(join(reviewDir, head + '.json'), 'utf8')) as ReceiptVerdict;
    const decodeReceipt = (receipt: string) => {
      const [body, signature, ...rest] = receipt.split('.');
      expect(rest).toEqual([]);
      expect(signature).toBeTruthy();
      expect(verify(null, Buffer.from(body), createPublicKey(publicKeyPem), Buffer.from(signature, 'base64url'))).toBe(true);
      return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ReceiptVerdict;
    };
    const expectSignedPr = (pr: number, head: string, expectedRoles: string[], path: string, e2e: string, prior: string | null = null) => {
      const verdict = decodeReceipt(readReceipt(pr));
      expect(verdict.revision).toMatchObject({
        policy: 2,
        repo: 'qikairo7/dsh-reach',
        pr,
        base,
        mergeBase: base,
        head,
        paths: [path],
        roles: expectedRoles,
        e2e,
      });
      expect(verdict.prior).toBe(prior);
      expect(verdict.reports.map((report) => report.role)).toEqual(expectedRoles);
      const complete = verdict.reports.every(
        (report) => report.status === 'PASS' && report.evidence.some((entry) => entry.startsWith(path + ':1 ')),
      );
      expect(complete).toBe(true);
      return readReceipt(pr);
    };
    const noLeak = (calls: CodexCall[]) =>
      expect(calls.every((call) => !call.privateKeyLeaked && !call.envKeys.includes('REVIEW_PRIVATE_KEY'))).toBe(true);
    const runVerifyCli = (receipt: string, pr: number, head: string) =>
      spawnSync(
        process.execPath,
        [resolve(import.meta.dirname, '../scripts/pr-review/independent.ts'), 'verify', 'qikairo7/dsh-reach', String(pr), base, head],
        {
          cwd: repoDir,
          env: { ...process.env, GH_TOKEN: '', GITHUB_TOKEN: '', REVIEW_PUBLIC_KEY: publicKeyPem, REVIEW_PRIVATE_KEY: '' },
          input: receipt,
          encoding: 'utf8',
          timeout: 30_000,
          windowsHide: true,
        },
      );
    const signedReceipt = (verdict: ReceiptVerdict) => {
      const body = Buffer.from(JSON.stringify(verdict)).toString('base64url');
      return body + '.' + sign(null, Buffer.from(body), createPrivateKey(privateKeyPem)).toString('base64url');
    };

    const invalid = invoke([], { '5': pull(head3) }, 'pass', '5', ['--dispatch', '--dry-run']);
    expect(invalid.status).toBe(1);
    expect(invalid.state.requests).toEqual([]);
    expect(invalid.state.codex).toEqual([]);
    noDispatches(invalid);
    expect(existsSync(join(reviewDir, '5.receipt'))).toBe(false);

    const malformed = invoke([item(4)], { '4': pull(head3) }, 'malformed');
    expect(malformed.status).toBe(1);
    expect(roles(malformed.state)).toEqual(['regression']);
    noDispatches(malformed);
    expect(existsSync(join(reviewDir, '4.receipt'))).toBe(false);

    const incomplete = invoke([item(2, true), item(3)], { '3': pull(head3) }, 'incomplete');
    expect(incomplete.status, incomplete.stderr).toBe(1);
    expect(incomplete.stderr).toContain('PR 3');
    expect(incomplete.state.requests.some((request) => request.endpoint.endsWith('/pulls/2'))).toBe(false);
    noDispatches(incomplete);
    expect(roles(incomplete.state)).toEqual(THREE);
    noLeak(incomplete.state.codex);
    expect(existsSync(join(reviewDir, '3.receipt'))).toBe(false);
    expect(readReport(head3).reports.find((report) => report.role === 'acceptance')).toMatchObject({
      status: 'INCOMPLETE',
      evidence: [],
      missing: ['src/quota.ts:1 caller evidence missing'],
    });

    const securityRed = invoke([item(1)], { '1': pull(head1) }, 'pass');
    expect(securityRed.status, securityRed.stderr).toBe(0);
    expect(roles(securityRed.state)).toEqual(THREE);
    noLeak(securityRed.state.codex);
    noDispatches(securityRed);
    expect(securityRed.state.requests.every((request) => request.method === 'GET')).toBe(true);
    const redReceipt1 = expectSignedPr(1, head1, THREE, 'src/quota.ts', 'incremental');
    const redVerdict1 = decodeReceipt(redReceipt1);
    expect(runVerifyCli(redReceipt1, 1, head1).status).toBe(0);

    const redDuplicate = invoke([item(1)], { '1': pull(head1) }, 'pass');
    expect(redDuplicate.status, redDuplicate.stderr).toBe(0);
    expect(redDuplicate.state.codex).toEqual([]);
    noDispatches(redDuplicate);
    expect(readFileSync(receiptPath, 'utf8')).toBe(redReceipt1);

    const legacyVerdict: ReceiptVerdict = { ...redVerdict1, revision: { ...redVerdict1.revision, policy: 1 }, timestamp: Date.now() };
    const legacyReceipt = signedReceipt(legacyVerdict);
    expect(runVerifyCli(legacyReceipt, 1, head1).status).toBe(1);
    writeFileSync(receiptPath, legacyReceipt);
    const legacyReuse = invoke([], { '1': pull(head1) }, 'pass', '1');
    expect(legacyReuse.status, legacyReuse.stderr).toBe(0);
    expect(roles(legacyReuse.state)).toEqual(THREE);
    noDispatches(legacyReuse);
    expect(decodeReceipt(readFileSync(receiptPath, 'utf8')).revision.policy).toBe(2);

    const local = invoke([], { '6': pull(head1) }, 'pass', '6', []);
    expect(local.status, local.stderr).toBe(0);
    expect(roles(local.state)).toEqual(THREE);
    noLeak(local.state.codex);
    expect(local.state.requests.every((request) => request.method === 'GET')).toBe(true);
    noDispatches(local);
    expectSignedPr(6, head1, THREE, 'src/quota.ts', 'incremental');

    const redIncremental = invoke([item(1)], { '1': pull(head2) }, 'pass');
    expect(redIncremental.status, redIncremental.stderr).toBe(0);
    expect(roles(redIncremental.state)).toEqual(THREE);
    noLeak(redIncremental.state.codex);
    for (const call of redIncremental.state.codex) {
      expect(call.from).toBe(head1);
      expect(call.head).toBe(head2);
      expect(call.prior).not.toBeNull();
    }
    noDispatches(redIncremental);
    const redReceipt2 = expectSignedPr(1, head2, THREE, 'src/quota.ts', 'incremental', head1);
    expect(redReceipt2).not.toBe(redReceipt1);

    const securityBlocked = invoke([item(8)], { '8': pull(securityHead) }, 'security-blocked');
    expect(securityBlocked.status).toBe(1);
    expect(securityBlocked.stderr).toContain('BLOCKED or INCOMPLETE');
    expect(roles(securityBlocked.state)).toEqual(THREE);
    noLeak(securityBlocked.state.codex);
    noDispatches(securityBlocked);
    expect(existsSync(join(reviewDir, '8.receipt'))).toBe(false);
    const securityReview = readReport(securityHead).reports.find((report) => report.role === 'security');
    expect(securityReview).toMatchObject({ status: 'BLOCKED', findings: ['src/quota.ts:1 permission boundary bypassed'] });
    const securityRetry = invoke([item(8)], { '8': pull(securityHead) }, 'pass');
    expect(securityRetry.status).toBe(1);
    expect(securityRetry.stderr).toContain('Existing review requires resolution');
    expect(securityRetry.state.codex).toEqual([]);
    noDispatches(securityRetry);

    const contentRed = invoke([item(9)], { '9': pull(contentRedHead) }, 'pass');
    expect(contentRed.status, contentRed.stderr).toBe(0);
    expect(roles(contentRed.state)).toEqual(THREE);
    noLeak(contentRed.state.codex);
    noDispatches(contentRed);
    expectSignedPr(9, contentRedHead, THREE, 'src/tokens.ts', 'incremental');

    const emptyQueue = invoke([], {}, 'pass');
    expect(emptyQueue.status, emptyQueue.stderr).toBe(0);
    expect(emptyQueue.state.codex).toEqual([]);
    noDispatches(emptyQueue);
    expect(emptyQueue.state.requests.at(-1)).toEqual({
      method: 'GET',
      endpoint: 'repos/qikairo7/dsh-reach/pulls?base=main&state=open&per_page=100',
    });

    const nearMiss = invoke([item(10)], { '10': pull(nearMissHead) }, 'pass');
    expect(nearMiss.status, nearMiss.stderr).toBe(0);
    expect(roles(nearMiss.state)).toEqual(TWO);
    noLeak(nearMiss.state.codex);
    expect(nearMiss.state.dispatches).toHaveLength(1);
    expect(nearMiss.state.dispatches[0].payload).toEqual({ ref: 'main', inputs: { pr_number: '10', review_receipt: readReceipt(10) } });
    expectSignedPr(10, nearMissHead, TWO, 'src/tokens.ts', 'incremental');

    const greenReceiptPath = join(reviewDir, '7.receipt');
    const pass = invoke([item(7)], { '7': pull(greenHead1) }, 'pass');
    expect(pass.status, pass.stderr).toBe(0);
    expect(roles(pass.state)).toEqual(TWO);
    noLeak(pass.state.codex);
    expect(pass.state.dispatches).toHaveLength(1);
    expect(pass.state.dispatches[0].endpoint).toBe('repos/qikairo7/dsh-reach/actions/workflows/green-zone.yml/dispatches');
    const receipt1 = readFileSync(greenReceiptPath, 'utf8');
    expect(pass.state.dispatches[0].payload).toEqual({ ref: 'main', inputs: { pr_number: '7', review_receipt: receipt1 } });
    expect(expectSignedPr(7, greenHead1, TWO, 'src/green.ts', 'incremental')).toBe(receipt1);

    const duplicate = invoke([item(7)], { '7': pull(greenHead1) }, 'pass');
    expect(duplicate.status, duplicate.stderr).toBe(0);
    expect(duplicate.state.codex).toEqual([]);
    noDispatches(duplicate);
    const reuse = invoke([], { '7': pull(greenHead1) }, 'pass', '7');
    expect(reuse.status, reuse.stderr).toBe(0);
    expect(reuse.state.codex).toEqual([]);
    expect(readFileSync(greenReceiptPath, 'utf8')).toBe(receipt1);
    expect(reuse.state.dispatches).toHaveLength(1);
    expect(reuse.state.dispatches[0].payload).toEqual({ ref: 'main', inputs: { pr_number: '7', review_receipt: receipt1 } });

    const localGreen = invoke([], { '11': pull(greenHead1) }, 'pass', '11', []);
    expect(localGreen.status, localGreen.stderr).toBe(0);
    expect(roles(localGreen.state)).toEqual(TWO);
    noLeak(localGreen.state.codex);
    noDispatches(localGreen);
    expect(localGreen.state.requests.every((request) => request.method === 'GET')).toBe(true);
    expect(decodeReceipt(readFileSync(join(reviewDir, '11.receipt'), 'utf8')).revision.pr).toBe(11);

    const incremental = invoke([item(7)], { '7': pull(greenHead2) }, 'pass');
    expect(incremental.status, incremental.stderr).toBe(0);
    expect(roles(incremental.state)).toEqual(TWO);
    noLeak(incremental.state.codex);
    for (const call of incremental.state.codex) {
      expect(call.from).toBe(greenHead1);
      expect(call.head).toBe(greenHead2);
      expect(call.prior).not.toBeNull();
    }
    const receipt2 = expectSignedPr(7, greenHead2, TWO, 'src/green.ts', 'incremental', greenHead1);
    expect(receipt2).not.toBe(receipt1);
    expect(incremental.state.dispatches).toHaveLength(1);
    expect(incremental.state.dispatches[0].payload).toEqual({ ref: 'main', inputs: { pr_number: '7', review_receipt: receipt2 } });
    expect(readReport(greenHead2).prior).toBe(greenHead1);

    const incrementalDuplicate = invoke([item(7)], { '7': pull(greenHead2) }, 'pass');
    expect(incrementalDuplicate.status, incrementalDuplicate.stderr).toBe(0);
    expect(incrementalDuplicate.state.codex).toEqual([]);
    noDispatches(incrementalDuplicate);

    const freshGreen = invoke([], { '13': pull(greenHead1) }, 'pass', '13', []);
    expect(freshGreen.status, freshGreen.stderr).toBe(0);
    const mixedQueue = invoke(
      [item(12, true), item(1), item(7), item(13)],
      { '1': pull(head2), '7': pull(greenHead2), '13': pull(greenHead1) },
      'pass',
    );
    expect(mixedQueue.status, mixedQueue.stderr).toBe(0);
    expect(mixedQueue.state.codex).toEqual([]);
    expect(mixedQueue.state.requests.some((request) => request.endpoint.endsWith('/pulls/12'))).toBe(false);
    expect(mixedQueue.state.dispatches).toHaveLength(1);
    expect(mixedQueue.state.dispatches[0].payload).toEqual({ ref: 'main', inputs: { pr_number: '13', review_receipt: readReceipt(13) } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
