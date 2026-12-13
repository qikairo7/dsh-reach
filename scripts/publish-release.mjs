#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { analyzeRange, hasFeature, hasUserVisible, nextVersion } from './release-notes.mjs';

const USAGE = [
  'usage: node scripts/publish-release.mjs tag <tag> <sha>',
  '       node scripts/publish-release.mjs release <tag> <notes-file> <asset>...',
  '       node scripts/publish-release.mjs plan <latest|tag|-> <sha> <schedule|workflow_dispatch> <publish:true|false>',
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

export function latestTag(cwd, sha) {
  const lines = execFileSync('git', ['tag', '-l', 'v*'], { cwd, encoding: 'utf8' }).trim().split(/\r?\n/u).filter(Boolean);
  let best = null;
  let bestKey = null;
  for (const tag of lines) {
    const match = /^v(\d+)\.(\d+)\.(\d+)$/u.exec(tag);
    if (match === null) continue;
    const check = spawnSync('git', ['merge-base', '--is-ancestor', tag, sha], { cwd, encoding: 'utf8' });
    if (check.status === 1) continue;
    if (check.status !== 0)
      throw new Error(`git merge-base --is-ancestor ${tag} ${sha} failed with status ${check.status}: ${(check.stderr ?? '').trim()}`);
    const key = Number(match[1]) * 1_000_000_000 + Number(match[2]) * 1_000_000 + Number(match[3]);
    if (bestKey === null || key > bestKey) {
      best = tag;
      bestKey = key;
    }
  }
  return best ?? '-';
}

export function planRelease(prevArg, sha, eventName, publishInput) {
  const prev = prevArg === 'latest' ? latestTag(process.cwd(), sha) : prevArg;
  const { buckets, commitCount } = analyzeRange(prev, sha);
  const feature = hasFeature(buckets);
  const visible = hasUserVisible(buckets);
  const version = nextVersion(prev, buckets);
  let action;
  let reason;
  if (eventName === 'schedule') {
    if (commitCount === 0) {
      action = 'skip';
      reason = '自上个版本以来没有新提交，跳过发版';
    } else if (!visible) {
      action = 'skip';
      reason = '这一批只有文档、维护、验证类变更，没有用户可见的变化，继续攒';
    } else if (feature) {
      action = 'release';
      reason = '这一批有新功能，发版并动次版本号';
    } else {
      action = 'release';
      reason = '这一批有修复、优化或重构，发版并动修订版本号';
    }
  } else if (String(publishInput) === 'true') {
    action = 'release';
    reason = '手动触发且要求发版，不看类型照发';
  } else {
    action = 'dry-run';
    reason = '手动触发但未要求发版，只打包检查，不建 tag';
  }
  return { prev, version, tag: `v${version}`, action, commitCount, hasFeature: feature, hasUserVisible: visible, reason };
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
  if (mode === 'plan' && rest.length === 4) {
    const plan = planRelease(rest[0], rest[1], rest[2], rest[3]);
    console.log(
      [
        `prev=${plan.prev}`,
        `version=${plan.version}`,
        `tag=${plan.tag}`,
        `action=${plan.action}`,
        `commit_count=${plan.commitCount}`,
        `has_feature=${plan.hasFeature}`,
        `has_user_visible=${plan.hasUserVisible}`,
        `reason=${plan.reason}`,
      ].join('\n'),
    );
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
