#!/usr/bin/env node

import { readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlowError, execRunner } from './pr-flow-lib.mjs';

export const REPO = 'qikairo7/dsh-reach';
export const ISSUE_TYPE_ID = 'IT_kwDOB-1FKs4XTiaH';
export const INTERNAL_LABEL = 'internal';
export const OPEN_PR_USAGE =
  '用法：node scripts/open-pr.mjs --title <标题> --body-file <文件> --label <标签> --milestone <里程碑名> [--tracking <跟踪议题号>] --branch <分支名> [--issue <已有子议题号> | --internal]（--internal 走甲类通道：打 internal 标签，不建子议题、不设 Task 类型、不挂跟踪议题，正文不加 Closes；--help 打印本用法）';
const UPDATE_QUERY = 'mutation($id: ID!, $type: ID!) { updateIssue(input: { id: $id, issueTypeId: $type }) { issue { number } } }';
const ATTACH_QUERY = 'mutation($i: ID!, $s: ID!) { addSubIssue(input: { issueId: $i, subIssueId: $s }) { issue { number } } }';
const FLAGS = {
  title: '--title',
  bodyFile: '--body-file',
  label: '--label',
  milestone: '--milestone',
  tracking: '--tracking',
  branch: '--branch',
  issue: '--issue',
  internal: '--internal',
};
const REQUIRED = ['title', 'bodyFile', 'label', 'milestone', 'branch'];

export function numberFromUrl(text) {
  const match = /\/(?:issues|pull)\/(\d+)/u.exec(String(text));
  if (match === null) throw new Error(`无法从 gh 输出里读出编号：${String(text).trim()}`);
  return Number(match[1]);
}

export function withClosesLine(body, issueNumber) {
  if (new RegExp(`Closes #${issueNumber}\\b`, 'u').test(body)) return body;
  return `${body.replace(/\s+$/u, '')}\n\nCloses #${issueNumber}\n`;
}

export function parseOpenPrArgs(argv) {
  const unknown = argv.filter((arg) => arg.startsWith('--') && !Object.values(FLAGS).includes(arg));
  if (unknown.length > 0) throw new Error(`未知参数：${unknown.join(' ')}`);
  const values = {};
  let internal = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === FLAGS.internal) {
      internal = true;
      continue;
    }
    const name = Object.keys(FLAGS).find((key) => FLAGS[key] === argv[index]);
    if (name === undefined) continue;
    values[name] = argv[index + 1];
    index += 1;
  }
  for (const name of REQUIRED) {
    if (values[name] !== undefined && values[name].startsWith('-')) throw new Error(`参数值不能以 - 开头：${FLAGS[name]} ${values[name]}`);
  }
  if (internal && values.issue !== undefined) throw new Error(`${FLAGS.internal} 与 ${FLAGS.issue} 互斥：甲类不建子议题，也不接已有子议题`);
  const missing = [...REQUIRED, ...(internal ? [] : ['tracking'])].filter((name) => values[name] === undefined || values[name] === '');
  if (missing.length > 0) throw new Error(`缺少参数：${missing.map((name) => FLAGS[name]).join(' ')}`);
  const number = (value, flag) => {
    if (!/^\d+$/u.test(value) || Number(value) <= 0) throw new Error(`${flag} 要跟一个正整数，收到：${value}`);
    return Number(value);
  };
  return {
    title: values.title,
    bodyFile: values.bodyFile,
    label: values.label,
    milestone: values.milestone,
    branch: values.branch,
    internal,
    tracking: values.tracking === undefined ? 0 : number(values.tracking, '--tracking'),
    issue: values.issue === undefined ? 0 : number(values.issue, '--issue'),
  };
}

