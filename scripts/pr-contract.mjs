#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TITLE_TYPES, parseTitle } from './commit-title.mjs';
import { isRuleChangePath } from './review-rules.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIELD = '\u001f';
const RECORD = '\u001e';
const SIGNED_OFF = /^Signed-off-by: .+$/mu;
const VERIFIED_BY = /^Verified-by: .+$/mu;

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

export function parseCommits(raw) {
  return raw
    .split(RECORD)
    .map((entry) => entry.replace(/^\n+/u, ''))
    .filter((entry) => entry.trim() !== '')
    .map((entry) => {
      const split = entry.indexOf(FIELD);
      const sha = split < 0 ? entry.trim() : entry.slice(0, split).trim();
      const body = split < 0 ? '' : entry.slice(split + FIELD.length);
      return { sha, subject: body.split(/\r?\n/u)[0] ?? '', body };
    });
}

export function evaluateContract({ title, commits, changedFiles }) {
  const errors = [];
  const warnings = [];
  for (const commit of commits) {
    if (!SIGNED_OFF.test(commit.body)) errors.push(`提交 ${commit.sha} 缺 Signed-off-by：${commit.subject}`);
    if (!VERIFIED_BY.test(commit.body)) warnings.push(`提交 ${commit.sha} 缺 Verified-by：${commit.subject}`);
  }
  if (parseTitle(title) === null) {
    errors.push(`PR 标题不符合格式：${title}；期望 类型(范围): 摘要，类型取 ${TITLE_TYPES.join('、')}，摘要至少 4 个非空白字符`);
  }
  const hits = changedFiles.filter(isRuleChangePath);
  const notices = hits.length > 0 ? ['this PR changes the rules that judge it'] : [];
  return { errors, warnings, notices, hits };
}

function readCommits(base) {
  return parseCommits(git(['log', '--no-merges', `--format=%H${FIELD}%B${RECORD}`, `${base}..HEAD`]));
}

function readChangedFiles(base) {
  return git(['diff', '--name-only', `${base}...HEAD`])
    .split(/\r?\n/u)
    .filter((file) => file !== '');
}

function requireEnv(name) {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

function main() {
  const base = requireEnv('PR_BASE');
  const title = requireEnv('PR_TITLE');
  const commits = readCommits(base);
  const result = evaluateContract({ title, commits, changedFiles: readChangedFiles(base) });
  for (const warning of result.warnings) console.log(`::warning::${warning}`);
  for (const notice of result.notices) console.log(`::notice::${notice}`);
  for (const file of result.hits) process.stdout.write(git(['diff', `${base}...HEAD`, '--', file]));
  for (const error of result.errors) console.log(`::error::${error}`);
  if (result.errors.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log(`pr-contract ok: ${commits.length} commit(s) carry Signed-off-by, title follows the format`);
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main();
  } catch (error) {
    console.log(`::error::pr-contract failed: ${error.message}`);
    process.exitCode = 1;
  }
}
