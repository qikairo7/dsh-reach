#!/usr/bin/env node

import { fileURLToPath } from 'node:url';

import { listCases, readCases, validateCases } from './cases.mjs';
import { gitRunner } from './git.mjs';
import { panelCommand as mergePanelCommand, readAnswers, renderTable, scoreCommand as scoreRoundCommand } from './score.mjs';
import { cleanupAll, cleanupRun, prepareCase, roundDirOf } from './snapshot.mjs';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const COMMAND_FLAGS = new Set(['--list', '--prepare', '--cleanup', '--score', '--panel', '--help']);
const VALUE_FLAGS = new Set(['--case', '--out', '--run', '--model']);

export function helpText() {
  return [
    'review-eval：独立评审者的黄金评估集。',
    '用法：pnpm eval:review <子命令>',
    '  --list   列出全部案例，逐条 fetch pullRef、核 head 对象与合基点。任一条不可达即退出码 1，并写明原因。',
    '  --prepare --case <编号> --out <目录> [--model <名>]  拉取该案例的 pullRef，把快照用 git worktree add --detach 还原到系统临时目录，写入不含答案的派单文件与三点 diff 范围。给 --model 时派单与运行记录按模型分目录：<目录>/<模型>/dispatch/ 与 <目录>/<模型>/run.json，并建好 <目录>/<模型>/findings/。',
    '  --cleanup [--run <目录>]  删除还原出来的 worktree；给 --run 只清该运行记录里的，不给则清系统临时目录下的全部快照，最后 prune。',
    '  --score --run <目录>/<模型>  读该目录 findings/<编号>.md，写该目录 scores.json，model 字段取运行记录里的 model，没有时记 null；旧形状（一层 <目录>/findings/ 的记录）照样算分。覆盖读 <run 目录>/overrides.txt。',
    '  --panel --run <目录>  把 <目录> 下各模型目录 findings/ 里的发现原文按栏并成一份评审组发现，再按确定规则重算：看合并后的整栏文本，文件与每组标识符凑齐即算说中，两个模型各说一半也可能拼成命中；对照误报按合并后必须改栏的条目数计；耗时取各模型里先交的那个。覆盖读顶层 <目录>/overrides.txt，与 --score 的覆盖互不串用。写 <目录>/panel/scores.json 与 <目录>/panel/findings/。',
    '  --help   打印本说明。',
    '案例：scripts/review-eval/cases.json 存 id、pr、base、head、mergeBase 与对照案例；pullRef 由 pr 推成 refs/pull/<号>/head，没有 PR 号的提交记 null。',
    '分段：sets 里的 tuning 与 test 不重叠，gateCovered 列出的案例跑分时不算分母，对照案例不进命中统计。',
    '合基点：diff 范围一律用 <mergeBase>...<head>，mergeBase 必须等于 git merge-base base head，不等就报错不猜；头提交只认 fetch 下来的对象。',
    '运行记录：<out>/run.json 留每条案例的提交三元组、合基点、快照路径与答案 sha256；答案文件在 scripts/review-eval/answers/，prepare 时封存、score 时复核。',
    '算分：只看必须改与建议改两栏，扫描不越出这两栏。同栏同时提到答案文件的 file 与每组至少一个标识符（组里可以写机制关键词，散文词也计入，不限于代码名）记命中；只提到文件记半中；两栏都没提文件记漏。落在原本就有栏的不计分，即使机制说中也只记 section=preexisting 供观察，按栏计。对照只数必须改级误报。',
    '统计：必须改、建议改、调参段、固定测试段、对照误报分开，gate-covered 不进分母。覆盖：一行「案例 判定」，--score 读 <run 目录>/overrides.txt，--panel 读顶层 <目录>/overrides.txt，拼错即报错。耗时：run.json 的 startedAt、finishedAt 与 nudges 进 scores.json。',
    '本命令不进 pnpm check 串，也不登记观察名单：清单与快照只做可达性与还原，不产 pass/fail。自测不联网、不碰真 git。',
  ].join('\n');
}

