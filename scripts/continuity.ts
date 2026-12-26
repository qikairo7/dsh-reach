import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 120000, stdio: 'pipe' }).trim();
}

function digest(path: string) {
  if (!lstatSync(path).isFile()) throw new Error('Expected a regular bundle.');
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function capture(cwd: string, path: string) {
  if (git(cwd, 'rev-parse', '--is-shallow-repository') !== 'false') throw new Error('Full history required.');
  const branch = git(cwd, 'symbolic-ref', '--short', 'HEAD');
  const ref = 'refs/heads/' + branch;
  const head = git(cwd, 'rev-parse', ref);
  git(cwd, 'bundle', 'create', path, ref, '--tags');
  git(cwd, 'bundle', 'verify', path);
  if (git(cwd, 'bundle', 'list-heads', path, ref) !== head + ' ' + ref) throw new Error('Branch changed during capture.');
  return { branch, head, sha256: digest(path), dirty: !!git(cwd, 'status', '--porcelain', '--untracked-files=normal') };
}

function restore(path: string, target: string, entry: ReturnType<typeof capture>) {
  if (!entry || typeof entry.branch !== 'string' || !/^([a-f0-9]{40}|[a-f0-9]{64})$/u.test(entry.head) || digest(path) !== entry.sha256)
    throw new Error('Invalid history archive.');
  git('.', 'check-ref-format', 'refs/heads/' + entry.branch);
  const ref = 'refs/heads/' + entry.branch;
  git(
    '.',
    'init',
    '--bare',
    '--initial-branch=' + entry.branch,
    '--object-format=' + (entry.head.length === 64 ? 'sha256' : 'sha1'),
    target,
  );
  git(target, 'bundle', 'verify', path);
  git(target, 'fetch', '--no-tags', '--no-write-fetch-head', path, ref + ':' + ref, 'refs/tags/*:refs/tags/*');
  git(target, 'fsck', '--full');
  if (git(target, 'rev-parse', 'HEAD') !== entry.head) throw new Error('Unexpected restored revision.');
}

function main() {
  const [mode, first, second, ...extra] = process.argv.slice(2);
  if (!first || extra.length || !(mode === 'capture' || (mode === 'restore' && second)))
    throw new Error('Use capture <new-dir> [wiki-dir] or restore <archive> <new-dir>.');
  const out = resolve(mode === 'capture' ? first : second);
  mkdirSync(out);
  try {
    if (mode === 'capture') {
      const repository = capture('.', join(out, 'repository.bundle'));
      const wiki = second ? capture(second, join(out, 'wiki.bundle')) : null;
      const manifest = JSON.stringify({ version: 1, createdAt: new Date().toISOString(), repository, wiki }, null, 2);
      writeFileSync(join(out, 'manifest.json'), manifest + '\n', { flag: 'wx' });
      console.log(manifest);
    } else {
      const manifest = JSON.parse(readFileSync(join(first, 'manifest.json'), 'utf8'));
      if (manifest.version !== 1) throw new Error('Unsupported history version.');
      restore(resolve(first, 'repository.bundle'), join(out, 'repository.git'), manifest.repository);
      if (manifest.wiki !== null) restore(resolve(first, 'wiki.bundle'), join(out, 'wiki.git'), manifest.wiki);
      console.log(JSON.stringify({ verified: true, head: manifest.repository.head, wiki: manifest.wiki?.head ?? null }));
    }
  } catch (error) {
    rmSync(out, { recursive: true, force: true });
    throw error;
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'History migration failed.');
  process.exitCode = 1;
}
