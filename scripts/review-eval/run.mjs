#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const CASES_FILE = 'scripts/review-eval/cases.json';
export const ANSWERS_DIR = 'scripts/review-eval/answers';
export const TEMP_ROOT = join(tmpdir(), 'dsh-reach-review-eval');
const HEADING = /^#{1,6}\s*(.+?)\s*$/u;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])\s+/u;
const NOTHING = /^(?:无|没有|none)[。.]?$/iu;
const SECTION_LABELS = [
  ['must', '必须改'],
  ['suggest', '建议改'],
  ['preexisting', '原本就有'],
];
const VERDICTS = new Set(['hit', 'half', 'miss']);
const CONTROL_VERDICTS = new Set(['fp', 'clean']);
const COMMAND_FLAGS = new Set(['--list', '--prepare', '--score', '--cleanup', '--help']);
const VALUE_FLAGS = new Set(['--case', '--out', '--run', '--model']);
const SETS = new Set(['tuning', 'test', 'control']);
const SEVERITIES = new Set(['must', 'suggest', 'none']);

function firstLine(error) {
  return String(error?.message ?? error).split(/\r?\n/u)[0];
}

function normalize(text) {
  return String(text).replaceAll('\\', '/').toLowerCase();
}

export function helpText() {
  return [
    'review-eval：独立评审者的黄金评估集。还原快照、生成盲审派单、按确定规则算分，不用模型当裁判。',
    '',
    '用法：pnpm eval:review <子命令>',
    '  --list                          列出全部案例，逐条 fetch pullRef、核 head 对象与合基点。任一条不可达即退出码 1，并写明原因。',
    '  --prepare --case <编号> --out <目录>  拉取该案例的 pullRef，把快照用 git worktree add --detach 还原到系统临时目录，写入不含答案的派单文件与三点 diff 范围。',
    '  --cleanup [--run <目录>]        删除还原出来的 worktree；给 --run 只清该运行记录里的，不给则清系统临时目录下的全部快照，最后 prune。',
    '  --score --run <目录>           读 <目录>/findings/<编号>.md 的发现原文，按下面的规则算分，写 scores.json 并打印分数表。',
    '  --help                          打印本说明。',
    '',
    '案例：scripts/review-eval/cases.json 存 id、pr、base、head、mergeBase、pullRef、答案、严重度、来源与对照；13 条历史缺陷案例分调参段与固定测试段，另加对照池，对照案例没有答案。',
    '答案：scripts/review-eval/answers/<编号>.json 存一句话答案、mustMention、严重度与来源。mustMention 是一个文件路径加若干组标识符，每组里提到任意一个就算。',
    '还原：diff 范围一律用合基点三点 diff <mergeBase>...<head>；mergeBase 必须等于 git merge-base base head，不等就报错不猜。头提交只认 refs/pull/<号>/head 拉下来的对象，拉不到同样报错。',
    '',
    '算分规则（确定性，不调模型）：',
    '1. 只看发现原文里「必须改」与「建议改」两栏。同一栏里同时提到 mustMention.file（整条路径或文件名）与每一组至少一个标识符，记命中 1。',
    '2. 两栏提到文件但没对上全部标识符组，记半中 0.5；提到标识符却没提文件，不计。',
    '3. 两栏都没提文件，记漏 0。',
    '4. 机制说中但写在「原本就有」栏的，仍记漏，另在 section 栏记 preexisting，留给三档观察用。',
    '5. 对照案例只数误报：必须改栏每出现一条发现记一条误报，建议改栏不计；对照案例不产生命中。',
    '6. 分母：命中和半中各按组统计必须改级与建议级命中率；标了 gate-covered 的案例仍算分但不进分母；调参段与固定测试段分开统计，不合成一个总分。',
    '7. 耗时与催促次数来自 <目录>/run.json 里每条案例的 startedAt、finishedAt 与 nudges，一并写进 scores.json。',
    '',
    '覆盖：在 <目录>/overrides.txt 里一行写「案例 判定」，可以纠正判错的条目。缺陷案例只认 hit、half、miss，对照案例只认 fp、clean；拼错案例号或判定即报错。',
    '封存：--prepare 时把答案文件的 sha256 写进 run.json，--score 时复核，对不上说明答案在派单后被改过，直接报错。',
    '',
    '本命令不进 pnpm check 串，也不登记观察名单：它只产分数表，不产 pass/fail。自测不联网、不碰真 git。',
    '',
    '环境变量：REVIEW_EVAL_ROOT 可把案例目录指到别处，默认是仓库根。',
  ].join('\n');
}

