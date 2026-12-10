#!/usr/bin/env node

import { fileURLToPath } from 'node:url';

import { listCases, readCases, validateCases } from './cases.mjs';
import { gitRunner } from './git.mjs';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const COMMAND_FLAGS = new Set(['--list', '--help']);

export function helpText() {
  return [
    'review-eval：独立评审者的黄金评估集。',
    '用法：pnpm eval:review <子命令>',
    '  --list   列出全部案例，逐条 fetch pullRef、核 head 对象与合基点。任一条不可达即退出码 1，并写明原因。',
    '  --help   打印本说明。',
    '案例：scripts/review-eval/cases.json 存 id、pr、base、head、mergeBase 与对照案例；pullRef 由 pr 推成 refs/pull/<号>/head，没有 PR 号的提交记 null。',
    '分段：sets 里的 tuning 与 test 不重叠，gateCovered 列出的案例跑分时不算分母，对照案例不进命中统计。',
    '合基点：mergeBase 必须等于 git merge-base base head，不等就报错不猜；头提交只认 fetch 下来的对象。',
    '本命令不进 pnpm check 串，也不登记观察名单：这份清单只核可达性，不产 pass/fail。自测不联网、不碰真 git。',
  ].join('\n');
}

export function parseArgs(argv) {
  const errors = [];
  const given = [...COMMAND_FLAGS].filter((flag) => argv.includes(flag));
  if (given.length > 1) errors.push(`一次只能跑一个子命令：${given.join(' ')}`);
  for (const arg of argv) {
    if (COMMAND_FLAGS.has(arg)) continue;
    errors.push(arg.startsWith('--') ? `未知参数：${arg}` : `多余的参数：${arg}`);
  }
  return { command: given.length === 1 ? given[0].slice(2) : null, errors };
}

function yesNo(value) {
  return value ? 'yes' : 'no ';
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

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) main();
