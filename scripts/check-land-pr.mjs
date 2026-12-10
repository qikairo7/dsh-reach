#!/usr/bin/env node

import { equal, ok, same } from './gates-lib.mjs';
import { collectProblems, parseLandPrArgs, runLandPr } from './land-pr.mjs';

const OID = '0123456789abcdef0123456789abcdef01234567';
const MERGE_OID = 'fedcba9876543210fedcba9876543210fedcba98';
const FAIL = { code: 1, stdout: '', stderr: 'boom' };
const DONE = { code: 0, stdout: '', stderr: '' };
const OPTS = { pr: 512, bodyFile: 'merge-body.md', repoPath: 'REPO', sleep: async () => {} };

function fakeRun(over = {}) {
  const calls = [];
  let merged = false;
  const run = async (command, args) => {
    calls.push({ command, args: [...args] });
    const text = args.join(' ');
    if (command === 'git') {
      if (text.startsWith('rev-parse --abbrev-ref')) return { code: 0, stdout: `${over.branch ?? 'main'}\n`, stderr: '' };
      if (text.startsWith('status --porcelain')) return { code: 0, stdout: over.dirty ?? '', stderr: '' };
      if (text.startsWith('rev-parse --short')) return { code: 0, stdout: 'abc1234\n', stderr: '' };
      return DONE;
    }
    if (text.startsWith('release list')) return { code: 0, stdout: `${merged ? 'v2' : 'v1'}\n`, stderr: '' };
    if (text.startsWith('pr view') && text.includes('mergeCommit')) return { code: 0, stdout: `${MERGE_OID}\n`, stderr: '' };
    if (text.startsWith('pr view')) {
      const view = { state: over.state ?? 'OPEN', headRefOid: over.headRefOid ?? OID, mergeStateStatus: over.mergeStateStatus ?? 'CLEAN' };
      return { code: 0, stdout: JSON.stringify(view), stderr: '' };
    }
    if (text.startsWith('pr checks')) return over.checksCode === 1 ? { code: 1, stdout: 'check fail line\n', stderr: '' } : DONE;
    if (text.startsWith('pr merge')) {
      if (over.mergeCode === 1) return FAIL;
      merged = true;
      return DONE;
    }
    return FAIL;
  };
  const kinds = () => calls.map((call) => (call.command === 'git' ? `git ${call.args[0]}` : `${call.args[0]} ${call.args[1]}`));
  return { run, calls, kinds };
}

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
    'C248',
    async () => {
      const { run, calls, kinds } = fakeRun();
      const result = await runLandPr(run, OPTS);
      equal(result.mergeOid, MERGE_OID, 'merge oid');
      equal(result.latestTag, 'v2', 'new release tag');
      equal(result.localHead, 'abc1234', 'local head');
      const merge = calls.find((call) => call.command === 'gh' && call.args[1] === 'merge');
      ok(merge.args.includes('--squash'), 'squash merge');
      ok(merge.args[merge.args.indexOf('--match-head-commit') + 1] === OID, 'locked to the 40 digit head');
      ok(kinds().indexOf('pr merge') < kinds().indexOf('git merge'), 'merge before fast-forward');
      const ff = calls.find((call) => call.command === 'git' && call.args.join(' ').startsWith('merge --ff-only'));
      ok(ff !== undefined && ff.args.includes('origin/main'), 'fast-forward to origin/main');
      return 'OPEN+CLEAN+green merge locked to the head, then local main fast-forwards';
    },
  ],
  [
    'C249',
    async () => {
      const { run, kinds } = fakeRun();
      const result = await runLandPr(run, { ...OPTS, whatIf: true });
      equal(result.whatIf, true, 'what-if flagged');
      equal(result.headOid, OID, 'head oid reported');
      same(kinds(), ['pr view', 'pr checks'], 'only the two read calls');
      return '--what-if runs only pr view and pr checks, nothing merged';
    },
  ],
  [
    'C250',
    async () => {
      const { run, kinds } = fakeRun({ state: 'MERGED' });
      const error = await expectThrow(() => runLandPr(run, OPTS));
      ok(
        error.problems.some((problem) => problem.includes('不是 OPEN')),
        'not-open problem',
      );
      ok(!kinds().includes('pr checks'), 'checks skipped for a non-open PR');
      ok(!kinds().includes('pr merge'), 'no merge attempted');
      return 'a MERGED PR is refused and checks are not even run';
    },
  ],
  [
    'C251',
    async () => {
      const problems = collectProblems({ state: 'OPEN', headRefOid: 'ABC', mergeStateStatus: 'DIRTY' }, { code: 1, stdout: 'x\n' });
      equal(problems.length, 3, 'all three problems at once');
      ok(
        problems[0].includes('CLEAN') && problems[1].includes('40 位') && problems[2].includes('检查未全绿'),
        'clean, head and checks in order',
      );
      const blocked = await expectThrow(() => runLandPr(fakeRun({ mergeStateStatus: 'BLOCKED' }).run, OPTS));
      ok(
        blocked.problems.some((problem) => problem.includes('CLEAN')),
        'BLOCKED reported',
      );
      return 'clean, head-shape and check problems are collected in one pass, BLOCKED is refused too';
    },
  ],
  [
    'C252',
    async () => {
      const { run, kinds } = fakeRun({ checksCode: 1 });
      const error = await expectThrow(() => runLandPr(run, OPTS));
      ok(
        error.problems.some((problem) => problem.includes('检查未全绿')),
        'red checks reported',
      );
      ok(error.message.includes('check fail line'), 'check tail surfaced');
      ok(!kinds().includes('pr merge'), 'no merge attempted');
      return 'red checks refuse the merge and the check tail is shown';
    },
  ],
  [
    'C253',
    async () => {
      const { run, calls } = fakeRun({ mergeCode: 1 });
      const error = await expectThrow(() => runLandPr(run, OPTS));
      ok(error.message.includes('boom'), 'merge stderr surfaced');
      ok(!calls.some((call) => call.command === 'git' && call.args[0] === 'merge'), 'local main untouched');
      return 'a failed gh pr merge stops before any local git step';
    },
  ],
  [
    'C254',
    async () => {
      const { run, kinds } = fakeRun({ branch: 'gates/pr-flow' });
      const error = await expectThrow(() => runLandPr(run, OPTS));
      ok(error.message.includes('main'), 'expected branch named');
      ok(kinds().includes('pr merge'), 'the merge itself already happened');
      ok(!kinds().includes('git merge'), 'no fast-forward on the wrong branch');
      return 'a non-main local branch stops the fast-forward after the merge';
    },
  ],
  [
    'C255',
    async () => {
      const { run, kinds } = fakeRun({ dirty: ' M scripts/x.mjs\n' });
      const error = await expectThrow(() => runLandPr(run, OPTS));
      ok(error.message.includes('工作区不干净'), 'dirty tree reported');
      ok(!kinds().includes('git fetch'), 'fetch never runs on a dirty tree');
      return 'a dirty working tree stops before git fetch';
    },
  ],
  [
    'C256',
    async () => {
      same(
        parseLandPrArgs(['--pr', '512', '--body-file', 'm.md', '--what-if']),
        { pr: 512, bodyFile: 'm.md', whatIf: true },
        'what-if args',
      );
      const missing = await expectThrow(async () => parseLandPrArgs(['--body-file', 'm.md']));
      ok(missing.message.includes('--pr'), 'missing --pr named');
      const bad = await expectThrow(async () => parseLandPrArgs(['--pr', 'x1', '--body-file', 'm.md']));
      ok(bad.message.includes('--pr'), 'non numeric pr rejected');
      return 'land-pr parameters parse, missing and malformed input rejected';
    },
  ],
  [
    'C257',
    async () => {
      const { execRunner } = await import('./pr-flow-lib.mjs');
      equal(execRunner('node', ['--version']).code, 0, 'real runner exit code');
      ok(execRunner('node', ['--version']).stdout.includes('v'), 'real runner captures stdout');
      equal(execRunner('node', ['--eval', 'process.exit(3)']).code, 3, 'nonzero exit reported, not thrown');
      return 'the shared runner spawns a local command and reports its exit code without throwing';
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
