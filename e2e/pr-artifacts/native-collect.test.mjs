import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { needsUiSmoke, readChecks, readImages } from '../../scripts/pr-artifacts/native-collect.ts';

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const REPO = 'example/project';
const RUN_ID = 42;
const ATTEMPT = 2;
const CHECK_RUNS = `commits/${SHA}/check-runs?per_page=100`;
const BEFORE_PATH = 'assets/acceptance/before.png';
const AFTER_PATH = 'assets/acceptance/after.png';
const BEFORE_URL = `https://raw.githubusercontent.com/${REPO}/${SHA}/${BEFORE_PATH}`;
const AFTER_URL = `https://raw.githubusercontent.com/${REPO}/${SHA}/${AFTER_PATH}`;

function snapshot(overrides = {}) {
  return {
    repo: REPO,
    number: 23,
    sha: SHA,
    base: OTHER_SHA,
    runId: RUN_ID,
    attempt: ATTEMPT,
    files: [],
    total: 0,
    title: 'test',
    body: '',
    target: 'main',
    checks: '',
    conclusion: '',
    ...overrides,
  };
}

function checkRun(overrides = {}) {
  const id = overrides.id ?? 100;
  return {
    name: 'check',
    app: { slug: 'github-actions', id: 15368 },
    details_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/${id}`,
    status: 'completed',
    conclusion: 'success',
    id,
    head_sha: SHA,
    ...overrides,
  };
}

function actionCheck(name, id, runId) {
  return {
    name,
    app: { slug: 'github-actions', id: 15368 },
    details_url: `https://github.com/${REPO}/actions/runs/${runId}/job/${id}`,
    status: 'completed',
    conclusion: 'success',
    id,
    head_sha: SHA,
  };
}

function codeqlCheck(overrides = {}) {
  const id = overrides.id ?? 104;
  return {
    name: 'CodeQL',
    app: { slug: 'github-advanced-security', id: 57789 },
    details_url: `https://github.com/${REPO}/runs/${id}`,
    status: 'completed',
    conclusion: 'success',
    id,
    head_sha: SHA,
    ...overrides,
  };
}

function successRows() {
  return [
    checkRun(),
    actionCheck('ui-smoke', 101, 500),
    actionCheck('agent-e2e', 105, 423),
    actionCheck('Analyze (actions)', 102, 600),
    actionCheck('Analyze (javascript-typescript)', 103, 600),
    codeqlCheck(),
  ];
}

function response(rows, total = rows.length) {
  return { total_count: total, check_runs: rows };
}

function png(width, height, red, green, blue) {
  const image = new PNG({ width, height });
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = red;
    image.data[index + 1] = green;
    image.data[index + 2] = blue;
    image.data[index + 3] = 255;
  }
  return PNG.sync.write(image);
}

function contents(data, path = BEFORE_PATH, size = data.length) {
  return {
    type: 'file',
    encoding: 'base64',
    path,
    size,
    content: data
      .toString('base64')
      .match(/.{1,60}/gu)
      .join('\n'),
  };
}

function contentsMetadata(data, path = BEFORE_PATH, blobSha = 'c'.repeat(40)) {
  return {
    type: 'file',
    encoding: 'none',
    path,
    size: data.length,
    sha: blobSha,
  };
}

function blob(data, blobSha, size = data.length) {
  return {
    sha: blobSha,
    size,
    encoding: 'base64',
    content: data
      .toString('base64')
      .match(/.{1,60}/gu)
      .join('\n'),
  };
}

function largePng(seed) {
  const image = new PNG({ width: 1024, height: 600 });
  let state = seed >>> 0;
  for (let index = 0; index < image.data.length; index += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    image.data[index] = state & 255;
    image.data[index + 1] = (state >>> 8) & 255;
    image.data[index + 2] = (state >>> 16) & 255;
    image.data[index + 3] = 255;
  }
  return PNG.sync.write(image);
}

