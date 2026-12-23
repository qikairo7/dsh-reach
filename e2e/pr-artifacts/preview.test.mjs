import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { collectPreviewInput, main, runPreview, writeNativePreviews } from '../../scripts/pr-artifacts/preview.ts';
import { render } from '../contracts/helpers/legacy-pr-artifacts.mjs';

function runGit(repoDirectory, args) {
  return execFileSync('git', ['-C', repoDirectory, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function initRepository(testContext) {
  const rootDirectory = mkdtempSync(join(tmpdir(), 'dsh-reach-preview-'));
  testContext.after(() => rmSync(rootDirectory, { recursive: true, force: true }));
  const repoDirectory = join(rootDirectory, 'repo');
  mkdirSync(repoDirectory, { recursive: true });
  runGit(repoDirectory, ['init', '-q']);
  runGit(repoDirectory, ['config', 'user.email', 'preview@example.com']);
  runGit(repoDirectory, ['config', 'user.name', 'Preview Test']);
  runGit(repoDirectory, ['config', 'core.autocrlf', 'false']);
  runGit(repoDirectory, ['config', 'commit.gpgsign', 'false']);
  return { rootDirectory, repoDirectory };
}

function writeRepositoryFile(repoDirectory, relativePath, content) {
  const filePath = join(repoDirectory, relativePath);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

function commitAll(repoDirectory, message) {
  runGit(repoDirectory, ['add', '-A']);
  runGit(repoDirectory, ['commit', '-q', '-m', message]);
  return runGit(repoDirectory, ['rev-parse', 'HEAD']).trim();
}

function extractRenderData(html) {
  const match = /<script type="application\/json" id="render-data">([\s\S]*?)<\/script>/u.exec(html);
  assert.ok(match, 'missing render-data JSON');
  return JSON.parse(match[1]);
}

function writeJsonLines(filePath, rows) {
  writeFileSync(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
}

function qualityTableRows(html, tableName) {
  const tableMatch = new RegExp(`<table[^>]*data-table="${tableName}"[\\s\\S]*?</table>`, 'u').exec(html);
  assert.ok(tableMatch, `missing quality table ${tableName}`);
  return [...tableMatch[0].matchAll(/<tr[^>]*data-route="([^"]+)"[^>]*data-task="([^"]+)"[^>]*>([\s\S]*?)<\/tr>/gu)].map((match) => ({
    route: match[1],
    task: match[2],
    cells: [...match[3].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gu)].map((cell) =>
      cell[1]
        .replace(/<[^>]+>/gu, '')
        .replaceAll('&amp;', '&')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .trim(),
    ),
  }));
}

function qualityRowCells(html, tableName, route, task) {
  const row = qualityTableRows(html, tableName).find((candidate) => candidate.route === route && candidate.task === task);
  assert.ok(row, `missing quality row ${tableName} ${route} ${task}`);
  return row.cells;
}

function zeroSearchScore() {
  return {
    top1Official: false,
    top3Useful: false,
    results: 0,
    relevant: 0,
    duplicates: 0,
    noise: 0,
    offSite: 0,
    dated: 0,
    outOfDate: 0,
    unknownDate: 0,
    characters: 0,
    evidenceIndex: null,
  };
}

function sampleQualityRows() {
  return [
    {
      route: 'fast',
      id: 'tech-ts-satisfies',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: {
        ms: 100,
        requests: 1,
        services: ['SERVICE_SENTINEL_8c4d'],
        usage: [{ credits: 1, paid: false, secret: 'USAGE_SECRET_SENTINEL' }],
        failure: 'OBS_FAILURE_SENTINEL',
      },
      search: {
        top1Official: true,
        top3Useful: true,
        results: 5,
        relevant: 2,
        duplicates: 1,
        noise: 1,
        offSite: 1,
        dated: 4,
        outOfDate: 1,
        unknownDate: 1,
        characters: 100,
        evidenceIndex: 0,
      },
      url: 'https://secret.invalid/one',
      body: 'BODY_SENTINEL_9f3c',
      apiKey: 'DEMO-ONLY',
      unknownField: 'UNKNOWN_SENTINEL_5b1e',
    },
    {
      route: 'fast',
      id: 'date-log4shell',
      category: 'CATEGORY_SENTINEL_2f9a',
      task: 'search',
      state: 'observed',
      observation: { ms: 200, requests: 1, credits: 2 },
      search: {
        ...zeroSearchScore(),
        top3Useful: true,
        results: 5,
        relevant: 1,
        offSite: 5,
        dated: 4,
        outOfDate: 1,
        unknownDate: 1,
        characters: 200,
      },
    },
    {
      route: 'fast',
      id: 'zero-request-search',
      category: 'technical',
      task: 'search',
      state: 'failed',
      observation: { ms: 999, requests: 0, services: [], failure: 'FAILURE_SENTINEL_3a7c' },
      search: zeroSearchScore(),
    },
    {
      route: 'fast',
      id: 'unsupported-search-sample',
      category: 'technical',
      task: 'search',
      state: 'unsupported',
      observation: { ms: 9999, requests: 9, credits: 50 },
    },
    {
      route: 'fast',
      id: 'failed-search-one',
      category: 'technical',
      task: 'search',
      state: 'failed',
      observation: { ms: 500, requests: 1 },
      search: zeroSearchScore(),
    },
    {
      route: 'fast',
      id: 'failed-search-two',
      category: 'technical',
      task: 'search',
      state: 'failed',
      observation: { ms: 1000, requests: 1 },
      search: zeroSearchScore(),
    },
    {
      route: 'fast',
      id: 'zero-request-observed-search',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: { ms: 999, requests: 0, credits: 50, paid: true },
      search: {
        ...zeroSearchScore(),
        top1Official: true,
        top3Useful: true,
        results: 99,
        relevant: 99,
        duplicates: 99,
        noise: 99,
        offSite: 99,
        dated: 99,
        outOfDate: 99,
        unknownDate: 99,
        characters: 999,
      },
    },
    {
      route: 'fast',
      id: 'dynamic-element-plus-table-zh',
      category: 'dynamic-zh',
      task: 'fetch',
      state: 'observed',
      expectedFeatures: ['table', 'code', 'heading'],
      observation: { ms: 400, requests: 1, services: ['OBS_SERVICE_SENTINEL'] },
      fetch: {
        usable: true,
        matchedTerms: 3,
        termCount: 4,
        features: ['table', 'FEATURE_SENTINEL'],
        truncated: true,
        characters: 1500,
        shell: false,
        blocked: false,
      },
      sameSource: true,
      url: 'https://secret.invalid/fetch',
      body: 'FETCH_BODY_SENTINEL',
    },
    {
      route: 'fast',
      id: 'shell-fetch',
      category: 'official-docs',
      task: 'fetch',
      state: 'observed',
      expectedFeatures: ['heading', 'EXPECTED_SENTINEL'],
      observation: { ms: 450, requests: 1 },
      fetch: {
        usable: false,
        matchedTerms: 1,
        termCount: 3,
        features: ['heading'],
        truncated: false,
        characters: 500,
        shell: true,
        blocked: true,
      },
      sameSource: false,
    },
    {
      route: 'fast',
      id: 'failed-fetch',
      category: 'official-docs',
      task: 'fetch',
      state: 'failed',
      observation: { ms: 500, requests: 1 },
      fetch: {
        usable: false,
        matchedTerms: 0,
        termCount: 2,
        features: [],
        truncated: false,
        characters: 0,
        shell: false,
        blocked: false,
      },
    },
    {
      route: 'fast',
      id: 'tech-mdn-allsettled',
      category: 'technical',
      task: 'citation',
      state: 'observed',
      expectedFeatures: ['heading'],
      observation: { ms: 700, requests: 2, credits: 1 },
      fetch: {
        usable: true,
        matchedTerms: 2,
        termCount: 2,
        features: ['heading'],
        truncated: false,
        characters: 800,
        shell: false,
        blocked: false,
      },
      sameSource: true,
    },
    {
      route: 'fast',
      id: 'unsupported-httpbin-png',
      category: 'unsupported',
      task: 'fetch',
      state: 'failed',
      observation: { ms: 10, requests: 1, credits: 7 },
      fetch: {
        usable: false,
        matchedTerms: 0,
        termCount: 0,
        features: [],
        truncated: false,
        characters: 0,
        shell: false,
        blocked: false,
      },
    },
    {
      route: 'http',
      id: 'http-direct-fetch',
      category: 'official-docs',
      task: 'fetch',
      state: 'observed',
      observation: { ms: 300, requests: 1 },
      fetch: {
        usable: true,
        matchedTerms: 1,
        termCount: 1,
        features: [],
        truncated: false,
        characters: 300,
        shell: false,
        blocked: false,
      },
      sameSource: true,
    },
  ];
}

function createPreviewRepository(testContext) {
  const { rootDirectory, repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  writeRepositoryFile(repoDirectory, 'change.txt', 'change\n');
  const headSha = commitAll(repoDirectory, 'head');
  return { rootDirectory, repoDirectory, baseSha, headSha };
}

function assertQualityPageSafe(html, sentinels) {
  assert.doesNotMatch(html, /<script\b/iu);
  assert.doesNotMatch(html, /<(?:iframe|object|embed|svg)\b|\son[a-z]+\s*=/iu);
  assert.doesNotMatch(html, /(?:javascript|data)\s*:|(?:^|[;{])\s*behavior\s*:|expression\s*\(/imu);
  assert.doesNotMatch(html, /<link\b/iu);
  assert.doesNotMatch(html, /<img\b/iu);
  assert.doesNotMatch(html, /https?:\/\//iu);
  assert.doesNotMatch(html, /@import\b/iu);
  assert.doesNotMatch(html, /url\s*\(/iu);
  for (const sentinel of sentinels) {
    assert.equal(html.includes(sentinel), false, `quality page leaked ${sentinel}`);
  }
}

function png(red, green, blue) {
  const image = new PNG({ width: 1024, height: 600 });
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = red;
    image.data[index + 1] = green;
    image.data[index + 2] = blue;
    image.data[index + 3] = 255;
  }
  return PNG.sync.write(image);
}

function screenshotBody(sha, repo = 'local/preview') {
  return `![变更前](https://raw.githubusercontent.com/${repo}/${sha}/assets/acceptance/before.png)\n![变更后](https://raw.githubusercontent.com/${repo}/${sha}/assets/acceptance/after.png)`;
}

test('collects GitHub-compatible diff input from two real commits without worktree leakage', (testContext) => {
  const { repoDirectory } = initRepository(testContext);
  const previousPath = "[x] & 100% 'q' #1.txt";
  const renamedPath = "renamed [x] & 100% 'q' #2.txt";
  writeRepositoryFile(repoDirectory, 'keep.txt', 'one\ntwo\n');
  writeRepositoryFile(repoDirectory, 'gone.txt', 'bye\n');
  writeRepositoryFile(repoDirectory, previousPath, 'alpha\nbeta\ngamma\ndelta\nepsilon\n');
  writeRepositoryFile(repoDirectory, 'blob.bin', Buffer.from([0, 1, 2, 3]));
  const baseSha = commitAll(repoDirectory, 'base');
  runGit(repoDirectory, ['update-ref', 'refs/remotes/origin/main', baseSha]);
  writeRepositoryFile(repoDirectory, 'mid.txt', 'middle\n');
  const midSha = commitAll(repoDirectory, 'middle');
  writeRepositoryFile(repoDirectory, 'keep.txt', 'one\ntwo\nthree\n');
  unlinkSync(join(repoDirectory, 'gone.txt'));
  renameSync(join(repoDirectory, previousPath), join(repoDirectory, renamedPath));
  writeRepositoryFile(repoDirectory, renamedPath, 'alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\n');
  writeRepositoryFile(repoDirectory, 'blob.bin', Buffer.from([0, 1, 2, 4, 5]));
  writeRepositoryFile(repoDirectory, 'head.txt', 'head\n');
  const headSha = commitAll(repoDirectory, 'head');
  writeRepositoryFile(repoDirectory, 'keep.txt', 'one\ntwo\nthree\ndirty\n');
  writeRepositoryFile(repoDirectory, 'uncommitted.txt', 'dirty\n');

  assert.throws(() => collectPreviewInput({ cwd: repoDirectory }), /--repo/u);
  runGit(repoDirectory, ['remote', 'add', 'origin', 'https://github.com/fixture/repo.git']);

  const input = collectPreviewInput({ cwd: repoDirectory });
  assert.equal(input.repo, 'fixture/repo');
  assert.equal(input.number, 0);
  assert.equal(input.runId, 0);
  assert.equal(input.attempt, 0);
  assert.equal(input.base, baseSha);
  assert.equal(input.sha, headSha);
  assert.match(input.sha, /^[0-9a-f]{40}$/u);
  assert.equal(input.total, 6);
  assert.equal(input.files.length, 6);

  const filesByPath = new Map(input.files.map((file) => [file.filename, file]));
  const keepFile = filesByPath.get('keep.txt');
  assert.deepEqual(Object.keys(keepFile).sort(), ['additions', 'deletions', 'filename', 'patch', 'status']);
  assert.equal(keepFile.status, 'modified');
  assert.equal(keepFile.additions, 1);
  assert.equal(keepFile.deletions, 0);
  assert.match(keepFile.patch, /^@@ /u);
  assert.match(keepFile.patch, /\+three/u);
  assert.doesNotMatch(keepFile.patch, /dirty|diff --git/u);

  const removedFile = filesByPath.get('gone.txt');
  assert.equal(removedFile.status, 'removed');
  assert.equal(removedFile.additions, 0);
  assert.equal(removedFile.deletions, 1);
  assert.match(removedFile.patch, /^@@ /u);
  assert.match(removedFile.patch, /-bye/u);

  const renamedFile = filesByPath.get(renamedPath);
  assert.equal(renamedFile.status, 'renamed');
  assert.equal(renamedFile.previous_filename, previousPath);
  assert.equal(renamedFile.additions, 1);
  assert.equal(renamedFile.deletions, 0);
  assert.match(renamedFile.patch, /^@@ /u);
  assert.match(renamedFile.patch, /\+zeta/u);

  const binaryFile = filesByPath.get('blob.bin');
  assert.deepEqual(Object.keys(binaryFile).sort(), ['additions', 'deletions', 'filename', 'status']);
  assert.equal(binaryFile.status, 'modified');
  assert.equal(binaryFile.additions, 0);
  assert.equal(binaryFile.deletions, 0);

  assert.equal(filesByPath.get('mid.txt').status, 'added');
  assert.equal(filesByPath.get('head.txt').status, 'added');
  assert.equal(filesByPath.has('uncommitted.txt'), false);

  const middleInput = collectPreviewInput({ cwd: repoDirectory, head: midSha });
  assert.equal(middleInput.base, baseSha);
  assert.equal(middleInput.sha, midSha);
  assert.equal(middleInput.total, 1);
  assert.deepEqual(
    middleInput.files.map((file) => file.filename),
    ['mid.txt'],
  );
});

test('renders an empty diff with local zero identifiers and only fixed output files', async (testContext) => {
  const { rootDirectory, repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'only.txt', 'only\n');
  const headSha = commitAll(repoDirectory, 'only');
  const outputDirectory = join(rootDirectory, 'empty-output');
  let receivedInput;

  await runPreview({
    cwd: repoDirectory,
    base: headSha,
    head: headSha,
    repo: 'local/empty',
    out: outputDirectory,
    render: (input) => {
      receivedInput = input;
      return { demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' };
    },
  });

  assert.deepEqual(receivedInput, {
    repo: 'local/empty',
    number: 0,
    sha: headSha,
    base: headSha,
    files: [],
    total: 0,
    runId: 0,
    attempt: 0,
  });
  assert.deepEqual(readdirSync(outputDirectory).sort(), ['demo.html', 'tour.html']);
  assert.equal(readFileSync(join(outputDirectory, 'demo.html'), 'utf8'), '<!doctype html><p>demo</p>');
  assert.equal(readFileSync(join(outputDirectory, 'tour.html'), 'utf8'), '<!doctype html><p>tour</p>');
});

test('detects a UI change at file 101 and renders the complete local artifact set', async (testContext) => {
  const { rootDirectory, repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  for (let index = 0; index < 100; index += 1) {
    writeRepositoryFile(repoDirectory, `file-${String(index).padStart(3, '0')}.txt`, 'documentation\n');
  }
  writeRepositoryFile(repoDirectory, 'src/client/style.ts', 'export const color = "blue";\n');
  writeRepositoryFile(repoDirectory, 'assets/acceptance/before.png', png(10, 20, 30));
  writeRepositoryFile(repoDirectory, 'assets/acceptance/after.png', png(30, 20, 10));
  const headSha = commitAll(repoDirectory, 'head');
  const bodyPath = join(rootDirectory, 'body.md');
  writeFileSync(bodyPath, screenshotBody(headSha));
  const outputDirectory = join(rootDirectory, 'visual-output');

  const result = await runPreview({
    cwd: repoDirectory,
    base: baseSha,
    head: headSha,
    repo: 'local/preview',
    out: outputDirectory,
    body: bodyPath,
  });
  assert.equal(result.input.files.length, 103);
  assert.equal(result.input.body, screenshotBody(headSha));
  assert.equal(result.input.local, true);
  assert.deepEqual(readdirSync(outputDirectory).sort(), ['behavior-diff.html', 'code-tour.html', 'review-summary.md', 'visual-diff.html']);
  const summary = readFileSync(join(outputDirectory, 'review-summary.md'), 'utf8');
  assert.ok(summary.includes('[Visual Diff](visual-diff.html)'));
  assert.ok(summary.includes('[Behavior Diff](behavior-diff.html)'));
  assert.ok(summary.includes('[Code Tour](code-tour.html)'));
  assert.ok(!summary.includes('pr-collision-detector.html'));
  const visual = readFileSync(result.visualPath, 'utf8');
  assert.match(visual, /data:image\/png;base64,/u);
  assert.doesNotMatch(visual, /raw\.githubusercontent\.com/u);
  assert.match(visual, /本地预览/u);
  assert.match(visual, /connect-src 'none'/u);
  assert.match(visual, /img-src data:/u);
  const imageSources = [...visual.matchAll(/\bsrc="([^"]+)"/gu)].map((match) => match[1]);
  assert.ok(imageSources.length >= 2);
  assert.equal(
    imageSources.every((source) => source.startsWith('data:image/png;base64,')),
    true,
  );
  assert.match(visual, new RegExp(`https://github\\.com/local/preview/commit/${baseSha}`, 'u'));
  assert.match(visual, new RegExp(`https://github\\.com/local/preview/commit/${headSha}`, 'u'));

  const behavior = readFileSync(result.behaviorPath, 'utf8');
  assert.match(behavior, /无法判定修改前后行为/u);
  assert.match(behavior, /PR 正文没有可解析的行为对照或验收证据/u);
  assert.match(behavior, /真实改动入口/u);

  const tour = readFileSync(result.tourPath, 'utf8');
  const stops = [...tour.matchAll(/<details\b[^>]*\bdata-path="([^"]+)"[^>]*>/gu)].map((match) => match[1]);
  assert.equal(stops.length, 103);
  assert.equal(new Set(stops).size, 103);
  assert.deepEqual([...new Set(stops)].sort(), result.input.files.map((file) => file.filename).sort());

  assert.match(visual, new RegExp(`https://github\\.com/local/preview/blob/${headSha}/assets/acceptance/before\\.png`, 'u'));
  assert.match(visual, new RegExp(`https://github\\.com/local/preview/blob/${headSha}/assets/acceptance/after\\.png`, 'u'));
});

test('rejects missing or malicious UI screenshots without writing artifacts', async (testContext) => {
  const { rootDirectory, repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  writeRepositoryFile(repoDirectory, 'src/client/style.ts', 'export const color = "blue";\n');
  const headSha = commitAll(repoDirectory, 'head');
  for (const [name, body] of [
    ['missing', ''],
    [
      'path',
      `![变更前](https://raw.githubusercontent.com/local/preview/${headSha}/assets/acceptance/../secret.png)\n![变更后](https://raw.githubusercontent.com/local/preview/${headSha}/assets/acceptance/after.png)`,
    ],
    ['external', '![变更前](https://evil.example/before.png)\n![变更后](https://evil.example/after.png)'],
  ]) {
    const bodyPath = join(rootDirectory, `${name}.md`);
    const outputDirectory = join(rootDirectory, name);
    writeFileSync(bodyPath, body);
    await assert.rejects(
      runPreview({ cwd: repoDirectory, base: baseSha, head: headSha, repo: 'local/preview', out: outputDirectory, body: bodyPath }),
      /截图/u,
    );
    assert.equal(existsSync(outputDirectory), false);
  }
});

test('renders documentation-only local changes as a review summary', async (testContext) => {
  const { rootDirectory, repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  writeRepositoryFile(repoDirectory, 'README.md', '# Local <script>alert(1)</script>\n');
  const headSha = commitAll(repoDirectory, 'head');
  const outputDirectory = join(rootDirectory, 'docs-output');
  const result = await runPreview({ cwd: repoDirectory, base: baseSha, head: headSha, repo: 'local/preview', out: outputDirectory });
  assert.deepEqual(readdirSync(outputDirectory), ['review-summary.md']);
  assert.match(readFileSync(result.summaryPath, 'utf8'), /本地变更预览/u);
});

test('validates the complete preview before writing any numbered report', (testContext) => {
  const out = mkdtempSync(join(tmpdir(), 'dsh-reach-volumes-'));
  testContext.after(() => rmSync(out, { recursive: true, force: true }));
  const input = { runId: 0, attempt: 0, sha: 'a'.repeat(40), base: 'b'.repeat(40) };
  const summary = '# Review Summary\n\n- 基线 ' + input.base + ' → 提交 ' + input.sha + '\n';
  const tour = `<!doctype html><meta name="dsh-run" content="0:0"><meta name="dsh-head" content="${input.sha}"><meta name="dsh-base" content="${input.base}">`;
  const second = { index: 2, body: summary + '完整记录' };
  const next = { key: 'tour', index: 2, body: tour + 'next' };
  const result = { summary, supplements: [second], tour, parts: [next] };
  for (const invalid of [
    { summary: undefined },
    { supplements: [{ ...second, body: 42 }] },
    { supplements: [], parts: [{ ...second, key: 'summary' }] },
    { supplements: [null] },
    { parts: [null] },
    { supplements: [second, { ...second, body: summary + '重复卷号' }] },
    { supplements: [{ ...second, index: 3 }] },
    { supplements: [{ ...second, index: '2' }] },
    { supplements: [{ ...second, body: summary.replace(input.sha, input.base) }] },
    { summary: summary.replace(input.base, input.sha) },
    { parts: [next, next] },
    { parts: [{ ...next, index: 3 }] },
    { parts: [{ ...next, key: 'visual' }] },
    { tour: tour.replace('0:0', '1:1') },
    { parts: [{ ...next, body: tour.replace(input.base, input.sha) }] },
    { parts: [{ ...next, body: tour.replace(input.sha, input.base) }] },
  ]) {
    assert.throws(() => writeNativePreviews(out, { ...result, ...invalid }, input), /invalid/iu);
    assert.deepEqual(readdirSync(out), []);
  }
  for (const invalidInput of [null, { ...input, sha: undefined }, { ...input, base: undefined }]) {
    assert.throws(() => writeNativePreviews(out, result, invalidInput), /invalid/iu);
    assert.deepEqual(readdirSync(out), []);
  }
  writeNativePreviews(out, result, input);
  assert.deepEqual(readdirSync(out).sort(), ['code-tour-2.html', 'code-tour.html', 'review-summary-2.md', 'review-summary.md']);
  assert.equal(readFileSync(join(out, 'review-summary-2.md'), 'utf8'), second.body);
  assert.equal(readFileSync(join(out, 'code-tour-2.html'), 'utf8'), next.body);
});

test('renders complete numbered Markdown when a local review summary exceeds one page', async (testContext) => {
  const { rootDirectory, repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const base = commitAll(repoDirectory, 'base');
  writeRepositoryFile(repoDirectory, 'README.md', '# Example\n');
  const head = commitAll(repoDirectory, 'head');
  const body = join(rootDirectory, 'body.md');
  const out = join(rootDirectory, 'large-summary');
  writeFileSync(body, '## 变更\n开头' + '中文🐈&<>'.repeat(220001) + '收尾\n## 未测范围\n真实接口未测');
  const result = await runPreview({ cwd: repoDirectory, base, head, repo: 'local/preview', out, body });
  const root = readFileSync(result.summaryPath, 'utf8');
  assert.ok(Buffer.byteLength(root) <= 2 * 1024 * 1024);
  const pages = readdirSync(out).filter((name) => name !== 'review-summary.md');
  assert.ok(pages.length >= 2);
  for (const [i, name] of pages.entries()) {
    assert.equal(name, 'review-summary-' + (i + 2) + '.md');
    assert.ok(root.includes('](' + name + ')'));
    const page = readFileSync(join(out, name), 'utf8');
    assert.ok(page.isWellFormed() && Buffer.byteLength(page) <= 2 * 1024 * 1024);
    assert.ok(page.includes('](review-summary.md)'));
    assert.ok(page.includes('🐈'), 'a volume must not contain only a heading or blank lines');
    if (i > 0) assert.ok(page.includes('](' + pages[i - 1] + ')'));
    if (i + 1 < pages.length) assert.ok(page.includes('](' + pages[i + 1] + ')'));
  }
  const text = pages.map((name) => readFileSync(join(out, name), 'utf8')).join('');
  assert.equal(text.split('&#38;').length - 1, 220001);
  assert.equal(text.split('🐈').length - 1, 220001);
  assert.ok(
    text.indexOf('开头') >= 0 && text.indexOf('收尾') > text.indexOf('开头') && text.indexOf('真实接口未测') > text.indexOf('收尾'),
  );
  const existing = join(rootDirectory, 'existing-summary');
  mkdirSync(existing);
  writeFileSync(join(existing, 'review-summary-10.md'), 'previous');
  await assert.rejects(runPreview({ cwd: repoDirectory, base, head, out: existing }), /overwrite/u);
  assert.deepEqual(readdirSync(existing), ['review-summary-10.md']);
});

test('writes volume ten and refuses to overwrite an existing volume', async (testContext) => {
  const { rootDirectory, repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  writeRepositoryFile(repoDirectory, 'src/index.ts', 'export const value = 1;\n');
  const headSha = commitAll(repoDirectory, 'head');
  const evidence = 'x'.repeat(1_800_000);
  const body = [
    '## 行为对照',
    ...Array.from({ length: 10 }, (_, index) => `- [未验证] 场景 ${index + 1} | 之前 | 之后 | ${evidence}`),
  ].join('\n');
  const bodyPath = join(rootDirectory, 'body.md');
  writeFileSync(bodyPath, body);
  const outputDirectory = join(rootDirectory, 'volume-output');

  const result = await runPreview({
    cwd: repoDirectory,
    base: baseSha,
    head: headSha,
    repo: 'local/volume',
    out: outputDirectory,
    body: bodyPath,
  });
  assert.equal(result.input.files.length, 1);
  assert.equal(result.input.files[0].filename, 'src/index.ts');
  assert.equal(existsSync(join(outputDirectory, 'behavior-diff-10.html')), true);
  assert.equal(existsSync(join(outputDirectory, 'behavior-diff-11.html')), false);
  const firstVolume = readFileSync(result.behaviorPath, 'utf8');
  const ninthVolume = readFileSync(join(outputDirectory, 'behavior-diff-9.html'), 'utf8');
  const tenthVolume = readFileSync(join(outputDirectory, 'behavior-diff-10.html'), 'utf8');
  assert.match(firstVolume, /href="\.\/behavior-diff-2\.html"/u);
  assert.match(ninthVolume, /href="\.\/behavior-diff-10\.html"/u);
  assert.match(tenthVolume, /第 10 \/ 10 卷/u);
  assert.match(tenthVolume, /href="\.\/behavior-diff-9\.html"/u);
  assert.doesNotMatch(tenthVolume, /behavior-diff-11/u);

  const existing = join(rootDirectory, 'existing-volume');
  mkdirSync(existing, { recursive: true });
  writeFileSync(join(existing, 'behavior-diff-10.html'), 'keep-volume');
  await assert.rejects(
    runPreview({
      cwd: repoDirectory,
      base: baseSha,
      head: headSha,
      repo: 'local/volume',
      out: existing,
      body: bodyPath,
    }),
    /parts|overwrite/u,
  );
  assert.equal(readFileSync(join(existing, 'behavior-diff-10.html'), 'utf8'), 'keep-volume');
});

test('keeps hostile diff filenames as data and never uses them as output paths', async (testContext) => {
  const { rootDirectory, repoDirectory } = initRepository(testContext);
  const hostilePath = "..%2Fescape & [x] 100% 'q' #1.txt";
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  writeRepositoryFile(repoDirectory, hostilePath, 'payload\n');
  const headSha = commitAll(repoDirectory, 'head');
  const outputDirectory = join(rootDirectory, 'outputs', 'preview');
  let receivedInput;

  await runPreview({
    cwd: repoDirectory,
    base: baseSha,
    head: headSha,
    repo: 'local/malicious',
    out: outputDirectory,
    render: (input) => {
      receivedInput = input;
      return { demo: '<demo>', tour: '<tour>' };
    },
  });

  assert.equal(receivedInput.files.length, 1);
  assert.equal(receivedInput.files[0].filename, hostilePath);
  assert.match(receivedInput.files[0].patch, /^@@ /u);
  assert.match(receivedInput.files[0].patch, /\+payload/u);
  assert.deepEqual(readdirSync(outputDirectory).sort(), ['demo.html', 'tour.html']);
  assert.deepEqual(readdirSync(join(rootDirectory, 'outputs')), ['preview']);
  assert.equal(existsSync(join(rootDirectory, 'escape')), false);
});

test('treats bracketed diff filenames as literal pathspecs without sibling patches', (testContext) => {
  const { repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  writeRepositoryFile(repoDirectory, 'a.txt', 'sibling-a\n');
  writeRepositoryFile(repoDirectory, 'b.txt', 'sibling-b\n');
  writeRepositoryFile(repoDirectory, '[ab].txt', 'literal-only\n');
  const headSha = commitAll(repoDirectory, 'head');

  const input = collectPreviewInput({ cwd: repoDirectory, base: baseSha, head: headSha, repo: 'local/pathspec' });
  const bracketed = input.files.find((file) => file.filename === '[ab].txt');
  assert.ok(bracketed);
  assert.match(bracketed.patch, /^@@ /u);
  assert.match(bracketed.patch, /\+literal-only/u);
  assert.doesNotMatch(bracketed.patch, /sibling-a|sibling-b/u);
});

test('defers default patch reads until a page requests the body', (testContext) => {
  const { repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  writeRepositoryFile(repoDirectory, 'README.md', '# local\n');
  const headSha = commitAll(repoDirectory, 'head');

  const input = collectPreviewInput({ cwd: repoDirectory, base: baseSha, head: headSha, repo: 'local/lazy', deferPatches: true });
  const file = input.files[0];
  assert.equal(Object.hasOwn(file, 'patch'), true);
  const descriptor = Object.getOwnPropertyDescriptor(file, 'patch');
  assert.equal(typeof descriptor.get, 'function');
  assert.equal(descriptor.value, undefined);
  assert.match(file.patch, /\+# local/u);
});

test('keeps every patch when many files contain more than the former budget', (testContext) => {
  const { repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  for (let index = 0; index < 21; index += 1) {
    writeRepositoryFile(repoDirectory, `a-${String(index).padStart(3, '0')}.txt`, `${'x'.repeat(3200)}\n`);
  }
  writeRepositoryFile(
    repoDirectory,
    'src/settings.ts',
    [
      'export const DEFAULT_SETTINGS = Object.freeze({',
      '  alpha: Object.freeze({',
      "    networkMode: 'auto',",
      '  }),',
      '});',
      "const NETWORK_MODES = ['auto', 'direct', 'host'];",
      '',
    ].join('\n'),
  );
  const headSha = commitAll(repoDirectory, 'head');

  const input = collectPreviewInput({ cwd: repoDirectory, base: baseSha, head: headSha, repo: 'local/budget' });
  const settings = input.files.find((file) => file.filename === 'src/settings.ts');
  assert.ok(settings);
  assert.match(settings.patch, /NETWORK_MODES/u);
  assert.match(settings.patch, /networkMode/u);
  assert.ok(input.files.reduce((sum, file) => sum + (file.patch?.length ?? 0), 0) > 60000);

  const data = extractRenderData(render(input).demo);
  assert.ok(data.network);
  assert.ok(data.network.evidence.includes('src/settings.ts'));
  assert.ok(data.items.find((item) => item.filename === 'src/settings.ts').patchChars > 0);
});

test('collects all files and complete hostile patch tails', (testContext) => {
  const { repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  const longContent = `${'a'.repeat(4500)}\n`;
  for (let index = 0; index < 105; index += 1) {
    const filename = `file-${String(index).padStart(3, '0')}.txt`;
    writeRepositoryFile(repoDirectory, filename, index < 25 ? longContent : `short ${index}\n`);
  }
  writeRepositoryFile(
    repoDirectory,
    'file-104.txt',
    `BEGIN-&-'"\n${'<script>alert("long")</script>\n'.repeat(300)}MIDDLE-&-'"${'<script>alert("long")</script>\n'.repeat(300)}END-&-'"`,
  );
  const headSha = commitAll(repoDirectory, 'many files');

  const input = collectPreviewInput({ cwd: repoDirectory, base: baseSha, head: headSha, repo: 'local/limits' });
  assert.equal(input.total, 105);
  assert.equal(input.files.length, 105);
  assert.equal(input.files[0].filename, 'file-000.txt');
  assert.equal(input.files[104].filename, 'file-104.txt');
  assert.equal(
    input.files.some((file) => file.filename === 'file-104.txt'),
    true,
  );
  assert.equal(
    input.files.slice(0, 104).every((file) => file.status === 'added' && file.additions === 1 && file.deletions === 0),
    true,
  );

  const patchLengths = input.files.map((file) => (typeof file.patch === 'string' ? file.patch.length : 0));
  assert.ok(input.files[0].patch.length > 4500);
  assert.match(input.files[0].patch, /^@@ /u);
  assert.ok(Math.max(...patchLengths) > 3000);
  const tailFile = input.files.find((file) => file.filename === 'file-104.txt');
  assert.ok(tailFile.patch.length > 3000);
  assert.ok(tailFile.patch.includes(`+BEGIN-&-'"`));
  assert.ok(tailFile.patch.includes(`+MIDDLE-&-'"`));
  assert.ok(tailFile.patch.includes(`+END-&-'"`));
});

test('requires an explicit output and refuses overwriting existing preview files', async (testContext) => {
  const { rootDirectory, repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  writeRepositoryFile(repoDirectory, 'change.txt', 'change\n');
  const headSha = commitAll(repoDirectory, 'head');
  const existingOutput = join(rootDirectory, 'existing-output');
  mkdirSync(existingOutput, { recursive: true });
  writeFileSync(join(existingOutput, 'demo.html'), 'existing-demo');

  await assert.rejects(
    runPreview({
      cwd: repoDirectory,
      base: baseSha,
      head: headSha,
      repo: 'local/preview',
      out: existingOutput,
      render: () => ({ demo: 'new-demo', tour: 'new-tour' }),
    }),
    /overwrite/u,
  );
  assert.equal(readFileSync(join(existingOutput, 'demo.html'), 'utf8'), 'existing-demo');
  assert.equal(existsSync(join(existingOutput, 'tour.html')), false);
  assert.deepEqual(readdirSync(existingOutput), ['demo.html']);

  const freshOutput = join(rootDirectory, 'fresh-output');
  const cliArgs = ['--out', freshOutput, '--base', baseSha, '--head', headSha, '--repo', 'local/cli'];
  let cliInput;
  await main(cliArgs, {
    cwd: repoDirectory,
    render: (input) => {
      cliInput = input;
      return { demo: 'first-demo', tour: 'first-tour' };
    },
  });
  assert.equal(cliInput.number, 0);
  assert.equal(cliInput.runId, 0);
  assert.equal(cliInput.attempt, 0);
  assert.equal(readFileSync(join(freshOutput, 'demo.html'), 'utf8'), 'first-demo');
  assert.equal(readFileSync(join(freshOutput, 'tour.html'), 'utf8'), 'first-tour');

  await assert.rejects(
    main(cliArgs, {
      cwd: repoDirectory,
      render: () => ({ demo: 'second-demo', tour: 'second-tour' }),
    }),
    /overwrite/u,
  );
  assert.equal(readFileSync(join(freshOutput, 'demo.html'), 'utf8'), 'first-demo');
  assert.equal(readFileSync(join(freshOutput, 'tour.html'), 'utf8'), 'first-tour');

  await assert.rejects(main(['--base', baseSha], { cwd: repoDirectory, render: () => ({ demo: '', tour: '' }) }), /--out/u);
  const rejectedOutput = join(rootDirectory, 'rejected-output');
  await assert.rejects(
    main(['--out', rejectedOutput, '--number', '9'], { cwd: repoDirectory, render: () => ({ demo: '', tour: '' }) }),
    /--number|unknown/u,
  );
  assert.equal(existsSync(rejectedOutput), false);
  await assert.rejects(
    main(['--out', repoDirectory, '--base', baseSha, '--head', headSha, '--repo', 'local/cli'], {
      cwd: repoDirectory,
      render: () => ({ demo: '', tour: '' }),
    }),
    /unsafe/u,
  );
});

test('CLI exits nonzero for missing output and refuses existing preview files', (testContext) => {
  const { rootDirectory, repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  writeRepositoryFile(repoDirectory, 'change.txt', 'change\n');
  const headSha = commitAll(repoDirectory, 'head');
  const scriptPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'pr-artifacts', 'preview.ts');
  const invoke = (args) => {
    try {
      return {
        status: 0,
        stdout: execFileSync(process.execPath, [scriptPath, ...args], {
          cwd: repoDirectory,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }),
        stderr: '',
      };
    } catch (error) {
      return {
        status: error.status,
        stdout: error.stdout?.toString() ?? '',
        stderr: error.stderr?.toString() ?? '',
      };
    }
  };

  const missingOutput = invoke(['--base', baseSha, '--head', headSha, '--repo', 'local/cli']);
  assert.notEqual(missingOutput.status, 0);
  assert.match(missingOutput.stderr, /--out/u);

  const outputDirectory = join(rootDirectory, 'cli-output');
  mkdirSync(outputDirectory);
  writeFileSync(join(outputDirectory, 'code-tour.html'), 'existing-tour');
  const existing = invoke(['--out', outputDirectory, '--base', baseSha, '--head', headSha, '--repo', 'local/cli']);
  assert.notEqual(existing.status, 0);
  assert.match(existing.stderr, /overwrite/u);
  assert.equal(readFileSync(join(outputDirectory, 'code-tour.html'), 'utf8'), 'existing-tour');
  assert.equal(existsSync(join(outputDirectory, 'demo.html')), false);
});

test('keeps default preview output unchanged when quality is omitted', async (testContext) => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createPreviewRepository(testContext);
  const outputDirectory = join(rootDirectory, 'default-output');
  const result = await runPreview({
    cwd: repoDirectory,
    base: baseSha,
    head: headSha,
    repo: 'local/default',
    out: outputDirectory,
    render: () => ({ demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' }),
  });

  assert.deepEqual(Object.keys(result).sort(), ['demoPath', 'input', 'tourPath']);
  assert.deepEqual(readdirSync(outputDirectory).sort(), ['demo.html', 'tour.html']);
  assert.equal('qualityPath' in result, false);

  const cliOutputDirectory = join(rootDirectory, 'default-cli');
  const scriptPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'pr-artifacts', 'preview.ts');
  const stdout = execFileSync(
    process.execPath,
    [scriptPath, '--out', cliOutputDirectory, '--base', baseSha, '--head', headSha, '--repo', 'local/default-cli'],
    {
      cwd: repoDirectory,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const outputLines = stdout.trimEnd().split(/\r?\n/u);
  assert.equal(outputLines.length, 1);
  assert.match(outputLines[0], /review-summary\.md$/u);
  assert.doesNotMatch(stdout, /quality/u);
  assert.deepEqual(readdirSync(cliOutputDirectory).sort(), ['review-summary.md']);
  assert.doesNotMatch(readFileSync(join(cliOutputDirectory, 'review-summary.md'), 'utf8'), /quality\.html/u);
});

test('renders an isolated local quality summary with denominators and no raw fields', async (testContext) => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createPreviewRepository(testContext);
  const qualityPath = join(repoDirectory, 'observations.jsonl');
  writeJsonLines(qualityPath, sampleQualityRows());
  const outputDirectory = join(rootDirectory, 'quality-output');

  const result = await runPreview({
    cwd: repoDirectory,
    base: baseSha,
    head: headSha,
    repo: 'local/quality',
    out: outputDirectory,
    quality: 'observations.jsonl',
    render: () => ({ demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' }),
  });

  assert.deepEqual(Object.keys(result).sort(), ['demoPath', 'input', 'qualityPath', 'tourPath']);
  assert.equal(result.qualityPath, join(outputDirectory, 'quality.html'));
  assert.deepEqual(readdirSync(outputDirectory).sort(), ['demo.html', 'quality.html', 'tour.html']);
  assert.equal(readFileSync(join(outputDirectory, 'demo.html'), 'utf8'), '<!doctype html><p>demo</p>');
  assert.equal(readFileSync(join(outputDirectory, 'tour.html'), 'utf8'), '<!doctype html><p>tour</p>');

  const html = readFileSync(join(outputDirectory, 'quality.html'), 'utf8');
  for (const text of [
    '本地手动网络观察',
    '观测未绑定提交',
    '不能证明精确提交的 CI 成功',
    '不是 GitHub 云端 PR 工件',
    '已排除非正文样本 1 条',
    baseSha,
    headSha,
  ]) {
    assert.ok(html.includes(text), `quality page missing ${text}`);
  }
  assertQualityPageSafe(html, [
    'tech-ts-satisfies',
    'date-log4shell',
    'zero-request-search',
    'zero-request-observed-search',
    'unsupported-search-sample',
    'failed-search-one',
    'failed-search-two',
    'dynamic-element-plus-table-zh',
    'shell-fetch',
    'failed-fetch',
    'tech-mdn-allsettled',
    'unsupported-httpbin-png',
    'http-direct-fetch',
    'technical',
    'CATEGORY_SENTINEL_2f9a',
    'dynamic-zh',
    'official-docs',
    'unsupported',
    'secret.invalid',
    'BODY_SENTINEL_9f3c',
    'FETCH_BODY_SENTINEL',
    'DEMO-ONLY',
    'UNKNOWN_SENTINEL_5b1e',
    'FAILURE_SENTINEL_3a7c',
    'OBS_FAILURE_SENTINEL',
    'OBS_SERVICE_SENTINEL',
    'SERVICE_SENTINEL_8c4d',
    'USAGE_SECRET_SENTINEL',
    'FEATURE_SENTINEL',
    'EXPECTED_SENTINEL',
    'observations.jsonl',
  ]);

  assert.deepEqual(qualityRowCells(html, 'overview', 'fast', 'search'), [
    'fast',
    '搜索',
    '7',
    '2',
    '6',
    '2/6',
    '4',
    '2/4',
    '2',
    '1',
    '2',
    '1',
    '1',
    '0',
    '0',
  ]);
  assert.deepEqual(qualityRowCells(html, 'overview', 'fast', 'fetch'), [
    'fast',
    '正文',
    '3',
    '1',
    '3',
    '1/3',
    '3',
    '1/3',
    '2',
    '0',
    '1',
    '0',
    '0',
    '0',
    '0',
  ]);
  assert.deepEqual(qualityRowCells(html, 'overview', 'fast', 'citation'), [
    'fast',
    '连续（引用）',
    '1',
    '1',
    '1',
    '1/1',
    '1',
    '1/1',
    '1',
    '0',
    '0',
    '0',
    '0',
    '0',
    '0',
  ]);
  assert.deepEqual(qualityRowCells(html, 'overview', 'http', 'fetch'), [
    'http',
    '正文',
    '1',
    '1',
    '1',
    '1/1',
    '1',
    '1/1',
    '1',
    '0',
    '0',
    '0',
    '0',
    '0',
    '0',
  ]);
  assert.deepEqual(qualityRowCells(html, 'latency', 'fast', 'search'), [
    'fast',
    '搜索',
    '4',
    '4',
    '4',
    '200',
    '1000',
    '3 credits（覆盖 2/4 请求，其余未知）',
    '0',
    '1',
    '1',
    '2',
  ]);
  assert.deepEqual(qualityRowCells(html, 'latency', 'fast', 'fetch'), [
    'fast',
    '正文',
    '3',
    '3',
    '3',
    '450',
    '500',
    '未报告（未知）',
    '0',
    '0',
    '0',
    '3',
  ]);
  assert.deepEqual(qualityRowCells(html, 'latency', 'fast', 'citation'), [
    'fast',
    '连续（引用）',
    '1',
    '2',
    '1',
    '700',
    '700',
    '1 credits（覆盖 1/2 请求，其余未知）',
    '0',
    '0',
    '1',
    '1',
  ]);
  assert.deepEqual(qualityRowCells(html, 'latency', 'http', 'fetch'), [
    'http',
    '正文',
    '1',
    '1',
    '1',
    '300',
    '300',
    '未报告（直连）',
    '0',
    '0',
    '0',
    '1',
  ]);
  assert.deepEqual(qualityRowCells(html, 'search-hit', 'fast', 'search'), ['fast', '6', '4', '1/6', '1/4', '2/6', '2/4']);
  assert.deepEqual(qualityRowCells(html, 'search-candidates', 'fast', 'search'), [
    'fast',
    '10',
    '3/10',
    '1/10',
    '1/10',
    '6/10',
    '1/4',
    '2/10',
    '300',
  ]);
  assert.deepEqual(qualityRowCells(html, 'article', 'fast', 'fetch'), [
    'fast',
    '正文',
    '3',
    '1',
    '1/1',
    '4/9',
    '3/5',
    '1/2',
    '1/2',
    '1/2',
    '3/1',
    '2000',
  ]);
  assert.deepEqual(qualityRowCells(html, 'article', 'fast', 'citation'), [
    'fast',
    '连续（引用）',
    '1',
    '1',
    '—',
    '2/2',
    '1/1',
    '0/1',
    '0/1',
    '0/1',
    '2/1',
    '800',
  ]);
  assert.deepEqual(qualityRowCells(html, 'article', 'http', 'fetch'), [
    'http',
    '正文',
    '1',
    '1',
    '—',
    '1/1',
    '—',
    '0/1',
    '0/1',
    '0/1',
    '1/1',
    '300',
  ]);
});

test('matches shared quality report denominators for zero-request, multi-request and paid signals', async (testContext) => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createPreviewRepository(testContext);
  const qualityPath = join(rootDirectory, 'counterexample-observations.jsonl');
  writeJsonLines(qualityPath, [
    {
      route: 'fast',
      id: 'zero-request-observed-counterexample',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: { ms: 999, requests: 0, credits: 9, paid: true },
      search: {
        ...zeroSearchScore(),
        top1Official: true,
        top3Useful: true,
        results: 99,
        relevant: 99,
        duplicates: 99,
        noise: 99,
        offSite: 99,
        dated: 99,
        outOfDate: 99,
        unknownDate: 99,
        characters: 999,
      },
    },
    {
      route: 'fast',
      id: 'date-log4shell',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: { ms: 100, requests: 2, credits: 3, paid: true },
      search: {
        ...zeroSearchScore(),
        top1Official: true,
        top3Useful: true,
        results: 5,
        relevant: 2,
        duplicates: 1,
        noise: 1,
        offSite: 1,
        dated: 4,
        outOfDate: 1,
        unknownDate: 1,
        characters: 100,
      },
    },
    {
      route: 'fast',
      id: 'multi-request-free',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: { ms: 200, requests: 3, credits: 4, paid: false },
      search: {
        ...zeroSearchScore(),
        top3Useful: true,
        results: 5,
        relevant: 1,
        offSite: 2,
        dated: 4,
        outOfDate: 1,
        unknownDate: 1,
        characters: 200,
      },
    },
    {
      route: 'fast',
      id: 'paid-signal-unknown',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: { ms: 300, requests: 1, credits: 5 },
      search: {
        ...zeroSearchScore(),
        top3Useful: true,
        results: 2,
        relevant: 1,
        dated: 2,
        characters: 50,
      },
    },
    {
      route: 'fast',
      id: 'credits-unreported',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: { ms: 400, requests: 1 },
      search: { ...zeroSearchScore(), top3Useful: true },
    },
    {
      route: 'fast',
      id: 'not-sent-counterexample',
      category: 'technical',
      task: 'search',
      state: 'failed',
      observation: { ms: 888, requests: 0, credits: 50, paid: true },
      search: zeroSearchScore(),
    },
    {
      route: 'fast',
      id: 'unsupported-counterexample',
      category: 'technical',
      task: 'search',
      state: 'unsupported',
      observation: { ms: 9999, requests: 9, credits: 99, paid: true },
    },
  ]);
  const outputDirectory = join(rootDirectory, 'counterexample-output');
  await runPreview({
    cwd: repoDirectory,
    base: baseSha,
    head: headSha,
    repo: 'local/counterexample',
    out: outputDirectory,
    quality: qualityPath,
    render: () => ({ demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' }),
  });

  const html = readFileSync(join(outputDirectory, 'quality.html'), 'utf8');
  assertQualityPageSafe(html, [
    'zero-request-observed-counterexample',
    'date-log4shell',
    'multi-request-free',
    'paid-signal-unknown',
    'credits-unreported',
    'not-sent-counterexample',
    'unsupported-counterexample',
  ]);
  for (const header of ['零请求未验证', '已发起成功率', '付费回传', '免费回传', '信号未知', '未回传']) {
    assert.ok(html.includes(header), `quality page missing header ${header}`);
  }
  assert.deepEqual(qualityRowCells(html, 'overview', 'fast', 'search'), [
    'fast',
    '搜索',
    '7',
    '4',
    '6',
    '4/6',
    '4',
    '4/4',
    '4',
    '1',
    '0',
    '1',
    '1',
    '0',
    '0',
  ]);
  assert.deepEqual(qualityRowCells(html, 'latency', 'fast', 'search'), [
    'fast',
    '搜索',
    '4',
    '7',
    '4',
    '200',
    '400',
    '12 credits（覆盖 3/7 请求，其余未知）',
    '1',
    '1',
    '1',
    '4',
  ]);
  assert.deepEqual(qualityRowCells(html, 'search-hit', 'fast', 'search'), ['fast', '6', '4', '1/6', '1/4', '4/6', '4/4']);
  assert.deepEqual(qualityRowCells(html, 'search-candidates', 'fast', 'search'), [
    'fast',
    '12',
    '4/12',
    '1/12',
    '1/12',
    '3/12',
    '1/4',
    '2/12',
    '350',
  ]);
  assert.equal(qualityTableRows(html, 'article').length, 0);
  assert.equal(html.includes('99 credits'), false);
  assert.equal(html.includes('50 credits'), false);
  assert.equal(html.includes('9 credits'), false);
});

test('aggregates per-request usage arrays, keeps legacy credits and labels direct cost unknown', async (testContext) => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createPreviewRepository(testContext);
  const qualityPath = join(rootDirectory, 'usage-observations.jsonl');
  writeJsonLines(qualityPath, [
    {
      route: 'fast',
      id: 'usage-complete',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: {
        ms: 100,
        requests: 3,
        raw: 'USAGE_RAW_SENTINEL',
        usage: [{ credits: 1, paid: false, secret: 'USAGE_SECRET_SENTINEL' }, { credits: 2, paid: true }, { credits: 0 }],
      },
      search: {
        ...zeroSearchScore(),
        top1Official: true,
        top3Useful: true,
        results: 3,
        relevant: 2,
        dated: 1,
        characters: 100,
      },
    },
    {
      route: 'fast',
      id: 'legacy-multi',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: { ms: 300, requests: 2, credits: 5, paid: true },
      search: {
        ...zeroSearchScore(),
        top3Useful: true,
        results: 1,
        relevant: 1,
        characters: 20,
      },
    },
    {
      route: 'fast',
      id: 'no-candidate-clean',
      category: 'technical',
      task: 'search',
      state: 'no-candidate',
      search: zeroSearchScore(),
    },
    {
      route: 'quality',
      id: 'usage-full',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: {
        ms: 200,
        requests: 3,
        usage: [{ credits: 1, paid: false }, { credits: 2, paid: true }, { credits: 0 }],
      },
      search: {
        ...zeroSearchScore(),
        top3Useful: true,
        results: 2,
        relevant: 1,
        characters: 30,
      },
    },
    {
      route: 'auto',
      id: 'legacy-only',
      category: 'technical',
      task: 'search',
      state: 'observed',
      observation: { ms: 300, requests: 2, credits: 5, paid: true },
      search: {
        ...zeroSearchScore(),
        top3Useful: true,
        results: 1,
        relevant: 1,
        characters: 20,
      },
    },
    {
      route: 'http',
      id: 'direct-unknown',
      category: 'official-docs',
      task: 'fetch',
      state: 'observed',
      observation: { ms: 50, requests: 1 },
      fetch: {
        usable: true,
        matchedTerms: 1,
        termCount: 1,
        features: [],
        truncated: false,
        characters: 100,
        shell: false,
        blocked: false,
      },
      sameSource: true,
    },
  ]);
  const outputDirectory = join(rootDirectory, 'usage-output');
  await runPreview({
    cwd: repoDirectory,
    base: baseSha,
    head: headSha,
    repo: 'local/usage',
    out: outputDirectory,
    quality: qualityPath,
    render: () => ({ demo: '<!doctype html><p>demo</p>', tour: '<!doctype html><p>tour</p>' }),
  });

  const html = readFileSync(join(outputDirectory, 'quality.html'), 'utf8');
  assertQualityPageSafe(html, [
    'usage-complete',
    'legacy-multi',
    'no-candidate-clean',
    'usage-full',
    'legacy-only',
    'direct-unknown',
    'USAGE_RAW_SENTINEL',
    'USAGE_SECRET_SENTINEL',
  ]);
  assert.ok(html.includes('按请求'));
  assert.deepEqual(qualityRowCells(html, 'overview', 'fast', 'search'), [
    'fast',
    '搜索',
    '3',
    '2',
    '3',
    '2/3',
    '2',
    '2/2',
    '2',
    '0',
    '0',
    '0',
    '0',
    '1',
    '0',
  ]);
  assert.deepEqual(qualityRowCells(html, 'latency', 'fast', 'search'), [
    'fast',
    '搜索',
    '2',
    '5',
    '2',
    '100',
    '300',
    '8 credits（覆盖 4/5 请求，其余未知）',
    '2',
    '1',
    '1',
    '1',
  ]);
  assert.deepEqual(qualityRowCells(html, 'search-hit', 'fast', 'search'), ['fast', '3', '2', '1/3', '1/2', '2/3', '2/2']);
  assert.deepEqual(qualityRowCells(html, 'search-candidates', 'fast', 'search'), [
    'fast',
    '4',
    '3/4',
    '0/4',
    '0/4',
    '0/4',
    '—',
    '0/4',
    '120',
  ]);
  assert.deepEqual(qualityRowCells(html, 'latency', 'quality', 'search'), [
    'quality',
    '搜索',
    '1',
    '3',
    '1',
    '200',
    '200',
    '3 credits（覆盖 3/3 请求）',
    '1',
    '1',
    '1',
    '0',
  ]);
  assert.deepEqual(qualityRowCells(html, 'latency', 'auto', 'search'), [
    'auto',
    '搜索',
    '1',
    '2',
    '1',
    '300',
    '300',
    '5 credits（覆盖 1/2 请求，其余未知）',
    '1',
    '0',
    '0',
    '1',
  ]);
  const directCost = qualityRowCells(html, 'latency', 'http', 'fetch')[7];
  assert.ok(directCost.includes('直连') && /未报告|未知/u.test(directCost), `expected direct cost to be marked unknown, got ${directCost}`);
  assert.deepEqual(qualityRowCells(html, 'latency', 'http', 'fetch').slice(8), ['0', '0', '0', '1']);
});

test('rejects empty malformed and invalid quality observations without writing previews', async (testContext) => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createPreviewRepository(testContext);
  const cases = [
    { name: 'empty', content: '', error: /empty/u },
    { name: 'whitespace', content: '  \n\t\n', error: /empty/u },
    {
      name: 'malformed',
      content: '{"route":"fast","task":"search","state":"observed","secret":"MALFORMED_SENTINEL"',
      error: /Invalid observations JSON/u,
      forbidden: 'MALFORMED_SENTINEL',
    },
    {
      name: 'unknown-route',
      content: `${JSON.stringify({ route: 'mystery-route', task: 'search', state: 'unsupported' })}\n`,
      error: /Unknown route/u,
      forbidden: 'mystery-route',
    },
    {
      name: 'negative-ms',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: -1, requests: 1 },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'wrong-boolean',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'fetch',
        state: 'observed',
        observation: { ms: 1, requests: 1 },
        fetch: {
          usable: 'yes',
          matchedTerms: 0,
          termCount: 0,
          features: [],
          truncated: false,
          characters: 0,
          shell: false,
          blocked: false,
        },
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'missing-observation',
      content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'observed', search: zeroSearchScore() })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'no-candidate-observation',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'no-candidate',
        observation: { ms: 100, requests: 1, credits: 5, paid: true, failure: 'NO_CANDIDATE_SENTINEL' },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
      forbidden: 'NO_CANDIDATE_SENTINEL',
    },
    {
      name: 'no-candidate-zero-observation',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'no-candidate',
        observation: { ms: 0, requests: 0 },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'no-candidate-empty-observation',
      content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'no-candidate', observation: {} })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'no-candidate-null-observation',
      content: `${JSON.stringify({ route: 'fast', task: 'search', state: 'no-candidate', observation: null })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-not-array',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: { credits: 1, paid: true } },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-empty',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [] },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-too-many',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [{ credits: 1 }, { credits: 2 }] },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-zero-requests',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 0, usage: [{ credits: 0 }] },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-missing-credits',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [{ paid: true }] },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-negative-credits',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [{ credits: -1 }] },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-string-credits',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [{ credits: 'USAGE_CREDITS_SENTINEL' }] },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
      forbidden: 'USAGE_CREDITS_SENTINEL',
    },
    {
      name: 'usage-overflow',
      content: JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 2, usage: [{ credits: 1e308 }, { credits: 1e308 }] },
        search: zeroSearchScore(),
      }),
      error: /Invalid observations data/u,
    },
    {
      name: 'unsafe-legacy-credits',
      content: JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, credits: Number.MAX_SAFE_INTEGER + 1 },
        search: zeroSearchScore(),
      }),
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-infinite-credits',
      content: `{"route":"fast","task":"search","state":"observed","observation":{"ms":1,"requests":1,"usage":[{"credits":1e999}]},"search":${JSON.stringify(zeroSearchScore())}}\n`,
      error: /Invalid observations data/u,
      forbidden: '1e999',
    },
    {
      name: 'usage-wrong-paid',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [{ credits: 1, paid: 'USAGE_PAID_SENTINEL' }] },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
      forbidden: 'USAGE_PAID_SENTINEL',
    },
    {
      name: 'usage-null-item',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [null] },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-with-credits',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [{ credits: 1 }], credits: 2 },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-with-zero-credits',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [{ credits: 1 }], credits: 0 },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-with-paid',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [{ credits: 1 }], paid: true },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'usage-with-paid-false',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, usage: [{ credits: 1 }], paid: false },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
    },
    {
      name: 'wrong-paid',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1, credits: 1, paid: 'PAID_SENTINEL' },
        search: zeroSearchScore(),
      })}\n`,
      error: /Invalid observations data/u,
      forbidden: 'PAID_SENTINEL',
    },
    {
      name: 'invalid-evidence-index',
      content: `${JSON.stringify({
        route: 'fast',
        task: 'search',
        state: 'observed',
        observation: { ms: 1, requests: 1 },
        search: { ...zeroSearchScore(), evidenceIndex: -1 },
      })}\n`,
      error: /Invalid observations data/u,
    },
    { name: 'oversized-invalid-json', content: Buffer.alloc(1024 * 1024 + 1, 120), error: /Invalid observations JSON/u },
  ];

  for (const [index, testCase] of cases.entries()) {
    const qualityPath = join(rootDirectory, `invalid-${index}.jsonl`);
    writeFileSync(qualityPath, testCase.content);
    const outputDirectory = join(rootDirectory, `invalid-output-${index}`);
    let caught;
    try {
      await runPreview({
        cwd: repoDirectory,
        base: baseSha,
        head: headSha,
        repo: 'local/invalid',
        out: outputDirectory,
        quality: qualityPath,
        render: () => {
          throw new Error('render should not run');
        },
      });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error, `${testCase.name} should reject`);
    assert.match(caught.message, testCase.error);
    if (testCase.forbidden !== undefined) {
      assert.equal(caught.message.includes(testCase.forbidden), false, `${testCase.name} leaked raw input`);
    }
    assert.equal(existsSync(outputDirectory), false);
  }

  const missingOutput = join(rootDirectory, 'missing-output');
  await assert.rejects(
    runPreview({
      cwd: repoDirectory,
      base: baseSha,
      head: headSha,
      repo: 'local/invalid',
      out: missingOutput,
      quality: join(rootDirectory, 'missing.jsonl'),
      render: () => ({ demo: '', tour: '' }),
    }),
    /Observations file/u,
  );
  assert.equal(existsSync(missingOutput), false);

  const directoryInput = join(rootDirectory, 'directory-input');
  mkdirSync(directoryInput);
  await assert.rejects(
    runPreview({
      cwd: repoDirectory,
      base: baseSha,
      head: headSha,
      repo: 'local/invalid',
      out: join(rootDirectory, 'directory-output'),
      quality: directoryInput,
      render: () => ({ demo: '', tour: '' }),
    }),
    /regular file/u,
  );
});

test('refuses to overwrite demo tour or quality preview targets', async (testContext) => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createPreviewRepository(testContext);
  const qualityPath = join(rootDirectory, 'valid.jsonl');
  writeJsonLines(qualityPath, [{ route: 'fast', task: 'search', state: 'unsupported' }]);

  for (const filename of ['demo.html', 'tour.html', 'quality.html']) {
    const outputDirectory = join(rootDirectory, `existing-${filename}`);
    mkdirSync(outputDirectory);
    writeFileSync(join(outputDirectory, filename), `existing-${filename}`);
    await assert.rejects(
      runPreview({
        cwd: repoDirectory,
        base: baseSha,
        head: headSha,
        repo: 'local/existing',
        out: outputDirectory,
        quality: qualityPath,
        render: () => ({ demo: 'new-demo', tour: 'new-tour' }),
      }),
      /overwrite/u,
    );
    assert.deepEqual(readdirSync(outputDirectory), [filename]);
    assert.equal(readFileSync(join(outputDirectory, filename), 'utf8'), `existing-${filename}`);
  }

  const existingPreview = join(rootDirectory, 'existing-preview');
  mkdirSync(existingPreview);
  writeFileSync(join(existingPreview, 'demo.html'), 'existing-demo');
  await assert.rejects(
    runPreview({
      cwd: repoDirectory,
      base: baseSha,
      head: headSha,
      repo: 'local/existing',
      out: existingPreview,
      quality: join(rootDirectory, 'missing.jsonl'),
      render: () => ({ demo: 'new-demo', tour: 'new-tour' }),
    }),
    /overwrite/u,
  );
  assert.deepEqual(readdirSync(existingPreview), ['demo.html']);
  assert.equal(readFileSync(join(existingPreview, 'demo.html'), 'utf8'), 'existing-demo');
});

test('CLI adds quality.html only when --quality is supplied', (testContext) => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createPreviewRepository(testContext);
  const qualityPath = join(rootDirectory, 'cli-observations.jsonl');
  writeJsonLines(qualityPath, sampleQualityRows());
  const scriptPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'pr-artifacts', 'preview.ts');
  const invoke = (args) => {
    try {
      return {
        status: 0,
        stdout: execFileSync(process.execPath, [scriptPath, ...args], {
          cwd: repoDirectory,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }),
        stderr: '',
      };
    } catch (error) {
      return {
        status: error.status,
        stdout: error.stdout?.toString() ?? '',
        stderr: error.stderr?.toString() ?? '',
      };
    }
  };

  const outputDirectory = join(rootDirectory, 'cli-quality-output');
  const result = invoke([
    '--out',
    outputDirectory,
    '--base',
    baseSha,
    '--head',
    headSha,
    '--repo',
    'local/cli-quality',
    '--quality',
    qualityPath,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const outputLines = result.stdout.trimEnd().split(/\r?\n/u);
  assert.equal(outputLines.length, 2);
  assert.match(outputLines[0], /review-summary\.md$/u);
  assert.match(outputLines[1], /quality\.html$/u);
  assert.deepEqual(readdirSync(outputDirectory).sort(), ['quality.html', 'review-summary.md']);
  const html = readFileSync(join(outputDirectory, 'quality.html'), 'utf8');
  assert.ok(html.includes(baseSha));
  assert.ok(html.includes(headSha));
  assert.ok(html.includes('本地手动网络观察'));
  const summary = readFileSync(join(outputDirectory, 'review-summary.md'), 'utf8');
  assert.match(summary, /\[本地质量报告\]\(quality\.html\)/u);
  assert.match(html, /color-scheme:\s*light dark/u);
  assert.match(html, /--fg:\s*#1f2328/u);
  assert.match(html, /--fg:\s*#f0f6fc/u);
  assert.match(html, /@media \(forced-colors: active\)/u);
  assert.match(html, /default-src 'none'/u);
  assert.match(html, /href="\.\/review-summary\.md"/u);
  for (const section of ['overview', 'latency', 'search-hit', 'search-candidates', 'article', 'method']) {
    assert.ok(html.includes('href="#' + section + '-title"'));
    assert.ok(html.includes('id="' + section + '-title"'));
  }
  for (const raw of ['tech-ts-satisfies', 'BODY_SENTINEL_9f3c', 'USAGE_SECRET_SENTINEL', 'cli-observations.jsonl']) {
    assert.equal(html.includes(raw), false, `quality page leaked ${raw}`);
    assert.equal(summary.includes(raw), false, `native summary leaked ${raw}`);
  }
  assertQualityPageSafe(html, ['tech-ts-satisfies', 'BODY_SENTINEL_9f3c', 'USAGE_SECRET_SENTINEL', 'cli-observations.jsonl']);

  const missingValueOutput = join(rootDirectory, 'cli-missing-quality-value');
  const missingValue = invoke([
    '--out',
    missingValueOutput,
    '--base',
    baseSha,
    '--head',
    headSha,
    '--repo',
    'local/cli-quality',
    '--quality',
  ]);
  assert.notEqual(missingValue.status, 0);
  assert.match(missingValue.stderr, /--quality/u);
  assert.equal(existsSync(missingValueOutput), false);
});

test('本地报告单列非正文对照的请求、结果和费用，不暴露原始错误', async (testContext) => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createPreviewRepository(testContext);
  const quality = join(rootDirectory, 'controls.jsonl');
  const out = join(rootDirectory, 'controls');
  const cases = [
    { requests: 1, failure: 'invalid-response', status: 415, usage: [{ credits: 1 }] },
    { requests: 2, failure: 'transient', status: 504 },
    { requests: 1, failure: 'SECRET_RAW_FAILURE', status: 429 },
    { requests: 0, failure: 'auth' },
  ];
  writeJsonLines(
    quality,
    cases.map((item) => ({
      route: 'fast',
      task: 'fetch',
      category: 'unsupported',
      id: 'PRIVATE_FILE',
      state: 'failed',
      observation: { ms: 24, services: ['SECRET_SERVICE'], ...item },
    })),
  );
  await runPreview({ cwd: repoDirectory, repo: 'local/preview', out, quality, base: baseSha, head: headSha });
  const html = readFileSync(join(out, 'quality.html'), 'utf8');
  assertQualityPageSafe(html, ['SECRET_RAW_FAILURE', 'SECRET_SERVICE', 'PRIVATE_FILE']);
  assert.ok(html.includes('href="#control-title"'));
  const rows = qualityTableRows(html, 'control').map((row) => row.cells);
  assert.deepEqual(
    rows.map((row) => row[3]),
    ['1', '2', '1', '0'],
  );
  assert.deepEqual(
    rows.map((row) => row[4]),
    ['拒绝', '超时或上游失败（不算拒绝）', '失败（非拒绝）', '未出网/暂停'],
  );
  assert.match(rows[0][5], /HTTP 415/u);
  assert.match(rows[0][6], /1 credits/u);
  assert.equal(qualityTableRows(html, 'article').length, 0);
});

test('local quality reads every UTF-8 record past 1 MiB including the last line without a newline', async (testContext) => {
  const { rootDirectory, repoDirectory, baseSha, headSha } = createPreviewRepository(testContext);
  const quality = join(rootDirectory, 'large.jsonl');
  const first = JSON.stringify({
    route: 'auto',
    task: 'search',
    state: 'unavailable',
    id: '起始',
    private: 'OBS_LARGE_SENTINEL' + '页😀'.repeat(16384),
  });
  const last = JSON.stringify({
    route: 'fast',
    task: 'search',
    state: 'observed',
    observation: { ms: 7, requests: 1 },
    search: zeroSearchScore(),
  });
  const content = (first + '\r\n').repeat(15) + last;
  assert.ok(Buffer.byteLength(content) > 1024 * 1024);
  writeFileSync(quality, content);
  const options = { cwd: repoDirectory, repo: 'local/quality', base: baseSha, head: headSha, quality };
  const out = join(rootDirectory, 'large-success');
  await runPreview({ ...options, out });
  const html = readFileSync(join(out, 'quality.html'), 'utf8');
  assert.ok(html.includes('16 条记录 · 2 个路由 · 1 类任务'));
  assert.ok(qualityRowCells(html, 'overview', 'fast', 'search').includes('1'));
  assert.ok(!html.includes('OBS_LARGE_SENTINEL'));
  const bad = join(rootDirectory, 'large-failure');
  writeFileSync(quality, Buffer.concat([Buffer.from(content + '\n'), Buffer.from([0xf0, 0x9f])]));
  await assert.rejects(runPreview({ ...options, out: bad }), /Invalid observations JSON/u);
  assert.ok(!existsSync(bad) || readdirSync(bad).length === 0);
});
