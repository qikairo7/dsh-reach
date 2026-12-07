#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalType, parseTitle } from './commit-title.mjs';

const COMPARE_BASE = 'https://github.com/qikairo7/dsh-reach/compare';
export const BUCKET_ORDER = ['新增功能', '体验优化', '问题修复', '其他变更'];
export const TYPE_TO_BUCKET = new Map([
  ['功能', '新增功能'],
  ['优化', '体验优化'],
  ['重构', '体验优化'],
  ['修复', '问题修复'],
  ['文档', '其他变更'],
  ['维护', '其他变更'],
  ['验证', '其他变更'],
]);
const ENTRY = /^- (.+)$/u;

export function bucketOf(type) {
  const canonical = canonicalType(type);
  return canonical === undefined ? undefined : TYPE_TO_BUCKET.get(canonical);
}

function fail(message) {
  process.stderr.write(`${message}\n用法：node scripts/release-notes.mjs <上一个tag|-> <提交sha> [当前版本]\n`);
  process.exit(2);
}

function stripVersion(tag) {
  return tag.replace(/^v/, '');
}

export function entryLines(body) {
  const entries = [];
  for (const line of body.split(/\r?\n/u)) {
    const match = ENTRY.exec(line.trim());
    if (match === null) continue;
    const parsed = parseTitle(match[1].trim());
    if (parsed === null) continue;
    entries.push({ text: parsed.subject, type: parsed.type });
  }
  return entries;
}

function commitsOf(range) {
  const log = execFileSync('git', ['log', '--first-parent', '--format=%B%x1e', ...range], { encoding: 'utf8' });
  return log
    .split('\x1e')
    .map((record) => record.replace(/^\r?\n/u, '').trimEnd())
    .filter((body) => body !== '')
    .map((body) => ({ subject: (body.split('\n')[0] ?? '').trim(), body }));
}

function itemsOf(commit) {
  const entries = entryLines(commit.body);
  if (entries.length > 0) return entries;
  const parsed = parseTitle(commit.subject);
  return [{ text: parsed === null ? commit.subject : parsed.subject, type: parsed === null ? null : parsed.type }];
}

function render(prevTag, endCommit, currentVersion) {
  const range = prevTag === '-' ? [endCommit] : [`${prevTag}..${endCommit}`];
  let commits;
  try {
    commits = commitsOf(range);
  } catch (error) {
    fail(`git log 执行失败：${error.message}`);
  }
  if (commits.length === 0) fail('范围内没有任何提交');
  const buckets = new Map(BUCKET_ORDER.map((name) => [name, []]));
  for (const commit of commits) {
    for (const item of itemsOf(commit)) {
      const bucketName = item.type === null ? undefined : bucketOf(item.type);
      if (bucketName === undefined) buckets.get('其他变更').push(item.text);
      else buckets.get(bucketName).push(item.text);
    }
  }
  const blocks = [];
  for (const name of BUCKET_ORDER) {
    const items = buckets.get(name);
    if (items.length === 0) continue;
    blocks.push([`## ${name}`, ...items.map((item) => `- ${item}`)].join('\n'));
  }
  const parts = [];
  if (prevTag === '-') parts.push('首个版本。');
  parts.push(...blocks);
  if (prevTag !== '-') {
    parts.push(`完整变更：${COMPARE_BASE}/v${stripVersion(prevTag)}...v${stripVersion(currentVersion)}`);
  }
  return `${parts.join('\n\n')}\n`;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.length < 2 || args.length > 3) fail('参数个数应为 2 或 3');
  const [prevTag, endCommit, currentVersion] = args;
  if (!prevTag || !endCommit) fail('上一个 tag 与提交都不能为空');
  if (prevTag !== '-' && !currentVersion) fail('非首版需要给出当前版本');
  process.stdout.write(render(prevTag, endCommit, currentVersion));
}
