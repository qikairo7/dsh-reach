#!/usr/bin/env node

import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlowError, execRunner } from './open-pr.mjs';

const HEAD_OID = /^[0-9a-f]{40}$/u;

export function collectProblems(view, checks) {
  const problems = [];
  if (view.state !== 'OPEN') problems.push(`PR 不是 OPEN，当前状态是 ${view.state}`);
  if (view.mergeStateStatus !== 'CLEAN') problems.push(`mergeStateStatus 不是 CLEAN，当前是 ${view.mergeStateStatus}`);
  if (!HEAD_OID.test(view.headRefOid ?? '')) problems.push(`头提交号不是 40 位十六进制：${view.headRefOid}`);
  if (checks !== null && checks !== undefined && checks.code !== 0) problems.push(`gh pr checks 退出码 ${checks.code}，检查未全绿`);
  return problems;
}

export function parseLandPrArgs(argv) {
  const values = {};
  let whatIf = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--what-if') {
      whatIf = true;
      continue;
    }
    const eq = arg.indexOf('=');
    const flag = eq > 0 && arg.startsWith('--') ? arg.slice(0, eq) : arg;
    const inline = eq > 0 && arg.startsWith('--') ? arg.slice(eq + 1) : undefined;
    if (flag === '--pr') values.pr = inline ?? argv[index + 1];
    else if (flag === '--body-file') values.bodyFile = inline ?? argv[index + 1];
    if (inline === undefined && (flag === '--pr' || flag === '--body-file')) index += 1;
  }
  const missing = [];
  if (values.pr === undefined || values.pr === '' || values.pr.startsWith('--')) missing.push('--pr');
  if (values.bodyFile === undefined || values.bodyFile === '' || values.bodyFile.startsWith('--')) missing.push('--body-file');
  if (missing.length > 0) throw new Error(`缺少参数：${missing.join(' ')}`);
  const pr = Number(values.pr);
  if (!Number.isInteger(pr) || pr <= 0) throw new Error(`--pr 要跟一个正整数 PR 号，收到：${values.pr}`);
  return { pr, bodyFile: values.bodyFile, whatIf };
}

async function latestTag(run) {
  const result = await run('gh', ['release', 'list', '--limit', '1', '--json', 'tagName', '--jq', '.[0].tagName']);
  return result.code === 0 ? result.stdout.trim() : '';
}

