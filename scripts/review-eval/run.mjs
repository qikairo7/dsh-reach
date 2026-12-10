#!/usr/bin/env node

import { fileURLToPath } from 'node:url';

import { listCases, readCases, validateCases } from './cases.mjs';
import { gitRunner } from './git.mjs';
import { cleanupAll, cleanupRun, prepareCase } from './snapshot.mjs';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const COMMAND_FLAGS = new Set(['--list', '--prepare', '--cleanup', '--help']);
const VALUE_FLAGS = new Set(['--case', '--out', '--run']);

export function helpText() {
  return [
    'review-eval：独立评审者的黄金评估集。',
    '用法：pnpm eval:review <子命令>',
    '  --list   列出全部案例，逐条 fetch pullRef、核 head 对象与合基点。任一条不可达即退出码 1，并写明原因。',
    '  --prepare --case <编号> --out <目录>  拉取该案例的 pullRef，把快照用 git worktree add --detach 还原到系统临时目录，写入不含答案的派单文件与三点 diff 范围。',
    '  --cleanup [--run <目录>]  删除还原出来的 worktree；给 --run 只清该运行记录里的，不给则清系统临时目录下的全部快照，最后 prune。',
    '  --help   打印本说明。',
    '案例：scripts/review-eval/cases.json 存 id、pr、base、head、mergeBase 与对照案例；pullRef 由 pr 推成 refs/pull/<号>/head，没有 PR 号的提交记 null。',
    '分段：sets 里的 tuning 与 test 不重叠，gateCovered 列出的案例跑分时不算分母，对照案例不进命中统计。',
    '合基点：diff 范围一律用 <mergeBase>...<head>，mergeBase 必须等于 git merge-base base head，不等就报错不猜；头提交只认 fetch 下来的对象。',
    '运行记录：<out>/run.json 留每条案例的提交三元组、合基点、快照路径与答案 sha256（答案文件在后面的 PR 里进来，现在记 null）。',
    '本命令不进 pnpm check 串，也不登记观察名单：清单与快照只做可达性与还原，不产 pass/fail。自测不联网、不碰真 git。',
  ].join('\n');
}

export function parseArgs(argv) {
  const errors = [];
  const takeValue = (flag) => {
    const index = argv.indexOf(flag);
    if (index < 0) return null;
    const value = argv[index + 1];
    if (value === undefined || value === '' || COMMAND_FLAGS.has(value) || VALUE_FLAGS.has(value)) throw new Error(`${flag} 缺少取值`);
    return value;
  };
  const given = [...COMMAND_FLAGS].filter((flag) => argv.includes(flag));
  if (given.length > 1) errors.push(`一次只能跑一个子命令：${given.join(' ')}`);
  for (const [index, arg] of argv.entries()) {
    if (COMMAND_FLAGS.has(arg) || VALUE_FLAGS.has(arg)) continue;
    if (arg.startsWith('--')) errors.push(`未知参数：${arg}`);
    else if (!VALUE_FLAGS.has(argv[index - 1] ?? '')) errors.push(`多余的参数：${arg}`);
  }
  const command = given.length === 1 ? given[0].slice(2) : null;
  const caseId = takeValue('--case');
  const out = takeValue('--out');
  const run = takeValue('--run');
  if (command === 'prepare') {
    if (caseId === null) errors.push('--prepare 需要 --case <编号>');
    if (out === null) errors.push('--prepare 需要 --out <目录>');
  }
  if (command === 'list' && run !== null) errors.push('--list 不接受 --run');
  if (command === 'prepare' && run !== null) errors.push('--prepare 不接受 --run');
  if (command === 'cleanup' && caseId !== null) errors.push('--cleanup 不接受 --case');
  return { command, caseId, out, run, errors };
}

function yesNo(value) {
  return value ? 'yes' : 'no ';
}

function listCommand(root) {
  const cases = readCases(root);
  const problems = validateCases(cases);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`error: ${problem}`);
    console.error('案例清单不自洽，先修 scripts/review-eval/cases.json');
    process.exitCode = 2;
    return;
  }
  const result = listCases(cases, gitRunner(root));
  console.log('id    pr    head       mergeBase  ref   head  mergeBase');
  for (const row of result.rows) {
    console.log(
      `${row.id.padEnd(5)} ${String(row.pr ?? '-').padEnd(5)} ${row.head.padEnd(10)} ${row.mergeBase.padEnd(10)} ${yesNo(row.refOk)}  ${yesNo(row.headOk)}  ${yesNo(row.mergeOk)}`,
    );
  }
  if (result.ok) {
    console.log(`${result.rows.length} 条案例的三元组都可达`);
    return;
  }
  for (const problem of result.problems) console.error(`error: ${problem}`);
  process.exitCode = 1;
}

function prepareCommand(root, caseId, out) {
  const cases = readCases(root);
  const problems = validateCases(cases);
  if (problems.length > 0) throw new Error(`案例清单不自洽：${problems.join('；')}`);
  const entry = cases.find((item) => item.id === caseId);
  if (entry === undefined) throw new Error(`没有编号 ${caseId} 的案例`);
  const record = prepareCase({ caseMeta: entry, out, git: gitRunner(root) });
  console.log(`${entry.id}: 快照 ${record.worktree}`);
  console.log(`${entry.id}: diff 范围 ${record.diffRange}`);
  console.log(`${entry.id}: 派单 ${out}/dispatch/${entry.id}.md`);
  console.log(`${entry.id}: 答案 sha256 ${record.answerSha256 ?? '无（答案文件后面的 PR 再进来）'}`);
}

function cleanupCommand(root, run) {
  const git = gitRunner(root);
  const result = run === null ? cleanupAll({ git }) : cleanupRun({ out: run, git });
  for (const path of result.removed) console.log(`removed ${path}`);
  if (result.problems.length > 0) {
    for (const problem of result.problems) console.error(`error: ${problem}`);
    process.exitCode = 1;
    return;
  }
  console.log(`cleanup: ${result.removed.length} worktree(s) removed`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.errors.length > 0) {
    for (const message of args.errors) console.error(`error: ${message}`);
    console.error('跑 pnpm eval:review --help 看用法');
    process.exitCode = 2;
    return;
  }
  if (args.command === null || args.command === 'help') {
    console.log(helpText());
    return;
  }
  const root = process.env.REVIEW_EVAL_ROOT ?? ROOT;
  if (args.command === 'list') listCommand(root);
  else if (args.command === 'prepare') prepareCommand(root, args.caseId, args.out);
  else cleanupCommand(root, args.run);
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  try {
    main();
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
}
