import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { render } from '../contracts/helpers/legacy-pr-artifacts.mjs';

const SHA = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const REPO = 'qikairo7/dsh-reach';
const CLI = fileURLToPath(new URL('../../scripts/pr-artifacts/review.ts', import.meta.url));
const PR4_CHECK_BODY = `## 01. Checks

[查看第 1 次运行](https://github.com/qikairo7/dsh-reach/actions/runs/50193766762/attempts/1) · 通过

离线测试（PR 自报） · 通过 30 项，执行 30 项，选中 30 项

| 检查步骤 | 结果 | 耗时 |
| --- | --- | --- |
| Check commit messages and PR title | 通过 | 0 秒 |
| Check AEL contracts | 通过 | 1 秒 |
| Vet AEL specification | 通过 | 0 秒 |
| Check Lean proof | 通过 | 17 秒 |
| Run pnpm check | 通过 | 36 秒 |
| Run pnpm e2e | 通过 | 2 秒 |
| Audit contracts | 通过 | 1 秒 |
| Preview the release plan | 通过 | 0 秒 |
| Generate the release preview | 通过 | 0 秒 |

报告仅记录本次检查结果，不授予合并或发布权限。`;

function workflowRun(overrides = {}) {
  return {
    id: 9001,
    run_attempt: 2,
    head_sha: SHA,
    status: 'completed',
    conclusion: 'success',
    event: 'pull_request',
    path: '.github/workflows/check.yml',
    pull_requests: [
      {
        number: 42,
        head: { sha: SHA, repo: { id: 1495172634, full_name: REPO } },
        base: { sha: BASE, repo: { id: 1495172634, full_name: REPO } },
      },
    ],
    repository: { id: 1495172634, full_name: REPO },
    head_repository: { id: 1495172634, full_name: REPO },
    ...overrides,
  };
}

function artifact(overrides = {}) {
  const name = overrides.name ?? 'checks';
  return {
    id: name === 'checks' ? 101 : name === 'demo' ? 102 : 103,
    number: name === 'checks' ? 1 : name === 'demo' ? 2 : 3,
    type: name === 'checks' ? 'generic' : 'embedded_html',
    name,
    body: name === 'checks' ? '## 01. Checks\n\n通过' : '<!doctype html><html><body>demo</body></html>',
    commit_oid: SHA,
    creator: { login: 'github-actions[bot]', id: 41898282 },
    updated_by_actor: { login: 'github-actions[bot]', id: 41898282 },
    created_at: '2026-12-18T00:00:00Z',
    updated_at: '2026-12-18T00:00:00Z',
    ...overrides,
  };
}

function checkBody(id = 9001, attempt = 2) {
  return `## 01. Checks\n\n[查看第 ${attempt} 次运行](https://github.com/${REPO}/actions/runs/${id}/attempts/${attempt}) · 通过`;
}

function page(kind, runId = 9001, attempt = 2) {
  const title = kind === 'demo' ? '交互演示' : '代码导览';
  const summary = '实际变动：已纳入 1/1 个文件，+1/-1 行，涉及 1 个模块。';
  const data = {
    meta: { total: 1, shown: 1, localPreview: false, summaryText: summary },
    items: [{ index: 0, filename: 'src/app.ts', patchMissing: false }],
    modules: [{ id: 'core', label: '核心' }],
    network: null,
    warnings: [],
  };
  const section =
    kind === 'demo'
      ? '<main><h1>交互演示</h1><section data-network-lab><h2>网络模式实验</h2><button data-net-mode="direct">direct</button></section><section data-generic-lab><h2>模块试用</h2></section><article data-diff-item><h3>src/app.ts</h3></article></main>'
      : '<main><h1>代码导览</h1><section data-tour-item><h2>src/app.ts</h2><p>network / config</p></section></main>';
  return [
    '<!doctype html><html lang="zh-CN"><head>',
    `<meta name="dsh-run" content="${runId}:${attempt}">`,
    `<meta name="dsh-change-summary" content="${summary}">`,
    `<title>${title}</title></head><body ${kind === 'demo' ? 'data-demo-page' : 'data-tour-page'}>${section}`,
    `<script type="application/json" id="render-data">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`,
    '<script>globalThis.evil = true</script></body></html>',
  ].join('');
}

