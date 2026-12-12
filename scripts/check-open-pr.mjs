#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { equal, ok, same } from './gates-lib.mjs';
import { INTERNAL_LABEL, ISSUE_TYPE_ID, REPO, numberFromUrl, parseOpenPrArgs, resultLines, runOpenPr, withClosesLine } from './open-pr.mjs';

const FAIL = { code: 1, stdout: '', stderr: 'boom' };
const DONE = { code: 0, stdout: '', stderr: '' };
const OPTS = {
  title: '功能(流程): 开 PR 做成经过测试的脚本',
  bodyFile: 'body.md',
  bodyText: '正文\n',
  label: 'gates',
  milestone: '第八批：基本功补齐',
  tracking: 107,
  branch: 'gates/pr-open',
};
const ARGV = ['--title', 't', '--body-file', 'b.md', '--label', 'gates', '--milestone', 'm', '--tracking', '107', '--branch', 'gates/x'];
const INTERNAL_ARGV = ['--title', 't', '--body-file', 'b.md', '--label', 'gates', '--milestone', 'm', '--branch', 'gates/x', '--internal'];
const INTERNAL_OPTS = { ...OPTS, internal: true, tracking: 0 };

function fakeRun(failStep = '') {
  const calls = [];
  const urls = { 'issue create': 'issues/4101', 'pr create': 'pull/512' };
  const nodes = { 'issue view 4101': 'I_sub4101', 'issue view 4300': 'I_sub4300', 'issue view 107': 'I_track107' };
  const nodeOf = (text) => Object.keys(nodes).find((node) => text.startsWith(node));
  const kindOf = (text) =>
    nodeOf(text) ??
    (text.includes('updateIssue')
      ? 'updateIssue'
      : text.includes('addSubIssue')
        ? 'addSubIssue'
        : Object.keys(urls).find((kind) => text.startsWith(kind)));
  const run = async (command, args) => {
    const index = args.indexOf('--body-file');
    const bodyText = index < 0 || !existsSync(args[index + 1]) ? null : readFileSync(args[index + 1], 'utf8');
    const text = args.join(' ');
    const kind = kindOf(text);
    calls.push({ command, args: [...args], bodyText, kind });
    if (kind === failStep) return FAIL;
    const node = nodeOf(text);
    if (node !== undefined) return { code: 0, stdout: `${nodes[node]}\n`, stderr: '' };
    if (urls[kind] !== undefined) return { code: 0, stdout: `https://github.com/qikairo7/dsh-reach/${urls[kind]}\n`, stderr: '' };
    return DONE;
  };
  return { run, calls, kinds: () => calls.map((call) => call.kind) };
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
    'C240',
    async () => {
      const { run, calls, kinds } = fakeRun();
      const result = await runOpenPr(run, OPTS);
      equal(result.issueNumber, 4101, 'sub issue number');
      equal(result.prNumber, 512, 'pr number');
      same(kinds(), ['issue create', 'issue view 4101', 'updateIssue', 'issue view 107', 'addSubIssue', 'pr create'], 'step order');
      const created = calls[0];
      ok(created.args[created.args.indexOf('--assignee') + 1] === 'qikairo7', 'assignee qikairo7');
      ok(created.args.includes('--milestone') && created.args.includes('--label'), 'milestone and label passed');
      ok(calls[2].args.includes(`type=${ISSUE_TYPE_ID}`), 'Task type id passed');
      ok(calls[2].args.includes('id=I_sub4101'), 'sub issue node id passed');
      ok(calls[4].args.includes('i=I_track107') && calls[4].args.includes('s=I_sub4101'), 'both node ids passed');
      const pr = calls[5];
      ok(pr.args[pr.args.indexOf('--base') + 1] === 'main', 'pr base main');
      ok(pr.args[pr.args.indexOf('--head') + 1] === 'gates/pr-open', 'pr head branch');
      ok(pr.args.includes('--assignee') && pr.args.includes('--label') && pr.args.includes('--milestone'), 'pr side panel filled');
      ok(typeof pr.bodyText === 'string' && pr.bodyText.includes('Closes #4101'), 'pr body carries Closes line');
      const resumed = fakeRun();
      const reuse = await runOpenPr(resumed.run, { ...OPTS, issue: 4300 });
      equal(reuse.issueNumber, 4300, 'resumed issue number');
      ok(!resumed.kinds().includes('issue create'), '--issue skips building the sub issue');
      ok(reuse.issueUrl.endsWith('/issues/4300'), 'resumed link built from the number');
      return 'six steps in order, side panel filled on both, Closes added; --issue skips the create step';
    },
  ],
  [
    'C241',
    async () => {
      const { run, calls } = fakeRun('issue create');
      const error = await expectThrow(() => runOpenPr(run, OPTS));
      same(error.completedSteps, [], 'nothing completed');
      equal(calls.length, 1, 'stops after the failed step');
      return 'failure at issue create stops with no completed steps and one call';
    },
  ],
  [
    'C242',
    async () => {
      const { run, kinds } = fakeRun('issue view 4101');
      const error = await expectThrow(() => runOpenPr(run, OPTS));
      ok(error.completedSteps.includes('建子议题'), 'issue create reported completed');
      ok(!error.completedSteps.includes('设为 Task 类型'), 'type step not completed');
      ok(!kinds().includes('updateIssue') && !kinds().includes('addSubIssue'), 'no later step after a missing node id');
      return 'failure reading the sub issue node id reports the steps already done';
    },
  ],
  [
    'C243',
    async () => {
      const { run, kinds } = fakeRun('updateIssue');
      const error = await expectThrow(() => runOpenPr(run, OPTS));
      ok(error.completedSteps.includes('建子议题'), 'issue create completed');
      ok(!error.completedSteps.includes('设为 Task 类型'), 'type step failed');
      ok(!kinds().includes('addSubIssue') && !kinds().includes('pr create'), 'no later step runs');
      return 'failure at Task type stops before attaching and opening the PR';
    },
  ],
  [
    'C244',
    async () => {
      const { run, kinds } = fakeRun('addSubIssue');
      const error = await expectThrow(() => runOpenPr(run, OPTS));
      ok(error.completedSteps.includes('设为 Task 类型'), 'type step completed');
      ok(!kinds().includes('pr create'), 'PR is not opened after attach failure');
      return 'failure at attach stops before pr create';
    },
  ],
  [
    'C245',
    async () => {
      const { run, kinds } = fakeRun('pr create');
      const error = await expectThrow(() => runOpenPr(run, OPTS));
      ok(error.completedSteps.includes('挂到跟踪议题'), 'attach reported completed');
      ok(error.message.includes('boom'), 'stderr surfaced in the error');
      equal(kinds().at(-1), 'pr create', 'pr create attempted last');
      equal(kinds().length, 6, 'exactly six gh calls');
      ok(error.message.includes('子议题 #4101 已建好，重跑时加 --issue 4101'), 'error names the created issue and the resume flag');
      return 'failure at pr create reports the five completed steps and the gh stderr';
    },
  ],
  [
    'C246',
    async () => {
      same(
        [
          withClosesLine('正文\n', 4101),
          withClosesLine('正文\n\nCloses #4101\n', 4101),
          withClosesLine('正文 Closes #999\n', 4101),
          numberFromUrl('https://github.com/qikairo7/dsh-reach/issues/4101\n'),
          numberFromUrl('https://github.com/qikairo7/dsh-reach/pull/512'),
        ],
        ['正文\n\nCloses #4101\n', '正文\n\nCloses #4101\n', '正文 Closes #999\n\nCloses #4101\n', 4101, 512],
        'Closes appended once, other numbers untouched, both urls parsed',
      );
      const error = await expectThrow(async () => numberFromUrl('no url here'));
      ok(error.message.includes('no url here'), 'bad output named in the error');
      return 'Closes line appended once, issue and pr numbers parse from gh urls, junk output throws';
    },
  ],
  [
    'C247',
    async () => {
      const parsed = parseOpenPrArgs(ARGV);
      same(
        parsed,
        { title: 't', bodyFile: 'b.md', label: 'gates', milestone: 'm', branch: 'gates/x', internal: false, tracking: 107, issue: 0 },
        'parsed args',
      );
      equal(parseOpenPrArgs([...ARGV, '--issue', '4300']).issue, 4300, '--issue parsed');
      const missing = await expectThrow(async () => parseOpenPrArgs(['--title', 't']));
      for (const flag of ['--body-file', '--label', '--milestone', '--tracking', '--branch'])
        ok(missing.message.includes(flag), `${flag} named as missing`);
      const withValue = (flag, value) => {
        const copy = [...ARGV];
        copy[copy.indexOf(flag) + 1] = value;
        return copy;
      };
      const rejected = [
        [withValue('--tracking', 'abc'), '--tracking', 'non numeric tracking'],
        [withValue('--tracking', '1e2'), '--tracking', 'exponent tracking'],
        [withValue('--tracking', ' 107 '), '--tracking', 'padded tracking'],
        [withValue('--label', '-x'), '--label', 'dash label'],
        [[...ARGV, '--issue', '0'], '--issue', 'zero issue'],
        [[...ARGV, '--titel', 'x'], '未知参数', 'misspelled flag'],
      ];
      for (const [args, expected, label] of rejected) {
        const attempt = await expectThrow(async () => parseOpenPrArgs(args));
        ok(attempt.message.includes(expected), `${label} rejected with ${expected}`);
      }
      const typo = await expectThrow(async () => parseOpenPrArgs([...ARGV, '--titel', 'x']));
      ok(typo.message.includes('未知参数') && typo.message.includes('--titel'), 'unknown flag rejected');
      return 'all six open-pr parameters parse and every missing one is named';
    },
  ],
  [
    'C490',
    async () => {
      const { spawnSync } = await import('node:child_process');
      const script = fileURLToPath(new URL('./open-pr.mjs', import.meta.url));
      const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
      equal(help.status, 0, '--help must exit 0');
      ok((help.stdout ?? '').includes('用法'), 'usage printed on stdout');
      equal((help.stderr ?? '').trim(), '', 'no error output for --help');
      const unknown = spawnSync(process.execPath, [script, '--titel', 'x'], { encoding: 'utf8' });
      equal(unknown.status, 1, 'an unknown flag still exits 1');
      ok(
        (unknown.stderr ?? '').includes('未知参数') && (unknown.stderr ?? '').includes('用法'),
        'the error path keeps the message and the usage on stderr',
      );
      ok((help.stdout ?? '').includes('--internal'), 'usage names the internal switch');
      ok((help.stdout ?? '').includes('--tracking'), 'usage still lists the tracking flag');
      return 'node scripts/open-pr.mjs --help prints the usage with exit 0 and names --internal; unknown flags still exit 1 with the usage on stderr';
    },
  ],
  [
    'C579',
    async () => {
      const { run, calls, kinds } = fakeRun();
      const result = await runOpenPr(run, INTERNAL_OPTS);
      equal(result.prNumber, 512, 'pr number');
      equal(result.issueNumber, undefined, 'internal 不建子议题');
      equal(result.issueUrl, undefined, 'internal 没有子议题链接');
      same(kinds(), ['pr create'], 'internal 只调一次 pr create');
      const pr = calls[0];
      const labels = pr.args.filter((arg, index) => pr.args[index - 1] === '--label');
      same(labels, ['gates', INTERNAL_LABEL], 'internal 与 --label 指定的标签都在');
      ok(typeof pr.bodyText === 'string' && !pr.bodyText.includes('Closes'), '正文不加 Closes');
      same(resultLines(result), [`PR #512 https://github.com/${REPO}/pull/512`], '只打印 PR 链接');
      return 'internal 只调一次 pr create，带 internal 与 --label，正文不含 Closes，只打印 PR 链接';
    },
  ],
  [
    'C580',
    async () => {
      const parsed = parseOpenPrArgs(INTERNAL_ARGV);
      equal(parsed.internal, true, '--internal parsed');
      equal(parsed.tracking, 0, 'internal 下不必填 --tracking');
      equal(parsed.issue, 0, 'internal 下没有已有子议题');
      equal(parseOpenPrArgs([...ARGV, '--internal']).internal, true, 'internal 同时给了 tracking 也能解析');
      const both = await expectThrow(async () => parseOpenPrArgs([...INTERNAL_ARGV, '--issue', '4300']));
      ok(both.message.includes('--internal') && both.message.includes('--issue'), '互斥报错点名两个参数');
      const noTracking = await expectThrow(async () =>
        parseOpenPrArgs(['--title', 't', '--body-file', 'b.md', '--label', 'gates', '--milestone', 'm', '--branch', 'gates/x']),
      );
      ok(noTracking.message.includes('--tracking'), '非 internal 仍要求 --tracking');
      return 'internal 不要求 tracking，--issue 与 --internal 互斥，非 internal 仍要求 tracking';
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
