#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const COMPARE_BASE = 'https://github.com/qikairo7/dsh-reach/compare';
export const BUCKET_ORDER = ['新增功能', '体验优化', '问题修复', '其他变更'];
export const TYPE_TO_BUCKET = new Map([
  ['功能', '新增功能'],
  ['优化', '体验优化'],
  ['重构', '体验优化'],
  ['修复', '问题修复'],
  ['文档', '其他变更'],
  ['测试', '其他变更'],
  ['构建', '其他变更'],
  ['杂务', '其他变更'],
  ['发布', '其他变更'],
  ['维护', '其他变更'],
  ['验证', '其他变更'],
]);
const ENTRY = /^- (.+)$/u;
const PREFIX = /^([^\s(:：]{1,16})(?:\([^)]*\))?\s*[:：]\s*(.+)$/u;
const TYPE_ALIASES = new Map([
  ['feat', '功能'],
  ['feature', '功能'],
  ['fix', '修复'],
  ['perf', '优化'],
  ['refactor', '重构'],
  ['docs', '文档'],
  ['chore', '维护'],
  ['ci', '维护'],
  ['build', '维护'],
  ['test', '验证'],
]);

function canonicalOf(word) {
  if (TYPE_TO_BUCKET.has(word)) return word;
  return TYPE_ALIASES.get(word) ?? null;
}

function parsePrefix(text) {
  const match = PREFIX.exec(text);
  if (match === null) return { text, type: null };
  const type = canonicalOf(match[1]);
  if (type === null) return { text, type: null };
  return { text: match[2].trim(), type };
}

export function bucketOf(type) {
  const canonical = canonicalOf(String(type ?? ''));
  return canonical === null ? undefined : TYPE_TO_BUCKET.get(canonical);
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
    const parsed = parsePrefix(match[1].trim());
    if (parsed.text === '') continue;
    entries.push({ text: parsed.text, type: parsed.type });
  }
  return entries;
}

function commitsOf(range, cwd) {
  const log = execFileSync('git', ['log', '--first-parent', '--format=%B%x1e', ...range], { cwd, encoding: 'utf8' });
  return log
    .split('\x1e')
    .map((record) => record.replace(/^\r?\n/u, '').trimEnd())
    .filter((body) => body !== '')
    .map((body) => ({ subject: (body.split('\n')[0] ?? '').trim(), body }));
}

function itemsOf(commit) {
  const entries = entryLines(commit.body);
  if (entries.length > 0) return entries;
  return [parsePrefix(commit.subject)];
}

export function analyzeRange(prevTag, endCommit, cwd) {
  const range = prevTag === '-' ? [endCommit] : [`${prevTag}..${endCommit}`];
  let commits;
  try {
    commits = commitsOf(range, cwd);
  } catch (error) {
    throw new Error(`git log 执行失败：${error.message}`);
  }
  const buckets = new Map(BUCKET_ORDER.map((name) => [name, []]));
  for (const commit of commits) {
    for (const item of itemsOf(commit)) {
      const bucketName = item.type === null ? undefined : bucketOf(item.type);
      if (bucketName === undefined) buckets.get('其他变更').push(item.text);
      else buckets.get(bucketName).push(item.text);
    }
  }
  return { buckets, commitCount: commits.length };
}

export function hasFeature(buckets) {
  return (buckets.get('新增功能')?.length ?? 0) > 0;
}

export function hasUserVisible(buckets) {
  return ['新增功能', '体验优化', '问题修复'].some((name) => (buckets.get(name)?.length ?? 0) > 0);
}

export function nextVersion(prevTag, buckets) {
  if (prevTag === '-') return hasFeature(buckets) ? '0.1.0' : '0.0.1';
  const match = /^v(\d+)\.(\d+)\.(\d+)$/u.exec(prevTag);
  if (match === null) throw new Error(`无法解析上一个版本号：${prevTag}`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  return hasFeature(buckets) ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

function render(prevTag, endCommit, currentVersion) {
  let analysis;
  try {
    analysis = analyzeRange(prevTag, endCommit);
  } catch (error) {
    fail(error.message);
  }
  if (analysis.commitCount === 0) fail('范围内没有任何提交');
  const buckets = analysis.buckets;
  const blocks = [];
  for (const name of BUCKET_ORDER) {
    const items = buckets.get(name);
    if (items.length === 0) continue;
    blocks.push([`## ${name}`, ...items.map((item) => `- ${item}`)].join('\n'));
  }
  const parts = [];
  if (prevTag === '-') {
    parts.push(
      '这是 `@qikairo7/dsh-reach` 的首个发布版本，可通过 npm 安装。运行 `npm install -g @qikairo7/dsh-reach` 全局安装，再运行 `dsh plugin --profile web add @qikairo7/dsh-reach` 将插件添加到 `web` profile。',
    );
  } else {
    parts.push(`本次更新包含 ${analysis.commitCount} 项变更。`);
  }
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