function fixture(overrides = {}) {
  return {
    pull: {
      number: 42,
      state: 'open',
      title: 'feat(审查): 绑定产物',
      head: { sha: SHA, repo: { id: 1495172634, full_name: REPO } },
      base: { sha: BASE, repo: { id: 1495172634, full_name: REPO } },
      ...overrides.pull,
    },
    runs: {
      total_count: 1,
      workflow_runs: [workflowRun(overrides.run)],
      ...overrides.runs,
    },
    artifacts: [
      artifact({ name: 'checks', body: overrides.checksBody ?? checkBody(overrides.run?.id ?? 9001, overrides.run?.run_attempt ?? 2) }),
      artifact({ name: 'demo', body: overrides.demo ?? page('demo', overrides.run?.id ?? 9001, overrides.run?.run_attempt ?? 2) }),
      artifact({ name: 'tour', body: overrides.tour ?? page('tour', overrides.run?.id ?? 9001, overrides.run?.run_attempt ?? 2) }),
    ],
    ...overrides.artifactsOverride,
  };
}

async function invoke({ responses = fixture(), args = ['42', '--legacy'], hook, env = {} } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-review-'));
  const hookPath = join(directory, 'hook.mjs');
  const source = await readFile(CLI, 'utf8');
  const requestNumber = /^[1-9]\d*$/u.test(args[0] ?? '') ? Number(args[0]) : 42;
  const artifactPages = responses.artifactPages ?? [responses.artifacts];
  const details = responses.details ?? {};
  await writeFile(
    hookPath,
    `export function runGh(args, paginate = false) {
  const calls = globalThis.__reviewCalls ?? (globalThis.__reviewCalls = []);
  calls.push({ args, paginate: Boolean(paginate) });
  ${
    hook
      ? `const hooked = (${hook})(args, paginate);
  if (hooked !== undefined) return hooked;`
      : ''
  }
  if (args === 'pulls/${requestNumber}') return ${JSON.stringify(JSON.stringify(responses.pull))};
  if (args.includes('actions/workflows/check.yml/runs')) return ${JSON.stringify(JSON.stringify(responses.runs))};
  if (args === 'pulls/${requestNumber}/artifacts?per_page=100') return ${JSON.stringify(JSON.stringify(artifactPages))};
  if (args.startsWith('pulls/${requestNumber}/artifacts/')) {
    const number = Number(args.split('/').at(-1));
    const override = ${JSON.stringify(details)}[String(number)];
    if (override !== undefined) return JSON.stringify(override);
    const found = ${JSON.stringify(responses.artifacts)}.find((item) => item.number === number);
    if (!found) throw new Error('missing artifact ' + number);
    return JSON.stringify({
      artifact: found,
      versions: [{ version: 1, name: found.name, body: found.body, commit_oid: found.commit_oid, actor: found.creator, created_at: found.created_at }],
      has_next_page: false,
    });
  }
  throw new Error('unexpected gh api path: ' + args);
}
`,
  );
  const script = join(directory, 'review.ts');
  await writeFile(
    script,
    source.replace('const RUN_GH = ghGet;', `const RUN_GH = (await import(${JSON.stringify(pathToFileURL(hookPath).href)})).runGh;`),
  );
  const child = spawn(process.execPath, [script, ...args], {
    cwd: directory,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  const exitCode = await new Promise((resolve) => child.on('close', resolve));
  await rm(directory, { recursive: true, force: true });
  return { exitCode, stdout, stderr };
}

async function invokeGh({ response = '', mode = 'normal', path = 'pulls/42/artifacts/2', paginate = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-review-gh-'));
  const hookPath = join(directory, 'exec-hook.mjs');
  const producerPath = join(directory, 'producer.mjs');
  const logPath = join(directory, 'calls.jsonl');
  await writeFile(producerPath, `process.stdout.write(${JSON.stringify(response)});\n`);
  await writeFile(
    hookPath,
    `import { execFileSync as spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
export function execFileSync(command, args, options = {}) {
  appendFileSync(process.env.DSH_REVIEW_GH_LOG, JSON.stringify({ command, args, maxBuffer: options.maxBuffer }) + '\\n');
  if (${JSON.stringify(mode)} === 'enobufs') {
    const error = new Error('SECRET_ENOBUFS_DETAIL');
    error.code = 'ENOBUFS';
    error.stdout = 'SECRET_STDOUT_BODY';
    error.stderr = 'SECRET_STDERR_BODY';
    throw error;
  }
  if (${JSON.stringify(mode)} === 'exit') {
    const error = new Error('SECRET_EXIT_DETAIL');
    error.status = 1;
    error.stdout = 'SECRET_STDOUT_BODY';
    error.stderr = 'SECRET_STDERR_BODY';
    throw error;
  }
  return spawn(process.execPath, [${JSON.stringify(producerPath)}, ...args], options);
}
`,
  );
  const scriptPath = join(directory, 'review.ts');
  const source = (await readFile(CLI, 'utf8'))
    .replace(
      "import { execFileSync } from 'node:child_process';",
      `import { execFileSync } from ${JSON.stringify(pathToFileURL(hookPath).href)};`,
    )
    .replace(
      'await main(process.argv.slice(2));',
      `const apiPath = process.argv[2];
const parsed = parseJson(ghGet(apiPath, process.argv[3] === 'paginate'), '测试响应', apiPath);
process.stdout.write(JSON.stringify({ length: parsed.value.length }));`,
    );
  await writeFile(scriptPath, source);
  const child = spawn(process.execPath, [scriptPath, path, ...(paginate ? ['paginate'] : [])], {
    cwd: directory,
    env: { ...process.env, DSH_REVIEW_GH_LOG: logPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  const exitCode = await new Promise((resolve) => child.on('close', resolve));
  const calls = (await readFile(logPath, 'utf8').catch(() => ''))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  await rm(directory, { recursive: true, force: true });
  return { exitCode, stdout, stderr, calls };
}

test('historical review returns compact JSON with verified identity and real page extracts', async () => {
  const result = await invoke();
  assert.equal(result.exitCode, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.identity, {
    repository: REPO,
    number: 42,
    state: 'open',
    title: 'feat(审查): 绑定产物',
    headSha: SHA,
    baseSha: BASE,
    runId: 9001,
    attempt: 2,
  });
  assert.equal(output.report, checkBody());
  assert.deepEqual(output.demo, {
    title: '交互演示',
    sections: ['网络模式实验', '模块试用'],
    items: ['src/app.ts'],
    changeSummary: '实际变动：已纳入 1/1 个文件，+1/-1 行，涉及 1 个模块。',
    total: 1,
    shown: 1,
    localPreview: false,
    warnings: [],
    missingPatches: [],
  });
  assert.deepEqual(output.tour, {
    title: '代码导览',
    sections: [],
    items: ['src/app.ts'],
    changeSummary: '实际变动：已纳入 1/1 个文件，+1/-1 行，涉及 1 个模块。',
    total: 1,
    shown: 1,
    localPreview: false,
    warnings: [],
    missingPatches: [],
  });
  assert.equal(output.untrusted, true);
  assert.deepEqual(output.limitations, ['HTML 仅作不可信文本解析，未执行脚本、加载资源或跟随链接']);
  assert.equal(output.grantsAuthority, false);
});

test('workflow_run pull request links accept only the exact compact GitHub repository shape', async () => {
  const compact = { id: 1495172634, url: `https://api.github.com/repos/${REPO}`, name: 'dsh-reach' };
  const link = workflowRun().pull_requests[0];
  const compactRun = workflowRun({
    pull_requests: [
      {
        ...link,
        head: { ...link.head, repo: compact },
        base: { ...link.base, repo: { ...compact } },
      },
    ],
  });
  const accepted = await invoke({ responses: fixture({ run: compactRun }) });
  assert.equal(accepted.exitCode, 0, accepted.stderr);

  const invalidRepos = [
    { ...compact, id: 1 },
    { ...compact, url: `https://api.github.com/repos/fork/dsh-reach` },
    { ...compact, name: 'fork' },
    { id: compact.id, name: compact.name },
    { id: compact.id, url: compact.url },
    { ...compact, full_name: 'fork/dsh-reach' },
  ];
  for (const repo of invalidRepos) {
    const run = workflowRun({
      pull_requests: [
        {
          ...link,
          head: { ...link.head, repo },
          base: { ...link.base, repo: { ...compact } },
        },
      ],
    });
    const result = await invoke({ responses: fixture({ run }) });
    assert.notEqual(result.exitCode, 0, JSON.stringify(repo));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /拒审/u);
  }

  const strictPull = await invoke({
    responses: fixture({ pull: { head: { sha: SHA, repo: compact } } }),
  });
  assert.notEqual(strictPull.exitCode, 0);
  assert.equal(strictPull.stdout, '');
  assert.match(strictPull.stderr, /拒审/u);
});

test('real renderer output passes the artifact parser without executing page code', async () => {
  const run = workflowRun({
    id: 50193766762,
    run_attempt: 1,
    head_sha: '078864f2a4ac6743bab6ffea1f36a71f71455689',
    pull_requests: [
      {
        number: 4,
        head: {
          sha: '078864f2a4ac6743bab6ffea1f36a71f71455689',
          repo: { id: 1495172634, full_name: REPO },
        },
        base: { sha: '716e725ff8633e9a6bf666fa543fa9c23cf869ad', repo: { id: 1495172634, full_name: REPO } },
      },
    ],
  });
  const { demo, tour } = render({
    repo: REPO,
    number: 4,
    sha: '078864f2a4ac6743bab6ffea1f36a71f71455689',
    base: '716e725ff8633e9a6bf666fa543fa9c23cf869ad',
    files: [{ filename: 'src/app.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new' }],
    total: 1,
    runId: 50193766762,
    attempt: 1,
  });
  const result = await invoke({
    args: ['4', '--legacy'],
    responses: {
      ...fixture(),
      pull: {
        ...fixture().pull,
        state: 'open',
        number: 4,
        title: 'docs(文档): 完善双语使用指南和项目交接',
        head: { sha: run.head_sha, repo: { id: 1495172634, full_name: REPO } },
        base: { sha: '716e725ff8633e9a6bf666fa543fa9c23cf869ad', repo: { id: 1495172634, full_name: REPO } },
      },
      runs: { total_count: 1, workflow_runs: [run] },
      artifacts: [
        artifact({ name: 'checks', body: PR4_CHECK_BODY, commit_oid: run.head_sha }),
        artifact({ name: 'demo', body: demo, commit_oid: run.head_sha }),
        artifact({ name: 'tour', body: tour, commit_oid: run.head_sha }),
      ],
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.demo.title, 'PR 交互演示');
  assert.ok(output.demo.sections.includes('按模块试用'));
  assert.ok(output.demo.items.includes('src/app.ts'));
  assert.equal(output.tour.title, 'PR 代码导览');
  assert.ok(output.tour.sections.includes('src/app.ts'));
  assert.ok(output.tour.items.includes('src/app.ts'));
  assert.equal(output.demo.total, 1);
  assert.equal(output.demo.shown, 1);
  assert.deepEqual(output.demo.warnings, []);
  assert.deepEqual(output.demo.missingPatches, []);
  assert.equal(output.untrusted, true);
  assert.equal(output.grantsAuthority, false);
});

test('render-data rejects ambiguous or non-canonical script end tags', async () => {
  const base = page('demo');
  const renderOpen = '<script type="application/json" id="render-data">';
  const renderStart = base.indexOf(renderOpen);
  assert.ok(renderStart >= 0);
  const dataStart = renderStart + renderOpen.length;
  const dataEnd = base.indexOf('</script>', dataStart);
  assert.ok(dataEnd >= 0);
  const data = base.slice(dataStart, dataEnd);
  const beforeRender = base.slice(0, dataStart);
  const afterRender = base.slice(dataEnd + '</script>'.length);
  const interaction = '<script>globalThis.evil = true</script>';
  assert.ok(afterRender.startsWith(interaction));
  const renderOnlyTail = '</body></html>';
  const cases = [
    `${beforeRender}${data}</script\t\n bar>${renderOnlyTail}`,
    `${beforeRender}${data}</script/>${renderOnlyTail}`,
    `${beforeRender}${data}</script >${renderOnlyTail}`,
    `${beforeRender}${data}</SCRIPT>${renderOnlyTail}`,
    `${base.slice(0, base.lastIndexOf('</script>'))}</script\t\n bar></body></html>`,
  ];
  for (const demo of cases) {
    const result = await invoke({ responses: fixture({ demo }) });
    assert.notEqual(result.exitCode, 0, JSON.stringify(demo));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /拒审/u);
  }
});

test('only GET requests to fixed repository endpoints are issued in order', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-review-calls-'));
  const callsPath = join(directory, 'calls.json');
  const result = await invoke({
    hook: `(args, paginate) => { process.getBuiltinModule('node:fs').appendFileSync(process.env.DSH_REVIEW_TEST_CALLS_PATH, JSON.stringify({ args, paginate: Boolean(paginate) }) + '\\n'); }`,
    env: { DSH_REVIEW_TEST_CALLS_PATH: callsPath },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  const calls = (await readFile(callsPath, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  await rm(directory, { recursive: true, force: true });
  assert.equal(calls.length, 6);
  assert.deepEqual(calls, [
    { args: 'pulls/42', paginate: false },
    { args: `actions/workflows/check.yml/runs?event=pull_request&head_sha=${SHA}&per_page=100`, paginate: false },
    { args: 'pulls/42/artifacts?per_page=100', paginate: true },
    { args: 'pulls/42/artifacts/1', paginate: false },
    { args: 'pulls/42/artifacts/2', paginate: false },
    { args: 'pulls/42/artifacts/3', paginate: false },
  ]);
  const source = await readFile(CLI, 'utf8');
  assert.match(source, /--paginate/u);
  assert.match(source, /--slurp/u);
  assert.match(source, /execFileSync\('gh', args,/u);
  assert.doesNotMatch(source, /--method|['"]POST['"]|['"]PUT['"]|['"]DELETE['"]|--input/u);
});

test('closed, fork, malformed and stale PR identities are rejected', async () => {
  const cases = [
    { pull: { state: 'closed' } },
    { pull: { head: { sha: SHA, repo: { id: 1, full_name: 'fork/dsh-reach' } } } },
    { pull: { base: { sha: BASE, repo: { id: 1, full_name: 'fork/dsh-reach' } } } },
    { pull: { number: 41 } },
    { pull: { head: { sha: 'not-a-sha', repo: { id: 1495172634, full_name: REPO } } } },
  ];
  for (const overrides of cases) {
    const result = await invoke({ responses: fixture(overrides) });
    assert.notEqual(result.exitCode, 0, JSON.stringify(overrides));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /拒审/u);
  }
});

test('missing, ambiguous, unsuccessful or stale workflow runs are rejected', async () => {
  const runLink = workflowRun().pull_requests[0];
  const cases = [
    { runs: { total_count: 0, workflow_runs: [] } },
    { runs: { total_count: 2, workflow_runs: [workflowRun()] } },
    { run: { status: 'in_progress', conclusion: null } },
    { run: { conclusion: 'failure' } },
    { run: { conclusion: 'cancelled' } },
    { run: { event: 'push' } },
    { run: { path: '.github/workflows/other.yml' } },
    { run: { head_sha: 'c'.repeat(40) } },
    { run: { repository: { id: 1, full_name: 'fork/dsh-reach' } } },
    { run: { head_repository: { id: 1, full_name: 'fork/dsh-reach' } } },
    { run: { pull_requests: [{ number: 41, head: { sha: SHA }, base: {} }] } },
    { run: { pull_requests: [{ ...runLink, base: { ...runLink.base, sha: 'c'.repeat(40) } }] } },
    { run: { pull_requests: [{ ...runLink, base: { repo: runLink.base.repo } }] } },
  ];
  for (const overrides of cases) {
    const result = await invoke({ responses: fixture(overrides) });
    assert.notEqual(result.exitCode, 0, JSON.stringify(overrides));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /拒审/u);
  }
});

test('artifacts require exact names, types, current commit and github-actions bot identity', async () => {
  const base = fixture();
  const mutate = (index, changes) => base.artifacts.map((item, itemIndex) => (itemIndex === index ? { ...item, ...changes } : item));
  const cases = [
    { artifacts: base.artifacts.slice(0, 2) },
    { artifacts: [...base.artifacts, artifact({ name: 'checks', id: 201 })] },
    { artifacts: mutate(0, { name: 'other' }) },
    { artifacts: mutate(0, { type: 'embedded_html' }) },
    { artifacts: mutate(1, { type: 'generic' }) },
    { artifacts: mutate(2, { commit_oid: 'd'.repeat(40) }) },
    { artifacts: mutate(0, { creator: { login: 'attacker' } }) },
    { artifacts: mutate(1, { updated_by_actor: { login: 'attacker' } }) },
    { artifacts: mutate(0, { body: '' }) },
    { artifacts: mutate(1, { body: '<!doctype html><html><body>missing marker</body></html>' }) },
  ];
  for (const overrides of cases) {
    const result = await invoke({ responses: { ...base, ...overrides } });
    assert.notEqual(result.exitCode, 0, JSON.stringify(overrides));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /拒审/u);
  }
});

test('run binding rejects wrong attempts, duplicate markers, malformed HTML and HTML API mismatches', async () => {
  const cases = [
    { checksBody: checkBody(9001, 1) },
    { checksBody: checkBody(9002, 2) },
    {
      checksBody: `## 01. Checks\n\n[查看第 2 次运行](https://github.com/${REPO}/actions/runs/9002/attempts/2) · 通过\n\n目标：https://github.com/${REPO}/actions/runs/9001/attempts/2`,
    },
    { demo: page('demo', 9001, 1) },
    { tour: page('tour', 9002, 2) },
    { demo: page('demo').replace('</head>', '<meta name="dsh-run" content="9001:2"></head>') },
    { demo: '<!doctype html><html><body>no marker</body></html>' },
    { tour: '<!doctype html><html><body><main data-demo-page>wrong type</main></body></html>' },
    { demo: page('demo').replace('<body data-demo-page>', '<body><p>data-demo-page</p>') },
    { tour: page('tour').replace('<body data-tour-page>', '<body data-other="data-tour-page">') },
    {
      tour: '<!doctype html><html><head><meta name="dsh-run" content="9001:2"></head><body><main data-tour-page></main></body></html><script>',
    },
  ];
  for (const overrides of cases) {
    const result = await invoke({ responses: fixture(overrides) });
    assert.notEqual(result.exitCode, 0, JSON.stringify(overrides));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /拒审/u);
  }
});

test('artifact versions accept newer-to-older history but reject malformed pagination fields', async () => {
  const base = fixture();
  const checks = base.artifacts[0];
  const current = {
    version: 2,
    name: checks.name,
    body: checks.body,
    commit_oid: checks.commit_oid,
    actor: checks.creator,
    created_at: checks.created_at,
  };
  const older = {
    version: 1,
    name: checks.name,
    body: '## 01. Checks\n\n旧版本',
    commit_oid: null,
    actor: { login: 'previous-actor', id: 7 },
    created_at: '2026-12-17T00:00:00Z',
  };
  const detail = { artifact: checks, versions: [current, older], has_next_page: true };
  const accepted = await invoke({ responses: { ...base, details: { '1': detail } } });
  assert.equal(accepted.exitCode, 0, accepted.stderr);

  const invalid = [
    { ...detail, has_next_page: 'false' },
    { ...detail, has_next_page: undefined },
    { ...detail, versions: [current, { ...older, version: 0 }] },
    { ...detail, versions: [older, current] },
    { ...detail, versions: [current, { ...older, actor: null }] },
  ];
  for (const override of invalid) {
    const result = await invoke({ responses: { ...base, details: { '1': override } } });
    assert.notEqual(result.exitCode, 0, JSON.stringify(override));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /拒审/u);
  }
});

test('artifact list pagination is read fully and later-page duplicates are rejected', async () => {
  const base = fixture();
  const accepted = await invoke({
    responses: { ...base, artifactPages: [base.artifacts.slice(0, 1), base.artifacts.slice(1)] },
  });
  assert.equal(accepted.exitCode, 0, accepted.stderr);

  const duplicate = await invoke({
    responses: {
      ...base,
      artifactPages: [base.artifacts.slice(0, 1), [...base.artifacts.slice(1), artifact({ name: 'checks', id: 201, number: 4 })]],
    },
  });
  assert.notEqual(duplicate.exitCode, 0);
  assert.equal(duplicate.stdout, '');
  assert.match(duplicate.stderr, /拒审/u);
});

test('rendered truncation and missing-patch warnings are preserved in review output', async () => {
  const { demo, tour } = render({
    repo: REPO,
    number: 42,
    sha: SHA,
    base: BASE,
    files: [
      {
        filename: 'src/app.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch: `@@ -1 +1 @@\n-old\n+${'x'.repeat(3100)}`,
      },
      { filename: 'assets/logo.png', status: 'modified', additions: 0, deletions: 0 },
    ],
    total: 3,
    runId: 9001,
    attempt: 2,
  });
  const result = await invoke({ responses: fixture({ demo, tour }) });
  assert.equal(result.exitCode, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  for (const pageOutput of [output.demo, output.tour]) {
    assert.equal(pageOutput.total, 3);
    assert.equal(pageOutput.shown, 2);
    assert.equal(pageOutput.localPreview, false);
    assert.match(pageOutput.changeSummary, /已纳入 2\/3 个文件/u);
    assert.ok(pageOutput.warnings.some((warning) => warning.includes('3000')));
    assert.ok(pageOutput.warnings.some((warning) => warning.includes('未提供 patch')));
    assert.deepEqual(pageOutput.missingPatches, ['assets/logo.png']);
  }
});

test('gh and JSON failures are rejected without success output', async () => {
  const result = await invoke({
    hook: `(args) => { throw new Error('api unavailable'); }`,
  });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /拒审/u);

  const invalid = await invoke({
    hook: `(args) => 'not json'`,
  });
  assert.notEqual(invalid.exitCode, 0);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /拒审/u);
});

test('ghGet reads responses beyond the default 1MiB buffer within a bounded maxBuffer', async () => {
  const value = 'x'.repeat(1024 * 1024 + 128);
  const result = await invokeGh({ response: JSON.stringify({ value }), path: 'pulls/42/artifacts/2' });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), { length: value.length });
  assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].command, 'gh');
  assert.ok(Number.isSafeInteger(result.calls[0].maxBuffer));
  assert.ok(result.calls[0].maxBuffer >= 4 * 1024 * 1024);
  assert.ok(result.calls[0].maxBuffer <= 64 * 1024 * 1024);
});

