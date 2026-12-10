#!/usr/bin/env node

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { listCases, readCases, validateCases } from './review-eval/cases.mjs';
import { helpText, parseArgs } from './review-eval/run.mjs';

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
    throw new Error(`fake git: unexpected call ${args.join(' ')}`);
  };
  return { git, calls };
}

function c260ArgumentsAreParsed() {
  assert.equal(parseArgs(['--list']).command, 'list', '--list 应解析成 list');
  assert.equal(parseArgs(['--help']).command, 'help', '--help 应解析成 help');
  assert.ok(
    parseArgs(['--prepare']).errors.some((line) => line.includes('--prepare')),
    '还没实现的子命令要报未知参数',
  );
  assert.ok(parseArgs(['--list', '--help']).errors.length >= 1, '同时给两个命令要报出来');
  assert.ok(parseArgs(['E01']).errors.length >= 1, '多余的位置参数要报出来');
  assert.ok(helpText().includes('--list'), '帮助要写清 --list');
  return '--list 与 --help 解析正确，未实现子命令、命令冲突与多余参数都报错';
}

function c261CasesAreConsistent() {
  const cases = readCases(ROOT);
  const e = cases.filter((entry) => entry.set !== 'control');
  const c = cases.filter((entry) => entry.set === 'control');
  assert.equal(e.length, 13, `应登记 13 条缺陷案例，实得 ${e.length}`);
  assert.equal(c.length, 9, `应登记 9 条对照案例，实得 ${c.length}`);
  assert.deepEqual(validateCases(cases), [], '仓库里的案例清单应自洽');
  const tuning = cases.filter((entry) => entry.set === 'tuning').map((entry) => entry.id);
  const test = cases.filter((entry) => entry.set === 'test').map((entry) => entry.id);
  assert.deepEqual(tuning, ['E03', 'E08', 'E09'], '调参段是 E03、E08、E09');
  assert.deepEqual(
    tuning.filter((id) => test.includes(id)),
    [],
    '调参段与测试段不许重叠',
  );
  assert.equal(cases.find((entry) => entry.id === 'E06').gateCovered, true, 'E06 已被门禁接替，应标 gate-covered');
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
  return '22 条案例自洽：调参段 E03/E08/E09 与测试段不重叠，E06 标 gate-covered，pullRef 由 pr 推出';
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

const CHECKS = [
  ['C260', c260ArgumentsAreParsed],
  ['C261', c261CasesAreConsistent],
  ['C262', c262ReachabilityFailsLoudly],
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
