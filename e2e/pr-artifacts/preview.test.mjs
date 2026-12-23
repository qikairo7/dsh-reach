import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { collectPreviewInput, main, runPreview, writeNativePreviews } from '../../scripts/pr-artifacts/preview.mjs';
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
  assert.match(readFileSync(join(outputDirectory, 'behavior-diff-10.html'), 'utf8'), /第 10 \/ 10 卷/u);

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
  const scriptPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'pr-artifacts', 'preview.mjs');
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
