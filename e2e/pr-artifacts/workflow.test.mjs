import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Script, createContext } from 'node:vm';
import { compileRenderer, compilePrArtifacts, renderPrArtifactsWorkflow } from '../../config/build-pr-artifacts.ts';

const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const NEXT = 'c'.repeat(40);
const REPO = 'example/project';
const ROOT = 'repos/example/project';
const RUN_ID = 42;
const ATTEMPT = 2;
const NUMBER = 23;
const RUNS = `${ROOT}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${SHA}&per_page=100`;
const UI_RUNS = `${ROOT}/actions/workflows/ui-smoke.yml/runs?event=pull_request&head_sha=${SHA}&per_page=100`;
const JOBS = `${ROOT}/actions/runs/${RUN_ID}/attempts/${ATTEMPT}/jobs?per_page=100`;
const PR = `${ROOT}/pulls/${NUMBER}`;
const FILES = `${ROOT}/pulls/${NUMBER}/files?per_page=100&page=1`;
const STUB_RENDERER = "export function render(input) { return { demo: '<!doctype html>demo', tour: '<!doctype html>tour' }; }";

function eventFor(link) {
  const repo = { id: 7, full_name: REPO };
  const pull = { number: NUMBER, state: 'open', changed_files: 1, head: { repo, sha: SHA }, base: { repo, sha: BASE } };
  return {
    repository: repo,
    workflow_run: {
      id: RUN_ID,
      run_attempt: ATTEMPT,
      head_sha: SHA,
      status: 'completed',
      conclusion: 'success',
      event: 'pull_request',
      path: '.github/workflows/check.yml',
      repository: repo,
      head_repository: repo,
      pull_requests: [link ?? pull],
    },
  };
}

