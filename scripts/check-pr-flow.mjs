#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { equal, ok, same } from './gates-lib.mjs';
import { execRunner, numberFromUrl, parseOpenPrArgs, runOpenPr, withClosesLine } from './open-pr.mjs';
import { collectProblems, parseLandPrArgs, runLandPr } from './land-pr.mjs';

const OID = '0123456789abcdef0123456789abcdef01234567';
const MERGE_OID = 'fedcba9876543210fedcba9876543210fedcba98';
const FAIL = { code: 1, stdout: '', stderr: 'boom' };
const DONE = { code: 0, stdout: '', stderr: '' };

function fakeRun(handler) {
  const calls = [];
  const run = async (command, args) => {
    const index = args.indexOf('--body-file');
    let bodyText = null;
    if (index >= 0) {
      try {
        bodyText = readFileSync(args[index + 1], 'utf8');
      } catch {
        bodyText = null;
      }
    }
    calls.push({ command, args: [...args], bodyText });
    return handler(command, args);
  };
  return { run, calls };
}

function kindOf(call) {
  const text = call.args.join(' ');
  if (call.command === 'git') return `git ${call.args[0]}`;
  if (text.startsWith('issue create')) return 'issue create';
  if (text.startsWith('issue view')) return 'issue view';
  if (text.includes('updateIssue')) return 'updateIssue';
  if (text.includes('addSubIssue')) return 'addSubIssue';
  if (text.startsWith('pr create')) return 'pr create';
  if (text.startsWith('pr view')) return 'pr view';
  if (text.startsWith('pr checks')) return 'pr checks';
  if (text.startsWith('pr merge')) return 'pr merge';
  if (text.startsWith('release list')) return 'release list';
  return text;
}

function openHandler(failStep = '') {
  return (command, args) => {
    const text = args.join(' ');
    if (text.startsWith('issue create'))
      return failStep === 'create' ? FAIL : { code: 0, stdout: 'https://github.com/qikairo7/dsh-reach/issues/4101\n', stderr: '' };
    if (text.startsWith('issue view 4101')) return failStep === 'node' ? FAIL : { code: 0, stdout: 'I_sub4101\n', stderr: '' };
    if (text.includes('updateIssue')) return failStep === 'type' ? FAIL : DONE;
    if (text.startsWith('issue view 107')) return failStep === 'tracknode' ? FAIL : { code: 0, stdout: 'I_track107\n', stderr: '' };
    if (text.includes('addSubIssue')) return failStep === 'attach' ? FAIL : DONE;
    if (text.startsWith('pr create'))
      return failStep === 'pr' ? FAIL : { code: 0, stdout: 'https://github.com/qikairo7/dsh-reach/pull/512\n', stderr: '' };
    return FAIL;
  };
}

const OPEN_OPTS = {
  title: '功能(流程): 开 PR 与合入做成经过测试的脚本',
  bodyFile: 'body.md',
  bodyText: '正文\n',
  label: 'enhancement',
  milestone: '第八批：基本功补齐',
  tracking: 107,
  branch: 'gates/pr-flow',
};

function landHandler(over = {}) {
  const state = over.state ?? 'OPEN';
  const mergeStateStatus = over.mergeStateStatus ?? 'CLEAN';
  const headRefOid = over.headRefOid ?? OID;
  let merged = false;
  return (command, args) => {
    const text = args.join(' ');
    if (command === 'git') {
      if (text.startsWith('rev-parse --abbrev-ref')) return { code: 0, stdout: `${over.branch ?? 'main'}\n`, stderr: '' };
      if (text.startsWith('status --porcelain')) return { code: 0, stdout: over.dirty ?? '', stderr: '' };
      if (text.startsWith('rev-parse --short')) return { code: 0, stdout: 'abc1234\n', stderr: '' };
      return DONE;
    }
    if (text.startsWith('release list')) return { code: 0, stdout: `${merged ? 'v2' : 'v1'}\n`, stderr: '' };
    if (text.startsWith('pr view') && text.includes('mergeCommit')) return { code: 0, stdout: `${MERGE_OID}\n`, stderr: '' };
    if (text.startsWith('pr view')) return { code: 0, stdout: JSON.stringify({ state, headRefOid, mergeStateStatus }), stderr: '' };
    if (text.startsWith('pr checks')) return over.checksCode === 1 ? { code: 1, stdout: 'check fail line\n', stderr: '' } : DONE;
    if (text.startsWith('pr merge')) {
      if (over.mergeCode === 1) return FAIL;
      merged = true;
      return DONE;
    }
    return FAIL;
  };
}

