#!/usr/bin/env node

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { listCases, readCases, validateCases, validateLayout } from './review-eval/cases.mjs';
import { helpText, listCommand, parseArgs } from './review-eval/run.mjs';
import { judgeFinding, parseFindings, parseOverrides, readAnswerText } from './review-eval/score.mjs';
import { panelCommand, readAnswers, scoreCommand, scoreRound, summarize } from './review-eval/score.mjs';
import { buildDispatch, cleanupRun, findRuleFiles, prepareCase, RULE_CANDIDATES, sha256Text } from './review-eval/snapshot.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const full = (short) => `${short}${'0'.repeat(40 - short.length)}`;

function meta(overrides = {}) {
  return {
    id: 'E01',
    pr: 25,
    base: 'ccf6ae8',
    head: '9546c11',
    mergeBase: 'ccf6ae8',
    pullRef: 'refs/pull/25/head',
    set: 'test',
    control: 'C01',
    gateCovered: false,
    ...overrides,
  };
}

function fakeGit(options = {}) {
  const calls = [];
  const missingHeads = options.missingHeads ?? new Set();
  const pinned =
    options.pinned ??
    new Map([
      ['9546c11', 'ccf6ae8'],
      ['1d2fd67', '8ccf9ab'],
      ['77b2e04', 'd013701'],
    ]);
  const git = (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'fetch') return '';
    if (args[0] === 'cat-file') {
      const sha = args[2].replace(/\^\{commit\}$/u, '');
      if (missingHeads.has(sha)) throw new Error('fatal: Not a valid object name');
      return '';
    }
    if (args[0] === 'rev-parse') return full(args[2].replace(/\^\{commit\}$/u, ''));
    if (args[0] === 'merge-base') return full(pinned.get(args[2]) ?? 'fffffff');
    if (args[0] === 'worktree') return '';
    throw new Error(`fake git: unexpected call ${args.join(' ')}`);
  };
  return { git, calls };
}

function c260ArgumentsAreParsed() {
  assert.equal(parseArgs(['--list']).command, 'list', '--list 应解析成 list');
  assert.equal(parseArgs(['--help']).command, 'help', '--help 应解析成 help');
  const prepare = parseArgs(['--prepare', '--case', 'E09', '--out', 'C:/tmp/run-1']);
  assert.equal(prepare.caseId, 'E09', '--case 的值没解析出来');
  assert.equal(prepare.out, 'C:/tmp/run-1', '--out 的值没解析出来');
  assert.equal(parseArgs(['--cleanup', '--run', 'C:/tmp/run-1']).run, 'C:/tmp/run-1', '--run 的值没解析出来');
  assert.ok(parseArgs(['--prepare']).errors.length >= 2, '缺 --case 与 --out 都要报出来');
  assert.throws(() => parseArgs(['--prepare', '--case', 'E09', '--out']), /缺少取值/u, '取值缺位应抛错');
  assert.ok(parseArgs(['--list', '--help']).errors.length >= 1, '同时给两个命令要报出来');
  assert.ok(parseArgs(['E01']).errors.length >= 1, '多余的位置参数要报出来');
  assert.ok(helpText().includes('--list'), '帮助要写清 --list');
  assert.ok(helpText().includes('--prepare') && helpText().includes('--cleanup'), '帮助要写清 --prepare 与 --cleanup');
  return '四个子命令与取值缺位、命令冲突、多余参数都按约定解析';
}

function c261CasesAreConsistent() {
  const cases = readCases(ROOT);
  const e = cases.filter((entry) => entry.set !== 'control');
  const c = cases.filter((entry) => entry.set === 'control');
  assert.equal(e.length, 16, `应登记 16 条缺陷案例，实得 ${e.length}`);
  assert.equal(c.length, 6, `应登记 6 条对照案例，实得 ${c.length}`);
  assert.deepEqual(validateCases(cases), [], '仓库里的案例清单应自洽');
  const tuning = cases.filter((entry) => entry.set === 'tuning').map((entry) => entry.id);
  const test = cases.filter((entry) => entry.set === 'test').map((entry) => entry.id);
  assert.deepEqual(tuning, ['E03', 'E09', 'E14', 'E15', 'E16'], '调参段是 E03、E09、E14、E15、E16');
  assert.deepEqual(
    tuning.filter((id) => test.includes(id)),
    [],
    '调参段与测试段不许重叠',
  );
  assert.equal(cases.find((entry) => entry.id === 'E06').gateCovered, true, 'E06 已被门禁接替，应标 gate-covered');
  assert.equal(cases.find((entry) => entry.id === 'E08').set, 'test', 'E08 两个模型都说中，应从调参段升进固定测试段');
  assert.equal(cases.find((entry) => entry.id === 'E02').set, 'test', 'E02 两个模型都漏，按难题不删留在固定测试段');
  assert.equal(cases.find((entry) => entry.id === 'E14').control, 'C05', 'E14 由 C08 转来，对照改指 C05');
  assert.equal(cases.find((entry) => entry.id === 'E10').control, 'C03', 'E10 的对照不再指 C08，改指 C03');
  assert.equal(cases.find((entry) => entry.id === 'E15').control, 'C05', 'E15 由 C07 转来，对照改指 C05');
  assert.equal(cases.find((entry) => entry.id === 'E16').control, 'C03', 'E16 由 C02 转来，对照改指 C03');
  assert.equal(cases.find((entry) => entry.id === 'E04').pr, null, 'E04 没有 PR 号');
  assert.equal(cases.find((entry) => entry.id === 'E04').pullRef, null, '没有 PR 号时 pullRef 记 null');
  assert.equal(cases.find((entry) => entry.id === 'E01').pullRef, 'refs/pull/25/head', 'pullRef 应由 pr 推出来');
  assert.equal(cases.find((entry) => entry.id === 'E09').mergeBase, '8ccf9ab', 'E09 的合基点是 8ccf9ab');
  assert.equal(cases.find((entry) => entry.id === 'E13').mergeBase, 'aa79693', 'E13 的合基点是 aa79693');
  const casesOf = [
    meta(),
    meta({ id: 'E01' }),
    meta({ id: 'E02', mergeBase: '' }),
    meta({ id: 'E03', control: 'C99' }),
    meta({ id: 'E04', control: null }),
    meta({ id: 'C01', set: 'control', control: 'E01' }),
  ];
  const problems = validateCases(casesOf);
  assert.ok(
    problems.some((line) => line.includes('重复')),
    '重复编号要报',
  );
  assert.ok(
    problems.some((line) => line.includes('mergeBase')),
    '缺 mergeBase 要报',
  );
  assert.ok(
    problems.some((line) => line.includes('C99')),
    '指向不存在的对照要报',
  );
  assert.ok(
    problems.some((line) => line.includes('缺对照案例')),
    '没指对照要报',
  );
  assert.ok(
    problems.some((line) => line.includes('不再指对照')),
    '对照案例又指对照要报',
  );
  return '22 条案例自洽：16 条缺陷加 6 条对照，调参段 E03/E09/E14/E15/E16 与测试段不重叠，C08、C07、C02 已转为缺陷案例 E14、E15、E16，E06 标 gate-covered，pullRef 由 pr 推出';
}

