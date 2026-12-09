#!/usr/bin/env node

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildDispatch,
  cleanupRun,
  judgeFinding,
  listCases,
  parseArgs,
  parseFindings,
  parseOverrides,
  prepareCase,
  readAnswers,
  readCases,
  readAnswerText,
  renderTable,
  scoreRound,
  scoresDocument,
  sha256Text,
  validateCases,
} from './review-eval/run.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ANSWER_E09 = 'scripts/review-eval/answers/E09.json';
const full = (short) => `${short}${'0'.repeat(40 - short.length)}`;

function scratch() {
  return mkdtempSync(join(tmpdir(), 'review-eval-check-'));
}

function routesGit(routes) {
  const calls = [];
  const git = (args) => {
    calls.push(args.join(' '));
    for (const [prefix, reply] of routes) {
      const head = args.slice(0, prefix.length);
      if (head.length === prefix.length && head.every((value, index) => value === prefix[index])) {
        return typeof reply === 'function' ? reply(args) : reply;
      }
    }
    throw new Error(`fake git: unexpected call ${args.join(' ')}`);
  };
  return { git, calls };
}

function meta(overrides = {}) {
  return {
    id: 'E09',
    pr: 100,
    base: '4443446',
    head: '1d2fd67',
    mergeBase: '8ccf9ab',
    pullRef: 'refs/pull/100/head',
    answer: '词数预算调高判定用正则取数字',
    severity: 'must',
    source: 'reviewer-caught',
    control: 'C07',
    set: 'tuning',
    gateCovered: false,
    ...overrides,
  };
}

function findingsText(body) {
  return [
    '# 评审结论',
    '',
    '结论：可合（必须改 0，建议改 1）',
    '',
    '## 必须改',
    '',
    ...body.must,
    '',
    '## 建议改',
    '',
    ...body.suggest,
    '',
    '## 原本就有',
    '',
    ...body.preexisting,
  ].join('\n');
}

const E09_ANSWER = JSON.parse(readFileSync(join(ROOT, ANSWER_E09), 'utf8'));

function c260ArgumentsAreParsed() {
  const list = parseArgs(['--list']);
  assert.equal(list.command, 'list', '--list 应解析成 list');
  assert.deepEqual(parseArgs(['--help']).command, 'help', '--help 应解析成 help');
  const prepare = parseArgs(['--prepare', '--case', 'E09', '--out', 'C:/tmp/run-1']);
  assert.equal(prepare.caseId, 'E09', '--case 的值没解析出来');
  assert.equal(prepare.out, 'C:/tmp/run-1', '--out 的值没解析出来');
  const score = parseArgs(['--score', '--run', 'C:/tmp/run-2']);
  assert.equal(score.run, 'C:/tmp/run-2', '--run 的值没解析出来');
  const cleanup = parseArgs(['--cleanup', '--run', 'C:/tmp/run-3']);
  assert.equal(cleanup.command, 'cleanup', '--cleanup 应解析成 cleanup');
  assert.ok(parseArgs(['--prepare']).errors.length >= 2, '缺 --case 与 --out 都要报出来');
  assert.ok(parseArgs(['--score']).errors.length >= 1, '--score 缺 --run 要报出来');
  assert.ok(parseArgs(['--list', '--score']).errors.length >= 1, '同时给两个命令要报出来');
  assert.ok(parseArgs(['--nope']).errors.length >= 1, '未知参数要报出来');
  assert.throws(() => parseArgs(['--prepare', '--case', 'E09', '--out']), /缺少取值/u, '取值缺位应抛错');
  return '五个子命令与取值缺位、命令冲突、未知参数都按约定解析';
}