export async function runLandPr(run, opts) {
  const sleep = opts.sleep ?? ((seconds) => new Promise((settle) => setTimeout(settle, seconds * 1000)));
  const mergeWaitSeconds = opts.mergeWaitSeconds ?? 30;
  const releaseWaitSeconds = opts.releaseWaitSeconds ?? 50;
  const pollSeconds = opts.pollSeconds ?? 5;
  const completed = [];
  function fail(message, problems = []) {
    return new FlowError(message, [...completed], problems);
  }
  const viewResult = await run('gh', ['pr', 'view', String(opts.pr), '--json', 'state,headRefOid,mergeStateStatus']);
  if (viewResult.code !== 0)
    throw fail(`读取 PR #${opts.pr} 失败，gh 退出码 ${viewResult.code}${viewResult.stderr.trim() ? `：${viewResult.stderr.trim()}` : ''}`);
  let view;
  try {
    view = JSON.parse(viewResult.stdout);
  } catch {
    throw fail(`读取 PR #${opts.pr} 的输出不是 JSON：${viewResult.stdout.trim()}`);
  }
  let checks = null;
  if (view.state === 'OPEN') {
    const checkResult = await run('gh', ['pr', 'checks', String(opts.pr)]);
    checks = { code: checkResult.code, stdout: `${checkResult.stdout}${checkResult.stderr}` };
  }
  const problems = collectProblems(view, checks);
  if (problems.length > 0) {
    const lines = [`PR #${opts.pr} 不能合入，共 ${problems.length} 项不满足：`, ...problems.map((problem) => `  - ${problem}`)];
    if (checks !== null && checks.code !== 0) {
      lines.push(
        'gh pr checks 输出末尾：',
        ...checks.stdout
          .trim()
          .split(/\r?\n/u)
          .slice(-20)
          .map((line) => `  | ${line}`),
      );
    }
    throw fail(lines.join('\n'), problems);
  }
  completed.push('核对 PR');
  const headOid = view.headRefOid;
  if (opts.whatIf) return { pr: opts.pr, headOid, whatIf: true, completedSteps: [...completed] };
  const previousTag = await latestTag(run);
  const mergeResult = await run('gh', [
    'pr',
    'merge',
    String(opts.pr),
    '--squash',
    '--match-head-commit',
    headOid,
    '--body-file',
    opts.bodyFile,
  ]);
  if (mergeResult.code !== 0) {
    throw fail(
      `第「合入 PR」步失败：gh pr merge 退出码 ${mergeResult.code}${mergeResult.stderr.trim() ? `：${mergeResult.stderr.trim()}` : ''}；已完成：${completed.join('、')}`,
    );
  }
  completed.push('合入 PR');
  let mergeOid = '';
  let waited = 0;
  while (waited < mergeWaitSeconds) {
    await sleep(pollSeconds);
    waited += pollSeconds;
    const poll = await run('gh', ['pr', 'view', String(opts.pr), '--json', 'mergeCommit', '--jq', '.mergeCommit.oid']);
    const candidate = poll.code === 0 ? poll.stdout.trim() : '';
    if (HEAD_OID.test(candidate)) {
      mergeOid = candidate;
      break;
    }
  }
  if (mergeOid === '') throw fail(`合入后 ${mergeWaitSeconds} 秒内读不到合入提交号；已完成：${completed.join('、')}`);
  const cwd = opts.repoPath;
  async function git(args) {
    const result = await run('git', args, { cwd });
    if (result.code !== 0) {
      throw fail(
        `第「快进本地 main」步失败：git ${args.join(' ')} 退出码 ${result.code}${result.stderr.trim() ? `：${result.stderr.trim()}` : ''}；已完成：${completed.join('、')}`,
      );
    }
    return result.stdout;
  }
  const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  if (branch !== 'main') throw fail(`第「快进本地 main」步失败：当前分支是 ${branch}，要求 main；已完成：${completed.join('、')}`);
  const dirty = await git(['status', '--porcelain']);
  if (dirty.trim() !== '') throw fail(`工作区不干净：\n${dirty.trim()}；已完成：${completed.join('、')}`);
  await git(['fetch', 'origin']);
  await git(['merge', '--ff-only', 'origin/main']);
  const localHead = (await git(['rev-parse', '--short', 'HEAD'])).trim();
  completed.push('快进本地 main');
  let tag = '';
  waited = 0;
  while (waited < releaseWaitSeconds) {
    const current = await latestTag(run);
    if (current !== '' && current !== previousTag) {
      tag = current;
      break;
    }
    await sleep(pollSeconds);
    waited += pollSeconds;
  }
  if (tag === '') {
    tag = await latestTag(run);
    if (tag === '') throw fail(`最新发版号读不到，gh release list 失败；已完成：${completed.join('、')}`);
  }
  return { pr: opts.pr, headOid, mergeOid, localHead, latestTag: tag, whatIf: false, completedSteps: [...completed] };
}

async function main() {
  let parsed;
  try {
    parsed = parseLandPrArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error('用法：node scripts/land-pr.mjs --pr <PR 号> --body-file <合入正文文件> [--what-if]');
    process.exitCode = 1;
    return;
  }
  try {
    await access(parsed.bodyFile);
  } catch {
    console.error(`合入正文文件不存在：${parsed.bodyFile}`);
    process.exitCode = 1;
    return;
  }
  const repoPath = fileURLToPath(new URL('..', import.meta.url));
  try {
    const result = await runLandPr(execRunner, { ...parsed, repoPath });
    console.log(`核对通过：PR #${result.pr} 为 OPEN，mergeStateStatus 为 CLEAN，检查全绿，头提交 ${result.headOid}`);
    if (result.whatIf) {
      console.log('当前是 --what-if，只核对不合入');
      return;
    }
    console.log(`合入提交：${result.mergeOid}`);
    console.log(`本地 main 已在 ${result.localHead}`);
    console.log(`最新发版号：${result.latestTag}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