function imageSnapshot(overrides = {}) {
  return snapshot({
    files: [
      { filename: BEFORE_PATH, status: 'modified', additions: 1, deletions: 0 },
      { filename: AFTER_PATH, status: 'modified', additions: 1, deletions: 0 },
    ],
    total: 2,
    body: `![变更前](${BEFORE_URL})\n![变更后](${AFTER_URL})`,
    ...overrides,
  });
}

function imageRead(beforeData, afterData, before = contents(beforeData), after = contents(afterData, AFTER_PATH)) {
  const reads = [];
  const read = (path) => {
    reads.push(path);
    if (path === `contents/${BEFORE_PATH}?ref=${SHA}`) return before;
    if (path === `contents/${AFTER_PATH}?ref=${SHA}`) return after;
    throw new Error('unexpected read');
  };
  return { read, reads };
}

test('readChecks accepts real check-run fields and preserves validated details URLs', () => {
  const reads = [];
  const waits = [];
  const result = readChecks(
    snapshot({ files: [{ filename: 'src/client/style.ts', status: 'modified' }], total: 1 }),
    (path) => {
      reads.push(path);
      return response(successRows());
    },
    () => {
      waits.push(true);
      return false;
    },
  );
  assert.deepEqual(reads, [CHECK_RUNS]);
  assert.deepEqual(waits, []);
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.rows.map((row) => row.name),
    ['check', 'ui-smoke', 'agent-e2e', 'Analyze (actions)', 'Analyze (javascript-typescript)', 'CodeQL'],
  );
  assert.deepEqual(
    result.rows.map((row) => row.url),
    successRows().map((row) => row.details_url),
  );
});

test('readChecks validates the real projection and keeps only the latest successful check', () => {
  const realRepo = 'qikairo7/dsh-reach';
  const realSha = 'f2e5d4dbf6908a7ce8d2887b23d9c37188ca73be';
  const rows = [
    {
      name: 'CodeQL',
      app: { slug: 'github-advanced-security', id: 57789 },
      head_sha: realSha,
      run_id: null,
      run_attempt: null,
      details_url: 'https://github.com/qikairo7/dsh-reach/runs/157610746913',
      status: 'completed',
      conclusion: 'success',
      id: 157610746913,
    },
    {
      name: 'check',
      app: { slug: 'github-actions', id: 15368 },
      head_sha: realSha,
      run_id: null,
      run_attempt: null,
      details_url: 'https://github.com/qikairo7/dsh-reach/actions/runs/51047331123/job/157610328271',
      status: 'completed',
      conclusion: 'success',
      id: 157610328271,
    },
    {
      name: 'check',
      app: { slug: 'github-actions', id: 15368 },
      head_sha: realSha,
      run_id: null,
      run_attempt: null,
      details_url: 'https://github.com/qikairo7/dsh-reach/actions/runs/51047328586/job/157610310340',
      status: 'completed',
      conclusion: 'cancelled',
      id: 157610310340,
    },
    {
      name: 'ui-smoke',
      app: { slug: 'github-actions', id: 15368 },
      head_sha: realSha,
      run_id: null,
      run_attempt: null,
      details_url: 'https://github.com/qikairo7/dsh-reach/actions/runs/51047328526/job/157610309991',
      status: 'completed',
      conclusion: 'success',
      id: 157610309991,
    },
    {
      name: 'agent-e2e',
      app: { slug: 'github-actions', id: 15368 },
      head_sha: realSha,
      run_id: null,
      run_attempt: null,
      details_url: 'https://github.com/qikairo7/dsh-reach/actions/runs/51047323178/job/157610304205',
      status: 'completed',
      conclusion: 'success',
      id: 157610304205,
    },
    {
      name: 'Analyze (actions)',
      app: { slug: 'github-actions', id: 15368 },
      head_sha: realSha,
      run_id: null,
      run_attempt: null,
      details_url: 'https://github.com/qikairo7/dsh-reach/actions/runs/51047323177/job/157610304204',
      status: 'completed',
      conclusion: 'success',
      id: 157610304204,
    },
    {
      name: 'Analyze (javascript-typescript)',
      app: { slug: 'github-actions', id: 15368 },
      head_sha: realSha,
      run_id: null,
      run_attempt: null,
      details_url: 'https://github.com/qikairo7/dsh-reach/actions/runs/51047323177/job/157610303728',
      status: 'completed',
      conclusion: 'success',
      id: 157610303728,
    },
  ];
  const result = readChecks(
    snapshot({ repo: realRepo, sha: realSha, runId: 51047331123, attempt: 1 }),
    () => response(rows),
    () => false,
  );
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.rows.filter((row) => row.name === 'check'),
    [
      {
        name: 'check',
        status: 'completed',
        conclusion: 'success',
        url: 'https://github.com/qikairo7/dsh-reach/actions/runs/51047331123/job/157610328271',
      },
    ],
  );
});

