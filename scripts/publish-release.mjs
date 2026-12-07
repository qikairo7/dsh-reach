#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = [
  'usage: node scripts/publish-release.mjs tag <tag> <sha>',
  '       node scripts/publish-release.mjs release <tag> <notes-file> <asset>...',
].join('\n');

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: process.cwd(), encoding: 'utf8', ...options });
}

export function tagTarget(tag) {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

export function ensureTag(tag, sha) {
  const existing = tagTarget(tag);
  const target = run('git', ['rev-parse', '--verify', `${sha}^{commit}`]).trim();
  if (existing !== null) {
    if (existing !== target) throw new Error(`tag ${tag} points at ${existing}, not the commit being published ${target}`);
    console.log(`tag ${tag} already points at ${target}`);
    return false;
  }
  run('git', ['tag', tag, target]);
  run('git', ['push', 'origin', tag]);
  console.log(`tag ${tag} created at ${target}`);
  return true;
}

export function releaseExists(tag) {
  const result = spawnSync('gh', ['release', 'view', tag], { cwd: process.cwd(), stdio: 'ignore' });
  return result.status === 0;
}

export function upsertRelease(tag, notesFile, assets) {
  if (releaseExists(tag)) {
    run('gh', ['release', 'edit', tag, '--title', tag, '--notes-file', notesFile], { stdio: 'inherit' });
    run('gh', ['release', 'upload', tag, ...assets, '--clobber'], { stdio: 'inherit' });
    console.log(`release ${tag} updated`);
    return false;
  }
  run('gh', ['release', 'create', tag, ...assets, '--title', tag, '--notes-file', notesFile, '--verify-tag'], {
    stdio: 'inherit',
  });
  console.log(`release ${tag} created`);
  return true;
}

function main(argv) {
  const [mode, ...rest] = argv;
  if (mode === 'tag' && rest.length === 2) {
    ensureTag(rest[0], rest[1]);
    return;
  }
  if (mode === 'release' && rest.length >= 3) {
    upsertRelease(rest[0], rest[1], rest.slice(2));
    return;
  }
  console.error(USAGE);
  process.exitCode = 2;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
