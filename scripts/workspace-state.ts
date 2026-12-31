import { execFileSync } from 'node:child_process';
import { createHash, type Hash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, openSync, readSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const RECURSIVE_IGNORED = new Set(['.git', 'node_modules']);
const ROOT_GENERATED = new Set([
  '.e2e',
  '.codegraph',
  '.codex',
  '.serena',
  '.local',
  'dist',
  'coverage',
  'playwright-report',
  'test-results',
  'tmp',
  'logs',
  '.pnpm-store',
  'pack',
]);
const ROOT_IGNORED_INPUTS = ['.env', '.env.e2e.local'];
const INPUT_TREES = ['.ael', '.github', 'assets', 'config', 'docs', 'locale', 'scripts', 'src', 'tests'];
const INPUT_CACHE = '.ael/.gen';

interface WorkspaceEntry {
  name: string;
  full: string;
  kind: 'directory' | 'symlink' | 'file';
}

function isInputCache(name: string): boolean {
  return name === INPUT_CACHE || name.startsWith(INPUT_CACHE + '/');
}

function rejectRootInputSymlink(root: string, name: string): void {
  try {
    if (lstatSync(join(root, name)).isSymbolicLink()) throw new Error('Root configuration input must not be a symlink: ' + name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function exclusionsAt(cwd: string, root: string, outputs: readonly string[]): string[] {
  const canonical = (value: string) => (process.platform === 'win32' ? value.toLowerCase() : value);
  return outputs.flatMap((output) => {
    const resolved = resolve(cwd, output);
    const path = relative(root, resolved).replaceAll('\\', '/');
    if (path === '' || path === '.' || path.startsWith('../') || isAbsolute(path)) {
      if (path === '' || path === '.') throw new Error('Cannot exclude the workspace root');
      return [];
    }
    return [canonical(path.replace(/\/+$/u, ''))];
  });
}

function excluded(path: string, outputs: readonly string[]): boolean {
  const canonical = (process.platform === 'win32' ? path.toLowerCase() : path).replaceAll('\\', '/');
  return outputs.some((output) => canonical === output || canonical.startsWith(output + '/'));
}

function hashFile(hash: Hash, file: string, expectedSize: number, name: string): void {
  const descriptor = openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let total = 0;
  try {
    for (;;) {
      const count = readSync(descriptor, buffer, 0, buffer.length, null);
      if (count === 0) break;
      hash.update(buffer.subarray(0, count));
      total += count;
    }
  } finally {
    closeSync(descriptor);
  }
  if (total !== expectedSize) throw new Error('Workspace input changed while reading: ' + name);
}

function hashLinkedTarget(
  hash: Hash,
  root: string,
  full: string,
  outputs: readonly string[],
  format: 'git' | 'plain',
  visited: Set<string>,
): void {
  const field = (value: string) => {
    if (format === 'git') {
      const bytes = Buffer.from(value, 'utf8');
      const length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(bytes.length));
      hash.update(length);
      hash.update(bytes);
    } else hash.update(value);
  };
  let target: string;
  try {
    target = realpathSync.native(full);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      field('missing-target');
      return;
    }
    throw error;
  }
  const name = relative(root, target).replaceAll('\\', '/');
  const outsideByCase = relative(
    process.platform === 'win32' ? root.toLowerCase() : root,
    process.platform === 'win32' ? target.toLowerCase() : target,
  );
  if (
    name === '' ||
    name === '..' ||
    name.startsWith('../') ||
    isAbsolute(name) ||
    outsideByCase.startsWith('..') ||
    isAbsolute(outsideByCase)
  ) {
    field('external-target');
    return;
  }
  if (excluded(name, outputs) || visited.has(target)) {
    field('excluded-or-cyclic-target');
    return;
  }
  visited.add(target);
  const info = lstatSync(target);
  if (info.isSymbolicLink()) {
    field('nested-symlink');
    field(readlinkSync(target));
    return;
  }
  if (info.isDirectory()) {
    field('target-directory');
    const entries = readdirSync(target, { withFileTypes: true }).sort((left, right) =>
      Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)),
    );
    for (const entry of entries) {
      const child = join(target, entry.name);
      const childName = relative(root, child).replaceAll('\\', '/');
      if (excluded(childName, outputs)) continue;
      field(childName);
      if (entry.isSymbolicLink()) hashLinkedTarget(hash, root, child, outputs, format, visited);
      else if (entry.isDirectory()) hashLinkedTarget(hash, root, child, outputs, format, visited);
      else if (entry.isFile()) {
        const stat = lstatSync(child);
        field('file:' + String(stat.mode & 0o777));
        field(String(stat.size));
        hashFile(hash, child, stat.size, childName);
        field('');
      } else throw new Error('Unsupported workspace input: ' + childName);
    }
    return;
  }
  if (!info.isFile()) throw new Error('Unsupported workspace input: ' + name);
  field('target-file:' + String(info.mode & 0o777));
  field(String(info.size));
  hashFile(hash, target, info.size, name);
  field('');
}