const LAND_OPTS = { pr: 512, bodyFile: 'merge-body.md', repoPath: 'REPO', sleep: async () => {} };

async function expectThrow(fn) {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw, got success');
}

const CASES = [
  [
    'C240',
    async () => {
      const { run, calls } = fakeRun(openHandler());
      const result = await runOpenPr(run, OPEN_OPTS);
      equal(result.issueNumber, 4101, 'sub issue number');
      equal(result.prNumber, 512, 'pr number');
      same(calls.map(kindOf), ['issue create', 'issue view', 'updateIssue', 'issue view', 'addSubIssue', 'pr create'], 'step order');
      const created = calls[0];
      ok(created.args.includes('--assignee') && created.args[created.args.indexOf('--assignee') + 1] === 'qikairo7', 'assignee qikairo7');
      ok(created.args.includes('--milestone'), 'milestone passed');
      const typed = calls[2];
      ok(
        typed.args.some((arg) => arg.includes('IT_kwDOB-1FKs4XTiaH')),
        'Task type id passed',
      );
      ok(
        typed.args.some((arg) => arg.includes('I_sub4101')),
        'sub issue node id passed',
      );
      const attached = calls[4];
      ok(
        attached.args.some((arg) => arg.includes('I_track107')) && attached.args.some((arg) => arg.includes('I_sub4101')),
        'tracking and sub node ids passed',
      );
      const pr = calls[5];
      ok(pr.args.includes('--base') && pr.args[pr.args.indexOf('--base') + 1] === 'main', 'pr base main');
      ok(pr.args.includes('--head') && pr.args[pr.args.indexOf('--head') + 1] === 'gates/pr-flow', 'pr head branch');
      ok(typeof pr.bodyText === 'string' && pr.bodyText.includes('Closes #4101'), 'pr body carries Closes line');
      return 'six steps run in order, PR body carries Closes #4101, numbers parsed from urls';
    },
  ],
  [
    'C241',
    async () => {
      const { run, calls } = fakeRun(openHandler('create'));
      const error = await expectThrow(() => runOpenPr(run, OPEN_OPTS));
      same(error.completedSteps, [], 'nothing completed');
      equal(calls.length, 1, 'stops after the failed step');
      return 'failure at issue create stops with no completed steps and one call';
    },
  ],
  [
    'C242',
    async () => {
      const { run, calls } = fakeRun(openHandler('type'));
      const error = await expectThrow(() => runOpenPr(run, OPEN_OPTS));
      ok(error.completedSteps.includes('建子议题'), 'issue create reported completed');
      ok(!error.completedSteps.includes('设为 Task 类型'), 'type step not completed');
      ok(!calls.map(kindOf).includes('pr create') && !calls.map(kindOf).includes('addSubIssue'), 'no later step runs');
      ok(error.message.includes('建子议题'), 'error message names completed steps');
      return 'failure at Task type stops before attaching and opening the PR';
    },
  ],
  [
    'C243',
    async () => {
      const { run, calls } = fakeRun(openHandler('attach'));
      const error = await expectThrow(() => runOpenPr(run, OPEN_OPTS));
      ok(error.completedSteps.includes('设为 Task 类型'), 'type step completed');
      ok(!calls.map(kindOf).includes('pr create'), 'PR is not opened after attach failure');
      return 'failure at attach stops before pr create';
    },
  ],
  [
    'C244',
    async () => {
      const { run, calls } = fakeRun(openHandler('pr'));
      const error = await expectThrow(() => runOpenPr(run, OPEN_OPTS));
      ok(error.completedSteps.includes('挂到跟踪议题'), 'attach reported completed');
      ok(error.message.includes('boom'), 'stderr surfaced in the error');
      equal(calls.map(kindOf).at(-1), 'pr create', 'pr create was attempted last');
      return 'failure at pr create reports the five completed steps and the gh stderr';
    },
  ],
  [
    'C245',
    async () => {
      equal(withClosesLine('正文\n', 4101), '正文\n\nCloses #4101\n', 'appends the Closes line');
      equal(withClosesLine('正文\n\nCloses #4101\n', 4101), '正文\n\nCloses #4101\n', 'already present stays unchanged');
      equal(withClosesLine('正文 Closes #999\n', 4101), '正文 Closes #999\n\nCloses #4101\n', 'a different Closes line does not count');
      return 'Closes line appended once, never duplicated';
    },
  ],
  [
    'C246',
    async () => {
      equal(numberFromUrl('https://github.com/qikairo7/dsh-reach/issues/4101\n'), 4101, 'issue url');
      equal(numberFromUrl('https://github.com/qikairo7/dsh-reach/pull/512'), 512, 'pr url');
      const error = await expectThrow(async () => numberFromUrl('no url here'));
      ok(error.message.includes('no url here'), 'bad output named in the error');
      return 'issue and PR numbers parse from gh urls, junk output throws';
    },
  ],
  [
    'C247',
    async () => {
      const parsed = parseOpenPrArgs([
        '--title',
        '标题',
        '--body-file',
        'b.md',
        '--label',
        'enhancement',
        '--milestone',
        '第八批：基本功补齐',
        '--tracking',
        '107',
        '--branch',
        'gates/pr-flow',
      ]);
      same(
        parsed,
        { title: '标题', bodyFile: 'b.md', label: 'enhancement', milestone: '第八批：基本功补齐', tracking: 107, branch: 'gates/pr-flow' },
        'parsed args',
      );
      const missing = await expectThrow(async () => parseOpenPrArgs(['--title', '标题']));
      for (const flag of ['--body-file', '--label', '--milestone', '--tracking', '--branch'])
        ok(missing.message.includes(flag), `${flag} named as missing`);
      const badTracking = await expectThrow(async () =>
        parseOpenPrArgs(['--title', 't', '--body-file', 'b', '--label', 'l', '--milestone', 'm', '--tracking', 'abc', '--branch', 'x']),
      );
      ok(badTracking.message.includes('--tracking'), 'non numeric tracking rejected');
      return 'all six open-pr parameters parse and every missing one is named';
    },
  ],
  [
    'C248',
    async () => {
      const { run, calls } = fakeRun(landHandler());
      const result = await runLandPr(run, LAND_OPTS);
      equal(result.mergeOid, MERGE_OID, 'merge oid returned');
      equal(result.latestTag, 'v2', 'new release tag returned');
      equal(result.localHead, 'abc1234', 'local head returned');
      const merge = calls.find((call) => kindOf(call) === 'pr merge');
      ok(merge.args.includes('--squash'), 'squash merge');
      ok(
        merge.args.includes('--match-head-commit') && merge.args[merge.args.indexOf('--match-head-commit') + 1] === OID,
        'locked to the 40 digit head',
      );
      ok(merge.args.includes('--body-file'), 'merge body file passed');
      const kinds = calls.map(kindOf);
      ok(kinds.includes('git merge'), 'local main fast-forward step runs');
      const ff = calls.find((call) => call.command === 'git' && call.args.join(' ').startsWith('merge --ff-only'));
      ok(ff !== undefined && ff.args.includes('origin/main'), 'fast-forward to origin/main');
      ok(kinds.indexOf('pr merge') < kinds.indexOf('git merge'), 'merge before fast-forward');
      return 'OPEN+CLEAN+green checks merge with the locked head, then local main fast-forwards';
    },
  ],
  [
    'C249',
    async () => {
      const { run, calls } = fakeRun(landHandler());
      const result = await runLandPr(run, { ...LAND_OPTS, whatIf: true });
      equal(result.whatIf, true, 'what-if result flagged');
      equal(result.headOid, OID, 'head oid reported');
      same(calls.map(kindOf), ['pr view', 'pr checks'], 'only the two read calls run');
      return '--what-if runs only pr view and pr checks, nothing merged';
    },
  ],
  [
    'C250',
    async () => {
      const { run, calls } = fakeRun(landHandler({ state: 'MERGED' }));
      const error = await expectThrow(() => runLandPr(run, LAND_OPTS));
      ok(
        error.problems.some((problem) => problem.includes('不是 OPEN')),
        'not-open problem reported',
      );
      ok(!calls.map(kindOf).includes('pr checks'), 'checks skipped for a non-open PR');
      ok(!calls.map(kindOf).includes('pr merge'), 'no merge attempted');
      return 'a MERGED PR is refused and checks are not even run';
    },
  ],
  [
    'C251',
    async () => {
      const { run, calls } = fakeRun(landHandler({ mergeStateStatus: 'BLOCKED' }));
      const error = await expectThrow(() => runLandPr(run, LAND_OPTS));
      ok(
        error.problems.some((problem) => problem.includes('CLEAN')),
        'not-clean problem reported',
      );
      ok(!calls.map(kindOf).includes('pr merge'), 'no merge attempted');
      return 'mergeStateStatus BLOCKED is refused';
    },
  ],
  [
    'C252',
    async () => {
      const { run, calls } = fakeRun(landHandler({ checksCode: 1 }));
      const error = await expectThrow(() => runLandPr(run, LAND_OPTS));
      ok(
        error.problems.some((problem) => problem.includes('检查未全绿')),
        'red checks problem reported',
      );
      ok(error.message.includes('check fail line'), 'gh pr checks tail surfaced');
      ok(!calls.map(kindOf).includes('pr merge'), 'no merge attempted');
      return 'red checks refuse the merge and the check tail is shown';
    },
  ],
  [
    'C253',
    async () => {
      const { run } = fakeRun(landHandler({ headRefOid: 'abc123' }));
      const error = await expectThrow(() => runLandPr(run, LAND_OPTS));
      ok(
        error.problems.some((problem) => problem.includes('40 位')),
        'short head problem reported',
      );
      return 'a head oid that is not 40 lowercase hex digits is refused';
    },
  ],
  [
    'C254',
    async () => {
      const problems = collectProblems({ state: 'OPEN', headRefOid: 'ABC', mergeStateStatus: 'DIRTY' }, { code: 1, stdout: 'x\n' });
      equal(problems.length, 3, 'all three problems collected at once');
      ok(
        problems[0].includes('CLEAN') && problems[1].includes('40 位') && problems[2].includes('检查未全绿'),
        'clean, head and checks problems in order',
      );
      return 'collectProblems gathers clean, head-shape and checks problems in one pass';
    },
  ],
  [
    'C255',
    async () => {
      const { run, calls } = fakeRun(landHandler({ mergeCode: 1 }));
      const error = await expectThrow(() => runLandPr(run, LAND_OPTS));
      ok(error.message.includes('boom'), 'merge stderr surfaced');
      ok(!calls.some((call) => call.command === 'git' && call.args[0] === 'merge'), 'local main not touched after a failed merge');
      return 'a failed gh pr merge stops before any local git step';
    },
  ],
  [
    'C256',
    async () => {
      const { run, calls } = fakeRun(landHandler({ branch: 'gates/pr-flow' }));
      const error = await expectThrow(() => runLandPr(run, LAND_OPTS));
      ok(error.message.includes('main'), 'expected branch named');
      ok(calls.map(kindOf).includes('pr merge'), 'the merge itself already happened');
      ok(
        !calls.some((call) => call.command === 'git' && call.args.join(' ').startsWith('merge --ff-only')),
        'no fast-forward on the wrong branch',
      );
      return 'a non-main local branch stops the fast-forward after the merge';
    },
  ],
  [
    'C257',
    async () => {
      const { run, calls } = fakeRun(landHandler({ dirty: ' M scripts/x.mjs\n' }));
      const error = await expectThrow(() => runLandPr(run, LAND_OPTS));
      ok(error.message.includes('工作区不干净'), 'dirty tree reported');
      ok(!calls.some((call) => call.command === 'git' && call.args.join(' ').startsWith('fetch')), 'fetch never runs on a dirty tree');
      return 'a dirty working tree stops before git fetch';
    },
  ],
  [
    'C258',
    async () => {
      same(
        parseLandPrArgs(['--pr', '512', '--body-file', 'm.md', '--what-if']),
        { pr: 512, bodyFile: 'm.md', whatIf: true },
        'parsed what-if args',
      );
      same(parseLandPrArgs(['--pr', '512', '--body-file', 'm.md']), { pr: 512, bodyFile: 'm.md', whatIf: false }, 'parsed plain args');
      const missing = await expectThrow(async () => parseLandPrArgs(['--body-file', 'm.md']));
      ok(missing.message.includes('--pr'), 'missing --pr named');
      const bad = await expectThrow(async () => parseLandPrArgs(['--pr', 'x1', '--body-file', 'm.md']));
      ok(bad.message.includes('--pr'), 'non numeric pr rejected');
      return 'land-pr parameters parse, --what-if is a plain flag, bad input rejected';
    },
  ],
  [
    'C259',
    async () => {
      const version = execRunner('node', ['--version']);
      equal(version.code, 0, 'real runner exit code');
      ok(version.stdout.includes('v'), 'real runner captures stdout');
      const failedRun = execRunner('node', ['--eval', 'process.exit(3)']);
      equal(failedRun.code, 3, 'nonzero exit reported, not thrown');
      return 'the real runner spawns a local command and reports its exit code without throwing';
    },
  ],
];

let passed = 0;
let failed = 0;
for (const [id, body] of CASES) {
  try {
    const detail = await body();
    passed += 1;
    console.log(`${id} ok: ${detail}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