test('ghGet distinguishes buffer, exit and JSON failures without leaking response bodies', async () => {
  const path = 'pulls/42';
  const buffer = await invokeGh({ mode: 'enobufs', path });
  assert.equal(buffer.exitCode, 1);
  assert.equal(buffer.stdout, '');
  assert.match(buffer.stderr, /拒审：.*ENOBUFS.*pulls\/42/u);
  assert.doesNotMatch(buffer.stderr, /SECRET_/u);

  const exited = await invokeGh({ mode: 'exit', path });
  assert.equal(exited.exitCode, 1);
  assert.equal(exited.stdout, '');
  assert.match(exited.stderr, /拒审：.*非零.*pulls\/42/u);
  assert.doesNotMatch(exited.stderr, /SECRET_|ENOBUFS/u);

  const invalid = await invokeGh({ response: 'SECRET_RESPONSE_BODY not json', path });
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /拒审：.*JSON 无效.*pulls\/42/u);
  assert.doesNotMatch(invalid.stderr, /SECRET_RESPONSE_BODY|ENOBUFS|非零/u);
});

test('CLI requires one positive PR number, optionally in historical mode', async () => {
  for (const args of [[], ['0'], ['-1'], ['abc'], ['42', '43']]) {
    const result = await invoke({ args });
    assert.notEqual(result.exitCode, 0, JSON.stringify(args));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /用法：node scripts\/pr-artifacts\/review\.ts PR号/u);
  }
});
