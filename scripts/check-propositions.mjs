#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildRows,
  capOf,
  freshProblem,
  loadLabels,
  overCapIds,
  parseCounts,
  renderPropositions,
  sidecarText,
} from './gen-propositions.mjs';
import { ok, same } from './gates-lib.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LIST_PATH = join(ROOT, 'PROPOSITIONS.md');
const OWNERS = new Map([
  ['scripts/check-alpha.mjs', ['A10', 'A7']],
  ['scripts/check-beta.mjs', ['C35B', 'C35']],
]);
const rowsFor = (owners, labels) => buildRows(owners, labels);
const rendered = (owners, labels) => renderPropositions(buildRows(owners, labels));
function c360IdsAreOrdered() {
  const rows = rowsFor(OWNERS, new Map());
  same(
    rows.map((row) => row.id),
    ['A7', 'A10', 'C35', 'C35B'],
    '编号必须先字母、再数字、再后缀',
  );
  const big = new Map([['scripts/check-alpha.mjs', ['C100', 'C99', 'C9']]]);
  same(
    rowsFor(big, new Map()).map((row) => row.id),
    ['C9', 'C99', 'C100'],
    '数字按数值排，不按字面排',
  );
  return '编号先字母、再数字、再后缀，数字按数值排';
}
function c361LabelsBeatPending() {
  const rows = rowsFor(OWNERS, new Map([['A7', '说明一行']]));
  same(
    rows.map((row) => `${row.id}:${row.label}`),
    ['A7:说明一行', 'A10:（待补）', 'C35:（待补）', 'C35B:（待补）'],
    '侧车有说明就用说明，没有就是待补',
  );
  return '侧车里的说明优先，未登记的编号显示待补';
}
function c362HeaderCountsAgree() {
  const text = rendered(OWNERS, new Map([['A7', '说明一行']]));
  const counts = parseCounts(text);
  ok(counts !== null, '生成头必须能读回三个数');
  same(counts, { total: 4, written: 1, pending: 3 }, '总数、手写、待补三个数要对得上');
  same(text.split('\n').filter((line) => /^\| [A-Z]+\d/u.test(line)).length, 4, '每条用例一行，不重复不遗漏');
  ok(text.includes('| scripts/check-alpha.mjs |'), '每行要带所在脚本');
  return '生成头写出总数、手写数、待补数，每行一条并带脚本';
}
function c363MorePendingIsRed() {
  const before = rendered(OWNERS, new Map([['A7', '说明一行']]));
  const owners = new Map([...OWNERS, ['scripts/check-gamma.mjs', ['C399']]]);
  const after = rendered(owners, new Map([['A7', '说明一行']]));
  const problem = freshProblem(before, after, rowsFor(owners, new Map([['A7', '说明一行']])));
  ok(problem !== null && problem.includes('涨到 4') && problem.includes('C399'), `待补变多必须红并点名新编号，实际：${problem}`);
  return '待补条数变多时判红，并点名还没写说明的新编号';
}
function c364FewerPendingAsksForRegenerate() {
  const before = rendered(OWNERS, new Map([['A7', '说明一行']]));
  const after = rendered(new Map([['scripts/check-alpha.mjs', ['A7']]]), new Map([['A7', '说明一行']]));
  const problem = freshProblem(before, after, rowsFor(new Map([['scripts/check-alpha.mjs', ['A7']]]), new Map([['A7', '说明一行']])));
  ok(problem !== null && problem.includes('降到') && problem.includes('--write'), `待补变少必须提示重新生成，实际：${problem}`);
  return '待补条数变少时判红并提示重新生成，不静默放宽';
}
function c365DriftNamesTheFirstLine() {
  const generated = rendered(OWNERS, new Map([['A7', '说明一行']]));
  const edited = generated.replace('| A7 |', '| A7 | 被人改过 |');
  const problem = freshProblem(edited, generated, rowsFor(OWNERS, new Map([['A7', '说明一行']])));
  ok(problem !== null && /第 \d+ 行/u.test(problem), `内容漂移必须报首处不同行号，实际：${problem}`);
  return '生成文件被手改时报出首处不同的行号';
}
function c366FreshOutputPasses() {
  const labels = loadLabels(JSON.stringify({ A7: '说明一行' }));
  const generated = rendered(OWNERS, labels);
  same(freshProblem(generated, generated, rowsFor(OWNERS, labels)), null, '刚生成的文件必须判绿');
  ok(generated.startsWith('# 命题清单'), '生成文件要带标题');
  return '刚生成的文件判绿，同一份渲染结果幂等';
}
function c367UnknownLabelIsRejected() {
  const labels = loadLabels(JSON.stringify({ Z999: '没人登记的编号' }));
  let threw;
  try {
    rowsFor(OWNERS, labels);
  } catch (error) {
    threw = error;
  }
  ok(threw !== undefined && String(threw.message).includes('Z999'), '侧车里没人登记的编号必须拒');
  return '侧车里出现没人登记的编号时拒绝生成，防错字';
}
function c368EmptyInputIsRejected() {
  let emptyLabels;
  try {
    loadLabels('{}');
  } catch (error) {
    emptyLabels = error;
  }
  ok(emptyLabels !== undefined, '空侧车意味着一条说明都没写，必须拒');
  let emptyOwners;
  try {
    rowsFor(new Map(), new Map());
  } catch (error) {
    emptyOwners = error;
  }
  ok(emptyOwners !== undefined, '一条用例都扫不到时生成器必须拒，防规则失效');
  return '空侧车与空用例表都被拒，避免生成一张空清单还判绿';
}
function c369RealRepositoryIsFresh() {
  let output;
  try {
    output = execFileSync(process.execPath, [join(ROOT, 'scripts/gen-propositions.mjs'), '--check'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
  } catch (error) {
    const detail = String(error.stderr || error.stdout || error.message)
      .trim()
      .split(/\r?\n/u)[0];
    throw new Error(`生成器 --check 在真实仓库失败（exit ${String(error.status ?? '?')}）：${detail}`);
  }
  ok(/PROPOSITIONS\.md is up to date/u.test(output), `真实仓库的清单必须新鲜，实际输出：${output.trim()}`);
  const text = readFileSync(LIST_PATH, 'utf8');
  ok(parseCounts(text) !== null, '仓库里的清单必须带三个数');
  return '真实仓库的 PROPOSITIONS.md 与生成结果一致';
}
function c439PendingCapIsEnforced() {
  same(overCapIds(rowsFor(OWNERS, new Map([['A7', '说明一行']])), 2), ['A10', 'C35', 'C35B'], '超上限时点名没说明的编号');
  for (const sidecar of [{ A7: '说明一行' }, { pendingCap: 1, pendingGrowthReasons: 'oops' }]) {
    let threw;
    try {
      capOf(JSON.stringify(sidecar));
    } catch (error) {
      threw = error;
    }
    ok(threw !== undefined, `侧车缺上限或理由不是数组时必须拒：${JSON.stringify(sidecar)}`);
  }
  const raw = JSON.stringify({ pendingCap: 1, A7: '说明一行' });
  const back = capOf(sidecarText(loadLabels(raw), 1, [{ date: '2026-12-10', reason: '新用例分批补' }]));
  same(back.reasons[0].reason, '新用例分批补', '理由写回侧车');
  return '缺上限或理由非数组即拒，超上限点名编号，放宽理由写回侧车';
}
const CHECKS = [
  ['C360', c360IdsAreOrdered],
  ['C361', c361LabelsBeatPending],
  ['C362', c362HeaderCountsAgree],
  ['C363', c363MorePendingIsRed],
  ['C364', c364FewerPendingAsksForRegenerate],
  ['C365', c365DriftNamesTheFirstLine],
  ['C366', c366FreshOutputPasses],
  ['C367', c367UnknownLabelIsRejected],
  ['C368', c368EmptyInputIsRejected],
  ['C369', c369RealRepositoryIsFresh],
  ['C439', c439PendingCapIsEnforced],
];
let passed = 0;
let failed = 0;
for (const [id, run] of CHECKS) {
  try {
    const detail = run();
    passed += 1;
    console.log(`${id} ok${detail === undefined ? '' : `: ${detail}`}`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error?.message ?? error).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
