import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'e2e';

const root = resolve(import.meta.dirname, '..');
const e2eCli = join(root, 'node_modules/e2e/dist/cli/bin.js');

interface ModelRequest {
  readonly url: string;
  readonly body: {
    readonly model: string;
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
  requests.push({ url, body, bodyText });
  writeFileSync(process.env.REQUEST_LOG, JSON.stringify(requests));
  return Response.json({ model: body.model, answers: Object.fromEntries(Object.keys(body.questions).map((id) => [id, { type: 'noul', noul: Number(process.env.MOCK_PROBABILITY) }])) });
};
`;

const selectionTests = [
  "import { test } from 'e2e';",
  "test.describe('选择夹具', { platforms: ['node'] }, () => {",
  "  test('smoke 用例', { tags: ['smoke'] }, () => {});",
  "  test('normal 用例', { tags: ['normal'] }, () => {});",
  '});',
].join('\n');

function put(cwd: string, path: string, contents: string) {
  const file = join(cwd, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'reach-jev-selection-'));
  try {
    mkdirSync(join(cwd, 'config'));
    copyFileSync(join(root, 'e2e.config.ts'), join(cwd, 'e2e.config.ts'));
    copyFileSync(join(root, 'config/jev.ts'), join(cwd, 'config/jev.ts'));
    put(cwd, 'package.json', '{"private":true,"type":"module"}\n');
    put(cwd, '.gitignore', 'node_modules\n.e2e/\nrequest-log.json\n');
    put(cwd, 'example.ts', 'export const example = 1;\n');
    put(cwd, 'tests/jev-selection.e2e.ts', selectionTests + '\n');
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

function select(cwd: string, log: string, ci: 'true' | 'false') {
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
        CI: ci,
        DSH_JEV_REPLAY: '1',
        TYPESAFE_AI_API_KEY: 'fixture-only',
        TYPESAFE_AI_BASE_URL: 'https://unexpected.invalid',
        E2E_TELEMETRY_DISABLED: '1',
        DO_NOT_TRACK: '1',
        MOCK_PROBABILITY: '0',
        REQUEST_LOG: log,
      },
    },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const pairs = (JSON.parse(result.stdout) as { pairs: ListedPair[] }).pairs;
  const requests = JSON.parse(readFileSync(log, 'utf8')) as ModelRequest[];
  return { pairs, requests };
}

function pairByTitle(pairs: readonly ListedPair[], title: string) {
  const pair = pairs.find((entry) => entry.title === title);
  if (pair === undefined) throw new Error('missing listed pair ' + title);
  return pair;
}

test('本地与 Actions 的真实选择请求固定模型，冒烟用例永远保留', { platforms: ['node'], tags: ['smoke'] }, () => {
  const workspace = fixture();
  try {
    workspace.put('example.ts', 'export const example = 2;\n');
    for (const ci of ['true', 'false'] as const) {
      const result = select(workspace.cwd, workspace.log, ci);
      assert.equal(result.requests.length, 1);
      const request = result.requests[0];
      if (request === undefined) throw new Error('missing model request');
      assert.equal(request.url, 'https://api.typesafe.ai/v1/systemone');
      assert.equal(request.body.model, 'jev-1.16.0');
      assert.deepEqual(Object.keys(request.body.questions), ['logic']);
      assert.equal(result.pairs.length, 2);
      assert.equal(pairByTitle(result.pairs, 'smoke 用例').disposition, 'run');
      const normal = pairByTitle(result.pairs, 'normal 用例');
      assert.equal(normal.disposition, 'filtered');
      assert.equal(normal.filter, 'decision');
      assert.equal(normal.reason, 'Estimated group impact 0%');
    }
  } finally {
    workspace.dispose();
  }
});