test('readChecks rejects a missing head_sha', () => {
  const result = readChecks(
    snapshot(),
    () => response([{ ...checkRun(), head_sha: undefined }, ...successRows().slice(1)]),
    () => false,
  );
  assert.equal(result.complete, false);
  assert.equal(result.rows.find((row) => row.name === 'check').status, 'invalid');
});

test('readChecks waits for pending rows and rereads the same head', () => {
  const pending = successRows().map((row) => (row.name === 'CodeQL' ? { ...row, status: 'in_progress', conclusion: null } : row));
  const responses = [response(pending), response(successRows())];
  let index = 0;
  let waits = 0;
  const result = readChecks(
    snapshot(),
    () => responses[index++],
    () => {
      waits += 1;
      return true;
    },
  );
  assert.equal(waits, 1);
  assert.equal(result.complete, true);
});

test('readChecks uses the latest same-name same-source row after a cancelled run', () => {
  const rows = [
    checkRun({ id: 90, details_url: `https://github.com/${REPO}/actions/runs/40/job/90`, conclusion: 'cancelled' }),
    checkRun({ id: 91 }),
    ...successRows().slice(1),
  ];
  const result = readChecks(
    snapshot(),
    () => response(rows),
    () => false,
  );
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.rows.filter((row) => row.name === 'check').map((row) => row.conclusion),
    ['success'],
  );
});

test('readChecks marks missing CodeQL and no checks incomplete', () => {
  const missing = readChecks(
    snapshot(),
    () => response(successRows().slice(0, 4)),
    () => false,
  );
  assert.equal(missing.complete, false);
  assert.equal(missing.rows.find((row) => row.name === 'CodeQL').status, 'missing');

  const empty = readChecks(
    snapshot(),
    () => response([]),
    () => false,
  );
  assert.equal(empty.complete, false);
  assert.ok(empty.rows.every((row) => row.status === 'missing'));
});

test('readChecks rejects partial responses without waiting', () => {
  let waits = 0;
  const result = readChecks(
    snapshot(),
    () => response(successRows(), 4),
    () => {
      waits += 1;
      return true;
    },
  );
  assert.equal(result.complete, false);
  assert.equal(waits, 0);
});

