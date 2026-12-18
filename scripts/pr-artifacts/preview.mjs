import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_FILES = 100;
const MAX_PATCH_CHARS = 3000;
const MAX_TOTAL_PATCH_CHARS = 60000;
const GIT_OUTPUT_LIMIT = 16 * 1024 * 1024;
const PATCH_OUTPUT_LIMIT = 1024 * 1024;

function git(cwd, args, maxBuffer = GIT_OUTPUT_LIMIT, allowBufferOverflow = false) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      maxBuffer,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (allowBufferOverflow && error?.code === 'ENOBUFS') return '';
    throw error;
  }
}

function resolveCommit(cwd, revision) {
  const sha = git(cwd, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]).trim();
  if (!/^[0-9a-f]{40}$/u.test(sha)) throw new Error(`Git did not resolve ${revision} to a full commit SHA`);
  return sha;
}

function parseRepository(value) {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u.exec(value);
  if (!match || match[1] === '.' || match[1] === '..' || match[2] === '.' || match[2] === '..') {
    throw new Error('--repo must be an owner/name GitHub repository');
  }
  return `${match[1]}/${match[2]}`;
}

function repositoryFromOrigin(cwd, explicitRepo) {
  if (explicitRepo !== undefined) return parseRepository(explicitRepo);
  let origin;
  try {
    origin = git(cwd, ['remote', 'get-url', 'origin']).trim();
  } catch {
    throw new Error('Git origin could not be read; pass --repo owner/name');
  }
  const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/u.exec(origin);
  if (!match) throw new Error('Git origin is not a GitHub repository; pass --repo owner/name');
  return parseRepository(`${match[1]}/${match[2]}`);
}

function parseNullRecords(value) {
  if (value === '') return [];
  if (!value.endsWith('\0')) throw new Error('Git returned an incomplete NUL-delimited diff');
  return value.slice(0, -1).split('\0');
}

function parseNameStatus(value) {
  const records = parseNullRecords(value);
  const changes = [];
  for (let index = 0; index < records.length;) {
    const rawStatus = records[index++];
    const code = rawStatus[0];
    if (!code) throw new Error('Git returned an empty name-status record');
    if (code === 'R' || code === 'C') {
      const previous = records[index++];
      const filename = records[index++];
      if (previous === undefined || filename === undefined) throw new Error('Git returned an incomplete rename record');
      changes.push({ filename, previous, code });
    } else {
      const filename = records[index++];
      if (filename === undefined) throw new Error('Git returned an incomplete name-status record');
      changes.push({ filename, code });
    }
  }
  return changes;
}

function parseNumstat(value) {
  const counts = new Map();
  let offset = 0;
  while (offset < value.length) {
    const additionsEnd = value.indexOf('\t', offset);
    const deletionsEnd = additionsEnd < 0 ? -1 : value.indexOf('\t', additionsEnd + 1);
    if (additionsEnd < 0 || deletionsEnd < 0) throw new Error('Git returned an incomplete numstat record');
    const additions = value.slice(offset, additionsEnd);
    const deletions = value.slice(additionsEnd + 1, deletionsEnd);
    const filenameStart = deletionsEnd + 1;
    let filename;
    if (value[filenameStart] === '\0') {
      const previousEnd = value.indexOf('\0', filenameStart + 1);
      const filenameEnd = previousEnd < 0 ? -1 : value.indexOf('\0', previousEnd + 1);
      if (filenameEnd < 0) throw new Error('Git returned an incomplete renamed numstat record');
      filename = value.slice(previousEnd + 1, filenameEnd);
      offset = filenameEnd + 1;
    } else {
      const filenameEnd = value.indexOf('\0', filenameStart);
      if (filenameEnd < 0) throw new Error('Git returned an incomplete numstat record');
      filename = value.slice(filenameStart, filenameEnd);
      offset = filenameEnd + 1;
    }
    if (!filename || counts.has(filename)) throw new Error('Git returned an invalid or duplicate numstat filename');
    counts.set(filename, {
      additions: additions === '-' ? 0 : Number.parseInt(additions, 10),
      deletions: deletions === '-' ? 0 : Number.parseInt(deletions, 10),
    });
  }
  return counts;
}

function statusFor(code) {
  const statuses = new Map([
    ['A', 'added'],
    ['D', 'removed'],
    ['M', 'modified'],
    ['R', 'renamed'],
    ['C', 'copied'],
    ['T', 'changed'],
  ]);
  const status = statuses.get(code);
  if (!status) throw new Error(`Unsupported Git file status ${code}`);
  return status;
}

function patchFor(cwd, base, sha, change) {
  const paths = change.previous === undefined ? [change.filename] : [change.previous, change.filename];
  const diff = git(
    cwd,
    ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-color', '--no-textconv', '--unified=3', '-M', base, sha, '--', ...paths],
    PATCH_OUTPUT_LIMIT,
    true,
  );
  const hunk = diff.search(/^@@ /mu);
  if (hunk < 0) return undefined;
  return diff.slice(hunk);
}

function patchPriority(filename) {
  if (/^src\/settings\./u.test(filename)) return 0;
  if (/^src\/(?:http|host)\./u.test(filename) || filename.startsWith('src/providers/')) return 1;
  if (/(?:network|proxy|dns|quota|budget|cache)/iu.test(filename)) return 2;
  return 3;
}

