#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TITLE_TYPES, parseTitle } from './commit-title.mjs';
import { isHighRiskPath, isRuleChangePath } from './review-rules.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIELD = '\u001f';
const RECORD = '\u001e';
const SIGNED_OFF = /^Signed-off-by: .+$/mu;
const VERIFIED_BY = /^Verified-by: .+$/mu;
const RULE_ROW = /^([+-])\|\s*([A-D]\d{2})\s*\|/u;
const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/u;
const FENCE = /^(?:```|~~~)/u;
const INTERNAL_LABEL = 'internal';
const INTERNAL_CHANNEL = '甲';
const PUBLIC_CHANNEL = '乙';
const HIGH_RISK_CHANNEL = '丙';
const VISIBLE_CHANGE_TITLE = '用户可见的变化';
const VERIFY_TITLE = '验证';
const DESCRIPTION_TITLE = '描述';
const REVIEW_TITLE = '独立评审';
const RISK_TITLE = '风险';
const CHANNEL_SECTIONS = new Map([
  [INTERNAL_CHANNEL, [VISIBLE_CHANGE_TITLE, VERIFY_TITLE]],
  [PUBLIC_CHANNEL, [VISIBLE_CHANGE_TITLE, VERIFY_TITLE, DESCRIPTION_TITLE, REVIEW_TITLE]],
  [HIGH_RISK_CHANNEL, [VISIBLE_CHANGE_TITLE, VERIFY_TITLE, DESCRIPTION_TITLE, REVIEW_TITLE, RISK_TITLE]],
]);
const MUTATION_TITLE = '变异';
const BUDGET_TITLE = '词数预算';
const BUDGET_FILE = 'scripts/doc-budgets.json';
const OVER_LIMIT_TITLE = '超出行数';
const MAX_CHANGED_LINES = 400;
const LINE_COUNT_EXCLUDED = new Set([
  'pnpm-lock.yaml',
  'CODE-MAP.md',
  'PROPOSITIONS.md',
  'docs/requirements/GLOSSARY.md',
  'docs/requirements/SAFETY.md',
  'docs/requirements/SAFETY.en.md',
]);
const LINE_COUNT_EXCLUDED_PREFIXES = ['e2e/', 'test/', '.i18n/'];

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

function normalizedRowText(line) {
  return line.slice(1).trim().replace(/\s+/gu, ' ');
}

export function parseChangedRules(diff) {
  const removed = new Map();
  const added = new Map();
  for (const line of diff.split(/\r?\n/u)) {
    const match = RULE_ROW.exec(line);
    if (match === null) continue;
    const rows = match[1] === '-' ? removed : added;
    if (!rows.has(match[2])) rows.set(match[2], new Set());
    rows.get(match[2]).add(normalizedRowText(line));
  }
  const changed = [];
  for (const [code, texts] of removed) {
    const addedTexts = added.get(code) ?? new Set();
    if ([...texts].some((text) => !addedTexts.has(text))) changed.push(code);
  }
  return changed.sort();
}

function parseBudgetFile(text) {
  if (text.trim() === '') return new Map();
  return new Map(Object.entries(JSON.parse(text)));
}

export function budgetRaisesBetween(beforeText, afterText) {
  const before = parseBudgetFile(beforeText);
  const after = parseBudgetFile(afterText);
  const numeric = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const raises = [];
  for (const [file, value] of after) {
    const afterLimit = numeric(value);
    if (afterLimit === null || !before.has(file)) {
      raises.push(file);
      continue;
    }
    const beforeLimit = numeric(before.get(file));
    if (beforeLimit === null || afterLimit > beforeLimit) raises.push(file);
  }
  return raises.sort();
}

export function parseChangedLineCount(numstatText) {
  let total = 0;
  for (const line of numstatText.split(/\r?\n/u)) {
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/u.exec(line);
    if (match === null) continue;
    const file = match[3];
    if (LINE_COUNT_EXCLUDED.has(file) || LINE_COUNT_EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix))) continue;
    if (match[1] !== '-') total += Number(match[1]);
    if (match[2] !== '-') total += Number(match[2]);
  }
  return total;
}

export function parseLabels(text) {
  return String(text ?? '')
    .split(',')
    .map((label) => label.trim())
    .filter((label) => label !== '');
}

export function channelOf({ labels = [], changedFiles = [] }) {
  const highRisk = changedFiles.filter(isHighRiskPath);
  if (labels.includes(INTERNAL_LABEL)) return { channel: INTERNAL_CHANNEL, highRisk };
  return { channel: highRisk.length > 0 ? HIGH_RISK_CHANNEL : PUBLIC_CHANNEL, highRisk };
}

function withoutFences(body) {
  const kept = [];
  let fenced = false;
  for (const line of body.split(/\r?\n/u)) {
    if (FENCE.test(line.trim())) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) kept.push(line);
  }
  return kept.join('\n');
}

function sectionsOf(body) {
  const sections = [];
  for (const line of body.split(/\r?\n/u)) {
    const heading = HEADING.exec(line);
    if (heading === null) {
      if (sections.length > 0) sections[sections.length - 1].lines.push(line);
    } else sections.push({ title: heading[1], lines: [] });
  }
  return sections;
}

function sectionHasContent(section) {
  return section.lines.some((line) => {
    const text = line.trim();
    return text !== '' && !(text.startsWith('<!--') && text.endsWith('-->'));
  });
}

export function evaluateContract({
  title,
  body = '',
  commits,
  changedFiles,
  labels = [],
  changedRules = [],
  budgetRaises = [],
  changedLines = 0,
}) {
  const errors = [];
  const warnings = [];
  const { channel, highRisk } = channelOf({ labels, changedFiles });
  for (const commit of commits) {
    if (!SIGNED_OFF.test(commit.body)) errors.push(`提交 ${commit.sha} 缺 Signed-off-by：${commit.subject}`);
    if (!VERIFIED_BY.test(commit.body)) warnings.push(`提交 ${commit.sha} 缺 Verified-by：${commit.subject}`);
  }
  if (parseTitle(title) === null) {
    errors.push(`PR 标题不符合格式：${title}；期望 类型(范围): 摘要，类型取 ${TITLE_TYPES.join('、')}，摘要至少 4 个非空白字符`);
  }
  const sections = sectionsOf(withoutFences(body));
  if (changedRules.length > 0) {
    const mutationSections = sections.filter((section) => section.title.includes(MUTATION_TITLE));
    if (mutationSections.length === 0) {
      errors.push(`docs/rules/REVIEW.md 删了或改写了规则行 ${changedRules.join(' ')}，PR 正文要有一节标题含「${MUTATION_TITLE}」的证据`);
    } else {
      if (!mutationSections.some(sectionHasContent)) {
        errors.push(`「${MUTATION_TITLE}」小节是空的，把每个被删或改写规则的变异证据逐条写进去`);
      }
      const mutationText = mutationSections.flatMap((section) => section.lines).join('\n');
      const missing = changedRules.filter((code) => !new RegExp(`(?<![A-Za-z0-9])${code}(?![A-Za-z0-9])`, 'u').test(mutationText));
      if (missing.length > 0) errors.push(`被删或改写的规则 ${missing.join(' ')} 没在变异小节出现，逐条证据对不上`);
    }
  }
  if (budgetRaises.length > 0) {
    const budgetSections = sections.filter((section) => section.title.includes(BUDGET_TITLE));
    if (budgetSections.length === 0) {
      errors.push(`${BUDGET_FILE} 调高了 ${budgetRaises.join(' ')} 的上限，PR 正文要有一节标题含「${BUDGET_TITLE}」并写明理由`);
    } else if (!budgetSections.some(sectionHasContent)) {
      errors.push(`「${BUDGET_TITLE}」小节是空的，把每个调高上限的文档与理由逐条写进去`);
    } else {
      const budgetText = budgetSections.flatMap((section) => section.lines).join('\n');
      const missing = budgetRaises.filter((file) => !budgetText.includes(file));
      if (missing.length > 0) errors.push(`被调高的文档 ${missing.join(' ')} 没在词数预算小节出现，理由对不上`);
    }
  }
  if (changedLines > MAX_CHANGED_LINES) {
    const overSections = sections.filter((section) => section.title.includes(OVER_LIMIT_TITLE));
    if (overSections.length === 0) {
      errors.push(`改动 ${changedLines} 行，超过 ${MAX_CHANGED_LINES} 行上限，PR 正文要有一节标题含「${OVER_LIMIT_TITLE}」并写明理由`);
    } else if (!overSections.some(sectionHasContent)) {
      errors.push(`「${OVER_LIMIT_TITLE}」小节是空的，把超出部分与理由逐条写进去`);
    }
  }
  for (const sectionTitle of CHANNEL_SECTIONS.get(channel)) {
    const matches = sections.filter((section) => section.title.includes(sectionTitle));
    if (matches.length === 0) {
      errors.push(`PR 正文缺「## ${sectionTitle}」一节；${channel}类通道要求这一节，没有内容就写「无」`);
    } else if (!matches.some(sectionHasContent)) {
      errors.push(`「${sectionTitle}」一节是空的；${channel}类通道要求这一节有正文，没有内容就写「无」`);
    }
  }
  if (channel === INTERNAL_CHANNEL && highRisk.length > 0) {
    warnings.push(`PR 打了 ${INTERNAL_LABEL} 标签却改到高风险路径 ${highRisk.join(' ')}；甲类只收内部改动，夹带高风险面就退回乙类重走`);
  }
  const hits = changedFiles.filter(isRuleChangePath);
  const notices = hits.length > 0 ? ['this PR changes the rules that judge it'] : [];
  return { errors, warnings, notices, hits, channel, highRisk };
}