function pagedSuccessRows() {
  const filler = Array.from({ length: 143 }, (_, index) => ({
    id: 1000 + index,
    name: 'other',
    app: { slug: 'github-actions', id: 15368 },
    head_sha: SHA,
    details_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/${1000 + index}`,
    status: 'completed',
    conclusion: 'success',
  }));
  const old = checkRun({ id: 90, details_url: `https://github.com/${REPO}/actions/runs/40/job/90`, conclusion: 'cancelled' });
  const latest = checkRun({ id: 91 });
  return [...filler.slice(0, 99), old, ...filler.slice(99), latest, ...successRows().slice(1)];
}

test('readChecks paginates until all trusted rows are collected', () => {
  const rows = pagedSuccessRows();
  const reads = [];
  const result = readChecks(
    snapshot(),
    (path) => {
      reads.push(path);
      if (path === CHECK_RUNS) return response(rows.slice(0, 100), 150);
      if (path === `${CHECK_RUNS}&page=2`) return response(rows.slice(100), 150);
      throw new Error('unexpected page');
    },
    () => false,
  );
  assert.deepEqual(reads, [CHECK_RUNS, `${CHECK_RUNS}&page=2`]);
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.rows.filter((row) => row.name === 'check').map((row) => row.conclusion),
    ['success'],
  );
  assert.equal(result.rows.find((row) => row.name === 'ui-smoke').conclusion, 'success');
});

test('readChecks handles three pages without treating the final short page as incomplete', () => {
  const rows = pagedSuccessRows();
  const extra = Array.from({ length: 51 }, (_, index) => ({
    id: 2000 + index,
    name: 'other',
    app: { slug: 'github-actions', id: 15368 },
    head_sha: SHA,
    details_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/${2000 + index}`,
    status: 'completed',
    conclusion: 'success',
  }));
  const allRows = [...rows, ...extra];
  const reads = [];
  const result = readChecks(
    snapshot(),
    (path) => {
      reads.push(path);
      if (path === CHECK_RUNS) return response(allRows.slice(0, 100), 201);
      if (path === `${CHECK_RUNS}&page=2`) return response(allRows.slice(100, 200), 201);
      if (path === `${CHECK_RUNS}&page=3`) return response(allRows.slice(200), 201);
      throw new Error('unexpected page');
    },
    () => false,
  );
  assert.deepEqual(reads, [CHECK_RUNS, `${CHECK_RUNS}&page=2`, `${CHECK_RUNS}&page=3`]);
  assert.equal(result.complete, true);
});

test('readChecks rejects changed totals, missing rows, duplicate IDs and wrong page sizes', () => {
  const rows = pagedSuccessRows();
  const cases = [
    {
      name: 'total changed',
      second: response(rows.slice(100), 151),
    },
    {
      name: 'missing row',
      second: response(rows.slice(100, 149), 150),
    },
    {
      name: 'duplicate id',
      second: response([rows[0], ...rows.slice(101)], 150),
    },
    {
      name: 'wrong page size',
      second: response(
        [
          ...rows.slice(100),
          {
            id: 3000,
            name: 'other',
            app: { slug: 'github-actions', id: 15368 },
            head_sha: SHA,
            details_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/3000`,
            status: 'completed',
            conclusion: 'success',
          },
        ],
        150,
      ),
    },
  ];
  for (const testCase of cases) {
    const reads = [];
    const result = readChecks(
      snapshot(),
      (path) => {
        reads.push(path);
        if (path === CHECK_RUNS) return response(rows.slice(0, 100), 150);
        if (path === `${CHECK_RUNS}&page=2`) return testCase.second;
        throw new Error('unexpected page');
      },
      () => false,
    );
    assert.equal(result.complete, false, testCase.name);
    assert.deepEqual(reads, [CHECK_RUNS, `${CHECK_RUNS}&page=2`], testCase.name);
  }
});

test('readChecks does not let another app claim a trusted check name', () => {
  const rows = [checkRun({ app: { slug: 'evil-app', id: 15368 } }), ...successRows().slice(1)];
  const result = readChecks(
    snapshot(),
    () => response(rows),
    () => false,
  );
  assert.equal(result.complete, false);
  assert.equal(result.rows.find((row) => row.name === 'check').status, 'missing');
});

test('readChecks rejects a latest check from another run or app identity', () => {
  const wrongRun = readChecks(
    snapshot(),
    () => response([checkRun({ details_url: `https://github.com/${REPO}/actions/runs/99/job/100` }), ...successRows().slice(1)]),
    () => false,
  );
  assert.equal(wrongRun.complete, false);
  assert.equal(wrongRun.rows.find((row) => row.name === 'check').status, 'invalid');

  const wrongAppId = readChecks(
    snapshot(),
    () => response([checkRun({ app: { slug: 'github-actions', id: 15369 } }), ...successRows().slice(1)]),
    () => false,
  );
  assert.equal(wrongAppId.complete, false);
  assert.equal(wrongAppId.rows.find((row) => row.name === 'check').status, 'invalid');
});