function collectEntries(
  root: string,
  start: string,
  outputs: readonly string[],
  skipDirectory: (name: string) => boolean,
): WorkspaceEntry[] {
  const entries: WorkspaceEntry[] = [];
  let startStat;
  try {
    startStat = lstatSync(start);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return entries;
    throw error;
  }
  if (startStat.isSymbolicLink()) {
    const name = relative(root, start).replaceAll(sep, '/');
    if (name !== '' && !excluded(name, outputs)) entries.push({ name, full: start, kind: 'symlink' });
    return entries;
  }
  const queue: { full: string; name: string }[] = [{ full: start, name: relative(root, start).replaceAll(sep, '/') }];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (current.name !== '' && (excluded(current.name, outputs) || skipDirectory(current.name))) continue;
    let listing;
    try {
      listing = readdirSync(current.full, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    listing.sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)));
    for (const entry of listing) {
      const full = join(current.full, entry.name);
      const name = relative(root, full).replaceAll(sep, '/');
      if (excluded(name, outputs) || isInputCache(name)) continue;
      if (entry.isDirectory()) {
        if (skipDirectory(name)) continue;
        entries.push({ name, full, kind: 'directory' });
        queue.push({ full, name });
      } else if (entry.isSymbolicLink()) {
        entries.push({ name, full, kind: 'symlink' });
      } else if (entry.isFile()) {
        entries.push({ name, full, kind: 'file' });
      } else {
        throw new Error('Unsupported workspace input: ' + name);
      }
    }
  }
  return entries;
}