export function parseArgs(argv) {
  const errors = [];
  const takeValue = (flag) => {
    const positions = argv.flatMap((arg, index) => (arg === flag ? [index] : []));
    if (positions.length === 0) return null;
    if (positions.length > 1) errors.push(`${flag} 重复出现，不能给两次`);
    const index = positions[0];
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
  const model = takeValue('--model');
  if (command === 'prepare') {
    if (caseId === null) errors.push('--prepare 需要 --case <编号>');
    if (out === null) errors.push('--prepare 需要 --out <目录>');
  }
  if (command === 'list' && run !== null) errors.push('--list 不接受 --run');
  if (command === 'prepare' && run !== null) errors.push('--prepare 不接受 --run');
  if (command === 'cleanup' && caseId !== null) errors.push('--cleanup 不接受 --case');
  if (command === 'score' && run === null) errors.push('--score 需要 --run <目录>');
  if (command === 'score' && (caseId !== null || out !== null)) errors.push('--score 不接受 --case 或 --out');
  if (command === 'panel') {
    if (run === null) errors.push('--panel 需要 --run <目录>');
    if (caseId !== null || out !== null) errors.push('--panel 不接受 --case 或 --out');
    if (model !== null) errors.push('--panel 不接受 --model，合并的是目录下全部模型');
  }
  if (command === 'list' && (caseId !== null || out !== null)) errors.push('--list 不接受 --case 或 --out');
  if (command === 'cleanup' && out !== null) errors.push('--cleanup 不接受 --out');
  if (model !== null && command !== 'prepare') errors.push('--model 只能配 --prepare，--score 直接把 --run 指到模型目录');
  return { command, caseId, out, run, model, errors };
}

function yesNo(value) {
  return value ? 'yes' : 'no ';
}

export function listCommand(root) {
  const cases = loadCases(root, true);
  if (cases === null) return;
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

function loadCases(root, exitOnProblem = false) {
  const cases = readCases(root);
  const problems = validateCases(cases);
  if (problems.length === 0) return cases;
  if (!exitOnProblem) throw new Error(`案例清单不自洽：${problems.join('；')}`);
  for (const problem of problems) console.error(`error: ${problem}`);
  console.error('案例清单不自洽，先修 scripts/review-eval/cases.json');
  process.exitCode = 2;
  return null;
}

function loadEvalInputs(root) {
  const cases = loadCases(root);
  return { cases, answers: readAnswers(root, cases) };
}

function prepareCommand(root, caseId, out, model) {
  const { cases, answers } = loadEvalInputs(root);
  const entry = cases.find((item) => item.id === caseId);
  if (entry === undefined) throw new Error(`没有编号 ${caseId} 的案例`);
  const record = prepareCase({ caseMeta: entry, out, answers, git: gitRunner(root), model });
  console.log(`${entry.id}: 快照 ${record.worktree}`);
  console.log(`${entry.id}: diff 范围 ${record.diffRange}`);
  console.log(`${entry.id}: 派单 ${roundDirOf(out, model)}/dispatch/${entry.id}.md`);
  console.log(`${entry.id}: 答案 sha256 ${record.answerSha256 ?? '无（对照案例）'}`);
}

function scoreCommand(root, run) {
  const { cases, answers } = loadEvalInputs(root);
  const { doc, round } = scoreRoundCommand({ root, runDir: run, cases, answers });
  console.log(renderTable(round));
  console.log(`scores.json 已写入 ${run}/scores.json，${doc.results.length} 条结果`);
}

function panelScoresCommand(root, run) {
  const { cases, answers } = loadEvalInputs(root);
  const { doc, models } = mergePanelCommand({ root, runDir: run, cases, answers });
  console.log(renderTable(doc));
  console.log(`合并分数表已写入 ${run}/panel/scores.json，模型：${models.join('、')}，${doc.results.length} 条结果`);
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
  else if (args.command === 'prepare') prepareCommand(root, args.caseId, args.out, args.model);
  else if (args.command === 'score') scoreCommand(root, args.run);
  else if (args.command === 'panel') panelScoresCommand(root, args.run);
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