test('readChecks rejects foreign or mismatched details URLs', () => {
  const invalidRows = [
    checkRun({ details_url: `https://github.com/other/project/actions/runs/${RUN_ID}/job/100` }),
    checkRun({ details_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/101` }),
    checkRun({ details_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/100?x=1` }),
    codeqlCheck({ details_url: `https://github.com/${REPO}/runs/105` }),
    codeqlCheck({ details_url: `https://github.com/other/project/runs/104` }),
  ];
  for (const invalid of invalidRows) {
    const result = readChecks(
      snapshot(),
      () => response([...successRows().filter((row) => row.name !== invalid.name), invalid]),
      () => false,
    );
    assert.equal(result.complete, false);
    assert.equal(result.rows.find((row) => row.name === invalid.name).status, 'invalid');
  }
});

test('readChecks handles optional run identity without allowing contradictions', () => {
  assert.equal(checkRun().run_id, undefined);
  assert.equal(checkRun().run_attempt, undefined);
  const consistent = readChecks(
    snapshot(),
    () => response([checkRun({ run_id: RUN_ID, run_attempt: ATTEMPT }), ...successRows().slice(1)]),
    () => false,
  );
  assert.equal(consistent.complete, true);
  for (const extra of [{ run_id: 99 }, { run_attempt: 1 }, { run_id: '42' }]) {
    const result = readChecks(
      snapshot(),
      () => response([checkRun(extra), ...successRows().slice(1)]),
      () => false,
    );
    assert.equal(result.complete, false);
    assert.equal(result.rows.find((row) => row.name === 'check').status, 'invalid');
  }
  const contradictoryCodeql = readChecks(
    snapshot(),
    () => response([...successRows().slice(0, 4), codeqlCheck({ run_id: 105 })]),
    () => false,
  );
  assert.equal(contradictoryCodeql.complete, false);
});

test('needsUiSmoke mirrors workflow paths and previous filenames', () => {
  assert.equal(needsUiSmoke(snapshot()), false);
  assert.equal(needsUiSmoke(snapshot({ files: [{ filename: 'README.md' }], total: 1 })), false);
  for (const filename of [
    'src/client/style.ts',
    'src/settings.ts',
    'e2e/ui-settings.ts',
    'e2e/contracts/check-ui-contract.ts',
    'e2e/contracts/helpers/a.ts',
    'scripts/helpers/a.ts',
    'scripts/verify-live/a.ts',
    'scripts/verify-live.ts',
    'config/tsconfig.tools.json',
    'config/cordis.patch.yml',
    'package.json',
    'pnpm-lock.yaml',
    '.github/workflows/ui-smoke.yml',
  ]) {
    assert.equal(needsUiSmoke(snapshot({ files: [{ filename }], total: 1 })), true, filename);
  }
  assert.equal(needsUiSmoke(snapshot({ files: [{ filename: 'README.md', previous_filename: 'src/client/style.ts' }], total: 1 })), true);
  assert.equal(needsUiSmoke(snapshot({ files: [{ filename: 'e2e/ui-settings.mjs' }], total: 1 })), false);
  assert.equal(needsUiSmoke(snapshot({ files: [], total: 1 })), true);
});

test('readChecks stops on a failed latest row without waiting', () => {
  let waits = 0;
  const result = readChecks(
    snapshot(),
    () => response([checkRun({ conclusion: 'failure' }), ...successRows().slice(1)]),
    () => {
      waits += 1;
      return true;
    },
  );
  assert.equal(result.complete, false);
  assert.equal(waits, 0);
});