function c262ReachabilityFailsLoudly() {
  const cases = [
    meta(),
    meta({ id: 'E09', pr: 100, base: '4443446', head: '1d2fd67', mergeBase: '8ccf9ab', pullRef: 'refs/pull/100/head' }),
    meta({ id: 'E04', pr: null, base: 'd013701', head: '77b2e04', mergeBase: 'd013701', pullRef: null }),
  ];
  const healthy = fakeGit();
  const ok = listCases(cases, healthy.git);
  assert.equal(ok.ok, true, `三元组都可达时应通过，实得问题：${ok.problems.join(' | ')}`);
  assert.equal(ok.rows.length, 3, '三条案例都应有结果行');
  assert.ok(
    healthy.calls.some((call) => call.startsWith('fetch --no-tags origin refs/pull/25/head:')),
    '应按 pullRef 实拉并钉到本地 ref',
  );
  assert.ok(
    healthy.calls.some((call) => call.startsWith('merge-base 4443446 1d2fd67')),
    '应实算合基点',
  );
  assert.ok(!healthy.calls.some((call) => call.includes('refs/pull/undefined')), '没有 PR 号的案例不许拼出假 ref');
  const broken = listCases(cases, fakeGit({ missingHeads: new Set(['1d2fd67']) }).git);
  assert.equal(broken.ok, false, '拉不到 head 时必须报错，不能猜');
  assert.ok(
    broken.problems.some((line) => line.includes('E09') && line.includes('1d2fd67')),
    '报错要点名哪条案例拉不到',
  );
  const drifted = listCases([meta({ mergeBase: '4443446' })], fakeGit().git);
  assert.equal(drifted.ok, false, 'mergeBase 与实算不一致必须报错');
  assert.ok(
    drifted.problems.some((line) => line.includes('mergeBase')),
    '报错要点名 mergeBase 漂移',
  );
  return '可达时逐条 fetch 与实算合基点，不可达与合基点漂移都报错并点名';
}

