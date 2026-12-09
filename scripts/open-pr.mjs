#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = 'qikairo7/dsh-reach';
export const ISSUE_TYPE_ID = 'IT_kwDOB-1FKs4XTiaH';
const UPDATE_QUERY = 'mutation($id: ID!, $type: ID!) { updateIssue(input: { id: $id, issueTypeId: $type }) { issue { number } } }';
const ATTACH_QUERY = 'mutation($i: ID!, $s: ID!) { addSubIssue(input: { issueId: $i, subIssueId: $s }) { issue { number } } }';
const EXPECTED = ['title', 'bodyFile', 'label', 'milestone', 'tracking', 'branch'];
const FLAGS = {
  title: '--title',
  bodyFile: '--body-file',
  label: '--label',
  milestone: '--milestone',
  tracking: '--tracking',
  branch: '--branch',
};

export class FlowError extends Error {
  constructor(message, completedSteps = [], problems = []) {
    super(message);
    this.name = 'FlowError';
    this.completedSteps = completedSteps;
    this.problems = problems;
  }
}

export function execRunner(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', cwd: options.cwd });
  return { code: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? result.error?.message ?? '' };
}

export function numberFromUrl(text) {
  const match = /\/(?:issues|pull)\/(\d+)/u.exec(String(text));
  if (match === null) throw new Error(`无法从 gh 输出里读出编号：${String(text).trim()}`);
  return Number(match[1]);
}

export function withClosesLine(body, issueNumber) {
  if (new RegExp(`Closes #${issueNumber}\\b`, 'u').test(body)) return body;
  return `${body.replace(/\s+$/u, '')}\n\nCloses #${issueNumber}\n`;
}

function flagValues(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const eq = arg.indexOf('=');
    const flag = eq > 0 && arg.startsWith('--') ? arg.slice(0, eq) : arg;
    const inline = eq > 0 && arg.startsWith('--') ? arg.slice(eq + 1) : undefined;
    const name = Object.keys(FLAGS).find((key) => FLAGS[key] === flag);
    if (name === undefined) continue;
    values[name] = inline ?? argv[index + 1];
    if (inline === undefined) index += 1;
  }
  return values;
}

export function parseOpenPrArgs(argv) {
  const values = flagValues(argv);
  const missing = EXPECTED.filter((name) => values[name] === undefined || values[name] === '' || values[name].startsWith('--'));
  if (missing.length > 0) throw new Error(`缺少参数：${missing.map((name) => FLAGS[name]).join(' ')}`);
  const tracking = Number(values.tracking);
  if (!Number.isInteger(tracking) || tracking <= 0) throw new Error(`--tracking 要跟一个正整数跟踪议题号，收到：${values.tracking}`);
  return {
    title: values.title,
    bodyFile: values.bodyFile,
    label: values.label,
    milestone: values.milestone,
    tracking,
    branch: values.branch,
  };
}

export async function runOpenPr(run, opts) {
  const completed = [];
  async function step(name, body) {
    try {
      const value = await body();
      completed.push(name);
      return value;
    } catch (error) {
      if (error instanceof FlowError) throw error;
      throw new FlowError(`第「${name}」步失败：${error.message}；已完成：${completed.join('、') || '无'}`, [...completed]);
    }
  }
  async function gh(name, args) {
    const result = await run('gh', args);
    if (result.code !== 0) {
      throw new FlowError(
        `第「${name}」步失败：gh 退出码 ${result.code}${result.stderr.trim() ? `：${result.stderr.trim()}` : ''}；已完成：${completed.join('、') || '无'}`,
        [...completed],
      );
    }
    return result.stdout;
  }
  const issueUrl = (
    await step('建子议题', () =>
      gh('建子议题', [
        'issue',
        'create',
        '-R',
        REPO,
        '--title',
        opts.title,
        '--body-file',
        opts.bodyFile,
        '--assignee',
        'qikairo7',
        '--label',
        opts.label,
        '--milestone',
        opts.milestone,
      ]),
    )
  ).trim();
  const issueNumber = numberFromUrl(issueUrl);
  const subNode = (
    await step('取子议题节点编号', () => gh('取子议题节点编号', ['issue', 'view', String(issueNumber), '--json', 'id', '--jq', '.id']))
  ).trim();
  if (subNode === '') throw new FlowError('第「取子议题节点编号」步失败：gh 没返回节点 id；已完成：建子议题', ['建子议题']);
  await step('设为 Task 类型', () =>
    gh('设为 Task 类型', ['api', 'graphql', '-f', `query=${UPDATE_QUERY}`, '-f', `id=${subNode}`, '-f', `type=${ISSUE_TYPE_ID}`]),
  );
  const trackingNode = (
    await step('取跟踪议题节点编号', () =>
      gh('取跟踪议题节点编号', ['issue', 'view', String(opts.tracking), '--json', 'id', '--jq', '.id']),
    )
  ).trim();
  if (trackingNode === '') {
    throw new FlowError('第「取跟踪议题节点编号」步失败：gh 没返回节点 id；已完成：建子议题、取子议题节点编号、设为 Task 类型', [
      ...completed,
    ]);
  }
  await step('挂到跟踪议题', () =>
    gh('挂到跟踪议题', ['api', 'graphql', '-f', `query=${ATTACH_QUERY}`, '-f', `i=${trackingNode}`, '-f', `s=${subNode}`]),
  );
  const tmpBody = join(tmpdir(), `dsh-reach-pr-body-${process.pid}.md`);
  let prUrl;
  try {
    prUrl = (
      await step('开 PR', async () => {
        await writeFile(tmpBody, withClosesLine(opts.bodyText, issueNumber), 'utf8');
        return gh('开 PR', [
          'pr',
          'create',
          '-R',
          REPO,
          '--base',
          'main',
          '--head',
          opts.branch,
          '--title',
          opts.title,
          '--body-file',
          tmpBody,
          '--assignee',
          'qikairo7',
          '--label',
          opts.label,
          '--milestone',
          opts.milestone,
        ]);
      })
    ).trim();
  } finally {
    await unlink(tmpBody).catch(() => {});
  }
  const prNumber = numberFromUrl(prUrl);
  return { issueNumber, issueUrl, prNumber, prUrl, completedSteps: [...completed] };
}

async function main() {
  let parsed;
  try {
    parsed = parseOpenPrArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(
      '用法：node scripts/open-pr.mjs --title <标题> --body-file <文件> --label <标签> --milestone <里程碑名> --tracking <跟踪议题号> --branch <分支名>',
    );
    process.exitCode = 1;
    return;
  }
  let bodyText;
  try {
    bodyText = await readFile(parsed.bodyFile, 'utf8');
  } catch {
    console.error(`正文文件不存在：${parsed.bodyFile}`);
    process.exitCode = 1;
    return;
  }
  try {
    const result = await runOpenPr(execRunner, { ...parsed, bodyText });
    console.log(`子议题 #${result.issueNumber} ${result.issueUrl}`);
    console.log(`PR #${result.prNumber} ${result.prUrl}`);
  } catch (error) {
    console.error(error.message);
    if (Array.isArray(error.completedSteps) && error.completedSteps.length > 0) console.error(`已完成：${error.completedSteps.join('、')}`);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