test('readChecks requires UI Smoke only for matching paths', () => {
  const pureDocs = readChecks(
    snapshot({ files: [{ filename: 'README.md', status: 'modified' }], total: 1 }),
    () => response(successRows().filter((row) => row.name !== 'ui-smoke')),
    () => false,
  );
  assert.equal(pureDocs.complete, true);
  assert.equal(
    pureDocs.rows.some((row) => row.name === 'ui-smoke'),
    false,
  );

  const uiChange = readChecks(
    snapshot({ files: [{ filename: 'src/client/style.ts', status: 'modified' }], total: 1 }),
    () => response(successRows().filter((row) => row.name !== 'ui-smoke')),
    () => false,
  );
  assert.equal(uiChange.complete, false);
  assert.equal(uiChange.rows.find((row) => row.name === 'ui-smoke').status, 'missing');
});

test('readChecks keeps an existing skipped UI Smoke visible even on a documentation change', () => {
  const rows = successRows().map((row) => (row.name === 'ui-smoke' ? { ...row, conclusion: 'skipped' } : row));
  const result = readChecks(
    snapshot({ files: [{ filename: 'README.md', status: 'modified' }], total: 1 }),
    () => response(rows),
    () => false,
  );
  assert.equal(result.complete, false);
  assert.equal(result.rows.find((row) => row.name === 'ui-smoke').conclusion, 'skipped');
});

test('readChecks treats a truncated file list as unable to rule out UI Smoke', () => {
  const result = readChecks(
    snapshot({ files: [{ filename: 'README.md', status: 'modified' }], total: 2 }),
    () => response(successRows().filter((row) => row.name !== 'ui-smoke')),
    () => false,
  );
  assert.equal(result.complete, false);
  assert.equal(result.rows.find((row) => row.name === 'ui-smoke').status, 'missing');
});

test('readChecks sanitizes read and wait failures', async () => {
  await assert.rejects(
    () =>
      Promise.resolve().then(() =>
        readChecks(
          snapshot(),
          () => {
            throw new Error('403 token=SECRET');
          },
          () => false,
        ),
      ),
    (error) => {
      assert(error instanceof Error);
      assert.equal(error.message, '无法读取检查');
      assert.equal(error.message.includes('SECRET'), false);
      return true;
    },
  );

  await assert.rejects(
    () =>
      Promise.resolve().then(() =>
        readChecks(
          snapshot(),
          () => response(successRows().slice(0, 4)),
          () => {
            throw new Error('token=SECRET');
          },
        ),
      ),
    (error) => {
      assert(error instanceof Error);
      assert.equal(error.message, '无法读取检查');
      return true;
    },
  );
});

test('readImages accepts two different desktop PNGs and returns pure base64', () => {
  const beforeData = png(1024, 600, 20, 40, 60);
  const afterData = png(1024, 600, 60, 40, 20);
  const { read, reads } = imageRead(beforeData, afterData);
  const result = readImages(imageSnapshot(), read);
  assert.deepEqual(reads, [`contents/${BEFORE_PATH}?ref=${SHA}`, `contents/${AFTER_PATH}?ref=${SHA}`]);
  assert.equal(result.beforePath, BEFORE_PATH);
  assert.equal(result.afterPath, AFTER_PATH);
  assert.equal(result.before, beforeData.toString('base64'));
  assert.equal(result.after, afterData.toString('base64'));
  assert.equal(result.width, 1024);
  assert.equal(result.height, 600);
  assert.equal(result.before.includes('\n'), false);
});