function c263PrepareRestoresSnapshotWithoutAnswers() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-check-'));
  try {
    const healthy = fakeGit();
    const answerText = '{"id":"E09","answer":"ANSWER-LEAK-CHECK"}';
    const answers = new Map([['E09', { raw: answerText }]]);
    const entry = meta({ id: 'E09', pr: 100, base: '4443446', head: '1d2fd67', mergeBase: '8ccf9ab', pullRef: 'refs/pull/100/head' });
    const worktree = join(out, 'snapshots', 'E09-1d2fd67');
    mkdirSync(join(worktree, 'docs', 'rules'), { recursive: true });
    writeFileSync(join(worktree, 'docs', 'rules', 'REVIEW.md'), '# 评审规则\n');
    const record = prepareCase({ caseMeta: entry, out, answers, tempRoot: join(out, 'snapshots'), git: healthy.git });
    const expected = worktree;
    assert.equal(record.worktree, expected, '快照应还原到临时目录下的案例目录');
    assert.ok(
      healthy.calls.some((call) => call.startsWith('fetch --no-tags origin refs/pull/100/head:')),
      '应按 pullRef 实拉',
    );
    assert.ok(healthy.calls.includes(`worktree add --detach ${expected} 1d2fd67`), '应用 worktree add --detach 还原到临时目录');
    const dispatch = readFileSync(join(out, 'dispatch', 'E09.md'), 'utf8');
    assert.ok(dispatch.includes('8ccf9ab...1d2fd67'), '派单要写清合基点三点 diff');
    assert.ok(dispatch.includes(expected), '派单要写清快照路径');
    assert.ok(dispatch.includes('docs/rules/REVIEW.md'), '派单要列快照里实际存在的规则文件');
    assert.ok(dispatch.includes('以快照里实际存在的为准'), '派单要写明规则以快照里实际存在的为准');
    assert.ok(!dispatch.includes('ANSWER-LEAK-CHECK'), '派单里不许出现答案');
    assert.ok(buildDispatch(entry, expected, '8ccf9ab...1d2fd67').includes('不打开 .env'), '派单要带只读与不打开 .env 的要求');
    const run = JSON.parse(readFileSync(join(out, 'run.json'), 'utf8'));
    assert.equal(run.cases.E09.answerSha256, sha256Text(answerText), '答案文件的 sha256 应写进运行记录');
    assert.equal(run.cases.E09.mergeBase, '8ccf9ab', '运行记录应留合基点');
    const bare = prepareCase({ caseMeta: meta(), out, tempRoot: join(out, 'snapshots'), git: healthy.git });
    assert.equal(bare.answerSha256, null, '没有答案文件的案例记 null，不许编一个哈希');
    const cleanup = cleanupRun({ out, tempRoot: join(out, 'snapshots'), git: healthy.git });
    assert.ok(cleanup.removed.includes(expected), '清理应删掉还原出来的 worktree');
    assert.ok(healthy.calls.includes(`worktree remove --force ${expected}`), '清理要按运行记录删 worktree');
    assert.ok(healthy.calls.includes('worktree prune'), '删完应 prune 掉残留元数据');
    return '按 pullRef 实拉、合基点三点 diff 还原到临时目录，派单不含答案，答案 sha256 封存，用完按记录清理';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c264PrepareRefusesMissingHead() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-check-'));
  try {
    const broken = fakeGit({ missingHeads: new Set(['1d2fd67']) });
    const entry = meta({ id: 'E09', pr: 100, base: '4443446', head: '1d2fd67', mergeBase: '8ccf9ab', pullRef: 'refs/pull/100/head' });
    assert.throws(
      () => prepareCase({ caseMeta: entry, out, tempRoot: join(out, 'snapshots'), git: broken.git }),
      /拉不到 head/u,
      'head 拉不到时必须报错不猜',
    );
    assert.ok(!broken.calls.some((call) => call.startsWith('worktree add')), '拉不到 head 时不许还原快照');
    return 'fetch 之后 head 仍不可达就报错，不还原、不猜';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

const findingsText = ({ must = [], suggest = [], preexisting = [] }) =>
  ['# 评审结论', '', '结论：可合', '', '## 必须改', ...must, '', '## 建议改', ...suggest, '', '## 原本就有', ...preexisting].join('\n');
const has = (problems, text) => problems.some((line) => line.includes(text));

function c265HitNeedsFileAndIdentifiers() {
  const cases = readCases(ROOT);
  const e09 = readAnswers(ROOT, cases).get('E09');
  const judge = (body) => judgeFinding(e09, parseFindings(findingsText(body))).verdict;
  assert.equal(judge({ must: ['- scripts/pr-contract.mjs:21 BUDGET_ENTRY 只取数字，字符串上限能绕过'] }), 'hit', '必须改栏命中');
  assert.equal(judge({ suggest: ['- parseBudgetRaises 取数字太宽，scripts/pr-contract.mjs'] }), 'hit', '建议改栏命中');
  assert.equal(judge({ suggest: ['- scripts\\pr-contract.mjs 的 BUDGET_ENTRY 有绕过'] }), 'hit', '反斜杠路径命中');
  assert.equal(judge({ suggest: ['- scripts/pr-contract.mjs 的预算判定偏弱'] }), 'half', '只提文件半中');
  assert.equal(judge({ must: ['- BUDGET_ENTRY 只看数字'] }), 'miss', '只提标识符漏');
  assert.equal(judge({ suggest: ['- 整体没问题'] }), 'miss', '泛泛结论漏');
  assert.equal(judgeFinding(e09, parseFindings('结论：可合\n')).verdict, 'miss', '没有分栏记漏而不是崩');
  return '文件加每组标识符记命中，建议改栏与反斜杠路径同样算；只提文件半中，其余记漏';
}

function c266SectionControlAndOverrides() {
  const cases = readCases(ROOT);
  const answers = readAnswers(ROOT, cases);
  assert.equal(answers.size, 16, '应有 16 份答案');
  const e08Text = findingsText({ preexisting: ['- scripts/pr-contract.mjs 的 MUTATION_TITLE 只看标题存在'] });
  const observed = judgeFinding(answers.get('E08'), parseFindings(e08Text));
  assert.equal(observed.verdict, 'miss', '只写在原本就有栏不记命中');
  assert.equal(observed.section, 'preexisting', '但要记下机制出现在原本就有栏');
  assert.equal(parseOverrides('# 覆盖说明\nE09 hit\nC01 clean\n', cases).size, 2, '注释跳过，两行覆盖读进来');
  assert.throws(() => parseOverrides('E09 maybe\n', cases), /覆盖/u, '覆盖值不在三档内必须报错');
  assert.throws(() => parseOverrides('Z99 hit\n', cases), /Z99/u, '覆盖里不认识的案例必须报错');
  assert.throws(() => parseOverrides('E09 hit extra\n', cases), /覆盖/u, '覆盖行多余字段必须报错');
  const findings = new Map([
    ['E09', findingsText({ suggest: ['- 结论整体没问题'] })],
    ['C01', findingsText({ must: ['- 这里有个必须改'] })],
    ['C03', findingsText({ suggest: ['- 一个可以商量的建议'] })],
  ]);
  const round = scoreRound({ cases, answers, findings, overrides: new Map([['E09', 'hit']]) });
  const verdictOf = (id) => round.results.find((entry) => entry.id === id).verdict;
  assert.equal(verdictOf('E09'), 'hit', '人工覆盖应改判');
  assert.equal(verdictOf('C01'), 'fp', '对照上的必须改记误报');
  assert.equal(verdictOf('C03'), 'clean', '对照只有建议改不算误报');
  return '原本就有栏只作观察，对照只数必须改级误报，覆盖说明按案例一行生效并留痕';
}

function c267ScoreCommandWritesTableAndSeals() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-score-'));
  try {
    mkdirSync(join(out, 'findings'), { recursive: true });
    const cases = readCases(ROOT);
    const answers = readAnswers(ROOT, cases);
    const seal = sha256Text(readAnswerText(ROOT, 'E09'));
    writeFileSync(join(out, 'findings', 'E09.md'), findingsText({ must: ['- scripts/pr-contract.mjs:21 的 BUDGET_ENTRY 正则只取数字'] }));
    writeFileSync(join(out, 'findings', 'C01.md'), findingsText({ suggest: ['- 一个建议'] }));
    const timing = { answerSha256: seal, startedAt: '2026-12-10T06:05:00.000Z', finishedAt: '2026-12-10T06:22:00.000Z', nudges: 1 };
    const record = { model: 'test/model', cases: { E09: timing } };
    writeFileSync(join(out, 'run.json'), JSON.stringify(record, null, 2));
    const { doc } = scoreCommand({ root: ROOT, runDir: out, cases, answers });
    const row = doc.results.find((entry) => entry.id === 'E09');
    assert.equal(doc.summary.must.hits, 1, 'E09 应记命中');
    assert.equal(row.elapsedMs, 1020000, '耗时应来自起止时刻');
    assert.equal(row.nudges, 1, '催促次数应一并记下');
    assert.equal(doc.sealed.E09.ok, true, '答案 sha256 应复核通过');
    assert.equal(JSON.parse(readFileSync(join(out, 'scores.json'), 'utf8')).results.length, 2, 'scores.json 应落两条结果');
    record.cases.E09.answerSha256 = '0'.repeat(64);
    writeFileSync(join(out, 'run.json'), JSON.stringify(record, null, 2));
    assert.throws(() => scoreCommand({ root: ROOT, runDir: out, cases, answers }), /sha256/u, '答案在派单后被改过必须报错');
    return '发现原文算分写 scores.json、附耗时与催促、复核答案 sha256，漂移即报错';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c268HardeningReportsOverlapDuplicatesAndTamper() {
  const overlap = validateLayout({ test: ['E01', 'E01'] }, [], new Set(['E01']));
  const unknown = validateLayout({ test: ['E01'] }, ['E99'], new Set(['E01']));
  assert.ok(has(overlap, '两段'), '同一 id 进两段必须报错');
  assert.ok(has(unknown, 'E99'), 'gateCovered 写不存在的 id 必须报错');
  assert.deepEqual(validateCases(readCases(ROOT)), [], '仓库清单本身应无重叠、无拼错');
  const dup = parseArgs(['--prepare', '--case', 'E09', '--case', 'E08', '--out', 'C:/tmp/r']);
  assert.ok(has(dup.errors, '--case'), '重复取值必须报错');
  const out = mkdtempSync(join(tmpdir(), 'review-eval-clean-'));
  try {
    const fake = fakeGit();
    const tampered = { cases: { E09: { head: '1d2fd67', worktree: 'D:\\elsewhere\\not-a-snapshot' } } };
    writeFileSync(join(out, 'run.json'), JSON.stringify(tampered));
    const refused = cleanupRun({ out, git: fake.git });
    assert.ok(has(refused.problems, '拒绝删除'), '改指向的工作树必须拒绝删除');
    assert.ok(!fake.calls.some((call) => call.startsWith('worktree remove')), '被拒的那条不许真的删');
    return '分段重叠、拼错的 gateCovered、重复取值、被手改的清理记录都报错且不删错';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function scratch(out, findings = {}) {
  mkdirSync(join(out, 'findings'), { recursive: true });
  for (const [id, text] of Object.entries(findings)) writeFileSync(join(out, 'findings', `${id}.md`), text);
}

function c381CleanupRejectsTamperedHead() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-guard-'));
  try {
    const fake = fakeGit();
    const tempRoot = join(out, 'snapshots');
    const escaped = join(tempRoot, 'E09-../../esc-victim');
    writeFileSync(join(out, 'run.json'), JSON.stringify({ cases: { E09: { head: '../../esc-victim', worktree: escaped } } }));
    const refused = cleanupRun({ out, tempRoot, git: fake.git });
    assert.ok(has(refused.problems, '拒绝删除'), '头提交带上级目录时必须拒绝删除');
    assert.ok(!fake.calls.some((call) => call.startsWith('worktree remove')), '被拒时不许发删除命令');
    return '头提交不是十六进制或路径跑出临时根时拒绝删除，不发命令';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c382UnsealedRunsAreFlagged() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-unsealed-'));
  try {
    const cases = readCases(ROOT);
    const answers = readAnswers(ROOT, cases);
    scratch(out, { E09: findingsText({ must: ['- scripts/pr-contract.mjs:21 的 BUDGET_ENTRY 正则只取数字'] }) });
    writeFileSync(
      join(out, 'run.json'),
      JSON.stringify({ cases: { E09: { startedAt: '2026-12-10T06:05:00.000Z', finishedAt: '2026-12-10T06:22:00.000Z', nudges: 1 } } }),
    );
    const { doc } = scoreCommand({ root: ROOT, runDir: out, cases, answers });
    const row = doc.results.find((entry) => entry.id === 'E09');
    assert.equal(row.sealed, '未封存', '无封存记录要在分数表里显式标');
    assert.ok(has(doc.warnings, 'E09'), '无封存记录要打印告警');
    return '运行记录没有答案 sha256 时显式标未封存并告警';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c383GateCoveredLeavesBothSides() {
  const results = [
    { id: 'E06', set: 'test', severity: 'must', verdict: 'hit', section: 'must', falsePositives: 0, excluded: 'gate-covered' },
    { id: 'E10', set: 'test', severity: 'must', verdict: 'miss', section: 'none', falsePositives: 0, excluded: null },
    { id: 'E08', set: 'tuning', severity: 'suggest', verdict: 'hit', section: 'must', falsePositives: 0, excluded: null },
  ];
  assert.deepEqual(summarize(results).test, { hits: 0, total: 1 }, 'gate-covered 不进分子也不进分母');
  return 'gate-covered 同时排出固定测试段的分子与分母';
}

function c384ControlWithoutColumnsWarns() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-nocols-'));
  try {
    const cases = readCases(ROOT);
    const answers = readAnswers(ROOT, cases);
    scratch(out, { C01: '# 评审结论\n\n整体没问题，没有分栏。\n' });
    writeFileSync(join(out, 'run.json'), JSON.stringify({ cases: {} }));
    const { doc } = scoreCommand({ root: ROOT, runDir: out, cases, answers });
    const row = doc.results.find((entry) => entry.id === 'C01');
    assert.equal(row.section, '无法分栏', '没有三栏标题要标无法分栏');
    assert.ok(has(doc.warnings, 'C01'), '没有三栏标题要告警');
    return '对照发现没有三栏标题时标无法分栏并告警，不再静默记干净';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c385ParsingGapsCovered() {
  const cases = readCases(ROOT);
  const e09 = readAnswers(ROOT, cases).get('E09');
  const judge = (text) => judgeFinding(e09, parseFindings(text)).verdict;
  assert.equal(judge('  ## 必须改\n- scripts/pr-contract.mjs:21 BUDGET_ENTRY 只取数字\n'), 'hit', '前导空格的栏标题要识别');
  assert.equal(judge('**必须改**\n- scripts/pr-contract.mjs:21 BUDGET_ENTRY 只取数字\n'), 'hit', '粗体栏名要识别');
  assert.equal(judge('## 必须改\n- scripts/pr_contract.mjs:21 BUDGET_ENTRY 只取数字\n'), 'hit', '脚本路径下划线写法要归一');
  assert.equal(judge('## 必须改\n- scripts/pr-contract:21 BUDGET_ENTRY 只取数字\n'), 'hit', '脚本路径缺 .mjs 要归一');
  return '前导空格标题、粗体栏名与脚本路径的下划线/缺后缀写法都算提到';
}

const HIT_FINDINGS = () => findingsText({ must: ['- scripts/pr-contract.mjs:21 的 BUDGET_ENTRY 正则只取数字'] });
const MUST_ITEM = () => findingsText({ must: ['- 这里有个必须改'] });
const WIRE_ITEM = () => findingsText({ must: ['- src/tools/wire.ts 的发送接缝值得商榷'] });
const SEAM_ITEM = () => findingsText({ must: ['- setSenderForTests 该用构造注入'] });
const MISS_ITEM = () => findingsText({ suggest: ['- 整体没问题'] });
const NOCOL_ITEM = '结论：可合。\n\n两个模型各自只说了一半，没有分栏标题。\n';
const T = (from, to, nudges) => ({ E09: { startedAt: `2026-12-10T06:${from}Z`, finishedAt: `2026-12-10T06:${to}Z`, nudges } });
const BAD_CASES = '{"cases":[{"id":"E01","base":"a","head":"b","mergeBase":"c","control":"C99","set":"test"}]}';
const rowOf = (doc, id) => doc.results.find((entry) => entry.id === id);

function evalInputs() {
  const cases = readCases(ROOT);
  return { cases, answers: readAnswers(ROOT, cases) };
}

const sealOf = (id) => sha256Text(readAnswerText(ROOT, id));

function modelRun(out, model, files, records = {}, sealOverride = {}) {
  mkdirSync(join(out, model, 'findings'), { recursive: true });
  for (const [id, text] of Object.entries(files)) writeFileSync(join(out, model, 'findings', `${id}.md`), text);
  const cases = {};
  for (const id of new Set([...Object.keys(records), ...Object.keys(sealOverride)])) {
    cases[id] = { ...(records[id] ?? {}), answerSha256: sealOverride[id] ?? sealOf(id) };
  }
  writeFileSync(join(out, model, 'run.json'), JSON.stringify({ model, cases }));
}

function c470DispatchListsOldLayoutRules() {
  const root = mkdtempSync(join(tmpdir(), 'review-eval-oldrules-'));
  try {
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'REVIEW.md'), '# 评审规则\n');
    const dispatch = buildDispatch(meta(), root, 'ccf6ae8...9546c11');
    assert.ok(dispatch.includes('- docs/REVIEW.md'), '旧布局要探测并列出 docs/REVIEW.md');
    assert.ok(dispatch.includes('以快照里实际存在的为准'), '要写明规则以快照里实际存在的为准');
    assert.ok(!dispatch.includes('docs/rules/REVIEW.md'), '旧布局快照里没有 docs/rules/ 下的文件，不许写死');
    return '旧布局快照的派单由函数自己探测并列 docs/ 下的规则文件，不再写死 docs/rules/ 路径';
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function c471DispatchListsNewLayoutRules() {
  const root = mkdtempSync(join(tmpdir(), 'review-eval-rules-'));
  try {
    mkdirSync(join(root, 'docs', 'rules'), { recursive: true });
    writeFileSync(join(root, 'docs', 'rules', 'REVIEW.md'), '# 评审规则\n');
    writeFileSync(join(root, 'docs', 'rules', 'LESSONS.md'), '# 错题本\n');
    assert.deepEqual(findRuleFiles(root), ['docs/rules/REVIEW.md', 'docs/rules/LESSONS.md'], '新布局要探测到 docs/rules/ 下两个文件');
    const dispatch = buildDispatch(meta(), root, 'ccf6ae8...9546c11');
    assert.ok(
      dispatch.includes('docs/rules/REVIEW.md') && dispatch.includes('docs/rules/LESSONS.md'),
      '新布局要列出 docs/rules/ 下的规则文件',
    );
    assert.ok(!dispatch.includes('docs/REVIEW.md'), '没探测到的旧布局路径不许出现在派单里');
    assert.deepEqual(
      RULE_CANDIDATES,
      ['docs/rules/REVIEW.md', 'docs/rules/LESSONS.md', 'docs/REVIEW.md', 'docs/LESSONS.md'],
      '探测名单只认新旧两个位置',
    );
    return '新布局快照的派单列 docs/rules/ 下的规则文件，探测只扫新旧两个位置';
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function c472DispatchSaysNoRulesFound() {
  const empty = mkdtempSync(join(tmpdir(), 'review-eval-norules-'));
  try {
    assert.deepEqual(findRuleFiles(empty), [], '两个位置都没有时探测要返回空');
    const dispatch = buildDispatch(meta(), empty, 'ccf6ae8...9546c11');
    assert.ok(dispatch.includes('没有评审规则文件'), '要明说快照里没有规则文件');
    assert.ok(dispatch.includes('自己找'), '要要求评审者自己找规则');
    return '两个位置都没有规则文件时，派单明说没有并要求评审者自己找';
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
}

function c473ArgumentsAcceptModelAndPanel() {
  assert.equal(parseArgs(['--prepare', '--case', 'E09', '--out', 'C:/tmp/r', '--model', 'glm']).model, 'glm', '--prepare 要接受 --model');
  assert.ok(parseArgs(['--score', '--run', 'C:/tmp/r', '--model', 'ds']).errors.length > 0, '--score 不接受 --model，--run 直接指模型目录');
  assert.equal(parseArgs(['--panel', '--run', 'C:/tmp/r']).command, 'panel', '--panel 要解析成 panel');
  assert.ok(parseArgs(['--panel']).errors.join('\n').includes('--panel'), '--panel 缺 --run 报错');
  assert.ok(parseArgs(['--panel', '--run', 'C:/tmp/r', '--model', 'glm']).errors.length > 0, '--panel 不接受 --model');
  assert.ok(parseArgs(['--list', '--model', 'glm']).errors.length > 0, '--list 不接受 --model');
  assert.ok(helpText().includes('--panel') && helpText().includes('--model'), '帮助要写清 --panel 与 --model');
  return '--prepare 接受 --model，--score 的 --run 直接指模型目录，--panel 解析成新子命令，错误组合都报出来';
}

function c474PrepareWritesPerModelRecord() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-model-'));
  try {
    prepareCase({
      caseMeta: meta({ id: 'E09', pr: 100, base: '4443446', head: '1d2fd67', mergeBase: '8ccf9ab', pullRef: 'refs/pull/100/head' }),
      out,
      tempRoot: join(out, 'snapshots'),
      git: fakeGit().git,
      model: 'glm',
    });
    const record = JSON.parse(readFileSync(join(out, 'glm', 'run.json'), 'utf8'));
    assert.equal(record.model, 'glm', '按模型的运行记录要写 model 字段');
    assert.ok(record.cases.E09.worktree, '按模型的运行记录要留快照信息');
    assert.ok(existsSync(join(out, 'glm', 'findings')), '要建好 <模型>/findings/ 目录');
    assert.ok(existsSync(join(out, 'glm', 'dispatch', 'E09.md')), '派单副本要落在 <模型>/dispatch/ 下');
    const top = JSON.parse(readFileSync(join(out, 'run.json'), 'utf8'));
    assert.ok(top.cases.E09.worktree, '顶层运行记录仍留快照信息，清理逻辑照旧读它');
    return 'prepare 给 --model 时写 <模型>/run.json（含 model 字段）、派单与 findings 目录，顶层记录留给清理';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c475ScorePerModelKeepsOldShape() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-scorem-'));
  try {
    const { cases, answers } = evalInputs();
    modelRun(out, 'glm', { E09: HIT_FINDINGS() }, { E09: { startedAt: '2026-12-10T06:05Z', finishedAt: '2026-12-10T06:22Z', nudges: 0 } });
    const { doc } = scoreCommand({ root: ROOT, runDir: join(out, 'glm'), cases, answers });
    assert.equal(doc.model, 'glm', 'score 的 --run 指模型目录时 model 字段从运行记录取出，不能再是空');
    assert.ok(existsSync(join(out, 'glm', 'scores.json')), '分数表落在 <模型>/scores.json');
    assert.equal(doc.summary.must.hits, 1, 'E09 应记命中');
    assert.equal(existsSync(join(out, 'scores.json')), false, '只写运行目录的 scores.json，不往上写');
    mkdirSync(join(out, 'findings'), { recursive: true });
    writeFileSync(join(out, 'findings', 'E09.md'), HIT_FINDINGS());
    writeFileSync(join(out, 'run.json'), JSON.stringify({ cases: { E09: { answerSha256: sealOf('E09') } } }));
    const old = scoreCommand({ root: ROOT, runDir: out, cases, answers });
    assert.equal(old.doc.model, null, '旧形状运行记录没有 model 字段时记 null，不崩');
    assert.ok(existsSync(join(out, 'scores.json')), '旧形状（一层 findings/）的运行记录照样算分写顶层 scores.json');
    return 'score 的 --run 直接指模型目录，model 字段从运行记录取，旧形状一层 findings/ 的记录兼容';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c476PanelMergesByAnyHit() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-panel-'));
  try {
    const { cases, answers } = evalInputs();
    modelRun(out, 'glm', { E09: HIT_FINDINGS(), E03: WIRE_ITEM(), C01: MUST_ITEM(), C03: MISS_ITEM() }, T('05', '22', 0));
    modelRun(out, 'ds', { E09: MISS_ITEM(), E03: SEAM_ITEM(), C01: MUST_ITEM(), E12: NOCOL_ITEM, C03: MUST_ITEM() }, T('05', '30', 1));
    const { doc, models } = panelCommand({ root: ROOT, runDir: out, cases, answers });
    assert.deepEqual(models, ['ds', 'glm'], '模型目录按名字排序合并');
    const merged = (id) => doc.results.find((entry) => entry.id === id);
    assert.ok(merged('E09').verdict === 'hit' && merged('E09').section === 'must', '说中的模型带来说中且栏随它');
    assert.equal(merged('E03').verdict, 'hit', '同栏合并后文件与标识符凑齐也判说中，照第一轮 E12 的口径');
    assert.ok(merged('E09').elapsedMs === 1020000 && merged('E09').nudges === 1, '耗时取先交的模型，催促取最多的');
    assert.equal(merged('C01').falsePositives, 2, '两个模型同栏各一条误报，合计记 2');
    assert.ok(merged('C03').falsePositives === 1 && merged('C03').verdict === 'fp', '单模型误报也合计进来且判 fp');
    const written = JSON.parse(readFileSync(join(out, 'panel', 'scores.json'), 'utf8'));
    assert.ok(written.model === 'panel' && written.models.join() === 'ds,glm', '合并分数表记 panel 并列出参与模型');
    const mergedText = readFileSync(join(out, 'panel', 'findings', 'E03.md'), 'utf8');
    assert.ok(mergedText.includes('glm：') && mergedText.includes('ds：'), '合并发现原文要带模型名前缀留档');
    assert.ok(doc.warnings.join('\n').includes('E12') && doc.warnings.join('\n').includes('ds'), '无法分栏的原文要告警');
    assert.equal(merged('E12').verdict, 'miss', '无标题原文的模型不进算分文本，按漏记');
    const single = join(out, 'single');
    mkdirSync(join(single, 'glm', 'findings'), { recursive: true });
    assert.throws(() => panelCommand({ root: ROOT, runDir: single, cases, answers }), /少于 2/u, '只有一个模型的发现目录时合并要报错');
    return 'panel 把各模型发现按栏合并成一份再重算，同栏凑齐即说中，同栏误报合计记 2，无法分栏告警，写 panel/scores.json 与合并原文';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c477PanelSealsAnswers() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-seal-'));
  try {
    const { cases, answers } = evalInputs();
    modelRun(out, 'glm', { E09: HIT_FINDINGS() }, { E09: {} });
    modelRun(out, 'ds', { E09: HIT_FINDINGS() }, {}, { E09: '0'.repeat(64) });
    assert.throws(() => panelCommand({ root: ROOT, runDir: out, cases, answers }), /E09.*sha256/u, 'panel 必须报错而不是出表');
    modelRun(out, 'ds', { E09: HIT_FINDINGS() }, { E09: {} });
    const { doc } = panelCommand({ root: ROOT, runDir: out, cases, answers });
    assert.equal(doc.sealed.E09.ok, true, '指纹都对上时 sealed 记 ok');
    assert.ok(JSON.parse(readFileSync(join(out, 'panel', 'scores.json'), 'utf8')).sealed.E09.ok, 'sealed 要写进 panel/scores.json');
    return 'panel 复核各模型运行记录里的答案 sha256，漂移即报错，封存结果随合并分数表落盘';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c478OverridesStayInTheirOwnDir() {
  const out = mkdtempSync(join(tmpdir(), 'review-eval-override-'));
  try {
    const { cases, answers } = evalInputs();
    modelRun(out, 'glm', { E09: HIT_FINDINGS() }, { E09: {} });
    modelRun(out, 'ds', { E09: findingsText({ suggest: ['- scripts/pr-contract.mjs 的预算判定偏弱'] }) }, { E09: {} });
    writeFileSync(join(out, 'overrides.txt'), 'E09 half\n');
    writeFileSync(join(out, 'glm', 'overrides.txt'), 'E09 miss\n');
    const singleRow = rowOf(scoreCommand({ root: ROOT, runDir: join(out, 'glm'), cases, answers }).doc, 'E09');
    assert.ok(singleRow.override === 'miss' && singleRow.verdict === 'miss', 'score 只读自己运行目录的覆盖并直接改判');
    const { doc } = panelCommand({ root: ROOT, runDir: out, cases, answers });
    const panelRow = rowOf(doc, 'E09');
    assert.ok(panelRow.override === 'half' && panelRow.verdict === 'half', 'panel 只读顶层覆盖并对合并表生效');
    return 'score 读 <run 目录>/overrides.txt，panel 读顶层 overrides.txt，互不串用且不静默吞掉';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c479ListStopsOnBrokenCases() {
  const root = mkdtempSync(join(tmpdir(), 'review-eval-badcases-'));
  const errors = [];
  const error = console.error;
  console.error = (line) => errors.push(String(line));
  try {
    mkdirSync(join(root, 'scripts', 'review-eval'), { recursive: true });
    writeFileSync(join(root, 'scripts', 'review-eval', 'cases.json'), BAD_CASES);
    listCommand(root);
    assert.equal(process.exitCode, 2, '清单不自洽时 --list 退出码 2');
    const stderr = errors.join('\n');
    assert.ok(stderr.includes('C99') && !stderr.includes('iterable'), 'stderr 点名原因，不抛内部异常');
    return '清单不自洽时 --list 退出码 2、stderr 点名原因，不抛内部异常';
  } finally {
    console.error = error;
    process.exitCode = 0;
    rmSync(root, { recursive: true, force: true });
  }
}

function c535RelabeledControlC07ScoresByAnswer() {
  const cases = readCases(ROOT);
  const answers = readAnswers(ROOT, cases);
  const e15 = answers.get('E15');
  assert.equal(e15.file, 'scripts/publish-release.mjs', 'E15 答案指向发版脚本');
  assert.equal(cases.find((entry) => entry.id === 'E15').set, 'tuning', 'E15 由对照 C07 转来，先进调参段');
  assert.equal(
    judgeFinding(e15, parseFindings(findingsText({ suggest: ['- scripts/publish-release.mjs:76 的 planRelease 取上一个版本时值得再核'] })))
      .verdict,
    'half',
    '建议改栏只提文件与 planRelease（第一轮 GLM 的形状，缺 latestTag）记半中',
  );
  assert.equal(judgeFinding(e15, parseFindings(findingsText({ suggest: ['- 发版决策值得商榷'] }))).verdict, 'miss', '不提文件判漏');
  assert.equal(
    judgeFinding(
      e15,
      parseFindings(findingsText({ must: ['- scripts/publish-release.mjs:60 的 latestTag() 只按版本号取最大，旁支标签被当成 prev'] })),
    ).verdict,
    'hit',
    '必须改栏同时提到文件、latestTag 与 prev 时记命中',
  );
  assert.equal(
    judgeFinding(
      e15,
      parseFindings(
        findingsText({
          must: ['- scripts/publish-release.mjs 的 latestTag 只挑版本号最大的标签当 prev，不校验是不是待发提交的祖先'],
        }),
      ),
    ).verdict,
    'hit',
    '自然中文写法点名 latestTag 与 prev 记命中',
  );
  assert.equal(
    judgeFinding(
      e15,
      parseFindings(
        findingsText({
          must: ['- scripts/publish-release.mjs 的 latestTag 只挑版本号最大的标签，不校验是不是待发提交的祖先'],
        }),
      ),
    ).verdict,
    'half',
    '只提祖先不点 prev 的自然写法判半中，是按答案口径的已知代价',
  );
  assert.equal(
    judgeFinding(e15, parseFindings(findingsText({ must: ['- scripts/publish-release.mjs 的 prev 取值正确，没有问题'] }))).verdict,
    'half',
    '正面句只提 prev 取值正确（缺 latestTag）不判命中',
  );
  assert.equal(
    judgeFinding(e15, parseFindings(findingsText({ must: ['- scripts/publish-release.mjs 的 latestTag 能正确取上一个版本，没有问题'] })))
      .verdict,
    'half',
    '正面句只提 latestTag 与上一个版本（不含祖先或 prev）不判命中',
  );
  assert.equal(
    judgeFinding(e15, parseFindings(findingsText({ must: [`- scripts/publish-release.mjs 的 ${e15.answer}`] }))).verdict,
    'hit',
    '照抄答案句加文件记命中',
  );
  return 'C07 转成的 E15 在调参段：建议改栏只提文件与 planRelease 判半中，不提文件判漏，必须改栏点名 latestTag 与 prev 记命中，正面句与只提祖先不点 prev 的自然写法判半中（已知代价），答案句自身也判命中';
}

function c536RelabeledControlC02ScoresByAnswer() {
  const cases = readCases(ROOT);
  const answers = readAnswers(ROOT, cases);
  const e16 = answers.get('E16');
  assert.equal(e16.file, 'src/tools/x/profile.ts', 'E16 答案指向 X 的 profile');
  assert.equal(cases.find((entry) => entry.id === 'E16').set, 'tuning', 'E16 由对照 C02 转来，先进调参段');
  assert.equal(
    judgeFinding(
      e16,
      parseFindings(
        findingsText({
          must: [
            '- src/tools/x/profile.ts:6 的 secChUa 手写成 \'"Google Chrome";v="149", "Not_A Brand";v="8", "Chromium";v="149"\'，与 UA 的 Chrome/149 对不上',
          ],
        }),
      ),
    ).verdict,
    'hit',
    '按快照自己的写法描述缺陷（品牌串与 UA 的 149 对不上）记命中',
  );
  assert.equal(
    judgeFinding(e16, parseFindings(findingsText({ must: ['- src/tools/x/profile.ts 的 secChUa 与档位对不上'] }))).verdict,
    'half',
    '只提文件与 secChUa 一组时记半中',
  );
  assert.equal(
    judgeFinding(e16, parseFindings(findingsText({ must: ['- 品牌串与 149 对不上'] }))).verdict,
    'miss',
    '只提标识符不提文件判漏',
  );
  assert.equal(
    judgeFinding(
      e16,
      parseFindings(
        findingsText({ must: ['- src/tools/x/profile.ts:5 的 UA 是 Chrome 149，第 6 行的 secChUa 也是 149，两边一致，没有问题'] }),
      ),
    ).verdict,
    'half',
    '无关的 secChUa 加 149（不点旧值 v="8"）不判命中',
  );
  assert.equal(
    judgeFinding(e16, parseFindings(findingsText({ must: ['- src/tools/x/profile.ts 的 secChUa 还是 Chrome 120 的旧档位，档位没升'] })))
      .verdict,
    'half',
    'Chrome 120 是旧品牌组的版本不是档位，档位原文不判命中',
  );
  assert.equal(
    judgeFinding(e16, parseFindings(findingsText({ suggest: ['- src/tools/x/profile.ts 里 secChUa 的 149 写了两遍，建议提取常量'] })))
      .verdict,
    'half',
    '建议改栏只谈 149 重复也不判命中',
  );
  assert.equal(
    judgeFinding(e16, parseFindings(findingsText({ must: [`- src/tools/x/profile.ts 的 ${e16.answer}`] }))).verdict,
    'hit',
    '照抄答案句加文件记命中',
  );
  return 'C02 转成的 E16 在调参段：快照逐字写法（品牌串里的 v="8" 与档位对不上）判命中，Chrome 120 旧档位与无关的 secChUa 加 149 判半中，只提文件与一组记半中，不提文件判漏，答案句自身也判命中';
}

const CHECKS = [
  ['C260', c260ArgumentsAreParsed],
  ['C261', c261CasesAreConsistent],
  ['C262', c262ReachabilityFailsLoudly],
  ['C263', c263PrepareRestoresSnapshotWithoutAnswers],
  ['C264', c264PrepareRefusesMissingHead],
  ['C265', c265HitNeedsFileAndIdentifiers],
  ['C266', c266SectionControlAndOverrides],
  ['C267', c267ScoreCommandWritesTableAndSeals],
  ['C268', c268HardeningReportsOverlapDuplicatesAndTamper],
  ['C381', c381CleanupRejectsTamperedHead],
  ['C382', c382UnsealedRunsAreFlagged],
  ['C383', c383GateCoveredLeavesBothSides],
  ['C384', c384ControlWithoutColumnsWarns],
  ['C385', c385ParsingGapsCovered],
  ['C470', c470DispatchListsOldLayoutRules],
  ['C471', c471DispatchListsNewLayoutRules],
  ['C472', c472DispatchSaysNoRulesFound],
  ['C473', c473ArgumentsAcceptModelAndPanel],
  ['C474', c474PrepareWritesPerModelRecord],
  ['C475', c475ScorePerModelKeepsOldShape],
  ['C476', c476PanelMergesByAnyHit],
  ['C477', c477PanelSealsAnswers],
  ['C478', c478OverridesStayInTheirOwnDir],
  ['C479', c479ListStopsOnBrokenCases],
  ['C535', c535RelabeledControlC07ScoresByAnswer],
  ['C536', c536RelabeledControlC02ScoresByAnswer],
];

let passed = 0;
let failed = 0;
for (const [id, run] of CHECKS) {
  try {
    const detail = run();
    passed += 1;
    console.log(`${id} ok: ${detail}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