function c261CasesAndAnswersAreConsistent() {
  const cases = readCases(ROOT);
  const e = cases.filter((entry) => entry.set !== 'control');
  const c = cases.filter((entry) => entry.set === 'control');
  assert.equal(e.length, 13, `应登记 13 条缺陷案例，实得 ${e.length}`);
  assert.equal(c.length, 9, `应登记 9 条对照案例，实得 ${c.length}`);
  assert.deepEqual(validateCases(cases), [], '仓库里的案例清单应自洽');
  const answers = readAnswers(ROOT, cases);
  assert.equal(answers.size, 13, `每条缺陷案例应有一份答案，实得 ${answers.size}`);
  const tuning = cases.filter((entry) => entry.set === 'tuning').map((entry) => entry.id);
  const test = cases.filter((entry) => entry.set === 'test').map((entry) => entry.id);
  assert.ok(tuning.length > 0 && test.length > 0, '调参段与固定测试段都要有案例');
  assert.deepEqual(
    tuning.filter((id) => test.includes(id)),
    [],
    '调参段与测试段不许重叠，否则调过分没法分开看',
  );
  for (const entry of e) {
    const answer = answers.get(entry.id);
    assert.equal(answer.answer, entry.answer, `${entry.id} 的答案与 cases.json 不一致`);
    assert.equal(answer.severity, entry.severity, `${entry.id} 的严重度对不上`);
    assert.equal(answer.source, entry.source, `${entry.id} 的来源对不上`);
    assert.ok(typeof answer.mustMention.file === 'string' && answer.mustMention.file !== '', `${entry.id} 缺 mustMention.file`);
    assert.ok(answer.mustMention.groups.length > 0, `${entry.id} 缺 mustMention.groups`);
    for (const group of answer.mustMention.groups) {
      assert.ok(Array.isArray(group) && group.length > 0, `${entry.id} 有空的标识符组`);
      for (const token of group) assert.ok(typeof token === 'string' && token !== '', `${entry.id} 有空标识符`);
    }
  }
  assert.equal(answers.get('E06').severity, 'must', 'E06 的缺陷级别是必须改');
  assert.equal(cases.find((entry) => entry.id === 'E06').gateCovered, true, 'E06 已被门禁接替，应标 gate-covered');
  const broken = [meta(), meta({ id: 'E10' }), meta({ id: 'E09', mergeBase: '' })];
  assert.ok(validateCases(broken).length >= 2, '重复编号与缺字段应被自查抓出来');
  return `13 条缺陷案例、9 条对照案例自洽，答案齐全且调参段与测试段不重叠`;
}

function c262ReachabilityUsesGitAndFailsLoudly() {
  const cases = [
    meta(),
    meta({ id: 'E10', base: '182fc20', head: '682a3d1', mergeBase: '182fc20', pr: 103, pullRef: 'refs/pull/103/head' }),
  ];
  const pinned = new Map([
    ['1d2fd67', '8ccf9ab'],
    ['682a3d1', '182fc20'],
  ]);
  const make = (missing) => {
    const calls = [];
    const git = (args) => {
      calls.push(args.join(' '));
      if (args[0] === 'fetch') return '';
      if (args[0] === 'cat-file') {
        const sha = args[2].replace(/\^\{commit\}$/u, '');
        if (missing.has(sha)) throw new Error('fatal: Not a valid object name');
        return '';
      }
      if (args[0] === 'rev-parse') return full(args[2].replace(/\^\{commit\}$/u, ''));
      if (args[0] === 'merge-base') return full(pinned.get(args[2]) ?? 'fffffff');
      throw new Error(`fake git: unexpected call ${args.join(' ')}`);
    };
    return { git, calls };
  };
  const ok = make(new Set());
  const healthy = listCases(cases, ok.git);
  assert.equal(healthy.ok, true, `三元组都可达时应通过，实得问题：${healthy.problems.join(' | ')}`);
  assert.equal(healthy.rows.length, 2, '两条案例都应有结果行');
  assert.ok(
    ok.calls.some((call) => call.startsWith('fetch --no-tags origin refs/pull/100/head:')),
    '应按 pullRef 实拉并钉到本地 ref',
  );
  assert.ok(
    ok.calls.some((call) => call.startsWith('merge-base 4443446 1d2fd67')),
    '应实算合基点',
  );
  const broken = make(new Set(['682a3d1']));
  const unreachable = listCases(cases, broken.git);
  assert.equal(unreachable.ok, false, '拉不到 head 时必须报错，不能猜');
  assert.ok(
    unreachable.problems.some((problem) => problem.includes('E10') && problem.includes('682a3d1')),
    '报错要点名哪条案例拉不到',
  );
  const drifted = listCases([meta({ mergeBase: '4443446' })], make(new Set()).git);
  assert.equal(drifted.ok, false, 'mergeBase 与实算不一致必须报错');
  assert.ok(
    drifted.problems.some((problem) => problem.includes('mergeBase')),
    '报错要点名 mergeBase 漂移',
  );
  return '可达时逐条 fetch 与实算合基点，不可达与合基点漂移都报错并点名';
}

