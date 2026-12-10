import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CASES_FILE = 'scripts/review-eval/cases.json';
export const CASE_ID = /^[A-Z]\d{2}$/u;
const SET_NAMES = new Set(['tuning', 'test', 'control']);

export function pullRefOf(entry) {
  return typeof entry.pr === 'number' ? `refs/pull/${entry.pr}/head` : null;
}

export function readCases(root) {
  let text;
  try {
    text = readFileSync(join(root, CASES_FILE), 'utf8');
  } catch {
    throw new Error(`${CASES_FILE} 读不到，先补案例清单`);
  }
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed.cases)) throw new Error(`${CASES_FILE} 缺少 cases 数组`);
  const setOf = new Map();
  for (const [set, ids] of Object.entries(parsed.sets ?? {})) for (const id of ids) setOf.set(id, set);
  const covered = new Set(parsed.gateCovered ?? []);
  const layout = validateLayout(parsed.sets ?? {}, parsed.gateCovered ?? [], new Set(parsed.cases.map((entry) => entry.id)));
  if (layout.length > 0) throw new Error(layout.join('；'));
  return parsed.cases.map((entry) => ({
    ...entry,
    pullRef: pullRefOf(entry),
    set: setOf.get(entry.id) ?? null,
    gateCovered: covered.has(entry.id),
  }));
}

export function validateLayout(sets, gateCovered, knownIds) {
  const problems = [];
  const seen = new Set();
  for (const ids of Object.values(sets))
    for (const id of ids) {
      if (seen.has(id)) problems.push(`${id}: 同时进了 tuning、test、control 两段`);
      seen.add(id);
    }
  for (const id of gateCovered) if (!knownIds.has(id)) problems.push(`gateCovered 里的 ${id} 不在 cases 里`);
  return problems;
}

export function validateCases(cases) {
  const problems = [];
  const ids = new Set();
  for (const entry of cases) {
    const id = entry?.id;
    if (typeof id !== 'string' || !CASE_ID.test(id)) problems.push(`案例编号不合规：${JSON.stringify(id)}`);
    else if (ids.has(id)) problems.push(`案例编号重复：${id}`);
    else ids.add(id);
    for (const field of ['base', 'head', 'mergeBase']) {
      if (typeof entry[field] !== 'string' || entry[field] === '') problems.push(`${id}: 缺 ${field}`);
    }
    if (entry.pr !== null && !Number.isInteger(entry.pr)) problems.push(`${id}: pr 只能是整数或 null`);
    if (entry.control !== null && typeof entry.control !== 'string') problems.push(`${id}: control 只能是编号或 null`);
    if (!SET_NAMES.has(entry.set)) problems.push(`${id}: 不在 tuning、test、control 任一段里`);
  }
  const controlIds = new Set(cases.filter((entry) => entry.set === 'control').map((entry) => entry.id));
  for (const entry of cases) {
    if (entry.set === 'control') {
      if (entry.control !== null) problems.push(`${entry.id}: 对照案例不再指对照`);
      continue;
    }
    if (entry.control === null) problems.push(`${entry.id}: 缺对照案例`);
    else if (!controlIds.has(entry.control)) problems.push(`${entry.id}: 指向的对照 ${entry.control} 不在清单里`);
  }
  for (const id of controlIds) if (!ids.has(id)) problems.push(`对照 ${id} 不在 cases 里`);
  const tuning = cases.filter((entry) => entry.set === 'tuning').length;
  const test = cases.filter((entry) => entry.set === 'test').length;
  if (tuning === 0 || test === 0) problems.push('调参段与固定测试段都要有案例');
  return problems;
}

export function checkMergeBase(entry, git) {
  const actual = git(['merge-base', entry.base, entry.head]).trim();
  const pinned = git(['rev-parse', '--verify', `${entry.mergeBase}^{commit}`]).trim();
  if (actual !== pinned) throw new Error(`${entry.id}: mergeBase 记的是 ${entry.mergeBase}，实算是 ${actual}，先核清单`);
  return actual;
}

export function headReachable(entry, git) {
  try {
    git(['cat-file', '-e', `${entry.head}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

export function listCases(cases, git) {
  const rows = [];
  const problems = [];
  for (const entry of cases) {
    let refOk = true;
    if (entry.pullRef !== null) {
      try {
        git(['fetch', '--no-tags', 'origin', `${entry.pullRef}:refs/review-eval/pull/${entry.pr}`]);
      } catch (error) {
        refOk = false;
        problems.push(`${entry.id}: 拉不到 ${entry.pullRef}（${String(error.message).split(/\r?\n/u)[0]}）`);
      }
    }
    const headOk = headReachable(entry, git);
    if (!headOk) problems.push(`${entry.id}: 头提交 ${entry.head} 不在对象库里，不猜`);
    let mergeOk = true;
    if (headOk) {
      try {
        checkMergeBase(entry, git);
      } catch (error) {
        mergeOk = false;
        problems.push(error.message);
      }
    }
    rows.push({ id: entry.id, pr: entry.pr, head: entry.head, mergeBase: entry.mergeBase, refOk, headOk, mergeOk });
  }
  return { ok: problems.length === 0, rows, problems };
}
