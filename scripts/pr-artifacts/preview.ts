import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadQualityObservations, renderQualityPage } from './quality.ts';
import type { ChangedFile, Overlap, ReadApi, Snapshot } from './native-model.ts';
import type { PageKey } from './native-volumes.ts';

const COMMAND_OUTPUT_LIMIT = 1024 * 1024;
const PNG_OUTPUT_LIMIT = 100 * 1024 * 1024;
const CHUNK_SIZE = 64 * 1024;
type PreviewKey = PageKey | 'summary';
const ARTIFACTS = new Map<PreviewKey, string>([
  ['summary', 'review-summary.md'],
  ['visual', 'visual-diff.html'],
  ['behavior', 'behavior-diff.html'],
  ['tour', 'code-tour.html'],
  ['collision', 'pr-collision-detector.html'],
]);
const PART_PATTERN =
  /^(?:(?:visual-diff|behavior-diff|code-tour|pr-collision-detector)-(?:[2-9]\d*|1\d+)\.html|review-summary-(?:[2-9]\d*|1\d+)\.md)$/u;

type GitChange = {
  filename: string;
  previous?: string;
  code: string;
};

type FileCounts = {
  additions: number;
  deletions: number;
};

type PreviewInput = Pick<Snapshot, 'repo' | 'number' | 'sha' | 'base' | 'files' | 'total' | 'runId' | 'attempt'>;
type PreviewSnapshot = PreviewInput & Partial<Pick<Snapshot, 'title' | 'body' | 'target' | 'checks' | 'conclusion' | 'local'>>;
type NativeOutput = ReturnType<(typeof import('./native.ts'))['render']>;

type PreviewResult = {
  readonly input: PreviewSnapshot;
  readonly qualityPath?: string;
  readonly [key: string]: string | PreviewSnapshot | undefined;
};

type LegacyOutput = {
  demo: string;
  tour: string;
};

type LegacyRenderer = (input: PreviewInput) => LegacyOutput | Promise<LegacyOutput>;

type CollectPreviewInputOptions = {
  cwd?: string;
  base?: string;
  head?: string;
  repo?: string;
  deferPatches?: boolean;
};

type RunPreviewOptions = CollectPreviewInputOptions & {
  out?: string;
  body?: string;
  quality?: string;
  peers?: Overlap[];
  render?: LegacyRenderer;
};

type PreviewArguments = {
  out?: string;
  base?: string;
  head?: string;
  repo?: string;
  body?: string;
  quality?: string;
};

type OutputFile = {
  key: string;
  filename: string;
  content: string;
};

function git(cwd: string, args: readonly string[], maxBuffer = COMMAND_OUTPUT_LIMIT, overflowMessage = 'Git output exceeds 1 MiB'): string {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      maxBuffer,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOBUFS') throw new Error(overflowMessage);
    throw error;
  }
}

