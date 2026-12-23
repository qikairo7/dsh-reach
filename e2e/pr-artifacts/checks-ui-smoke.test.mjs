import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Script, createContext } from 'node:vm';
import { compilePrArtifacts } from '../../config/build-pr-artifacts.ts';

const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const OTHER = 'c'.repeat(40);
const REPO = 'example/project';
const ROOT = `repos/${REPO}`;
const RUN_ID = 42;
const ATTEMPT = 2;
const NUMBER = 23;
const UI_RUN_ID = 500;
const UI_ATTEMPT = 1;
const UI_RUNS = `${ROOT}/actions/workflows/ui-smoke.yml/runs?event=pull_request&head_sha=${SHA}&per_page=100`;
const JOBS = `${ROOT}/actions/runs/${RUN_ID}/attempts/${ATTEMPT}/jobs?per_page=100`;
const CHECK_RUNS = `${ROOT}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${SHA}&per_page=100`;
const PR = `${ROOT}/pulls/${NUMBER}`;
const FILES = `${ROOT}/pulls/${NUMBER}/files?per_page=100&page=1`;
const STUB_RENDERER = "export function render(input) { return { demo: '<!doctype html>demo', tour: '<!doctype html>tour' }; }";

function repository(id = 7, fullName = REPO) {
  return { id, full_name: fullName };
}

function pullLink(overrides = {}) {
  const repo = overrides.repo ?? repository();
  return {
    number: NUMBER,
    head: { sha: SHA, repo },
    base: { sha: BASE, repo },
    ...overrides.link,
  };
}

function workflowRun(overrides = {}) {
  const repo = overrides.repo ?? repository();
  return {
    id: RUN_ID,
    run_attempt: ATTEMPT,
    head_sha: SHA,
    status: 'completed',
    conclusion: 'success',
    event: 'pull_request',
    path: '.github/workflows/check.yml',
    repository: repo,
    head_repository: repo,
    pull_requests: [pullLink({ repo })],
    ...overrides.fields,
  };
}

function uiRun(overrides = {}) {
  const repo = overrides.repo ?? repository();
  return {
    id: overrides.id ?? UI_RUN_ID,
    run_attempt: overrides.attempt ?? UI_ATTEMPT,
    head_sha: overrides.sha ?? SHA,
    status: overrides.status ?? 'completed',
    conclusion: overrides.conclusion === undefined ? 'success' : overrides.conclusion,
    event: overrides.event ?? 'pull_request',
    path: overrides.path ?? '.github/workflows/ui-smoke.yml',
    repository: overrides.runRepo ?? repo,
    head_repository: overrides.headRepo ?? repo,
    pull_requests: overrides.links ?? [pullLink({ repo, link: overrides.link })],
  };
}

function reportSteps() {
  return [
    'Check commit messages and PR title',
    'Check AEL contracts',
    'Vet AEL specification',
    'Check Lean proof',
    'Run pnpm check',
    'Run pnpm e2e',
    'E2E summary 2/2/2',
    'Audit contracts',
    'Preview the release plan',
    'Generate the release preview',
  ].map((name) => ({ name, status: 'completed', conclusion: 'success' }));
}

let compiledSource;
async function compiled() {
  if (!compiledSource) {
    compiledSource = await compilePrArtifacts(await readFile(new URL('../../config/pr-artifacts.ts', import.meta.url), 'utf8'));
  }
  return compiledSource;
}