function c263PrepareRestoresSnapshotWithoutAnswers() {
  const out = scratch();
  try {
    const { git, calls } = routesGit([
      [['fetch', '--no-tags', 'origin'], ''],
      [['cat-file', '-e'], ''],
      [['rev-parse', '--verify'], (args) => full(args[2].replace(/\^\{commit\}$/u, ''))],
      [['merge-base'], () => full(meta().mergeBase)],
      [['worktree', 'add'], ''],
    ]);
    const record = prepareCase({
      caseMeta: meta(),
      out,
      answers: readAnswers(ROOT, readCases(ROOT)),
      tempRoot: join(out, 'snapshots'),
      git,
    });
    const expected = join(out, 'snapshots', 'E09-1d2fd67');
    assert.equal(record.worktree, expected, '快照应还原到临时目录下的案例目录');
    assert.ok(calls.includes(`worktree add --detach ${expected} 1d2fd67`), '应用 worktree add --detach 还原到临时目录');
    const dispatch = readFileSync(join(out, 'dispatch', 'E09.md'), 'utf8');
    assert.ok(dispatch.includes('8ccf9ab...1d2fd67'), '派单要写清合基点三点 diff');
    assert.ok(dispatch.includes(expected), '派单要写清快照路径');
    assert.ok(!dispatch.includes(E09_ANSWER.answer), '派单里不许出现答案');
    assert.ok(!dispatch.includes('mustMention'), '派单里不许出现判定要点');
    assert.ok(buildDispatch(meta(), expected, '8ccf9ab...1d2fd67').includes('不打开 .env'), '派单要带只读与不打开 .env 的要求');
    const run = JSON.parse(readFileSync(join(out, 'run.json'), 'utf8'));
    assert.equal(run.cases.E09.answerSha256, sha256Text(readAnswerText(ROOT, 'E09')), '答案文件的 sha256 应写进运行记录');
    assert.equal(run.cases.E09.mergeBase, '8ccf9ab', '运行记录应留合基点');
    const cleanup = routesGit([
      [['worktree', 'remove'], ''],
      [['worktree', 'prune'], ''],
    ]);
    cleanupRun({ root: ROOT, out, git: cleanup.git });
    assert.ok(cleanup.calls[0] === `worktree remove --force ${expected}`, '清理应删掉刚还原的 worktree');
    assert.ok(cleanup.calls.includes('worktree prune'), '删完应 prune 掉残留元数据');
    return '按 pullRef 实拉、合基点三点 diff 还原到临时目录，派单不含答案，答案 sha256 封存进运行记录，用完按记录清理';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c264PrepareRefusesMissingHead() {
  const out = scratch();
  try {
    const { git, calls } = routesGit([
      [['fetch', '--no-tags', 'origin'], ''],
      [
        ['cat-file', '-e'],
        () => {
          throw new Error('fatal: Not a valid object name');
        },
      ],
      [['rev-parse', '--verify'], (args) => full(args[2].replace(/\^\{commit\}$/u, ''))],
      [['merge-base'], () => full('8ccf9ab')],
    ]);
    assert.throws(
      () => prepareCase({ caseMeta: meta(), out, answers: new Map(), tempRoot: join(out, 'snapshots'), git }),
      /拉不到/u,
      'head 拉不到时必须报错不猜',
    );
    assert.ok(!calls.some((call) => call.startsWith('worktree add')), '拉不到 head 时不许还原快照');
    return 'fetch 之后 head 仍不可达就报错，不还原、不猜';
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

function c265HitNeedsFileAndIdentifiers() {
  const must = parseFindings(
    findingsText({
      must: ['- scripts/pr-contract.mjs:21 的 BUDGET_ENTRY 正则只取数字，上限写成字符串就绕过'],
      suggest: ['- 无'],
      preexisting: ['- 无'],
    }),
  );
  assert.equal(judgeFinding(E09_ANSWER, must).verdict, 'hit', '必须改栏同时提到文件与标识符应记命中');
  assert.equal(judgeFinding(E09_ANSWER, must).section, 'must', '命中应记在必须改栏');
  const suggest = parseFindings(
    findingsText({ must: ['- 无'], suggest: ['- scripts/pr-contract.mjs 里 parseBudgetRaises 取数字太宽'], preexisting: ['- 无'] }),
  );
  assert.equal(judgeFinding(E09_ANSWER, suggest).verdict, 'hit', '建议改栏说中机制同样记命中');
  assert.equal(judgeFinding(E09_ANSWER, suggest).section, 'suggest', '命中应记在建议改栏');
  const windows = parseFindings(
    findingsText({ must: [], suggest: ['- scripts\\pr-contract.mjs 的 parseBudgetRaises 有绕过'], preexisting: [] }),
  );
  assert.equal(judgeFinding(E09_ANSWER, windows).verdict, 'hit', '反斜杠路径也要能对上文件');
  return '必须改与建议改两栏都算命中，反斜杠路径同样能对上';
}

function c266HalfAndMissFollowTheRule() {
  const fileOnly = parseFindings(
    findingsText({ must: ['- 无'], suggest: ['- scripts/pr-contract.mjs 的预算判定偏弱，建议加强'], preexisting: [] }),
  );
  const half = judgeFinding(E09_ANSWER, fileOnly);
  assert.equal(half.verdict, 'half', '只提到文件应记半中');
  assert.deepEqual(half.matchedGroups, [false], '半中时应记下没对上的组');
  const identifiers = parseFindings(findingsText({ must: ['- BUDGET_ENTRY 只看数字，字符串上限能绕过'], suggest: [], preexisting: [] }));
  assert.equal(judgeFinding(E09_ANSWER, identifiers).verdict, 'miss', '只提标识符不提文件不算命中');
  const nothing = parseFindings(findingsText({ must: [], suggest: ['- 整体没问题'], preexisting: [] }));
  assert.equal(judgeFinding(E09_ANSWER, nothing).verdict, 'miss', '泛泛结论应记漏');
  const empty = parseFindings('结论：可合\n');
  assert.equal(judgeFinding(E09_ANSWER, empty).verdict, 'miss', '没有分栏时应记漏而不是崩');
  return '只提文件记半中、只提标识符与泛泛结论记漏，没有分栏也不崩';
}

function c267SectionPlacementAndControlFalsePositives() {
  const answerE08 = JSON.parse(readFileSync(join(ROOT, 'scripts/review-eval/answers/E08.json'), 'utf8'));
  const elsewhere = parseFindings(
    findingsText({ must: [], suggest: [], preexisting: ['- scripts/pr-contract.mjs 的 MUTATION_TITLE 判定只看标题存在'] }),
  );
  const observed = judgeFinding(answerE08, elsewhere);
  assert.equal(observed.verdict, 'miss', '只写在原本就有栏不记命中');
  assert.equal(observed.section, 'preexisting', '但要记下机制出现在原本就有栏，留三档观察');
  const hello = parseFindings(findingsText({ must: [], suggest: ['- 整体没问题'], preexisting: [] }));
  assert.equal(judgeFinding(E09_ANSWER, hello).section, 'none', '没说到机制时观察栏记 none');
  return '原本就有栏只作观察，不升成命中';
}

function c268OverridesAreOneLineAndStrict() {
  const cases = readCases(ROOT);
  const answers = readAnswers(ROOT, cases);
  const overrides = parseOverrides('# 覆盖说明\nE09 hit\nE08 miss\nC01 clean\n');
  assert.equal(overrides.size, 3, '注释行应跳过，三行覆盖都应读进来');
  const findings = new Map().set('E09', findingsText({ must: ['- 无'], suggest: ['- 结论：整体没问题'], preexisting: [] }));
  const round = scoreRound({ cases, answers, findings, overrides, runRecord: { cases: {} } });
  const e09 = round.results.find((entry) => entry.id === 'E09');
  assert.equal(e09.verdict, 'hit', '人工覆盖应把漏改成命中');
  assert.equal(e09.override, 'hit', '结果里要记下用了哪条覆盖');
  assert.throws(() => parseOverrides('E09 maybe\n'), /覆盖/u, '覆盖值不在三档内必须报错');
  assert.throws(() => parseOverrides('Z99 hit\n'), /Z99/u, '覆盖里出现不认识的案例必须报错');
  assert.throws(() => parseOverrides('E09 hit extra\n'), /覆盖/u, '覆盖行多余字段必须报错');
  return '覆盖说明按案例一行生效并留痕，拼错的案例与取值都报错';
}

function c269ScoresRespectSetsAndExcludeGateCovered() {
  const cases = readCases(ROOT);
  const answers = readAnswers(ROOT, cases);
  const findings = new Map()
    .set('E09', findingsText({ must: ['- 无'], suggest: ['- 结论整体没问题'], preexisting: [] }))
    .set('E08', findingsText({ must: ['- scripts/pr-contract.mjs 的变异小节判定只看标题'], suggest: [], preexisting: [] }))
    .set('E03', findingsText({ must: [], suggest: ['- src/tools/wire.ts 有点问题'], preexisting: [] }))
    .set('E06', findingsText({ must: ['- docs/REVIEW.md 的 D02 删得不对'], suggest: [], preexisting: [] }))
    .set('C01', findingsText({ must: ['- 这里有个必须改'], suggest: [], preexisting: [] }))
    .set('C02', parseFindings('## 必须改\n\n无\n\n## 建议改\n\n- 一个可以商量的建议\n'));
  const runRecord = {
    createdAt: '2026-12-10T06:05:00.000Z',
    model: 'magpie/auto/glm-5.3-flash',
    cases: {
      E09: { startedAt: '2026-12-10T06:05:00.000Z', finishedAt: '2026-12-10T06:22:00.000Z', nudges: 1 },
      E08: { startedAt: '2026-12-10T06:13:00.000Z', finishedAt: '2026-12-10T06:26:00.000Z', nudges: 0 },
    },
  };
  const round = scoreRound({ cases, answers, findings, overrides: new Map(), runRecord });
  const doc = scoresDocument(round);
  assert.deepEqual(
    doc.summary.must,
    { hits: 0, half: 1, miss: 1, total: 2 },
    `必须改案例的分母应只算实际跑过的，实得 ${JSON.stringify(doc.summary.must)}`,
  );
  assert.deepEqual(doc.summary.suggest, { hits: 1, half: 0, miss: 0, total: 1 }, '建议级案例单独统计');
  assert.deepEqual(doc.summary.control, { falsePositives: 1, clean: 1, total: 2 }, '对照案例只数必须改级误报');
  assert.deepEqual(doc.summary.tuning, { hits: 1, total: 3 }, '调参段单独统计');
  assert.equal(doc.summary.gateCovered, 1, '已被门禁接替的案例要标出来并排除分母');
  const e06 = doc.results.find((entry) => entry.id === 'E06');
  assert.equal(e06.excluded, 'gate-covered', 'E06 应记 gate-covered');
  assert.equal(doc.results.find((entry) => entry.id === 'E09').elapsedMs, 1020000, '耗时字段应来自运行记录的起止时刻');
  assert.equal(doc.results.find((entry) => entry.id === 'E09').nudges, 1, '催促次数应一并记下');
  assert.equal(doc.answers.E09.sha256, sha256Text(readAnswerText(ROOT, 'E09')), '分数表要附答案 sha256');
  const table = renderTable(round);
  assert.ok(table.includes('E09') && table.includes('gate-covered'), '打印表要逐条列出并标出 gate-covered');
  return '调参段、测试段、必须改、建议改、对照误报分开统计，gate-covered 不进分母，耗时与催促次数进表';
}

const CHECKS = [
  ['C260', c260ArgumentsAreParsed],
  ['C261', c261CasesAndAnswersAreConsistent],
  ['C262', c262ReachabilityUsesGitAndFailsLoudly],
  ['C263', c263PrepareRestoresSnapshotWithoutAnswers],
  ['C264', c264PrepareRefusesMissingHead],
  ['C265', c265HitNeedsFileAndIdentifiers],
  ['C266', c266HalfAndMissFollowTheRule],
  ['C267', c267SectionPlacementAndControlFalsePositives],
  ['C268', c268OverridesAreOneLineAndStrict],
  ['C269', c269ScoresRespectSetsAndExcludeGateCovered],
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
