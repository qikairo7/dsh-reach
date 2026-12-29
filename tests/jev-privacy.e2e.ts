import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const e2eCli = join(root, 'node_modules/e2e/dist/cli/bin.js');

interface ModelRequest {
  readonly localOnly: boolean;
  readonly url: string;
  readonly body: {
    readonly model: string;
    readonly state: Record<string, number>;
    readonly questions: Record<string, { readonly type: string }>;
  };
  readonly bodyText: string;
}

interface ListedPair {
  readonly file: string;
  readonly title: string;
  readonly disposition: string;
  readonly filter?: string;
  readonly reason?: string;
}

const decisionIntercept = `
import { writeFileSync } from 'node:fs';
const requests = [];
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const bodyText = typeof init.body === 'string' ? init.body : '';
  let body = bodyText;
  try { body = JSON.parse(bodyText); } catch {}
  const localOnly = new Headers(init.headers).get('Authorization') === 'Bearer local-fixture'
    && !process.env.TYPESAFE_AI_API_KEY && !process.env.UNRELATED_FIXTURE;
  requests.push({ url, body, bodyText, localOnly });
  writeFileSync(process.env.REQUEST_LOG, JSON.stringify(requests));
  if (Number(process.env.MOCK_PROBABILITY) < 0) return Response.json({ error: 'fixture unavailable' }, { status: 503 });
  return Response.json({ model: process.env.MOCK_RESPONSE ?? body.model, answers: Object.fromEntries(Object.keys(body.questions).map((id) => [id, { type: 'noul', noul: Number(process.env.MOCK_PROBABILITY) }])) });
};
`;

const privacyTests = [
  "import { test } from 'e2e';",
  "test.describe('隐私夹具', { platforms: ['node'] }, () => {",
  "  test('smoke 用例', { tags: ['smoke', 'secret-tag'] }, () => {});",
  "  test('private-title normal', { tags: ['normal', 'secret-tag'] }, () => {});",
  '});',
].join('\n');

const wikiTests = [
  "import { test } from 'e2e';",
  "test.describe('直接触及夹具', { platforms: ['node'] }, () => {",
  "  test('private-title direct', { tags: ['direct', 'secret-tag'] }, () => {});",
  '});',
].join('\n');