test('readImages rejects arbitrary URLs, other revisions, unsupported paths and missing files', () => {
  const cases = [
    `![变更前](https://evil.example/${BEFORE_PATH})\n![变更后](${AFTER_URL})`,
    `![变更前](https://raw.githubusercontent.com/${REPO}/${OTHER_SHA}/${BEFORE_PATH})\n![变更后](${AFTER_URL})`,
    `![变更前](https://raw.githubusercontent.com/${REPO}/${SHA}/assets/acceptance/../secret.png)\n![变更后](${AFTER_URL})`,
    `![变更前](https://raw.githubusercontent.com/${REPO}/${SHA}/assets/settings-overview.png)\n![变更后](${AFTER_URL})`,
    `![变更前](${BEFORE_URL})\n![变更后](${BEFORE_URL})`,
    `![变更前](${BEFORE_URL})\n![变更前](${BEFORE_URL})\n![变更后](${AFTER_URL})`,
  ];
  for (const body of cases) {
    const reads = [];
    assert.throws(
      () =>
        readImages(imageSnapshot({ body }), (path) => {
          reads.push(path);
          return contents(png(1024, 600, 1, 2, 3));
        }),
      /无法读取截图/u,
    );
    assert.deepEqual(reads, []);
  }
});

test('readImages rejects changed branding assets declared as desktop evidence before reading them', () => {
  for (const filename of ['assets/icon.png', 'assets/wordmark.png', 'assets/wordmark-light.png']) {
    const input = imageSnapshot();
    input.files[0].filename = filename;
    input.body = input.body.replace(BEFORE_PATH, filename);
    const reads = [];
    assert.throws(() => readImages(input, (path) => reads.push(path)), /无法读取截图/u);
    assert.deepEqual(reads, []);
  }
});

test('readImages rejects identical content and mismatched desktop dimensions', () => {
  const beforeData = png(1024, 600, 20, 40, 60);
  assert.throws(() => readImages(imageSnapshot(), imageRead(beforeData, beforeData).read), /无法读取截图/u);

  const afterData = png(1024, 601, 60, 40, 20);
  assert.throws(() => readImages(imageSnapshot(), imageRead(beforeData, afterData).read), /无法读取截图/u);
});

test('readImages rejects non-desktop and truncated images', () => {
  const small = png(800, 600, 1, 2, 3);
  assert.throws(() => readImages(imageSnapshot(), imageRead(small, png(1024, 600, 3, 2, 1)).read));

  const beforeData = png(1024, 600, 1, 2, 3);
  const truncated = beforeData.subarray(0, beforeData.length - 1);
  assert.throws(() => readImages(imageSnapshot(), imageRead(truncated, png(1024, 600, 3, 2, 1), contents(truncated)).read));
});

test('readImages accepts large direct base64 images without blob requests', () => {
  const beforeData = largePng(1);
  const afterData = largePng(2);
  assert.ok(beforeData.length > 670_000);
  const { read, reads } = imageRead(beforeData, afterData);
  const result = readImages(imageSnapshot(), read);
  assert.deepEqual(reads, [`contents/${BEFORE_PATH}?ref=${SHA}`, `contents/${AFTER_PATH}?ref=${SHA}`]);
  assert.equal(result.before, beforeData.toString('base64'));
  assert.equal(result.after, afterData.toString('base64'));
  assert.equal(result.width, 1024);
  assert.equal(result.height, 600);
});

test('readImages follows trusted contents metadata to matching git blobs', () => {
  const beforeData = largePng(3);
  const afterData = largePng(4);
  const beforeSha = 'd'.repeat(40);
  const afterSha = 'e'.repeat(40);
  const reads = [];
  const result = readImages(imageSnapshot(), (path) => {
    reads.push(path);
    if (path === `contents/${BEFORE_PATH}?ref=${SHA}`) return contentsMetadata(beforeData, BEFORE_PATH, beforeSha);
    if (path === `contents/${AFTER_PATH}?ref=${SHA}`) return contentsMetadata(afterData, AFTER_PATH, afterSha);
    if (path === `git/blobs/${beforeSha}`) return blob(beforeData, beforeSha);
    if (path === `git/blobs/${afterSha}`) return blob(afterData, afterSha);
    throw new Error('unexpected read');
  });
  assert.deepEqual(reads, [
    `contents/${BEFORE_PATH}?ref=${SHA}`,
    `git/blobs/${beforeSha}`,
    `contents/${AFTER_PATH}?ref=${SHA}`,
    `git/blobs/${afterSha}`,
  ]);
  assert.equal(result.beforePath, BEFORE_PATH);
  assert.equal(result.afterPath, AFTER_PATH);
  assert.equal(result.before, beforeData.toString('base64'));
  assert.equal(result.after, afterData.toString('base64'));
});

