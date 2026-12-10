#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUDGET_FILE = 'scripts/doc-budgets.json';
const EXCLUDED = new Set([
  '.github/THIRD_PARTY_NOTICES.md',
  'CODE_OF_CONDUCT.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
  'CODE-MAP.md',
  'PROPOSITIONS.md',
  'docs/rules/LESSONS.md',
]);
const MARGIN = 1.05;
const GEN_START = /<!--\s*gen:([\w-]+) start\s*-->/u;
const GEN_END = /<!--\s*gen:([\w-]+) end\s*-->/u;

function helpText() {
  return [
    'check-doc-budgets.mjs：文档词数预算只降不升。',
    '',
    '用法：node scripts/check-doc-budgets.mjs [--list | --write | --help]',
    '',
    '范围：全部被跟踪的 Markdown，排除 .github/THIRD_PARTY_NOTICES.md、CODE_OF_CONDUCT.md、PR 与议题模板（.github/PULL_REQUEST_TEMPLATE.md 与 .github/ISSUE_TEMPLATE/ 下的文件）、CODE-MAP.md 与 PROPOSITIONS.md（都由脚本生成）与 docs/rules/LESSONS.md（按日期追加的教训记录）。',
    '计数：生成区（<!-- gen:… start --> 到 <!-- gen:… end --> 之间）不计入；中文文档按非空白字符数计，文件名以 .en.md 结尾的按词数计（按空白切分）。',
    '上限清单：scripts/doc-budgets.json，一份文档一行键值。--write 按当前用量加 5% 余量生成清单（向上取整），只在建清单时用一次，之后不要随手重写。',
    '--list 打印每份常驻文档的当前用量与上限。超过上限即红，并打印超出多少；清单里缺条目或多出已不存在文档的条目也红。',
    '只降不升由 PR 契约守：diff 调高任一上限或新增条目时，PR 正文必须有一节标题含「词数预算」并写理由（见 scripts/pr-contract.mjs）。',
    '本门禁已强制：不在观察名单里（scripts/gates-observe.json），超出上限直接让 pnpm check 变红。',
  ].join('\n');
}

export function stripGenerated(text) {
  let open = null;
  return text
    .split(/\r?\n/u)
    .map((line) => {
      if (open === null) {
        const start = GEN_START.exec(line);
        if (start !== null) {
          open = start[1];
          return '';
        }
        return line;
      }
      const end = GEN_END.exec(line);
      if (end !== null && end[1] === open) open = null;
      return '';
    })
    .join('\n');
}

export function isResident(file) {
  return file.endsWith('.md') && !EXCLUDED.has(file) && file !== '.github/ISSUE_TEMPLATE' && !file.startsWith('.github/ISSUE_TEMPLATE/');
}

export function isEnglish(file) {
  return file.endsWith('.en.md');
}

export function measure(text, english) {
  const body = stripGenerated(text);
  if (english) return body.split(/\s+/u).filter((word) => word !== '').length;
  return [...body.replace(/\s/gu, '')].length;
}

export function evaluateBudgets(usages, budgets) {
  const problems = [];
  for (const [file, usage] of usages) {
    const limit = budgets.get(file);
    if (limit === undefined) {
      problems.push(`${file} 缺少词数预算条目（当前用量 ${usage}）`);
    } else if (usage > limit) {
      problems.push(`${file} 当前用量 ${usage}，上限 ${limit}，超出 ${usage - limit}`);
    }
  }
  for (const file of budgets.keys()) {
    if (!usages.has(file)) problems.push(`${BUDGET_FILE} 里有已不存在的文档条目：${file}`);
  }
  return problems;
}

function trackedMarkdown() {
  const stdout = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return stdout
    .split('\0')
    .filter((name) => name.endsWith('.md'))
    .sort();
}

function currentUsages() {
  const usages = new Map();
  for (const file of trackedMarkdown().filter(isResident)) {
    usages.set(file, measure(readFileSync(join(ROOT, file), 'utf8'), isEnglish(file)));
  }
  return usages;
}

function readBudgets() {
  if (!existsSync(join(ROOT, BUDGET_FILE))) return new Map();
  const parsed = JSON.parse(readFileSync(join(ROOT, BUDGET_FILE), 'utf8'));
  return new Map(Object.entries(parsed));
}

export function formattedBudgets(usages) {
  const budgets = {};
  for (const file of [...usages.keys()].sort()) budgets[file] = Math.ceil(usages.get(file) * MARGIN);
  return `${JSON.stringify(budgets, null, 2)}\n`;
}

function c220ChineseCountingSkipsGenerated() {
  assert.equal(measure('正文 四个 字。', false), [...'正文四个字。'].length, '中文按去空白后的字符数计');
  const text = ['正文。', '<!-- gen:demo start -->', '生成区里的全部内容都不算数', '<!-- gen:demo end -->', '收尾。'].join('\n');
  assert.equal(measure(text, false), [...'正文。收尾。'].length, '生成区不计入中文用量');
}