function withGitOutput(cwd: string, args: readonly string[], consume: (chunk: Buffer) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-reach-preview-'));
  const stdoutPath = join(directory, 'stdout');
  const stderrPath = join(directory, 'stderr');
  const stdoutDescriptor = openSync(stdoutPath, 'wx');
  const stderrDescriptor = openSync(stderrPath, 'wx');
  let result: SpawnSyncReturns<Buffer>;
  try {
    result = spawnSync('git', ['-C', cwd, ...args], {
      stdio: ['ignore', stdoutDescriptor, stderrDescriptor],
    });
  } finally {
    closeSync(stdoutDescriptor);
    closeSync(stderrDescriptor);
  }
  try {
    if (result.error) throw result.error;
    if (result.status !== 0) {
      const stderr = readFileSync(stderrPath, 'utf8');
      throw new Error(`Git ${args[0]} failed (${result.status ?? result.signal}): ${stderr.trim()}`);
    }
    const descriptor = openSync(stdoutPath, 'r');
    try {
      const chunk = Buffer.allocUnsafe(CHUNK_SIZE);
      for (;;) {
        const bytesRead = readSync(descriptor, chunk, 0, chunk.length, null);
        if (bytesRead === 0) break;
        consume(chunk.subarray(0, bytesRead));
      }
    } finally {
      closeSync(descriptor);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function readGitText(cwd: string, args: readonly string[]): string {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  let text = '';
  withGitOutput(cwd, args, (chunk) => {
    text += decoder.decode(chunk, { stream: true });
  });
  return text + decoder.decode();
}

function readNulRecords(cwd: string, args: readonly string[]): string[] {
  const records: string[] = [];
  let pending = Buffer.alloc(0);
  withGitOutput(cwd, args, (chunk) => {
    const data = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    let start = 0;
    for (;;) {
      const end = data.indexOf(0, start);
      if (end < 0) break;
      records.push(data.subarray(start, end).toString('utf8'));
      start = end + 1;
    }
    pending = Buffer.from(data.subarray(start));
  });
  if (pending.length > 0) throw new Error('Git returned an incomplete NUL-delimited diff');
  return records;
}

function gitBlob(cwd: string, object: string): Buffer {
  const size = Number(git(cwd, ['cat-file', '-s', object], 1024 * 1024, 'Git object size exceeds 1 MiB').trim());
  if (!Number.isSafeInteger(size) || size < 0 || size > PNG_OUTPUT_LIMIT) {
    throw new Error('Local image exceeds the 100 MiB repository PNG limit');
  }
  return execFileSync('git', ['-C', cwd, 'cat-file', 'blob', object], {
    maxBuffer: size + 1,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function resolveCommit(cwd: string, revision: string): string {
  const sha = git(cwd, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]).trim();
  if (!/^[0-9a-f]{40}$/u.test(sha)) throw new Error(`Git did not resolve ${revision} to a full commit SHA`);
  return sha;
}

function parseRepository(value: string): string {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u.exec(value);
  if (!match || match[1] === '.' || match[1] === '..' || match[2] === '.' || match[2] === '..') {
    throw new Error('--repo must be an owner/name GitHub repository');
  }
  return `${match[1]}/${match[2]}`;
}

function repositoryFromOrigin(cwd: string, explicitRepo: string | undefined): string {
  if (explicitRepo !== undefined) return parseRepository(explicitRepo);
  let origin: string;
  try {
    origin = git(cwd, ['remote', 'get-url', 'origin']).trim();
  } catch {
    throw new Error('Git origin could not be read; pass --repo owner/name');
  }
  const match = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/u.exec(origin);
  if (!match) throw new Error('Git origin is not a GitHub repository; pass --repo owner/name');
  return parseRepository(`${match[1]}/${match[2]}`);
}

function parseNameStatus(records: readonly string[]): GitChange[] {
  const changes: GitChange[] = [];
  let index = 0;
  while (index < records.length) {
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

function parseNumstat(records: readonly string[]): Map<string, FileCounts> {
  const counts = new Map<string, FileCounts>();
  let index = 0;
  while (index < records.length) {
    const header = records[index++];
    const additionsEnd = header.indexOf('\t');
    const deletionsEnd = additionsEnd < 0 ? -1 : header.indexOf('\t', additionsEnd + 1);
    if (additionsEnd < 0 || deletionsEnd < 0) throw new Error('Git returned an incomplete numstat record');
    const additions = header.slice(0, additionsEnd);
    const deletions = header.slice(additionsEnd + 1, deletionsEnd);
    const filenamePart = header.slice(deletionsEnd + 1);
    let filename: string;
    if (filenamePart === '') {
      const previous = records[index++];
      filename = records[index++];
      if (previous === undefined || filename === undefined) throw new Error('Git returned an incomplete renamed numstat record');
    } else {
      filename = filenamePart;
    }
    if (!filename || counts.has(filename)) throw new Error('Git returned an invalid or duplicate numstat filename');
    counts.set(filename, {
      additions: additions === '-' ? 0 : Number.parseInt(additions, 10),
      deletions: deletions === '-' ? 0 : Number.parseInt(deletions, 10),
    });
  }
  return counts;
}

function statusFor(code: string): string {
  const statuses = new Map<string, string>([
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

function patchFor(cwd: string, base: string, sha: string, change: GitChange): string | undefined {
  const paths = change.previous === undefined ? [change.filename] : [change.previous, change.filename];
  const diff = readGitText(cwd, [
    '--literal-pathspecs',
    'diff',
    '--no-ext-diff',
    '--no-color',
    '--no-textconv',
    '--unified=3',
    '-M',
    base,
    sha,
    '--',
    ...paths,
  ]);
  const hunk = diff.search(/^@@ /mu);
  if (hunk < 0) return undefined;
  return diff.slice(hunk);
}

export function collectPreviewInput({
  cwd = process.cwd(),
  base = 'origin/main',
  head = 'HEAD',
  repo,
  deferPatches = false,
}: CollectPreviewInputOptions = {}): PreviewInput {
  const workingDirectory = resolve(cwd);
  const baseSha = resolveCommit(workingDirectory, base);
  const headSha = resolveCommit(workingDirectory, head);
  const repository = repositoryFromOrigin(workingDirectory, repo);
  const changes = parseNameStatus(readNulRecords(workingDirectory, ['diff', '--name-status', '-z', '-M', baseSha, headSha, '--']));
  const counts = parseNumstat(readNulRecords(workingDirectory, ['diff', '--numstat', '-z', '-M', baseSha, headSha, '--']));
  if (changes.length !== counts.size || changes.some((change) => !counts.has(change.filename))) {
    throw new Error('Git name-status and numstat results do not describe the same files');
  }

  const files = changes.map((change) => {
    const count = counts.get(change.filename);
    if (count === undefined) throw new Error('Git name-status and numstat results do not describe the same files');
    const file: ChangedFile = {
      filename: change.filename,
      status: statusFor(change.code),
      additions: count.additions,
      deletions: count.deletions,
    };
    if (change.previous !== undefined) file.previous_filename = change.previous;
    if (deferPatches) {
      let patch: string | undefined;
      let loaded = false;
      Object.defineProperty(file, 'patch', {
        enumerable: true,
        configurable: true,
        get() {
          if (!loaded) {
            patch = patchFor(workingDirectory, baseSha, headSha, change);
            loaded = true;
          }
          return patch;
        },
      });
    } else {
      const patch = patchFor(workingDirectory, baseSha, headSha, change);
      if (patch !== undefined) file.patch = patch;
    }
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

function checkOutputDirectory(outputDirectory: string, filenames: readonly string[] = []): void {
  if (!existsSync(outputDirectory)) return;
  if (!statSync(outputDirectory).isDirectory()) throw new Error('Output path must be a directory');
  if (filenames.some((filename) => existsSync(join(outputDirectory, filename)))) {
    throw new Error('Refusing to overwrite existing preview files');
  }
}

function checkPartPaths(outputDirectory: string): void {
  if (!existsSync(outputDirectory)) return;
  if (!statSync(outputDirectory).isDirectory()) throw new Error('Output path must be a directory');
  if (readdirSync(outputDirectory).some((filename) => PART_PATTERN.test(filename))) {
    throw new Error('Refusing to overwrite existing preview parts');
  }
}

function outputPath(cwd: string, out: string | undefined): string {
  if (!out) throw new Error('--out <directory> is required');
  const outputDirectory = isAbsolute(out) ? resolve(out) : resolve(cwd, out);
  const root = resolve(cwd);
  if (outputDirectory === root || root.startsWith(`${outputDirectory}${process.platform === 'win32' ? '\\' : '/'}`)) {
    throw new Error('Refusing unsafe output directory');
  }
  return outputDirectory;
}

function writeFiles(outputDirectory: string, outputs: readonly OutputFile[], filenames: readonly string[]): Record<string, string> {
  checkOutputDirectory(outputDirectory, filenames);
  mkdirSync(outputDirectory, { recursive: true });
  const suffix = `.tmp-${process.pid}-${Date.now()}`;
  const temporary = outputs.map(({ filename }) => join(outputDirectory, `.${filename}${suffix}`));
  const created: string[] = [];
  const paths: Record<string, string> = {};
  try {
    for (let index = 0; index < outputs.length; index += 1) {
      writeFileSync(temporary[index], outputs[index].content, { flag: 'wx' });
    }
    checkOutputDirectory(outputDirectory, filenames);
    for (let index = 0; index < outputs.length; index += 1) {
      const { key, filename } = outputs[index];
      const path = join(outputDirectory, filename);
      renameSync(temporary[index], path);
      created.push(path);
      paths[`${key}Path`] = path;
    }
    return paths;
  } catch (error) {
    for (const path of temporary) rmSync(path, { force: true });
    for (const path of created) rmSync(path, { force: true });
    throw error;
  }
}

function writeLegacyPreviews(outputDirectory: string, output: LegacyOutput, qualityHtml?: string): Record<string, string> {
  const outputs: OutputFile[] = [
    { key: 'demo', filename: 'demo.html', content: output.demo },
    { key: 'tour', filename: 'tour.html', content: output.tour },
  ];
  const filenames = ['demo.html', 'tour.html'];
  if (qualityHtml !== undefined) {
    outputs.push({ key: 'quality', filename: 'quality.html', content: qualityHtml });
    filenames.push('quality.html');
  }
  return writeFiles(outputDirectory, outputs, filenames);
}

export function writeNativePreviews(
  outputDirectory: string,
  output: NativeOutput,
  input: PreviewInput,
  qualityHtml?: string,
): Record<string, string> {
  if (typeof input?.base !== 'string' || typeof input.sha !== 'string') throw new Error('Invalid preview revisions');
  if (!output || !Array.isArray(output.parts ?? []) || !Array.isArray(output.supplements ?? [])) {
    throw new Error('Invalid preview volume list');
  }
  const outputs: OutputFile[] = [];
  const nextIndex = new Map<string, number>();
  const add = (key: PreviewKey, index: number, content: unknown) => {
    const filename = ARTIFACTS.get(key);
    const expected = nextIndex.get(key) ?? 1;
    if (!filename || typeof content !== 'string' || index !== expected) {
      throw new Error(`Invalid preview volume for ${key}, expected ${expected}`);
    }
    const summary = key === 'summary';
    const valid = summary
      ? content.startsWith('# Review Summary\n') && content.includes(`- 基线 ${input.base} → 提交 ${input.sha}`)
      : content.startsWith('<!doctype html>') &&
        content.includes(`<meta name="dsh-run" content="${input.runId}:${input.attempt}">`) &&
        content.includes(`<meta name="dsh-head" content="${input.sha}">`) &&
        content.includes(`<meta name="dsh-base" content="${input.base}">`);
    if (!valid) throw new Error(`Invalid preview metadata for ${key} ${index}`);
    const name = index === 1 ? filename : filename.replace('.', '-' + index + '.');
    const body = summary && index === 1 && qualityHtml !== undefined ? content + '\n\n[本地质量报告](quality.html)\n' : content;
    outputs.push({ key: index === 1 ? key : key + index, filename: name, content: body });
    nextIndex.set(key, index + 1);
  };
  for (const key of ARTIFACTS.keys()) {
    const content = output[key];
    if (key === 'summary' || content !== undefined) add(key, 1, content);
  }
  for (const part of output.supplements ?? []) {
    if (!part) throw new Error('Invalid preview summary volume');
    add('summary', part.index, part.body);
  }
  for (const part of output.parts ?? []) {
    if (!part || !nextIndex.has(part.key) || String(part.key) === 'summary') throw new Error('Invalid preview part without an HTML report');
    add(part.key, part.index, part.body);
  }
  if (qualityHtml !== undefined) outputs.push({ key: 'quality', filename: 'quality.html', content: qualityHtml });
  return writeFiles(
    outputDirectory,
    outputs,
    outputs.map(({ filename }) => filename),
  );
}

async function defaultRenderer(input: Snapshot, read: ReadApi, wait: () => boolean, peers: Overlap[]): Promise<NativeOutput> {
  const { render } = await import('./native.ts');
  if (typeof render !== 'function') throw new Error('scripts/pr-artifacts/native.ts does not export render');
  return render(input, read, wait, peers);
}

function localRead(cwd: string, input: PreviewInput): ReadApi {
  const paths = new Set(input.files.map((file) => file.filename));
  return (request) => {
    const match = /^contents\/(assets\/(?:acceptance\/[\w-]+|settings-overview)\.png)\?ref=([0-9a-f]{40})$/u.exec(request);
    if (!match || match[2] !== input.sha || !paths.has(match[1])) throw new Error('Local preview only reads candidate PNG blobs');
    const data = gitBlob(cwd, `${match[2]}:${match[1]}`);
    return {
      type: 'file',
      encoding: 'base64',
      content: data.toString('base64'),
      size: data.length,
      path: match[1],
    };
  };
}

export async function runPreview({
  cwd = process.cwd(),
  base = 'origin/main',
  head = 'HEAD',
  repo,
  out,
  body,
  quality,
  peers,
  render,
}: RunPreviewOptions = {}): Promise<PreviewResult> {
  const outputDirectory = outputPath(cwd, out);
  const legacy = render !== undefined;
  const qualityFiles = quality === undefined ? [] : ['quality.html'];
  checkOutputDirectory(outputDirectory, legacy ? ['demo.html', 'tour.html', ...qualityFiles] : [...ARTIFACTS.values(), ...qualityFiles]);
  if (!legacy) checkPartPaths(outputDirectory);
  const qualityData =
    quality === undefined ? undefined : loadQualityObservations(isAbsolute(quality) ? resolve(quality) : resolve(cwd, quality));
  const input = collectPreviewInput({ cwd, base, head, repo, deferPatches: !legacy });
  const qualityHtml = qualityData === undefined ? undefined : renderQualityPage({ base: input.base, head: input.sha, data: qualityData });
  if (legacy) {
    const paths = writeLegacyPreviews(outputDirectory, await render(input), qualityHtml);
    const result: PreviewResult = { ...paths, input };
    return result;
  }
  const snapshot: Snapshot = {
    ...input,
    title: '本地变更预览',
    body: body === undefined ? '' : readFileSync(isAbsolute(body) ? body : resolve(cwd, body), 'utf8'),
    target: 'main',
    checks: '',
    conclusion: '',
    local: true,
  };
  const output = await defaultRenderer(snapshot, localRead(cwd, input), () => false, peers ?? []);
  const paths = writeNativePreviews(outputDirectory, output, snapshot, qualityHtml);
  const result: PreviewResult = { ...paths, input: snapshot };
  return result;
}

function parseArguments(args: readonly string[]): PreviewArguments {
  const options: PreviewArguments = {};
  const names = new Map<string, keyof PreviewArguments>([
    ['--out', 'out'],
    ['--base', 'base'],
    ['--head', 'head'],
    ['--repo', 'repo'],
    ['--body', 'body'],
    ['--quality', 'quality'],
  ]);
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const name = names.get(argument);
    if (!name) throw new Error(`Unknown option ${argument}`);
    if (Object.hasOwn(options, name)) throw new Error(`Duplicate option ${argument}`);
    const value: string | undefined = args[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${argument}`);
    options[name] = value;
    index += 1;
  }
  if (!options.out) throw new Error('--out <directory> is required');
  return options;
}

export async function main(args: readonly string[], options: RunPreviewOptions = {}): Promise<PreviewResult> {
  return runPreview({ ...parseArguments(args), ...options });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2))
    .then((paths) => {
      process.stdout.write(
        `${Object.values(paths)
          .filter((value) => typeof value === 'string')
          .join('\n')}\n`,
      );
    })
    .catch((error: unknown) => {
      process.stderr.write(`preview: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