test('readImages rejects incomplete or mismatched large-image metadata and blobs', () => {
  const beforeData = largePng(5);
  const afterData = png(1024, 600, 3, 2, 1);
  const beforeSha = 'f'.repeat(40);
  const afterContents = contents(afterData, AFTER_PATH);
  const missingFields = [
    { ...contentsMetadata(beforeData, BEFORE_PATH, beforeSha), sha: undefined },
    { ...contentsMetadata(beforeData, BEFORE_PATH, beforeSha), size: undefined },
    { ...contentsMetadata(beforeData, BEFORE_PATH, beforeSha), type: undefined },
    { ...contentsMetadata(beforeData, BEFORE_PATH, beforeSha), path: AFTER_PATH },
    { ...contentsMetadata(beforeData, BEFORE_PATH, beforeSha), sha: 'not-a-sha' },
    { ...contentsMetadata(beforeData, BEFORE_PATH, beforeSha), size: 100 * 1024 * 1024 + 1 },
  ];
  for (const metadata of missingFields) {
    const reads = [];
    assert.throws(() =>
      readImages(imageSnapshot(), (path) => {
        reads.push(path);
        if (path === `contents/${BEFORE_PATH}?ref=${SHA}`) return metadata;
        if (path === `contents/${AFTER_PATH}?ref=${SHA}`) return afterContents;
        throw new Error('unexpected read');
      }),
    );
    assert.equal(reads.length, 1);
  }

  const badBlobs = [
    { ...blob(beforeData, beforeSha), sha: '0'.repeat(40) },
    { ...blob(beforeData, beforeSha), size: beforeData.length + 1 },
    { ...blob(beforeData, beforeSha), encoding: 'none' },
    { ...blob(beforeData, beforeSha), content: '' },
  ];
  for (const badBlob of badBlobs) {
    const reads = [];
    assert.throws(() =>
      readImages(imageSnapshot(), (path) => {
        reads.push(path);
        if (path === `contents/${BEFORE_PATH}?ref=${SHA}`) return contentsMetadata(beforeData, BEFORE_PATH, beforeSha);
        if (path === `contents/${AFTER_PATH}?ref=${SHA}`) return afterContents;
        if (path === `git/blobs/${beforeSha}`) return badBlob;
        throw new Error('unexpected read');
      }),
    );
    assert.deepEqual(reads, [`contents/${BEFORE_PATH}?ref=${SHA}`, `git/blobs/${beforeSha}`]);
  }
});

test('readImages rejects response identity, size, encoding and base64 mismatches', () => {
  const beforeData = png(1024, 600, 1, 2, 3);
  const afterData = png(1024, 600, 3, 2, 1);
  const badResponses = [
    contents(beforeData, AFTER_PATH),
    contents(beforeData, BEFORE_PATH, beforeData.length + 1),
    { ...contents(beforeData), encoding: 'none' },
    { ...contents(beforeData), content: `${contents(beforeData).content}!` },
    { ...contents(beforeData), content: '' },
  ];
  for (const bad of badResponses) {
    assert.throws(() => readImages(imageSnapshot(), imageRead(beforeData, afterData, bad).read));
  }
});

test('readImages sanitizes permission failures', async () => {
  await assert.rejects(
    () =>
      Promise.resolve().then(() =>
        readImages(imageSnapshot(), () => {
          throw new Error('403 token=SECRET');
        }),
      ),
    (error) => {
      assert(error instanceof Error);
      assert.equal(error.message, '无法读取截图');
      assert.equal(error.message.includes('SECRET'), false);
      return true;
    },
  );
});