function c221EnglishCountingSkipsGenerated() {
  assert.equal(measure('one two  three\nfour.', true), 4, '英文按空白切分的词数计');
  const text = ['one two.', '<!-- gen:demo start -->', 'many generated words here now', '<!-- gen:demo end -->', 'three.'].join('\n');
  assert.equal(measure(text, true), 3, '生成区不计入英文用量');
}

function c222OverBudgetIsReported() {
  const usages = new Map([
    ['README.md', 101],
    ['GUIDE.md', 100],
  ]);
  const budgets = new Map([
    ['README.md', 100],
    ['GUIDE.md', 100],
  ]);
  assert.deepEqual(
    evaluateBudgets(usages, budgets),
    ['README.md 当前用量 101，上限 100，超出 1'],
    '超限应打印超出多少，恰好等于上限应通过',
  );
  assert.deepEqual(evaluateBudgets(new Map([['README.md', 1]]), new Map()), ['README.md 缺少词数预算条目（当前用量 1）'], '缺条目应红');
  assert.deepEqual(
    evaluateBudgets(new Map(), new Map([['GONE.md', 10]])),
    [`${BUDGET_FILE} 里有已不存在的文档条目：GONE.md`],
    '多出已不存在文档的条目应红',
  );
}

function c223ResidentSetIsStable() {
  for (const excluded of [
    '.github/THIRD_PARTY_NOTICES.md',
    'CODE_OF_CONDUCT.md',
    '.github/PULL_REQUEST_TEMPLATE.md',
    '.github/ISSUE_TEMPLATE/bug_report.yml',
  ]) {
    assert.equal(isResident(excluded), false, `应排除：${excluded}`);
  }
  assert.equal(isResident('README.md'), true, '中文常驻文档应计入');
  assert.equal(isResident('docs/rules/LESSONS.md'), false, '错题本按日期追加，不进词数预算');
  assert.equal(isEnglish('README.en.md'), true, '.en.md 按英文词数计');
  assert.equal(isEnglish('README.md'), false, '中文文档不按词数计');
}

function C230GeneratedCodeMapIsExcluded() {
  assert.equal(isResident('CODE-MAP.md'), false, 'CODE-MAP.md 由脚本生成，不该进词数预算');
  const usages = currentUsages();
  assert.equal(usages.has('CODE-MAP.md'), false, '被排除的文件不该进预算计算结果');
  assert.equal(usages.has('docs/rules/LESSONS.md'), false, '错题本不该进预算计算结果');
}

function C232LessonsAreOutsideBudgets() {
  assert.equal(isResident('docs/rules/LESSONS.md'), false, '错题本按日期追加，不在预算范围');
  assert.equal(readBudgets().has('docs/rules/LESSONS.md'), false, '预算清单里不该有错题本条目');
}

function C233AgentsBudgetMatchesUsage() {
  const usage = currentUsages().get('AGENTS.md');
  assert.equal(readBudgets().get('AGENTS.md'), Math.ceil(usage * 1.05), 'AGENTS.md 上限应等于当前用量乘 1.05 向上取整');
}

function c224RealDocsStayWithinBudgets() {
  const problems = evaluateBudgets(currentUsages(), readBudgets());
  assert.deepEqual(problems, [], '受版本控制的常驻文档应在词数预算内');
}

const CHECKS = [
  ['C220', c220ChineseCountingSkipsGenerated],
  ['C221', c221EnglishCountingSkipsGenerated],
  ['C222', c222OverBudgetIsReported],
  ['C223', c223ResidentSetIsStable],
  ['C224', c224RealDocsStayWithinBudgets],
  ['C230', C230GeneratedCodeMapIsExcluded],
  ['C232', C232LessonsAreOutsideBudgets],
  ['C233', C233AgentsBudgetMatchesUsage],
];

function runCases() {
  let passed = 0;
  let failed = 0;
  for (const [id, run] of CHECKS) {
    try {
      run();
      passed += 1;
      console.log(`${id} ok`);
    } catch (error) {
      failed += 1;
      console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
      if (error.actual !== undefined) {
        for (const line of String(error.actual).split('\n')) console.log(`  | ${line}`);
      }
    }
  }
  console.log(`passed ${passed} / failed ${failed} / skipped 0`);
  if (failed > 0) process.exitCode = 1;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log(helpText());
  } else if (args.includes('--list')) {
    const usages = currentUsages();
    const budgets = readBudgets();
    for (const [file, usage] of usages) {
      const limit = budgets.get(file);
      console.log(`${file} ${usage}/${limit ?? '-'}${isEnglish(file) ? ' words' : ' chars'}`);
    }
  } else if (args.includes('--write')) {
    const usages = currentUsages();
    writeFileSync(join(ROOT, BUDGET_FILE), formattedBudgets(usages));
    console.log(`doc-budgets: wrote ${usages.size} budget(s) to ${BUDGET_FILE}`);
  } else {
    runCases();
  }
}