export function collectPreviewInput({ cwd = process.cwd(), base = 'origin/main', head = 'HEAD', repo } = {}) {
  const workingDirectory = resolve(cwd);
  const baseSha = resolveCommit(workingDirectory, base);
  const headSha = resolveCommit(workingDirectory, head);
  const repository = repositoryFromOrigin(workingDirectory, repo);
  const changes = parseNameStatus(git(workingDirectory, ['diff', '--name-status', '-z', '-M', baseSha, headSha, '--']));
  const counts = parseNumstat(git(workingDirectory, ['diff', '--numstat', '-z', '-M', baseSha, headSha, '--']));
  if (changes.length !== counts.size || changes.some((change) => !counts.has(change.filename))) {
    throw new Error('Git name-status and numstat results do not describe the same files');
  }

  const selectedChanges = changes.slice(0, MAX_FILES);
  const patches = new Map();
  let remainingPatchChars = MAX_TOTAL_PATCH_CHARS;
  const orderedChanges = selectedChanges
    .map((change, index) => ({ change, index }))
    .sort((left, right) => patchPriority(left.change.filename) - patchPriority(right.change.filename) || left.index - right.index);
  for (const { change } of orderedChanges) {
    if (remainingPatchChars <= 0) break;
    const patch = patchFor(workingDirectory, baseSha, headSha, change);
    if (patch !== undefined) {
      const kept = patch.slice(0, Math.min(MAX_PATCH_CHARS, remainingPatchChars));
      patches.set(change.filename, kept);
      remainingPatchChars -= kept.length;
    }
  }
  const files = selectedChanges.map((change) => {
    const count = counts.get(change.filename);
    const file = {
      filename: change.filename,
      status: statusFor(change.code),
      additions: count.additions,
      deletions: count.deletions,
    };
    if (change.previous !== undefined) file.previous_filename = change.previous;
    const patch = patches.get(change.filename);
    if (patch !== undefined) file.patch = patch;
    return file;
  });

  return {
    repo: repository,
    number: 0,
    sha: headSha,
    base: baseSha,
    files,
    total: changes.length,
    runId: 0,
    attempt: 0,
  };
}

function checkOutputDirectory(outputDirectory, filenames = []) {
  if (!existsSync(outputDirectory)) return;
  if (!statSync(outputDirectory).isDirectory()) throw new Error('Output path must be a directory');
  if (filenames.some((filename) => existsSync(join(outputDirectory, filename)))) {
    throw new Error('Refusing to overwrite demo.html or tour.html');
  }
}

function writePreviews(outputDirectory, demo, tour) {
  if (typeof demo !== 'string' || typeof tour !== 'string') throw new Error('Renderer must return demo and tour HTML strings');
  const filenames = ['demo.html', 'tour.html'];
  checkOutputDirectory(outputDirectory, filenames);
  mkdirSync(outputDirectory, { recursive: true });
  const demoPath = join(outputDirectory, 'demo.html');
  const tourPath = join(outputDirectory, 'tour.html');
  const suffix = `.tmp-${process.pid}-${Date.now()}`;
  const temporaryDemo = join(dirname(demoPath), `.demo.html${suffix}`);
  const temporaryTour = join(dirname(tourPath), `.tour.html${suffix}`);
  try {
    writeFileSync(temporaryDemo, demo, { flag: 'wx' });
    writeFileSync(temporaryTour, tour, { flag: 'wx' });
    checkOutputDirectory(outputDirectory, filenames);
    renameSync(temporaryDemo, demoPath);
    renameSync(temporaryTour, tourPath);
  } catch (error) {
    rmSync(temporaryDemo, { force: true });
    rmSync(temporaryTour, { force: true });
    throw error;
  }
  return { demoPath, tourPath };
}

async function defaultRenderer(input) {
  const { render } = await import('./render.mjs');
  if (typeof render !== 'function') throw new Error('scripts/pr-artifacts/render.mjs does not export render');
  return render(input);
}

export async function runPreview({ cwd = process.cwd(), base = 'origin/main', head = 'HEAD', repo, out, render = defaultRenderer } = {}) {
  if (!out) throw new Error('--out <directory> is required');
  const outputDirectory = isAbsolute(out) ? resolve(out) : resolve(cwd, out);
  checkOutputDirectory(outputDirectory, ['demo.html', 'tour.html']);
  const input = collectPreviewInput({ cwd, base, head, repo });
  const output = await render(input);
  const paths = writePreviews(outputDirectory, output?.demo, output?.tour);
  return { ...paths, input };
}

function parseArguments(args) {
  const options = {};
  const names = new Map([
    ['--out', 'out'],
    ['--base', 'base'],
    ['--head', 'head'],
    ['--repo', 'repo'],
  ]);
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const name = names.get(argument);
    if (!name) throw new Error(`Unknown option ${argument}`);
    if (Object.hasOwn(options, name)) throw new Error(`Duplicate option ${argument}`);
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${argument}`);
    options[name] = value;
    index += 1;
  }
  if (!options.out) throw new Error('--out <directory> is required');
  return options;
}

export async function main(args, options = {}) {
  return runPreview({ ...parseArguments(args), ...options });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2))
    .then(({ demoPath, tourPath }) => {
      process.stdout.write(`demo: ${demoPath}\ntour: ${tourPath}\n`);
    })
    .catch((error) => {
      process.stderr.write(`preview: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