function readCommits(base) {
  return parseCommits(git(['log', '--no-merges', `--format=%H${FIELD}%B${RECORD}`, `${base}..HEAD`]));
}

function readChangedFiles(base) {
  return git(['diff', '--name-only', `${base}...HEAD`])
    .split(/\r?\n/u)
    .filter((file) => file !== '');
}

function readChangedRules(base) {
  return parseChangedRules(git(['diff', '--unified=0', `${base}...HEAD`, '--', 'docs/rules/REVIEW.md']));
}

function gitShowText(spec) {
  try {
    return git(['show', spec]);
  } catch {
    return '';
  }
}

function readBudgetRaises(base) {
  return budgetRaisesBetween(gitShowText(`${base}:${BUDGET_FILE}`), gitShowText(`HEAD:${BUDGET_FILE}`));
}

function requireEnv(name) {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

function main() {
  const base = requireEnv('PR_BASE');
  const title = requireEnv('PR_TITLE');
  const body = process.env.PR_BODY ?? '';
  const labels = parseLabels(process.env.PR_LABELS);
  const changedFiles = readChangedFiles(base);
  const commits = readCommits(base);
  const result = evaluateContract({
    title,
    body,
    commits,
    changedFiles,
    labels,
    changedRules: readChangedRules(base),
    budgetRaises: readBudgetRaises(base),
    changedLines: parseChangedLineCount(git(['diff', '--numstat', `${base}...HEAD`])),
  });
  console.log(
    `pr-contract: 标签 ${labels.length === 0 ? '无' : labels.join(',')}；改动 ${changedFiles.length} 个文件；判为${result.channel}类`,
  );
  for (const file of result.highRisk) console.log(`pr-contract: 高风险路径 ${file}`);
  for (const warning of result.warnings) console.log(`::warning::${warning}`);
  for (const notice of result.notices) console.log(`::notice::${notice}`);
  for (const file of result.hits) process.stdout.write(git(['diff', `${base}...HEAD`, '--', file]));
  for (const error of result.errors) console.log(`::error::${error}`);
  if (result.errors.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `pr-contract ok: ${commits.length} commit(s) carry Signed-off-by, title and the ${result.channel}-channel body follow the contract`,
  );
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