async function reportSandbox({ uiRuns = { total_count: 1, workflow_runs: [uiRun()] } } = {}) {
  const repo = repository();
  const event = { repository: repo, workflow_run: workflowRun({ repo }) };
  const requests = [];
  const writes = [];
  const tempFiles = [];
  const responses = new Map([
    [
      JOBS,
      {
        total_count: 1,
        jobs: [
          {
            name: 'check',
            run_id: RUN_ID,
            run_attempt: ATTEMPT,
            head_sha: SHA,
            status: 'completed',
            conclusion: 'success',
            steps: reportSteps(),
          },
        ],
      },
    ],
    [UI_RUNS, uiRuns],
    [
      CHECK_RUNS,
      {
        total_count: 1,
        workflow_runs: [workflowRun({ repo })],
      },
    ],
    [
      PR,
      {
        number: NUMBER,
        state: 'open',
        title: 'Smoke PR',
        body: 'Text',
        changed_files: 1,
        head: { sha: SHA, repo },
        base: { sha: BASE, repo, ref: 'main' },
      },
    ],
    [FILES, [{ filename: 'src/app.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' }]],
  ]);
  const process = {
    env: {
      GITHUB_EVENT_PATH: 'event.json',
      GITHUB_REPOSITORY: REPO,
      GITHUB_SERVER_URL: 'https://example.invalid',
      RUNNER_TEMP: '/tmp/pr-artifacts-ui-smoke',
      PR_ARTIFACTS_RENDERER: STUB_RENDERER,
      PR_ARTIFACTS_RENDERER_2: '',
    },
    pid: 321,
    exit(code) {
      throw new Error(`process.exit(${code})`);
    },
  };
  const require = (name) => {
    if (name === 'node:child_process') {
      return {
        execFileSync(command, args, options) {
          assert.equal(command, 'gh');
          const path = args[3];
          const isPut = args.includes('--method');
          requests.push({ path, isPut });
          if (isPut) {
            assert.equal(typeof options.input, 'string');
            writes.push({ path, payload: JSON.parse(options.input) });
            return JSON.stringify({ number: writes.length });
          }
          assert.ok(responses.has(path), `unexpected gh api request: ${path}`);
          return JSON.stringify(responses.get(path));
        },
      };
    }
    if (name === 'node:fs') {
      return {
        readFileSync(path) {
          assert.equal(path, 'event.json');
          return JSON.stringify(event);
        },
        writeFileSync(path, content) {
          tempFiles.push({ path, content });
        },
      };
    }
    if (name.startsWith('/tmp/pr-artifacts-ui-smoke/')) {
      assert.equal(tempFiles.length, 1);
      return {
        render(input, read, wait, peers, smoke) {
          const ui = smoke();
          const html =
            '<!doctype html><html lang="zh-CN"><head><meta name="dsh-run" content="' +
            input.runId +
            ':' +
            input.attempt +
            '"><meta name="dsh-head" content="' +
            input.sha +
            '"><meta name="dsh-base" content="' +
            input.base +
            '"></head><body>变更</body></html>';
          return {
            summary: input.checks + '\n独立 [03. UI Smoke](' + ui.link + ') · ' + ui.label,
            behavior: html,
            tour: html,
            parts: [],
            waitForWrite: () => true,
          };
        },
      };
    }
    throw new Error(`unexpected require: ${name}`);
  };
  const context = createContext({ process, require, Buffer });
  const script = new Script(await compiled(), { filename: 'pr-artifacts.cjs' });
  return { script, context, requests, writes };
}

async function runReport(options) {
  const sandbox = await reportSandbox(options);
  sandbox.script.runInContext(sandbox.context, { timeout: 1000 });
  const checks = sandbox.writes.find((item) => item.path.endsWith('/artifacts/Review%20Summary'));
  assert.ok(checks);
  return { body: checks.payload.body, sandbox };
}

function uiLine(body) {
  const lines = body.split('\n').filter((line) => line.startsWith('独立 [03. UI Smoke]'));
  assert.equal(lines.length, 1, body);
  return lines[0];
}

function reportUrl(id, attempt = UI_ATTEMPT) {
  return `https://example.invalid/${REPO}/actions/runs/${id}/attempts/${attempt}`;
}

test('checks report shows an independent completed UI Smoke status and run attempt link', async () => {
  const { body, sandbox } = await runReport();
  assert.equal(uiLine(body), `独立 [03. UI Smoke](${reportUrl(UI_RUN_ID)}) · 通过`);
  assert.ok(sandbox.requests.some((request) => !request.isPut && request.path === UI_RUNS));
});

test('checks report maps completed UI Smoke conclusions without reporting success for non-success runs', async () => {
  for (const [conclusion, label] of [
    ['failure', '失败'],
    ['cancelled', '取消'],
    ['skipped', '跳过'],
    ['timed_out', '超时'],
    ['neutral', '未知'],
  ]) {
    const { body } = await runReport({
      uiRuns: { total_count: 1, workflow_runs: [uiRun({ conclusion })] },
    });
    assert.equal(uiLine(body), `独立 [03. UI Smoke](${reportUrl(UI_RUN_ID)}) · ${label}`, conclusion);
  }
});