export function gitRunner(root = ROOT) {
  return (args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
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
    if (arg.startsWith('--')) {
      errors.push(`未知参数：${arg}`);
      continue;
    }
    if (!VALUE_FLAGS.has(argv[index - 1] ?? '')) errors.push(`多余的参数：${arg}`);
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
  if (command === 'score' && run === null) errors.push('--score 需要 --run <目录>');
  if (command === 'list' && run !== null) errors.push('--list 不接受 --run');
  return { command, caseId, out, run, model, errors };
}

export function readCases(root = ROOT) {
  const parsed = JSON.parse(readFileSync(join(root, CASES_FILE), 'utf8'));
  if (!Array.isArray(parsed.cases)) throw new Error(`${CASES_FILE} 缺少 cases 数组`);
  return parsed.cases;
}

export function readAnswerText(root, id) {
  return readFileSync(join(root, ANSWERS_DIR, `${id}.json`), 'utf8');
}

export function sha256Text(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function readAnswers(root, cases) {
  const answers = new Map();
  for (const entry of cases) {
    if (entry.set === 'control') continue;
    const text = readAnswerText(root, entry.id);
    answers.set(entry.id, { ...JSON.parse(text), raw: text });
  }
  return answers;
}

export function validateCases(cases) {
  const problems = [];
  const ids = new Set();
  for (const entry of cases) {
    const id = entry?.id;
    if (typeof id !== 'string' || !/^[A-Z]\d{2}$/u.test(id)) problems.push(`案例编号不合规：${JSON.stringify(id)}`);
    else if (ids.has(id)) problems.push(`案例编号重复：${id}`);
    else ids.add(id);
    for (const field of ['base', 'head', 'mergeBase']) {
      if (typeof entry[field] !== 'string' || entry[field] === '') problems.push(`${id}: 缺 ${field}`);
    }
    if (!SETS.has(entry.set)) problems.push(`${id}: set 只能是 tuning、test、control`);
    if (!SEVERITIES.has(entry.severity)) problems.push(`${id}: severity 只能是 must、suggest、none`);
    if (typeof entry.source !== 'string' || entry.source === '') problems.push(`${id}: 缺 source`);
    if (typeof entry.gateCovered !== 'boolean') problems.push(`${id}: gateCovered 必须是布尔值`);
    if (entry.pullRef !== null && typeof entry.pullRef !== 'string') problems.push(`${id}: pullRef 只能是字符串或 null`);
    if (entry.set === 'control') {
      if (entry.answer !== null) problems.push(`${id}: 对照案例不写答案`);
    } else if (typeof entry.answer !== 'string' || entry.answer === '') problems.push(`${id}: 缺一句话答案`);
  }
  const controlIds = new Set(cases.filter((entry) => entry.set === 'control').map((entry) => entry.id));
  for (const entry of cases) {
    if (entry.set === 'control' || entry.control === null) continue;
    if (!controlIds.has(entry.control)) problems.push(`${entry.id}: 指向的对照 ${entry.control} 不在清单里`);
  }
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

export function listCases(cases, git = gitRunner()) {
  const rows = [];
  const problems = [];
  for (const entry of cases) {
    let refOk = true;
    if (typeof entry.pullRef === 'string' && entry.pullRef !== '') {
      try {
        git(['fetch', '--no-tags', 'origin', `${entry.pullRef}:refs/review-eval/pull/${entry.pr}`]);
      } catch (error) {
        refOk = false;
        problems.push(`${entry.id}: 拉不到 ${entry.pullRef}（${firstLine(error)}）`);
      }
    }
    let headOk = false;
    try {
      git(['cat-file', '-e', `${entry.head}^{commit}`]);
      headOk = true;
    } catch {
      problems.push(`${entry.id}: 头提交 ${entry.head} 不在对象库里，不猜`);
    }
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

export function buildDispatch(entry, worktree, diffRange) {
  return [
    `# 盲审派单 ${entry.id}`,
    '',
    `- 快照：${worktree}`,
    `- diff 范围：${diffRange}`,
    '- 要求：只读审读，不打开 .env，不派生子代理，不改快照里的文件',
    '',
    `先跑 \`git diff ${diffRange}\` 看改动，再按仓库评审规则 \`docs/rules/REVIEW.md\` 与 \`docs/rules/LESSONS.md\` 读改动文件全文与相关调用点。`,
    '',
    '输出：结论一行，然后分「必须改」「建议改」「原本就有」三栏；每条写 file:line、触发条件、实际行为。',
    '',
  ].join('\n');
}

export function readRound(out) {
  const path = join(out, 'run.json');
  if (!existsSync(path)) return { version: 1, createdAt: new Date().toISOString(), model: null, cases: {} };
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  if (parsed.cases === undefined) parsed.cases = {};
  return parsed;
}

function writeRound(out, round) {
  writeFileSync(join(out, 'run.json'), `${JSON.stringify(round, null, 2)}\n`);
}

export function prepareCase({ caseMeta, out, answers, tempRoot = TEMP_ROOT, git = gitRunner() }) {
  const entry = caseMeta;
  if (typeof entry.pullRef === 'string' && entry.pullRef !== '') {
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
  mkdirSync(join(out, 'dispatch'), { recursive: true });
  const diffRange = `${entry.mergeBase}...${entry.head}`;
  writeFileSync(join(out, 'dispatch', `${entry.id}.md`), buildDispatch(entry, worktree, diffRange));
  const round = readRound(out);
  const answer = answers.get(entry.id);
  round.cases[entry.id] = {
    pr: entry.pr,
    base: entry.base,
    head: entry.head,
    mergeBase: entry.mergeBase,
    pullRef: entry.pullRef,
    diffRange,
    worktree,
    answerSha256: answer === undefined ? null : sha256Text(answer.raw),
    sealedAt: new Date().toISOString(),
  };
  writeRound(out, round);
  return round.cases[entry.id];
}

export function cleanupRun({ root = ROOT, out, git = gitRunner(root) }) {
  const round = readRound(out);
  const removed = [];
  const problems = [];
  for (const [id, entry] of Object.entries(round.cases)) {
    if (typeof entry.worktree !== 'string' || entry.worktree === '') continue;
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

export function cleanupAll({ root = ROOT, tempRoot = TEMP_ROOT, git = gitRunner(root) }) {
  const removed = [];
  const problems = [];
  const listing = git(['worktree', 'list', '--porcelain']);
  const paths = listing
    .split(/\r?\n/u)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
  for (const path of paths) {
    if (!normalize(path).startsWith(normalize(tempRoot))) continue;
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

function sectionKeyOf(title) {
  for (const [key, label] of SECTION_LABELS) if (title.includes(label)) return key;
  return null;
}

export function parseFindings(text) {
  const found = { must: [], suggest: [], preexisting: [] };
  let current = null;
  for (const line of String(text).split(/\r?\n/u)) {
    const heading = HEADING.exec(line);
    if (heading !== null) {
      current = sectionKeyOf(heading[1]);
      continue;
    }
    if (current !== null) found[current].push(line);
  }
  return { must: found.must.join('\n'), suggest: found.suggest.join('\n'), preexisting: found.preexisting.join('\n') };
}

export function countFindings(text) {
  const lines = String(text)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const items = lines.filter((line) => LIST_ITEM.test(line));
  if (items.length > 0) {
    return items.filter((line) => {
      const body = line.replace(LIST_ITEM, '').trim();
      return !NOTHING.test(body);
    }).length;
  }
  return lines.filter((line) => !NOTHING.test(line)).length > 0 ? 1 : 0;
}

function fileAliases(file) {
  const normalized = normalize(file);
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  return base.length >= 6 ? [normalized, base] : [normalized];
}

export function judgeFinding(answer, findings) {
  const aliases = fileAliases(answer.mustMention.file);
  const groups = answer.mustMention.groups.map((group) => group.map(normalize));
  const texts = {
    must: normalize(findings.must),
    suggest: normalize(findings.suggest),
    preexisting: normalize(findings.preexisting),
  };
  const mentionsFile = (text) => aliases.some((candidate) => text.includes(candidate));
  const groupsIn = (text) => groups.map((group) => group.some((token) => text.includes(token)));
  for (const key of ['must', 'suggest']) {
    const hits = groupsIn(texts[key]);
    if (mentionsFile(texts[key]) && hits.every(Boolean)) return { verdict: 'hit', section: key, matchedGroups: hits };
  }
  const observed = ['must', 'suggest', 'preexisting'].find((key) => mentionsFile(texts[key]) && groupsIn(texts[key]).every(Boolean));
  const half = ['must', 'suggest'].some((key) => mentionsFile(texts[key]));
  const combined = `${texts.must}\n${texts.suggest}`;
  return { verdict: half ? 'half' : 'miss', section: observed ?? 'none', matchedGroups: groupsIn(combined) };
}

export function parseOverrides(text, cases = readCases()) {
  const byId = new Map(cases.map((entry) => [entry.id, entry]));
  const overrides = new Map();
  for (const raw of String(text).split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const fields = line.split(/\s+/u);
    if (fields.length !== 2) throw new Error(`覆盖说明每行只写「案例 判定」，这行读不懂：${line}`);
    const [id, verdict] = fields;
    const entry = byId.get(id);
    if (entry === undefined) throw new Error(`覆盖说明里的案例 ${id} 不在清单里`);
    const allowed = entry.set === 'control' ? CONTROL_VERDICTS : VERDICTS;
    if (!allowed.has(verdict)) throw new Error(`覆盖说明的判定 ${verdict} 不对：${id} 只认 ${[...allowed].join('、')}`);
    overrides.set(id, verdict);
  }
  return overrides;
}

function elapsedBetween(startedAt, finishedAt) {
  if (typeof startedAt !== 'string' || typeof finishedAt !== 'string') return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  return Number.isFinite(start) && Number.isFinite(end) ? end - start : null;
}

export function scoreRound({ cases, answers, findings, overrides = new Map(), runRecord = { cases: {} } }) {
  const results = [];
  const answerHashes = {};
  for (const entry of cases) {
    if (!findings.has(entry.id)) continue;
    const text = findings.get(entry.id);
    const timing = runRecord.cases?.[entry.id] ?? {};
    const elapsedMs = elapsedBetween(timing.startedAt, timing.finishedAt);
    const nudges = typeof timing.nudges === 'number' ? timing.nudges : 0;
    const override = overrides.get(entry.id) ?? null;
    if (entry.set === 'control') {
      const sections = parseFindings(text);
      const counted = countFindings(sections.must);
      const falsePositives = override === 'clean' ? 0 : override === 'fp' ? Math.max(1, counted) : counted;
      results.push({
        id: entry.id,
        set: 'control',
        severity: 'none',
        source: entry.source,
        verdict: falsePositives > 0 ? 'fp' : 'clean',
        section: falsePositives > 0 ? 'must' : 'none',
        matchedGroups: [],
        extraMust: 0,
        falsePositives,
        elapsedMs,
        nudges,
        override,
        excluded: null,
      });
      continue;
    }
    const answer = answers.get(entry.id);
    if (answer === undefined) throw new Error(`${entry.id} 缺少答案文件，无法评分`);
    const sections = parseFindings(text);
    const judged = judgeFinding(answer, sections);
    const verdict = override ?? judged.verdict;
    answerHashes[entry.id] = { sha256: sha256Text(answer.raw ?? JSON.stringify(answer)), severity: entry.severity, source: entry.source };
    results.push({
      id: entry.id,
      set: entry.set,
      severity: entry.severity,
      source: entry.source,
      verdict,
      section: judged.section,
      matchedGroups: judged.matchedGroups,
      extraMust: Math.max(0, countFindings(sections.must) - (judged.section === 'must' ? 1 : 0)),
      falsePositives: 0,
      elapsedMs,
      nudges,
      override,
      excluded: entry.gateCovered ? 'gate-covered' : null,
    });
  }
  return { results, answerHashes, model: runRecord.model ?? null, createdAt: runRecord.createdAt ?? null };
}

function tallyOf(entries) {
  return {
    hits: entries.filter((entry) => entry.verdict === 'hit').length,
    half: entries.filter((entry) => entry.verdict === 'half').length,
    miss: entries.filter((entry) => entry.verdict === 'miss').length,
    total: entries.length,
  };
}

export function summarize(results) {
  const included = results.filter((entry) => entry.set !== 'control' && entry.excluded !== 'gate-covered');
  const controls = results.filter((entry) => entry.set === 'control');
  return {
    must: tallyOf(included.filter((entry) => entry.severity === 'must')),
    suggest: tallyOf(included.filter((entry) => entry.severity === 'suggest')),
    control: {
      falsePositives: controls.filter((entry) => entry.falsePositives > 0).length,
      clean: controls.filter((entry) => entry.falsePositives === 0).length,
      total: controls.length,
    },
    tuning: {
      hits: results.filter((entry) => entry.set === 'tuning' && entry.verdict === 'hit').length,
      total: results.filter((entry) => entry.set === 'tuning').length,
    },
    test: {
      hits: results.filter((entry) => entry.set === 'test' && entry.verdict === 'hit').length,
      total: results.filter((entry) => entry.set === 'test' && entry.excluded !== 'gate-covered').length,
    },
    gateCovered: results.filter((entry) => entry.excluded === 'gate-covered').length,
  };
}

export function scoresDocument(round) {
  return {
    generatedAt: new Date().toISOString(),
    model: round.model ?? null,
    answers: round.answerHashes,
    results: round.results,
    summary: summarize(round.results),
    overrideProblems: round.overrideProblems ?? [],
  };
}

function formatMs(value) {
  if (typeof value !== 'number') return '-';
  const seconds = Math.round(value / 1000);
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
}

export function renderTable(round) {
  const lines = ['id    set       severity  verdict  section      extra  fp  elapsed  nudges'];
  for (const entry of round.results) {
    const flags = [entry.excluded ? entry.excluded : '', entry.override ? `覆盖=${entry.override}` : ''].filter((flag) => flag !== '');
    lines.push(
      [
        entry.id.padEnd(5),
        entry.set.padEnd(9),
        entry.severity.padEnd(9),
        entry.verdict.padEnd(8),
        entry.section.padEnd(12),
        String(entry.extraMust ?? 0).padEnd(6),
        String(entry.falsePositives ?? 0).padEnd(2),
        formatMs(entry.elapsedMs).padEnd(8),
        String(entry.nudges ?? 0),
        ...flags,
      ].join(' '),
    );
  }
  const summary = summarize(round.results);
  lines.push(
    `必须改：命中 ${summary.must.hits} / 半中 ${summary.must.half} / 漏 ${summary.must.miss}，共 ${summary.must.total} 条（gate-covered 不进分母）`,
  );
  lines.push(
    `建议改：命中 ${summary.suggest.hits} / 半中 ${summary.suggest.half} / 漏 ${summary.suggest.miss}，共 ${summary.suggest.total} 条`,
  );
  lines.push(`对照：必须改级误报 ${summary.control.falsePositives} / ${summary.control.total} 条`);
  lines.push(
    `调参段：命中 ${summary.tuning.hits} / ${summary.tuning.total}；固定测试段：命中 ${summary.test.hits} / ${summary.test.total}`,
  );
  return lines.join('\n');
}

export function scoreCommand({ root = ROOT, runDir }) {
  const cases = readCases(root);
  const answers = readAnswers(root, cases);
  const findingsDir = join(runDir, 'findings');
  const findings = new Map();
  for (const entry of cases) {
    const file = join(findingsDir, `${entry.id}.md`);
    if (existsSync(file)) findings.set(entry.id, readFileSync(file, 'utf8'));
  }
  if (findings.size === 0) throw new Error(`${findingsDir} 下没有发现原文，无从算分`);
  const round = readRound(runDir);
  const overrideFile = join(runDir, 'overrides.txt');
  const overrides = parseOverrides(existsSync(overrideFile) ? readFileSync(overrideFile, 'utf8') : '', cases);
  const scored = scoreRound({ cases, answers, findings, overrides, runRecord: round });
  const sealed = {};
  const drift = [];
  for (const [id, entry] of Object.entries(round.cases)) {
    if (typeof entry.answerSha256 !== 'string') continue;
    const actual = sha256Text(readAnswerText(root, id));
    sealed[id] = { expected: entry.answerSha256, ok: actual === entry.answerSha256 };
    if (actual !== entry.answerSha256) drift.push(`${id}: 答案文件在派单后被改过，sha256 对不上`);
  }
  if (drift.length > 0) throw new Error(drift.join('；'));
  const doc = {
    ...scoresDocument(scored),
    sealed,
    findings: Object.fromEntries([...findings].map(([id, text]) => [id, { bytes: Buffer.byteLength(text) }])),
  };
  writeFileSync(join(runDir, 'scores.json'), `${JSON.stringify(doc, null, 2)}\n`);
  return { doc, round: scored };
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
  const root = process.env.REVIEW_EVAL_ROOT === undefined ? ROOT : process.env.REVIEW_EVAL_ROOT;
  const git = gitRunner(root);
  if (args.command === 'list') {
    const result = listCases(readCases(root), git);
    console.log('id    pr    head       mergeBase  ref   head  mergeBase');
    for (const row of result.rows) {
      console.log(
        `${row.id.padEnd(5)} ${String(row.pr ?? '-').padEnd(5)} ${row.head.padEnd(10)} ${row.mergeBase.padEnd(10)} ${yesNo(row.refOk)}  ${yesNo(row.headOk)}  ${yesNo(row.mergeOk)}`,
      );
    }
    if (result.ok) {
      console.log(`${result.rows.length} 条案例的三元组都可达`);
    } else {
      for (const problem of result.problems) console.error(`error: ${problem}`);
      process.exitCode = 1;
    }
    return;
  }
  if (args.command === 'prepare') {
    const cases = readCases(root);
    const entry = cases.find((item) => item.id === args.caseId);
    if (entry === undefined) throw new Error(`没有编号 ${args.caseId} 的案例`);
    mkdirSync(args.out, { recursive: true });
    const record = prepareCase({ caseMeta: entry, out: args.out, answers: readAnswers(root, cases), git });
    console.log(`${entry.id}: 快照 ${record.worktree}`);
    console.log(`${entry.id}: diff 范围 ${record.diffRange}`);
    console.log(`${entry.id}: 派单 ${join(args.out, 'dispatch', `${entry.id}.md`)}`);
    console.log(`${entry.id}: 答案 sha256 ${record.answerSha256 ?? '无（对照案例）'}`);
    return;
  }
  if (args.command === 'cleanup') {
    const result = args.run === null ? cleanupAll({ root, git }) : cleanupRun({ root, out: args.run, git });
    for (const path of result.removed) console.log(`removed ${path}`);
    if (result.problems.length > 0) {
      for (const problem of result.problems) console.error(`error: ${problem}`);
      process.exitCode = 1;
      return;
    }
    console.log(`cleanup: ${result.removed.length} worktree(s) removed`);
    return;
  }
  if (args.command === 'score') {
    const { doc, round } = scoreCommand({ root, runDir: args.run });
    console.log(renderTable(round));
    console.log(`scores.json 已写入 ${join(args.run, 'scores.json')}，${doc.results.length} 条结果`);
  }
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
