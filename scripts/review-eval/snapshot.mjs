import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { checkMergeBase } from './cases.mjs';

export const TEMP_ROOT = join(tmpdir(), 'dsh-reach-review-eval');
const ROUND_FILE = 'run.json';
export const RULE_CANDIDATES = ['docs/rules/REVIEW.md', 'docs/rules/LESSONS.md', 'docs/REVIEW.md', 'docs/LESSONS.md'];

function firstLine(error) {
  return String(error?.message ?? error).split(/\r?\n/u)[0];
}

export function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function findRuleFiles(worktree) {
  return RULE_CANDIDATES.filter((file) => existsSync(join(worktree, file)));
}

export function buildDispatch(entry, worktree, diffRange) {
  const ruleFiles = findRuleFiles(worktree);
  const rules = [
    `先跑 \`git diff ${diffRange}\` 看改动，再按仓库评审规则读改动文件全文与相关调用点；评审规则以快照里实际存在的为准，本快照里有：`,
    ...ruleFiles.map((file) => `- ${file}`),
    '',
  ];
  const noRules = [
    `先跑 \`git diff ${diffRange}\` 看改动。本快照里没有评审规则文件（docs/rules/ 与 docs/ 下都没有），自己找：翻快照里的说明文档，按找到的规则读改动文件全文与相关调用点。`,
    '',
  ];
  return [
    `# 盲审派单 ${entry.id}`,
    '',
    `- 快照：${worktree}`,
    `- diff 范围：${diffRange}`,
    '- 要求：只读审读，不打开 .env，不派生子代理，不改快照里的文件',
    '',
    ...(ruleFiles.length > 0 ? rules : noRules),
    '输出：结论一行，然后分「必须改」「建议改」「原本就有」三栏；每条写 file:line、触发条件、实际行为。',
    '',
  ].join('\n');
}

export function readRound(out) {
  const path = join(out, ROUND_FILE);
  if (!existsSync(path)) return { createdAt: new Date().toISOString(), cases: {} };
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  if (parsed.cases === undefined) parsed.cases = {};
  return parsed;
}

function writeRound(out, round) {
  writeFileSync(join(out, ROUND_FILE), `${JSON.stringify(round, null, 2)}\n`);
}

export const roundDirOf = (out, model) => (model === null ? out : join(out, model));

export function prepareCase({ caseMeta, out, answers = new Map(), tempRoot = TEMP_ROOT, git, model = null }) {
  const entry = caseMeta;
  if (entry.pullRef !== null) {
    try {
      git(['fetch', '--no-tags', 'origin', `${entry.pullRef}:refs/review-eval/pull/${entry.pr}`]);
    } catch (error) {
      throw new Error(`${entry.id}: 拉不到 ${entry.pullRef}（${firstLine(error)}），不猜`);
    }
  }
  try {
    git(['cat-file', '-e', `${entry.head}^{commit}`]);
  } catch {
    throw new Error(`${entry.id}: 拉不到 head ${entry.head}，不猜`);
  }
  checkMergeBase(entry, git);
  const worktree = join(tempRoot, `${entry.id}-${entry.head}`);
  if (existsSync(worktree)) git(['worktree', 'remove', '--force', worktree]);
  git(['worktree', 'add', '--detach', worktree, entry.head]);
  const diffRange = `${entry.mergeBase}...${entry.head}`;
  const roundDir = roundDirOf(out, model);
  mkdirSync(join(roundDir, 'dispatch'), { recursive: true });
  if (model !== null) mkdirSync(join(roundDir, 'findings'), { recursive: true });
  writeFileSync(join(roundDir, 'dispatch', `${entry.id}.md`), buildDispatch(entry, worktree, diffRange));
  const round = readRound(roundDir);
  if (model !== null) round.model = model;
  const answer = answers.get(entry.id);
  round.cases[entry.id] = {
    pr: entry.pr,
    base: entry.base,
    head: entry.head,
    mergeBase: entry.mergeBase,
    diffRange,
    worktree,
    answerSha256: answer === undefined ? null : sha256Text(answer.raw),
    sealedAt: new Date().toISOString(),
  };
  writeRound(roundDir, round);
  if (model !== null) {
    const top = readRound(out);
    top.cases[entry.id] = round.cases[entry.id];
    writeRound(out, top);
  }
  return round.cases[entry.id];
}

const normalizePath = (path) => resolve(path).replaceAll('\\', '/').toLowerCase();
const HEAD_SHAPE = /^[0-9a-f]{7,40}$/iu;

export function cleanupRun({ out, tempRoot = TEMP_ROOT, git }) {
  const round = readRound(out);
  const removed = [];
  const problems = [];
  const root = normalizePath(tempRoot);
  for (const [id, entry] of Object.entries(round.cases)) {
    if (typeof entry.worktree !== 'string' || entry.worktree === '') continue;
    const expected = normalizePath(join(tempRoot, `${id}-${entry.head}`));
    if (!HEAD_SHAPE.test(String(entry.head ?? '')) || !expected.startsWith(`${root}/`)) {
      problems.push(`${id}: 头提交不是 7 到 40 位十六进制，或路径跑出临时根，拒绝删除`);
      continue;
    }
    if (normalizePath(entry.worktree) !== expected) {
      problems.push(`${id}: 记录里的路径不在预期快照路径下，拒绝删除`);
      continue;
    }
    try {
      git(['worktree', 'remove', '--force', entry.worktree]);
      removed.push(entry.worktree);
    } catch (error) {
      problems.push(`${id}: 删不掉 ${entry.worktree}（${firstLine(error)}）`);
    }
  }
  try {
    git(['worktree', 'prune']);
  } catch (error) {
    problems.push(`prune 失败：${firstLine(error)}`);
  }
  return { removed, problems };
}

export function cleanupAll({ tempRoot = TEMP_ROOT, git }) {
  const removed = [];
  const problems = [];
  const paths = git(['worktree', 'list', '--porcelain'])
    .split(/\r?\n/u)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
  for (const path of paths) {
    if (!path.replaceAll('\\', '/').toLowerCase().startsWith(tempRoot.replaceAll('\\', '/').toLowerCase())) continue;
    try {
      git(['worktree', 'remove', '--force', path]);
      removed.push(path);
      if (existsSync(path)) rmSync(path, { recursive: true, force: true });
    } catch (error) {
      problems.push(`${path}: ${firstLine(error)}`);
    }
  }
  try {
    git(['worktree', 'prune']);
  } catch (error) {
    problems.push(`prune 失败：${firstLine(error)}`);
  }
  return { removed, problems };
}