function put(cwd: string, path: string, contents: string) {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'reach-jev-privacy-'));
  try {
    mkdirSync(join(cwd, 'config'));
    copyFileSync(join(root, 'e2e.config.ts'), join(cwd, 'e2e.config.ts'));
    copyFileSync(join(root, 'config/jev.ts'), join(cwd, 'config/jev.ts'));
    put(cwd, 'package.json', '{"private":true,"type":"module"}\n');
    put(cwd, '.gitignore', 'node_modules\n.e2e/\nrequest-log.json\n');
    put(cwd, 'sensitive.ts', "export const secretValue = 'PRIVATE_CODE';\n");
    put(cwd, 'tests/jev-privacy.e2e.ts', privacyTests + '\n');
    put(cwd, 'tests/wiki.e2e.ts', wikiTests + '\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }).trim();
    git('init', '-q', '--template=');
    git('config', 'core.autocrlf', 'false');
    git('add', '.');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'snapshot');
    symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), 'junction');
    put(cwd, '.git/decision.mjs', decisionIntercept);
    const log = join(cwd, 'request-log.json');
    return {
      cwd,
      log,
      put(path: string, contents: string) {
        put(cwd, path, contents);
      },
      dispose() {
        rmSync(cwd, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(cwd, { recursive: true, force: true });
    throw error;
  }
}

function select(cwd: string, log: string, probability: number, local?: { ci: string; response: string }) {
  writeFileSync(log, '[]');
  const result = spawnSync(
    process.execPath,
    ['--import', './.git/decision.mjs', e2eCli, 'list', '--changed-since', 'HEAD', '--reporter', 'json'],
    {
      cwd,
      encoding: 'utf8',
      timeout: 20_000,
      windowsHide: true,
      env: {
        ...process.env,
        DSH_JEV_REPLAY: '1',
        CI: local?.ci ?? 'false',
        GITHUB_ACTIONS: undefined,
        TYPESAFE_AI_API_KEY: local ? undefined : 'fixture-only',
        MOCK_RESPONSE: local?.response,
        TYPESAFE_AI_BASE_URL: 'https://unexpected.invalid',
        E2E_TELEMETRY_DISABLED: '1',
        DO_NOT_TRACK: '1',
        MOCK_PROBABILITY: String(probability),
        REQUEST_LOG: log,
      },
    },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const pairs = (JSON.parse(result.stdout) as { pairs: ListedPair[] }).pairs;
  const requests = JSON.parse(readFileSync(log, 'utf8')) as ModelRequest[];
  return { pairs, requests, stderr: result.stderr };
}

test('本地 Jev 仅向增量筛选注入凭据，预览别名只接受已知响应', { platforms: ['node'], tags: ['smoke'] }, () => {
  const workspace = fixture();
  try {
    workspace.put('.env', 'TYPESAFE_AI_API_KEY=local-fixture\nUNRELATED_FIXTURE=private\n');
    workspace.put('.env.e2e.local', 'E2E_JEV_MODEL=jev-preview\n');
    workspace.put('sensitive.ts', 'export const value = 2;\n');
    for (const response of ['jev-1.16.0', 'jev-preview', 'jev-unknown']) {
      const result = select(workspace.cwd, workspace.log, 0, { ci: 'false', response });
      assert.equal(result.requests.length, 1);
      const request = result.requests[0];
      assert.equal(request?.localOnly, true);
      assert.equal(request?.body.model, 'jev-preview');
      assert.doesNotMatch(request?.bodyText ?? '', /local-fixture|UNRELATED_FIXTURE|sensitive/u);
      assert.equal(pairByTitle(result.pairs, 'smoke 用例').disposition, 'run');
      assert.equal(pairByTitle(result.pairs, 'private-title normal').disposition, response === 'jev-unknown' ? 'run' : 'filtered');
    }
    const ci = select(workspace.cwd, workspace.log, 0, { ci: '1', response: 'jev-1.16.0' });
    assert.deepEqual(ci.requests, []);
    assert.equal(ci.pairs.length, 3);
    assert.ok(ci.pairs.every((pair) => pair.disposition === 'run'));
  } finally {
    workspace.dispose();
  }
});

function pairByTitle(pairs: readonly ListedPair[], title: string) {
  const pair = pairs.find((entry) => entry.title === title);
  if (pair === undefined) throw new Error('missing listed pair ' + title);
  return pair;
}

test('真实 CLI 选择只发送匿名计数，保留直接触及和不确定用例，模型出错时保留所有候选', { platforms: ['node'], tags: ['smoke'] }, () => {
  const workspace = fixture();
  try {
    workspace.put('sensitive.ts', "export const secretValue = 'CHANGED_VALUE';\n");
    workspace.put('tests/wiki.e2e.ts', wikiTests + '\n\n');

    const excluded = select(workspace.cwd, workspace.log, 0);
    assert.equal(excluded.pairs.length, 3);
    assert.equal(pairByTitle(excluded.pairs, 'smoke 用例').disposition, 'run');
    assert.equal(pairByTitle(excluded.pairs, 'private-title direct').disposition, 'run');
    const normal = pairByTitle(excluded.pairs, 'private-title normal');
    assert.equal(normal.disposition, 'filtered');
    assert.equal(normal.filter, 'decision');
    assert.equal(normal.reason, 'Estimated group impact 0%');
    assert.equal(excluded.requests.length, 1);
    const request = excluded.requests[0];
    if (request === undefined) throw new Error('missing model request');
    assert.equal(request.url, 'https://api.typesafe.ai/v1/systemone');
    assert.equal(request.body.model, 'jev-1.16.0');
    assert.deepEqual(request.body.state, { changed: 2, runtime: 0, interface: 0, tests: 1, documentation: 0 });
    assert.equal(Object.values(request.body.state).every(Number.isSafeInteger), true);
    assert.doesNotMatch(request.bodyText, /sensitive|\.ts|private-title|PRIVATE_CODE|secret-tag/i);

    const retained = select(workspace.cwd, workspace.log, 0.5);
    assert.deepEqual(
      retained.pairs.map((pair) => pair.disposition),
      ['run', 'run', 'run'],
    );
    assert.equal(retained.requests.length, 1);

    const failed = select(workspace.cwd, workspace.log, -1);
    assert.deepEqual(
      failed.pairs.map((pair) => pair.disposition),
      ['run', 'run', 'run'],
    );
    assert.ok(failed.stderr.includes('Impact estimate unavailable, running all tests'));
    assert.equal(failed.requests.length, 1);
  } finally {
    workspace.dispose();
  }
});

test('共享配置或无改动时真实 CLI 选择不触发模型外发', { platforms: ['node'], tags: ['smoke'] }, () => {
  const workspace = fixture();
  try {
    const unchanged = select(workspace.cwd, workspace.log, 0);
    assert.deepEqual(
      unchanged.pairs.map((pair) => pair.disposition),
      ['run', 'run', 'run'],
    );
    assert.deepEqual(unchanged.requests, []);

    workspace.put('package.json', '{"private":true,"type":"module","fixtureChange":1}\n');
    const shared = select(workspace.cwd, workspace.log, 0);
    assert.deepEqual(
      shared.pairs.map((pair) => pair.disposition),
      ['run', 'run', 'run'],
    );
    assert.ok(shared.stderr.includes('Shared configuration or unknown change, running all tests'));
    assert.deepEqual(shared.requests, []);
  } finally {
    workspace.dispose();
  }
});