test('checks report marks queued, in-progress and missing UI Smoke runs as pending with a current-SHA link', async () => {
  for (const [status, label] of [
    ['queued', '待定（排队中）'],
    ['requested', '待定（排队中）'],
    ['waiting', '待定（排队中）'],
    ['pending', '待定（排队中）'],
    ['in_progress', '待定（进行中）'],
  ]) {
    const { body } = await runReport({
      uiRuns: { total_count: 1, workflow_runs: [uiRun({ status, conclusion: null })] },
    });
    assert.equal(uiLine(body), `独立 [03. UI Smoke](${reportUrl(UI_RUN_ID)}) · ${label}`, status);
  }

  const missing = await runReport({ uiRuns: { total_count: 0, workflow_runs: [] } });
  assert.equal(uiLine(missing.body), `独立 [03. UI Smoke](https://example.invalid/${REPO}/commit/${SHA}/checks) · 待定（尚未创建）`);
});

test('checks report ignores successful UI Smoke runs from another SHA, PR, repository, event or path', async () => {
  const repo = repository();
  const cases = [
    uiRun({ id: 601, sha: OTHER }),
    uiRun({ id: 602, link: { number: NUMBER + 1 } }),
    uiRun({ id: 603, runRepo: repository(8, 'fork/project') }),
    uiRun({ id: 604, headRepo: repository(8, 'fork/project') }),
    uiRun({ id: 605, event: 'workflow_dispatch', links: [] }),
    uiRun({ id: 606, path: '.github/workflows/other.yml' }),
    uiRun({ id: 607, link: { head: { sha: OTHER, repo } } }),
    uiRun({ id: 608, link: { base: { sha: OTHER, repo } } }),
  ];
  const { body } = await runReport({ uiRuns: { total_count: cases.length, workflow_runs: cases } });
  assert.equal(uiLine(body), `独立 [03. UI Smoke](https://example.invalid/${REPO}/commit/${SHA}/checks) · 待定（尚未创建）`);
  assert.doesNotMatch(body, /runs\/(?:60[1-8])\/attempts/u);
  assert.doesNotMatch(uiLine(body), /通过/u);
});

test('checks report uses the newest matching UI Smoke run instead of an older success', async () => {
  const older = uiRun({ id: 500, attempt: 1, status: 'completed', conclusion: 'success' });
  const newer = uiRun({ id: 501, attempt: 3, status: 'in_progress', conclusion: null });
  const pending = await runReport({ uiRuns: { total_count: 2, workflow_runs: [older, newer] } });
  assert.equal(uiLine(pending.body), `独立 [03. UI Smoke](${reportUrl(501, 3)}) · 待定（进行中）`);

  const failed = uiRun({ id: 502, attempt: 2, status: 'completed', conclusion: 'failure' });
  const failure = await runReport({ uiRuns: { total_count: 2, workflow_runs: [older, failed] } });
  assert.equal(uiLine(failure.body), `独立 [03. UI Smoke](${reportUrl(502, 2)}) · 失败`);
});

test('checks report rejects incomplete or over-limit UI Smoke run responses before publishing', async () => {
  const invalid = [
    { total_count: 2, workflow_runs: [uiRun()] },
    { total_count: 101, workflow_runs: Array.from({ length: 101 }, (_, index) => uiRun({ id: 700 + index })) },
    { total_count: 1, workflow_runs: [uiRun({ id: 0 })] },
    { total_count: 1, workflow_runs: [uiRun({ event: 42 })] },
    { total_count: 1, workflow_runs: [uiRun({ links: 'invalid' })] },
  ];
  for (const uiRuns of invalid) {
    const sandbox = await reportSandbox({ uiRuns });
    assert.throws(() => sandbox.script.runInContext(sandbox.context, { timeout: 1000 }), /UI Smoke|Incomplete/iu);
    assert.equal(sandbox.writes.length, 0);
  }
});
