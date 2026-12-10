import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRound, sha256Text } from './snapshot.mjs';
export const ANSWERS_DIR = 'scripts/review-eval/answers';
export const PANEL_DIR = 'panel';
const COLUMNS = ['id', 'set', 'severity', 'verdict', 'section', 'falsePositives', 'elapsedMs', 'nudges', 'override', 'excluded'];
const HEADING = /^\s{0,3}#{1,6}\s*(.+?)\s*$/u;
const BOLD_LABEL = /^\s*(?:\*\*|__)\s*(必须改|建议改|原本就有)\s*[:：]?\s*(?:\*\*|__)\s*$/u;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])\s+/u;
const NOTHING = /^(?:无|没有|none)[。.]?$/iu;
const SECTION_LABELS = [
  ['must', '必须改'],
  ['suggest', '建议改'],
  ['preexisting', '原本就有'],
];
const VERDICTS = new Set(['hit', 'half', 'miss']);
const CONTROL_VERDICTS = new Set(['fp', 'clean']);
const normalize = (text) => String(text).replaceAll('\\', '/').toLowerCase();
const SCRIPT_PATH = /(?:^|\/)scripts\/|\.mjs$/u;
const canonical = (text) => normalize(text).replaceAll('_', '-').replaceAll('.mjs', '');
const toRow = (values) => Object.fromEntries(COLUMNS.map((key, index) => [key, values[index]]));
export const readAnswerText = (root, id) => readFileSync(join(root, ANSWERS_DIR, `${id}.json`), 'utf8');
export function readAnswers(root, cases) {
  const answers = new Map();
  for (const entry of cases) {
    if (entry.set === 'control') continue;
    const raw = readAnswerText(root, entry.id);
    const answer = JSON.parse(raw);
    const tokens = Array.isArray(answer.groups) ? answer.groups.flat() : [];
    const bad = [];
    if (typeof answer.file !== 'string' || answer.file === '') bad.push('file');
    if (typeof answer.answer !== 'string' || answer.answer === '') bad.push('一句话答案');
    if (!['must', 'suggest'].includes(answer.severity)) bad.push('severity');
    if (!Array.isArray(answer.groups) || answer.groups.length === 0 || tokens.length === 0) bad.push('groups');
    else if (tokens.some((token) => typeof token !== 'string' || token === '')) bad.push('groups 里的空标识符');
    if (bad.length > 0) throw new Error(`answers/${entry.id}.json 缺 ${bad.join('、')}`);
    answers.set(entry.id, { ...answer, raw });
  }
  return answers;
}
export function parseFindings(text) {
  const found = { must: [], suggest: [], preexisting: [] };
  let current = null;
  let sections = 0;
  for (const line of String(text).split(/\r?\n/u)) {
    const heading = HEADING.exec(line);
    const bold = heading === null ? BOLD_LABEL.exec(line) : null;
    const title = heading !== null ? heading[1] : bold !== null ? bold[1] : null;
    if (title !== null) {
      current = null;
      for (const [key, label] of SECTION_LABELS) {
        if (!title.includes(label)) continue;
        current = key;
        sections += 1;
      }
    } else if (current !== null) found[current].push(line);
  }
  for (const key of Object.keys(found)) found[key] = found[key].join('\n');
  found.found = sections > 0;
  return found;
}
export function countFindings(text) {
  const lines = String(text)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const items = lines.filter((line) => LIST_ITEM.test(line));
  if (items.length > 0) return items.filter((line) => !NOTHING.test(line.replace(LIST_ITEM, '').trim())).length;
  return lines.some((line) => !NOTHING.test(line)) ? 1 : 0;
}
const fileAliases = (file) => {
  const path = normalize(file);
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base.length >= 6 ? [path, base] : [path];
};
export function judgeFinding(answer, findings) {
  const aliases = fileAliases(answer.file);
  const groups = answer.groups.map((group) => group.map(normalize));
  const texts = ['must', 'suggest', 'preexisting'].map((key) => normalize(findings[key] ?? ''));
  const canonTexts = texts.map(canonical);
  const tokenIn = (index, token) =>
    texts[index].includes(token) || (SCRIPT_PATH.test(token) && canonTexts[index].includes(canonical(token)));
  const mentionsFile = (index) => aliases.some((candidate) => tokenIn(index, candidate));
  const groupsIn = (index) => groups.map((group) => group.some((token) => tokenIn(index, token)));
  const mustHits = groupsIn(0);
  const suggestHits = groupsIn(1);
  if (mentionsFile(0) && mustHits.every(Boolean)) return { verdict: 'hit', section: 'must', matchedGroups: mustHits };
  if (mentionsFile(1) && suggestHits.every(Boolean)) return { verdict: 'hit', section: 'suggest', matchedGroups: suggestHits };
  const observed = mentionsFile(2) && groupsIn(2).every(Boolean);
  const half = mentionsFile(0) || mentionsFile(1);
  return {
    verdict: half ? 'half' : 'miss',
    section: observed ? 'preexisting' : 'none',
    matchedGroups: groups.map((group) => group.some((token) => tokenIn(0, token) || tokenIn(1, token))),
  };
}
export function parseOverrides(text, cases) {
  const byId = new Map(cases.map((entry) => [entry.id, entry]));
  const overrides = new Map();
  for (const raw of String(text).split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const [id, verdict, extra] = line.split(/\s+/u);
    if (extra !== undefined) throw new Error(`覆盖说明每行只写「案例 判定」，这行读不懂：${line}`);
    const entry = byId.get(id);
    if (entry === undefined) throw new Error(`覆盖说明里的案例 ${id} 不在清单里`);
    const allowed = entry.set === 'control' ? CONTROL_VERDICTS : VERDICTS;
    if (!allowed.has(verdict)) throw new Error(`覆盖说明的判定 ${verdict} 不对：${id} 只认 ${[...allowed].join('、')}`);
    overrides.set(id, verdict);
  }
  return overrides;
}
const elapsedBetween = (startedAt, finishedAt) => {
  const start = Date.parse(startedAt ?? '');
  const end = Date.parse(finishedAt ?? '');
  return Number.isFinite(start) && Number.isFinite(end) ? end - start : null;
};
export function scoreRound({ cases, answers, findings, overrides = new Map(), runRecord = { cases: {} } }) {
  const results = [];
  const warnings = [];
  for (const entry of cases) {
    if (!findings.has(entry.id)) continue;
    const timing = runRecord.cases?.[entry.id] ?? {};
    const elapsedMs = elapsedBetween(timing.startedAt, timing.finishedAt);
    const nudges = typeof timing.nudges === 'number' ? timing.nudges : 0;
    const override = overrides.get(entry.id) ?? null;
    if (entry.set === 'control') {
      const sections = parseFindings(findings.get(entry.id));
      const counted = countFindings(sections.must);
      const falsePositives = override === 'clean' ? 0 : override === 'fp' ? Math.max(1, counted) : counted;
      const section = !sections.found ? '无法分栏' : falsePositives > 0 ? 'must' : 'none';
      if (!sections.found) warnings.push(`${entry.id}: 发现原文没有必须改/建议改/原本就有三栏标题，对照误报无法分栏，按干净记`);
      const cells = [
        entry.id,
        'control',
        'none',
        falsePositives > 0 ? 'fp' : 'clean',
        section,
        falsePositives,
        elapsedMs,
        nudges,
        override,
        null,
      ];
      results.push(toRow(cells));
      continue;
    }
    const answer = answers.get(entry.id);
    if (answer === undefined) throw new Error(`${entry.id} 缺少答案文件，无法评分`);
    const judged = judgeFinding(answer, parseFindings(findings.get(entry.id)));
    results.push(
      toRow([
        entry.id,
        entry.set,
        answer.severity,
        override ?? judged.verdict,
        judged.section,
        0,
        elapsedMs,
        nudges,
        override,
        entry.gateCovered ? 'gate-covered' : null,
      ]),
    );
  }
  return { results, model: runRecord.model ?? null, warnings };
}
export function summarize(results) {
  const out = results.filter((entry) => entry.set !== 'control' && entry.excluded !== 'gate-covered');
  const controls = results.filter((entry) => entry.set === 'control');
  const count = (entries, verdict) => entries.filter((entry) => entry.verdict === verdict).length;
  const tally = (entries) => ({
    hits: count(entries, 'hit'),
    half: count(entries, 'half'),
    miss: count(entries, 'miss'),
    total: entries.length,
  });
  return {
    must: tally(out.filter((entry) => entry.severity === 'must')),
    suggest: tally(out.filter((entry) => entry.severity === 'suggest')),
    control: { falsePositives: count(controls, 'fp'), clean: count(controls, 'clean'), total: controls.length },
    tuning: {
      hits: results.filter((entry) => entry.set === 'tuning' && entry.verdict === 'hit').length,
      total: results.filter((entry) => entry.set === 'tuning').length,
    },
    test: {
      hits: results.filter((entry) => entry.set === 'test' && entry.verdict === 'hit' && entry.excluded !== 'gate-covered').length,
      total: results.filter((entry) => entry.set === 'test' && entry.excluded !== 'gate-covered').length,
    },
    gateCovered: results.filter((entry) => entry.excluded === 'gate-covered').length,
  };
}
const formatMs = (value) => {
  if (typeof value !== 'number') return '-';
  const seconds = Math.round(value / 1000);
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
};
export function renderTable(round) {
  const widths = [5, 7, 8, 7, 11, 3, 7];
  const lines = [
    `${['id', 'set', 'severity', 'verdict', 'section', 'fp', 'elapsed'].map((label, index) => label.padEnd(widths[index])).join(' ')} nudges`,
  ];
  for (const entry of round.results) {
    const cells = [entry.id.padEnd(5), entry.set.padEnd(7), entry.severity.padEnd(8), entry.verdict.padEnd(7), entry.section.padEnd(11)];
    cells.push(String(entry.falsePositives ?? 0).padEnd(3), formatMs(entry.elapsedMs).padEnd(7), String(entry.nudges ?? 0));
    cells.push(...[entry.excluded ?? '', entry.sealed ?? '', entry.override ? `覆盖=${entry.override}` : ''].filter((flag) => flag !== ''));
    lines.push(cells.join(' '));
  }
  const summary = summarize(round.results);
  lines.push(
    `必须改：命中${summary.must.hits}/半中${summary.must.half}/漏${summary.must.miss}，共${summary.must.total}条（gate-covered 不进分母）`,
  );
  lines.push(`建议改：命中${summary.suggest.hits}/半中${summary.suggest.half}/漏${summary.suggest.miss}，共${summary.suggest.total}条`);
  lines.push(`对照：必须改级误报 ${summary.control.falsePositives} / ${summary.control.total} 条`);
  lines.push(`调参段：命中${summary.tuning.hits}/${summary.tuning.total}；固定测试段：命中${summary.test.hits}/${summary.test.total}`);
  return lines.join('\n');
}
export function scoreCommand({ root, runDir, cases, answers }) {
  const findings = new Map();
  for (const entry of cases) {
    const file = join(runDir, 'findings', `${entry.id}.md`);
    if (existsSync(file)) findings.set(entry.id, readFileSync(file, 'utf8'));
  }
  if (findings.size === 0) throw new Error(`${join(runDir, 'findings')} 下没有发现原文，无从算分`);
  const round = readRound(runDir);
  const overrideFile = join(runDir, 'overrides.txt');
  const overrides = parseOverrides(existsSync(overrideFile) ? readFileSync(overrideFile, 'utf8') : '', cases);
  const scored = scoreRound({ cases, answers, findings, overrides, runRecord: round });
  const { doc, warnings } = finalizeScores({
    root,
    outDir: runDir,
    results: scored.results,
    model: scored.model,
    answers,
    records: [round],
    warnings: [...(scored.warnings ?? [])],
  });
  for (const warning of warnings) console.warn(`警告：${warning}`);
  return { doc, round: scored };
}
export function finalizeScores({ root, outDir, results, model, answers, records = [], extra = {}, warnings = [] }) {
  const sealed = {};
  for (const entry of results) {
    if (entry.set === 'control') continue;
    const shas = records.map((record) => record.cases?.[entry.id]?.answerSha256).filter((value) => typeof value === 'string');
    if (shas.length > 0) {
      const actual = sha256Text(readAnswerText(root, entry.id));
      if (shas.some((sha) => sha !== actual)) throw new Error(`${entry.id}: 答案文件在派单后被改过，sha256 对不上`);
      sealed[entry.id] = { expected: shas[0], ok: true };
      continue;
    }
    entry.sealed = '未封存';
    sealed[entry.id] = { expected: null, ok: false, state: '未封存' };
    warnings.push(`${entry.id}: 运行记录没有答案 sha256，未封存`);
  }
  const hashes = {};
  for (const [id, answer] of answers) hashes[id] = { sha256: sha256Text(answer.raw), severity: answer.severity };
  const doc = {
    generatedAt: new Date().toISOString(),
    model,
    ...extra,
    answers: hashes,
    results,
    summary: summarize(results),
    sealed,
    warnings,
  };
  writeFileSync(join(outDir, 'scores.json'), `${JSON.stringify(doc, null, 2)}\n`);
  return { doc, warnings };
}
export function mergeFindings(sections) {
  const parsed = sections.map((item) => ({ model: item.model, ...parseFindings(item.text) }));
  const lines = [];
  const unsectioned = parsed.filter((item) => !item.found).map((item) => item.model);
  for (const [key, label] of [
    ['must', '必须改'],
    ['suggest', '建议改'],
    ['preexisting', '原本就有'],
  ]) {
    lines.push(`## ${label}`, '');
    for (const item of parsed) {
      const body = (item[key] ?? '').trim();
      if (body === '' || NOTHING.test(body.replaceAll(/\s+/gu, ''))) continue;
      lines.push(`${item.model}：`, body, '');
    }
    lines.push('');
  }
  return { text: lines.join('\n'), unsectioned };
}
export function panelCommand({ root, runDir, cases, answers }) {
  const models = readdirSync(runDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== PANEL_DIR && existsSync(join(runDir, entry.name, 'findings')))
    .map((entry) => entry.name)
    .sort();
  if (models.length < 2) throw new Error(`${runDir} 下带 findings/ 的模型目录少于 2 个，先按 --model 收各模型的发现原文`);
  const findings = new Map();
  const mergeWarnings = [];
  for (const entry of cases) {
    const sections = [];
    for (const model of models) {
      const file = join(runDir, model, 'findings', `${entry.id}.md`);
      if (existsSync(file)) sections.push({ model, text: readFileSync(file, 'utf8') });
    }
    if (sections.length === 0) continue;
    const merged = mergeFindings(sections);
    findings.set(entry.id, merged.text);
    for (const model of merged.unsectioned)
      mergeWarnings.push(
        `${entry.id}: ${model} 的发现原文没有必须改/建议改/原本就有三栏标题，合并时不进算分文本，原文留在 <模型>/findings/`,
      );
  }
  if (findings.size === 0) throw new Error(`${runDir} 下没有发现原文，无从合并`);
  const overrideFile = join(runDir, 'overrides.txt');
  const overrides = parseOverrides(existsSync(overrideFile) ? readFileSync(overrideFile, 'utf8') : '', cases);
  const scored = scoreRound({ cases, answers, findings, overrides, runRecord: { cases: {} } });
  const records = models.map((model) => ({ model, cases: readRound(join(runDir, model)).cases ?? {} }));
  for (const row of scored.results) {
    const slots = records.map((record) => record.cases[row.id] ?? {});
    const elapsed = slots.map((slot) => elapsedBetween(slot.startedAt, slot.finishedAt)).filter((value) => value !== null);
    row.elapsedMs = elapsed.length > 0 ? Math.min(...elapsed) : null;
    row.nudges = Math.max(0, ...slots.map((slot) => (typeof slot.nudges === 'number' ? slot.nudges : 0)));
  }
  mkdirSync(join(runDir, PANEL_DIR, 'findings'), { recursive: true });
  const { doc } = finalizeScores({
    root,
    outDir: join(runDir, PANEL_DIR),
    results: scored.results,
    model: 'panel',
    answers,
    records,
    extra: { models },
    warnings: [...(scored.warnings ?? []), ...mergeWarnings],
  });
  for (const [id, text] of findings) writeFileSync(join(runDir, PANEL_DIR, 'findings', `${id}.md`), `${text}\n`);
  for (const warning of doc.warnings) console.warn(`警告：${warning}`);
  return { doc, models, warnings: doc.warnings };
}
