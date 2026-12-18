import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { collectPreviewInput, main, runPreview } from '../../scripts/pr-artifacts/preview.mjs';
import { render } from '../../scripts/pr-artifacts/render.mjs';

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

test('reserves preview patch budget so later settings changes reach the network scenario', (testContext) => {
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
  assert.ok(input.files.reduce((sum, file) => sum + (file.patch?.length ?? 0), 0) <= 60000);

  const data = extractRenderData(render(input).demo);
  assert.ok(data.network);
  assert.ok(data.network.evidence.includes('src/settings.ts'));
  assert.ok(data.items.find((item) => item.filename === 'src/settings.ts').patchChars > 0);
});

test('caps files, each patch, and total patch characters while preserving changed_files', (testContext) => {
  const { repoDirectory } = initRepository(testContext);
  writeRepositoryFile(repoDirectory, 'seed.txt', 'seed\n');
  const baseSha = commitAll(repoDirectory, 'base');
  const longContent = `${'a'.repeat(4500)}\n`;
  for (let index = 0; index < 105; index += 1) {
    const filename = `file-${String(index).padStart(3, '0')}.txt`;
    writeRepositoryFile(repoDirectory, filename, index < 25 ? longContent : `short ${index}\n`);
  }
  const headSha = commitAll(repoDirectory, 'many files');

  const input = collectPreviewInput({ cwd: repoDirectory, base: baseSha, head: headSha, repo: 'local/limits' });
  assert.equal(input.total, 105);
  assert.equal(input.files.length, 100);
  assert.equal(input.files[0].filename, 'file-000.txt');
  assert.equal(input.files[99].filename, 'file-099.txt');
  assert.equal(
    input.files.some((file) => file.filename === 'file-104.txt'),
    false,
  );
  assert.equal(
    input.files.every((file) => file.status === 'added' && file.additions === 1 && file.deletions === 0),
    true,
  );

  const patchLengths = input.files.map((file) => (typeof file.patch === 'string' ? file.patch.length : 0));
  assert.equal(input.files[0].patch.length, 3000);
  assert.match(input.files[0].patch, /^@@ /u);
  assert.equal(Math.max(...patchLengths), 3000);
  assert.equal(
    patchLengths.reduce((total, length) => total + length, 0),
    60000,
  );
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
  writeFileSync(join(outputDirectory, 'tour.html'), 'existing-tour');
  const existing = invoke(['--out', outputDirectory, '--base', baseSha, '--head', headSha, '--repo', 'local/cli']);
  assert.notEqual(existing.status, 0);
  assert.match(existing.stderr, /overwrite/u);
  assert.equal(readFileSync(join(outputDirectory, 'tour.html'), 'utf8'), 'existing-tour');
  assert.equal(existsSync(join(outputDirectory, 'demo.html')), false);
});