export async function runOpenPr(run, opts) {
  const completed = [];
  const internal = opts.internal === true;
  let issueNumber = opts.issue ?? 0;
  const resume = () =>
    issueNumber > 0 && completed.includes('建子议题') ? `；子议题 #${issueNumber} 已建好，重跑时加 --issue ${issueNumber}` : '';
  const fail = (message) => new FlowError(`${message}${resume()}`, [...completed]);
  const step = async (name, body) => {
    try {
      const value = await body();
      completed.push(name);
      return value;
    } catch (error) {
      if (error instanceof FlowError) throw error;
      throw fail(`第「${name}」步失败：${error.message}`);
    }
  };
  const gh = async (name, args) => {
    const result = await run('gh', args);
    if (result.code !== 0) {
      throw fail(
        `第「${name}」步失败：gh 退出码 ${result.code}${result.stderr.trim() ? `：${result.stderr.trim()}` : ''}；已完成：${completed.join('、') || '无'}`,
      );
    }
    return result.stdout;
  };
  const nodeOf = async (name, number) => {
    const id = (await step(name, () => gh(name, ['issue', 'view', String(number), '--json', 'id', '--jq', '.id']))).trim();
    if (id === '') throw fail(`第「${name}」步失败：gh 没返回节点 id；已完成：${completed.join('、')}`);
    return id;
  };
  const panel = (body) => [
    '-R',
    REPO,
    '--title',
    opts.title,
    '--body-file',
    body,
    '--assignee',
    'qikairo7',
    '--label',
    opts.label,
    ...(internal ? ['--label', INTERNAL_LABEL] : []),
    '--milestone',
    opts.milestone,
  ];
  const openPullRequest = async (bodyText) => {
    const tmpBody = join(tmpdir(), `dsh-reach-pr-body-${process.pid}.md`);
    try {
      return (
        await step('开 PR', async () => {
          await writeFile(tmpBody, bodyText, 'utf8');
          return gh('开 PR', ['pr', 'create', '--base', 'main', '--head', opts.branch, ...panel(tmpBody)]);
        })
      ).trim();
    } finally {
      await unlink(tmpBody).catch(() => {});
    }
  };
  if (internal) {
    const prUrl = await openPullRequest(opts.bodyText);
    return { prNumber: numberFromUrl(prUrl), prUrl, completedSteps: [...completed] };
  }
  if (issueNumber === 0) {
    const url = (await step('建子议题', () => gh('建子议题', ['issue', 'create', ...panel(opts.bodyFile)]))).trim();
    issueNumber = numberFromUrl(url);
  }
  const subNode = await nodeOf('取子议题节点编号', issueNumber);
  await step('设为 Task 类型', () =>
    gh('设为 Task 类型', ['api', 'graphql', '-f', `query=${UPDATE_QUERY}`, '-f', `id=${subNode}`, '-f', `type=${ISSUE_TYPE_ID}`]),
  );
  const trackingNode = await nodeOf('取跟踪议题节点编号', opts.tracking);
  await step('挂到跟踪议题', () =>
    gh('挂到跟踪议题', ['api', 'graphql', '-f', `query=${ATTACH_QUERY}`, '-f', `i=${trackingNode}`, '-f', `s=${subNode}`]),
  );
  const prUrl = await openPullRequest(withClosesLine(opts.bodyText, issueNumber));
  const issueUrl = `https://github.com/${REPO}/issues/${issueNumber}`;
  return { issueNumber, issueUrl, prNumber: numberFromUrl(prUrl), prUrl, completedSteps: [...completed] };
}

export function resultLines(result) {
  const lines = [];
  if (result.issueNumber !== undefined) lines.push(`子议题 #${result.issueNumber} ${result.issueUrl}`);
  lines.push(`PR #${result.prNumber} ${result.prUrl}`);
  return lines;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help')) {
    console.log(OPEN_PR_USAGE);
    return;
  }
  let parsed;
  try {
    parsed = parseOpenPrArgs(argv);
  } catch (error) {
    console.error(error.message);
    console.error(OPEN_PR_USAGE);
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
    for (const line of resultLines(result)) console.log(line);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