export function workspaceDigest(cwd = process.cwd(), excludedOutputs: readonly string[] = []): string {
  let root: string;
  try {
    const topLevel = realpathSync.native(
      execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd,
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim(),
    );
    const gitDir = join(topLevel, '.git');
    if (existsSync(gitDir) && lstatSync(gitDir).isDirectory() && !existsSync(join(gitDir, 'objects')))
      return plainWorkspaceDigest(cwd, excludedOutputs);
    const canonical = realpathSync.native(cwd);
    if (
      (process.platform === 'win32' ? topLevel.toLowerCase() : topLevel) !==
      (process.platform === 'win32' ? canonical.toLowerCase() : canonical)
    ) {
      return plainWorkspaceDigest(cwd, excludedOutputs);
    }
    root = topLevel;
  } catch {
    return plainWorkspaceDigest(cwd, excludedOutputs);
  }
  const canonicalCwd = realpathSync.native(cwd);
  const outputsByCwd = exclusionsAt(cwd, root, excludedOutputs);
  const outputsByCanonicalCwd = exclusionsAt(canonicalCwd, root, excludedOutputs);
  const allOutputs = [...new Set([...outputsByCwd, ...outputsByCanonicalCwd])];
  for (const name of ROOT_IGNORED_INPUTS) rejectRootInputSymlink(root, name);
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'buffer', timeout: 30_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const hash = createHash('sha256');
  const field = (value: string | Buffer) => {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(bytes.length));
    hash.update(length);
    hash.update(bytes);
  };
  field('index');
  const stage = git(['ls-files', '--stage', '-z']);
  if (allOutputs.length === 0) field(stage);
  else {
    const entries = stage
      .toString('utf8')
      .split('\0')
      .filter((entry) => {
        const separator = entry.indexOf('\t');
        return entry === '' || (separator >= 0 && !excluded(entry.slice(separator + 1), allOutputs));
      });
    field(entries.join('\0'));
  }
  field('worktree');
  const paths = new Set<string>();
  for (const value of git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']).toString('utf8').split('\0')) {
    if (value !== '' && !excluded(value, allOutputs)) paths.add(value);
  }
  for (const name of ROOT_IGNORED_INPUTS) {
    if (excluded(name, allOutputs)) continue;
    try {
      lstatSync(join(root, name));
      paths.add(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const skipInputDirectory = (name: string) => {
    const base = name.slice(name.lastIndexOf('/') + 1);
    return RECURSIVE_IGNORED.has(base) || isInputCache(name);
  };
  for (const tree of INPUT_TREES) {
    if (excluded(tree, allOutputs)) continue;
    for (const entry of collectEntries(root, join(root, tree), allOutputs, skipInputDirectory)) paths.add(entry.name);
  }
  const sorted = [...paths].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  for (const path of sorted) {
    const full = join(root, path);
    const name = relative(root, full).replaceAll('\\', '/');
    let stat;
    try {
      stat = lstatSync(full);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      field(name);
      field('missing');
      continue;
    }
    if (stat.isSymbolicLink()) {
      if (ROOT_IGNORED_INPUTS.includes(name)) throw new Error('Root configuration input must not be a symlink: ' + name);
      field(name);
      field('symlink');
      field(readlinkSync(full));
      hashLinkedTarget(hash, root, full, allOutputs, 'git', new Set([full]));
      continue;
    }
    if (stat.isDirectory()) {
      field(name);
      field('directory');
      continue;
    }
    if (!stat.isFile()) throw new Error('Unsupported workspace input: ' + name);
    field(name);
    field('file:' + String(stat.mode & 0o777));
    field(String(stat.size));
    hashFile(hash, full, stat.size, name);
    field('');
  }
  return hash.digest('hex');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2);
  const outputs: string[] = [];
  if (command !== 'digest') throw new Error('Usage: workspace-state.ts digest [--exclude-output directory]');
  for (let index = 0; index < args.length; index += 2) {
    const value = args[index + 1];
    if (args[index] !== '--exclude-output' || !value || value.startsWith('--'))
      throw new Error('Usage: workspace-state.ts digest [--exclude-output directory]');
    outputs.push(value);
  }
  console.log(workspaceDigest(process.cwd(), outputs));
}

function plainWorkspaceDigest(cwd: string, excludedOutputs: readonly string[]): string {
  let root: string;
  try {
    root = realpathSync.native(cwd);
  } catch {
    root = resolve(cwd);
  }
  const outputs = exclusionsAt(cwd, root, excludedOutputs);
  const canonicalOutputs = exclusionsAt(root, root, excludedOutputs);
  const allOutputs = [...new Set([...outputs, ...canonicalOutputs])];
  for (const name of ROOT_IGNORED_INPUTS) rejectRootInputSymlink(root, name);
  const hash = createHash('sha256');
  hash.update('plain-workspace-v1\0');
  const skipPlainDirectory = (name: string) => {
    const base = name.slice(name.lastIndexOf('/') + 1);
    return RECURSIVE_IGNORED.has(base) || (!name.includes('/') && ROOT_GENERATED.has(base));
  };
  for (const entry of collectEntries(root, root, allOutputs, skipPlainDirectory)) {
    if (entry.kind === 'directory') {
      hash.update('d\0' + entry.name + '\0');
    } else if (entry.kind === 'symlink') {
      if (ROOT_IGNORED_INPUTS.includes(entry.name)) throw new Error('Root configuration input must not be a symlink: ' + entry.name);
      hash.update('l\0' + entry.name + '\0' + readlinkSync(entry.full) + '\0');
      hashLinkedTarget(hash, root, entry.full, allOutputs, 'plain', new Set([entry.full]));
    } else {
      const stat = lstatSync(entry.full);
      hash.update('f\0' + entry.name + '\0' + String(stat.mode & 0o777) + '\0' + String(stat.size) + '\0');
      hashFile(hash, entry.full, stat.size, entry.name);
      hash.update('\0');
    }
  }
  return hash.digest('hex');
}