function steps() {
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

function createSandbox({
  state,
  files = [{ filename: 'src/app.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' }],
  changedFiles = 1,
  onPut,
  onFiles,
  rendererError,
  extras,
  pages,
  cancelled,
  readPath,
} = {}) {
  const mutable = state ?? { head: SHA, base: BASE, attempt: ATTEMPT };
  const requests = [];
  const writes = [];
  const renderedInputs = [];
  const tempFiles = [];
  const repo = { id: 7, full_name: REPO };
  const event = eventFor();
  if (cancelled) event.workflow_run.conclusion = 'cancelled';
  const responseFor = (path) => {
    if (path === JOBS) {
      return {
        total_count: 1,
        jobs: [
          {
            name: 'check',
            run_id: RUN_ID,
            run_attempt: mutable.attempt,
            head_sha: mutable.head,
            status: 'completed',
            conclusion: 'success',
            steps: steps(),
          },
        ],
      };
    }
    if (path === UI_RUNS) {
      const pull = { number: NUMBER, head: { sha: mutable.head, repo }, base: { sha: mutable.base, repo } };
      return {
        total_count: 1,
        workflow_runs: [
          {
            id: 77,
            run_attempt: 1,
            head_sha: mutable.head,
            status: 'completed',
            conclusion: 'success',
            event: 'pull_request',
            path: '.github/workflows/ui-smoke.yml',
            repository: repo,
            head_repository: repo,
            pull_requests: [pull],
          },
        ],
      };
    }
    if (path.startsWith(`${ROOT}/actions/workflows/check.yml/runs?`)) {
      const pull = { number: NUMBER, head: { sha: mutable.head, repo }, base: { sha: mutable.base, repo } };
      return {
        total_count: 1,
        workflow_runs: [
          {
            id: RUN_ID,
            run_attempt: mutable.attempt,
            head_sha: mutable.head,
            status: 'completed',
            conclusion: 'success',
            event: 'pull_request',
            path: '.github/workflows/check.yml',
            repository: repo,
            head_repository: repo,
            pull_requests: [pull],
          },
        ],
      };
    }
    if (path === PR) {
      return {
        number: NUMBER,
        state: 'open',
        title: mutable.title ?? 'Test PR',
        body: mutable.body ?? 'Text',
        changed_files: mutable.changed ?? changedFiles,
        head: { sha: mutable.head, repo },
        base: { sha: mutable.base, repo, ref: mutable.target ?? 'main' },
      };
    }
    if (pages && path.startsWith(PR + '/files?per_page=100&page=')) return pages[Number(path.split('=').at(-1)) - 1];
    if (path === FILES) {
      const result = files;
      if (onFiles) onFiles(mutable);
      return result;
    }
    throw new Error(`unexpected gh api request: ${path}`);
  };
  const process = {
    env: {
      GITHUB_EVENT_PATH: 'event.json',
      GITHUB_REPOSITORY: REPO,
      GITHUB_SERVER_URL: 'https://example.invalid',
      RUNNER_TEMP: '/tmp/pr-artifacts-test',
      PR_ARTIFACTS_RENDERER: STUB_RENDERER,
      PR_ARTIFACTS_RENDERER_2: '',
    },
    pid: 123,
    exit(code) {
      throw new Error(`process.exit(${code})`);
    },
  };
  const require = (name) => {
    if (name === 'node:child_process') {
      return {
        execFileSync(command, args, options) {
          assert.equal(command, 'gh');
          assert.ok(args.every((arg) => typeof arg === 'string' && arg.length < 4096));
          const path = args[3];
          if (path === undefined) throw new Error('missing gh api path');
          const isPut = args.includes('--method');
          const copiedArgs = Array.from(args);
          requests.push({ path, args: copiedArgs, input: options.input ?? null, isPut });
          if (isPut) {
            assert.deepEqual(copiedArgs.slice(4), ['--method', 'PUT', '--input', '-', '--include']);
            assert.equal(typeof options.input, 'string');
            const payload = JSON.parse(options.input);
            writes.push({ path, payload });
            if (onPut) onPut(writes.length, mutable);
            return 'HTTP/2 201 Created\r\nContent-Type: application/json\r\n\r\n' + JSON.stringify({ number: writes.length });
          }
          assert.equal(args.length, 4);
          assert.equal(options.input, undefined);
          return JSON.stringify(responseFor(path));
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
    if (name.startsWith('/tmp/pr-artifacts-test/')) {
      assert.equal(tempFiles.length, 1);
      assert.equal(tempFiles[0].path, name);
      assert.equal(tempFiles[0].content, STUB_RENDERER);
      return {
        render(input, read, wait, peers, smoke) {
          renderedInputs.push(input);
          if (rendererError) throw rendererError;
          if (readPath) read(readPath);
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
          if (extras) return { waitForWrite: () => true, ...extras({ input, html }) };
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
  const script = new Script(awaitSource(), { filename: 'pr-artifacts.cjs' });
  return { script, context, requests, writes, renderedInputs, tempFiles, mutable };
}

let compiled;
function awaitSource() {
  if (!compiled) throw new Error('compiled workflow script is not ready');
  return compiled;
}

async function prepare() {
  if (!compiled) compiled = await compilePrArtifacts(await readFile(new URL('../../config/pr-artifacts.ts', import.meta.url), 'utf8'));
}

function execute(sandbox) {
  return sandbox.script.runInContext(sandbox.context, { timeout: 1000 });
}

test('workflow keeps environment renderer, one node heredoc, bounded script, and synchronized source', async () => {
  const generated = await renderPrArtifactsWorkflow();
  const current = (await readFile(new URL('../../.github/workflows/pr-artifacts.yml', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  assert.equal(generated, current);
  assert.match(generated, /PR_ARTIFACTS_RENDERER: \|\n/);
  assert.equal((generated.match(/node <<'NODE'/gu) ?? []).length, 1);
  assert.equal(generated.includes('<!--'), false);
  assert.equal(generated.includes('-->'), false);
  assert.equal(generated.includes('--!>'), false);
  assert.doesNotMatch(generated, /uses:\s*actions\/checkout/u);
  assert.match(generated, /permissions:\n  actions: read\n  checks: read\n  contents: read\n  pull-requests: write/u);
  const lines = generated.split('\n');
  const envLine = lines.findIndex((line) => line.trim() === 'PR_ARTIFACTS_RENDERER: |');
  assert.ok(envLine >= 0);
  const envIndent = lines[envLine].length - lines[envLine].trimStart().length;
  const rendererLines = [];
  const chunkBytes = [0, 0];
  let chunk = 0;
  for (const line of lines.slice(envLine + 1)) {
    if (line.trim() === 'PR_ARTIFACTS_RENDERER_2: |') {
      chunk++;
      continue;
    }
    if (line.trim() && line.length - line.trimStart().length <= envIndent) break;
    const content = line.slice(envIndent + 2);
    rendererLines.push(content);
    chunkBytes[chunk] += Buffer.byteLength(content) + 1;
  }
  assert.equal(chunk, 1);
  assert.ok(chunkBytes.every((bytes) => bytes > 0 && bytes <= 125000));
  const renderer = await compileRenderer();
  assert.equal(rendererLines.join('\n').trimEnd(), renderer.trimEnd());
  assert.doesNotMatch(rendererLines.join('\n'), /\$\{\{/u);
  const runLine = lines.findIndex((line) => line.trim() === 'run: |');
  assert.ok(runLine >= 0);
  const end = lines.findIndex((line) => line.trim() === 'NODE');
  assert.ok(end > runLine);
  const scriptBody = lines.slice(runLine + 1, end + 1).join('\n');
  assert.equal(
    lines
      .slice(end + 1)
      .join('\n')
      .trimEnd(),
    [
      '      - name: Upload complete review copy',
      "        if: failure() && steps.report.outputs.archive == 'true'",
      '        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
      '        with:',
      '          name: pr-artifacts-${{ github.run_attempt }}',
      '          path: ${{ runner.temp }}/pr-artifacts/',
      '          if-no-files-found: error',
    ].join('\n'),
  );
  assert.match(generated, /- name: Publish review artifacts\n        id: report\n/u);
  assert.ok(scriptBody.length < 21000, `run script is ${scriptBody.length} characters`);
  assert.doesNotMatch(scriptBody, /\$\{\{/u);
});

test('workflow fetches complete files, rechecks run and PR before every PUT, and publishes applicable reports over stdin', async () => {
  await prepare();
  const sandbox = createSandbox();
  execute(sandbox);
  assert.deepEqual(
    sandbox.requests.map((request) => `${request.isPut ? 'PUT' : 'GET'} ${request.path}`),
    [
      `GET ${JOBS}`,
      `GET ${RUNS}`,
      `GET ${PR}`,
      `GET ${FILES}`,
      `GET ${UI_RUNS}`,
      `GET ${RUNS}`,
      `GET ${PR}`,
      `PUT ${ROOT}/pulls/${NUMBER}/artifacts/Behavior%20Diff`,
      `GET ${RUNS}`,
      `GET ${PR}`,
      `PUT ${ROOT}/pulls/${NUMBER}/artifacts/Code%20Tour`,
      `GET ${RUNS}`,
      `GET ${PR}`,
      `PUT ${ROOT}/pulls/${NUMBER}/artifacts/Review%20Summary`,
    ],
  );
  assert.equal(sandbox.tempFiles.length, 1);
  assert.equal(sandbox.tempFiles[0].content, STUB_RENDERER);
  assert.equal(sandbox.renderedInputs.length, 1);
  assert.ok(Number.isSafeInteger(sandbox.renderedInputs[0].startedAt));
  assert.equal(sandbox.renderedInputs[0].base, BASE);
  assert.equal(sandbox.renderedInputs[0].sha, SHA);
  assert.equal(sandbox.renderedInputs[0].runId, RUN_ID);
  assert.equal(sandbox.renderedInputs[0].attempt, ATTEMPT);
  assert.equal(sandbox.renderedInputs[0].total, 1);
  assert.equal(sandbox.writes.length, 3);
  assert.deepEqual(
    sandbox.writes.map(({ path, payload }) => [path, payload.type, payload.commit_oid]),
    [
      [`${ROOT}/pulls/${NUMBER}/artifacts/Behavior%20Diff`, 'embedded_html', SHA],
      [`${ROOT}/pulls/${NUMBER}/artifacts/Code%20Tour`, 'embedded_html', SHA],
      [`${ROOT}/pulls/${NUMBER}/artifacts/Review%20Summary`, 'generic', SHA],
    ],
  );
  assert.match(sandbox.writes[2].payload.body, /actions\/runs\/42\/attempts\/2/u);
  assert.match(
    sandbox.writes[2].payload.body,
    /独立 \[03\. UI Smoke\]\(https:\/\/example\.invalid\/example\/project\/actions\/runs\/77\/attempts\/1\) · 通过/u,
  );
  assert.match(sandbox.writes[1].payload.body, /content="42:2"/u);
  assert.match(sandbox.writes[0].payload.body, /content="42:2"/u);
  for (const request of sandbox.requests.filter((item) => item.isPut)) {
    assert.ok(request.args.every((arg) => arg.length < 4096));
    assert.ok(request.input.length > 0);
  }
});

for (const [stage, expectedWrites, mutateAfter] of [
  ['behavior', 0, 'files'],
  ['tour', 1, 'behavior'],
  ['summary', 2, 'tour'],
]) {
  for (const field of ['head', 'base', 'attempt', 'title', 'body', 'target', 'changed']) {
    test(`drift before ${stage} PUT rejects ${field} changes after ${mutateAfter}`, async () => {
      await prepare();
      const state = { head: SHA, base: BASE, attempt: ATTEMPT };
      const mutate = () => {
        if (field === 'head') state.head = NEXT;
        if (field === 'base') state.base = NEXT;
        if (field === 'attempt') state.attempt = ATTEMPT + 1;
        if (field === 'title' || field === 'body') state[field] = 'Edited';
        if (field === 'target') state.target = 'release';
        if (field === 'changed') state.changed = 2;
      };
      const sandbox = createSandbox({
        state,
        onFiles: mutateAfter === 'files' ? mutate : undefined,
        onPut(count) {
          if (count === expectedWrites && mutateAfter !== 'files') mutate();
        },
      });
      assert.throws(() => execute(sandbox), /process\.exit\(0\)/u);
      assert.equal(sandbox.writes.length, expectedWrites);
    });
  }
}

test('workflow rejects over-limit or malformed files before rendering and publishing', async () => {
  await prepare();
  const many = Array.from({ length: 101 }, (_, index) => ({
    filename: `src/${index}.ts`,
    status: 'modified',
    additions: 0,
    deletions: 0,
  }));
  for (const [files, changedFiles] of [
    [many, 101],
    [[{ filename: 'src/app.ts', status: 'modified', additions: 1, deletions: 1, patch: 42 }], 1],
  ]) {
    const sandbox = createSandbox({ files, changedFiles });
    assert.throws(() => execute(sandbox), /files|patch/iu);
    assert.equal(sandbox.renderedInputs.length, 0);
    assert.equal(sandbox.writes.length, 0);
  }
});

test('cancelled superseded checks never read steps or update the current report', async () => {
  await prepare();
  const sandbox = createSandbox({ cancelled: true });
  assert.throws(() => execute(sandbox), /process\.exit\(0\)/u);
  assert.deepEqual(sandbox.requests, []);
});

test('the last file is read even when UI changes fall on the next page', async () => {
  await prepare();
  const files = Array.from({ length: 101 }, (_, i) => ({
    filename: i === 100 ? 'src/client/view.ts' : 'docs/' + i + '.md',
    status: 'added',
    additions: 1,
    deletions: 0,
  }));
  const sandbox = createSandbox({ pages: [files.slice(0, 100), files.slice(100)], changedFiles: 101 });
  execute(sandbox);
  assert.equal(sandbox.renderedInputs[0].files.at(-1).filename, 'src/client/view.ts');
  for (const pages of [[files.slice(0, 100), []], [files.slice(0, 99)]]) {
    const incomplete = createSandbox({ pages, changedFiles: 101 });
    assert.throws(() => execute(incomplete), /Incomplete pull files/u);
    assert.equal(incomplete.writes.length, 0);
  }
});
test('only scoped reads and the five native names may leave the renderer', async () => {
  await prepare();
  for (const path of [
    'issues/3',
    'actions/secrets',
    '../contents/download',
    'pulls?state=open&base=main&per_page=100&page=-1',
    'pulls/23/merge',
    'contents/secret?ref=' + SHA,
  ]) {
    const bad = createSandbox({ readPath: path });
    assert.throws(() => execute(bad), /Invalid evidence path/u);
    assert.equal(bad.writes.length, 0);
  }
  const extras = ({ input, html }) => ({
    summary: input.checks,
    visual: html,
    behavior: html,
    tour: html,
    collision: html,
    parts: [{ key: 'visual', index: 2, body: html }],
  });
  const all = createSandbox({ extras });
  execute(all);
  assert.deepEqual(
    all.writes.map((item) => decodeURIComponent(item.path.split('/').at(-1))),
    ['Visual Diff', 'Behavior Diff', 'Code Tour', 'PR Collision Detector', 'Visual Diff 2', 'Review Summary'],
  );
  for (let i = 1; i < all.writes.length; i++) {
    const drift = createSandbox({
      extras,
      onPut(count, state) {
        if (count === i) state.head = NEXT;
      },
    });
    assert.throws(() => execute(drift), /process\.exit\(0\)/u);
    assert.equal(drift.writes.length, i);
    assert.ok(!drift.writes.some((w) => w.payload.type === 'generic'));
  }
});
