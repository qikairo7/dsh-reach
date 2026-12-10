#!/usr/bin/env node

import assert from 'node:assert/strict';

import { TITLE_TYPES, TYPE_ALIASES } from './commit-title.mjs';
import { budgetRaisesBetween, evaluateContract, parseChangedLineCount, parseChangedRules, parseCommits } from './pr-contract.mjs';
import { isRuleChangePath } from './review-rules.mjs';

const SIGNED = [
  '修复(门禁): 缺签名的提交不许合入',
  '',
  'Signed-off-by: Friday <friday@example.com>',
  'Verified-by: node scripts/check-pr-contract.mjs',
].join('\n');
const UNSIGNED = ['修复(门禁): 没有签名的提交', '', 'Verified-by: 手工构造'].join('\n');
const GOOD_TITLE = '维护(持续集成): 整理工作流';
const GOOD_BODY = ['## 用户可见的变化', '', '无'].join('\n');
const bodyWith = (...sections) => [GOOD_BODY, ...sections].join('\n\n');
const MUTATION_SECTION = ['## 变异证据', '', '- D02 改写后重挂设置页仍残留状态，没有门禁拦'].join('\n');

function commit(sha, body) {
  return { sha, subject: body.split('\n')[0], body };
}

function contract(overrides = {}) {
  return evaluateContract({
    title: GOOD_TITLE,
    body: GOOD_BODY,
    commits: [commit('a1b2c3d4', SIGNED)],
    changedFiles: ['src/index.ts'],
    ...overrides,
  });
}

function c118UnsignedCommitsAreRejected() {
  const parsed = parseCommits(`a1b2c3d4\u001f${UNSIGNED}\u001e\nb5c6d7e8\u001f${SIGNED}\u001e`);
  assert.equal(parsed.length, 2, '两个提交应被解析出来');
  assert.equal(parsed[0].sha, 'a1b2c3d4', '第一个提交号被解析错了');
  assert.equal(parsed[1].sha, 'b5c6d7e8', '第二个提交号被解析错了');
  const result = evaluateContract({ title: GOOD_TITLE, body: GOOD_BODY, commits: parsed, changedFiles: [] });
  assert.equal(result.errors.length, 1, '缺签名的提交必须被拒，且只拒一个');
  assert.match(result.errors[0], /缺 Signed-off-by/u, '报错应点名缺 Signed-off-by');
  assert.match(result.errors[0], /a1b2c3d4/u, '报错应点名提交号');
  assert.equal(result.warnings.length, 0, '两个提交都有 Verified-by，不该有警告');
}

function c119ChineseTypesAndAliasesPass() {
  assert.equal(TITLE_TYPES.length, 7, '中文类型应为 7 个');
  for (const type of TITLE_TYPES) {
    const result = contract({ title: `${type}(门禁): 用例覆盖新增检查` });
    assert.deepEqual(result.errors, [], `${type} 标题被误拒`);
  }
  assert.ok(TYPE_ALIASES.size > 0, '英文别名表为空');
  for (const alias of TYPE_ALIASES.keys()) {
    const result = contract({ title: `${alias}(门禁): 用例覆盖新增检查` });
    assert.deepEqual(result.errors, [], `${alias} 别名标题被误拒`);
  }
}

function c120InvalidTitlesAreRejected() {
  const rejected = [
    '没有类型前缀的标题',
    '修复 设置页: 保存失败后重开设置页不再残留横幅',
    '修复(设置页): 短',
    '未知(设置页): 一段足够长的摘要',
    '修复(设置 页): 保存失败后重开设置页不再残留横幅',
  ];
  for (const title of rejected) {
    const result = contract({ title });
    assert.equal(result.errors.length, 1, `${title} 没有产生一条标题错误`);
    assert.match(result.errors[0], /标题/u, `${title} 的报错应点名标题`);
  }
  assert.deepEqual(contract({ title: '修复(设置页): 保存失败后重开设置页不再残留横幅' }).errors, [], '合规标题被误拒');
}

function c121RuleChangePathsAreDetected() {
  assert.equal(isRuleChangePath('scripts/review-rules.mjs'), true, 'scripts 下的路径应算规则变更');
  assert.equal(isRuleChangePath('CONTRIBUTING.en.md'), true, '英文贡献指南应算规则变更');
  assert.equal(isRuleChangePath('docs/CONTRIBUTING.en.md'), false, '英文指南已经搬到仓库根，旧路径不该再匹配');
  const result = contract({
    changedFiles: ['scripts/pr-contract.mjs', '.github/workflows/check.yml', 'src/index.ts', 'README.md'],
  });
  assert.deepEqual(result.hits, ['scripts/pr-contract.mjs', '.github/workflows/check.yml'], '规则变更路径漏了');
  assert.deepEqual(result.notices, ['this PR changes the rules that judge it'], 'notice 文案不对');
  assert.deepEqual(result.errors, [], '规则变更不该自己产生错误');
}

function c122VerifiedByOnlyWarns() {
  const body = ['修复(门禁): 没有验证行的提交', '', 'Signed-off-by: Friday <friday@example.com>'].join('\n');
  const result = contract({ commits: [commit('c9d0e1f2', body)] });
  assert.deepEqual(result.errors, [], '缺 Verified-by 不该阻塞');
  assert.equal(result.warnings.length, 1, '缺 Verified-by 应打一条警告');
  assert.match(result.warnings[0], /缺 Verified-by/u, '警告应点名缺 Verified-by');
}

function C200ChangedRulesNeedPerRuleMutationEvidence() {
  const diff = [
    'diff --git a/docs/rules/REVIEW.md b/docs/rules/REVIEW.md',
    '--- a/docs/rules/REVIEW.md',
    '+++ b/docs/rules/REVIEW.md',
    '@@ -112,2 +112,1 @@',
    '-| B03  | controller、timer、监听器在所有可达路径释放 | 新增 AbortController       | 阻断 |',
    '+| B03  | controller、timer、监听器在所有可达路径释放 | 新增 AbortController、清理 | 阻断 |',
    '-| D02  | 客户端闭包不许藏可变状态 | 闭包新增 let | 阻断 |',
  ].join('\n');
  assert.deepEqual(parseChangedRules(diff), ['B03', 'D02'], '改写规则行与整行删除都算改动');
  const missing = contract({ body: bodyWith('## 描述', '删掉 D02'), changedRules: ['D02'] });
  assert.equal(missing.errors.length, 1, '删或改写规则行而没有变异小节必须报错');
  assert.match(missing.errors[0], /删了或改写了规则行/u, '报错要点名删了或改写了规则行');
  assert.match(missing.errors[0], /D02/u, '报错要点名被改动编号');
  const partial = contract({
    body: bodyWith('## 变异证据', '- C164 接替清理半句'),
    changedRules: ['D02'],
  });
  assert.equal(partial.errors.length, 1, '被改动编号没在正文出现必须报错');
  assert.match(partial.errors[0], /D02/u, '报错要点名缺的编号');
  assert.deepEqual(contract({ body: bodyWith(MUTATION_SECTION), changedRules: ['D02'] }).errors, [], '带逐条变异证据应通过');
  assert.deepEqual(contract({ body: bodyWith('## 描述', '只改 src'), changedRules: [] }).errors, [], '没删或改写规则行不该要求变异小节');
}

function C201UserVisibleChangeSectionIsRequired() {
  const missing = contract({ body: ['## 描述', '', '整理工作流'].join('\n') });
  assert.equal(missing.errors.length, 1, '缺用户可见的变化必须报错');
  assert.match(missing.errors[0], /用户可见的变化/u, '报错要点名栏目');
  const empty = contract({ body: ['## 用户可见的变化', '', '<!-- 没有就写无 -->'].join('\n') });
  assert.equal(empty.errors.length, 1, '只留占位注释算没填');
  assert.deepEqual(contract({ body: ['## 用户可见的变化', '', '无'].join('\n') }).errors, [], '写无应通过');
  assert.deepEqual(contract({ body: ['## 用户可见的变化', '', '搜索失败时不再返回空结果'].join('\n') }).errors, [], '写具体变化应通过');
  const fenced = contract({ body: ['## 用户可见的变化', '', '```md', '## 用户可见的变化', '```'].join('\n') });
  assert.equal(fenced.errors.length, 1, '代码块里的同名标题不算栏目');
}

function c205ChangedRuleRowsAreDetectedByWholeCode() {
  const nonRule = [
    '-这行删掉 D02 的说明文字',
    '+这行改成别的说明文字',
    ' | D02  | 上下文行没有加减号不算改动 | 触发 | 阻断 |',
    '-| D020 | 编号多一位不算 D02 | 触发 | 阻断 |',
  ].join('\n');
  assert.deepEqual(parseChangedRules(nonRule), [], '非规则行、上下文行和近似编号都不能算改动');
  const wrongWord = contract({
    body: bodyWith('## 变异证据', '- D020 只是近似编号'),
    changedRules: ['D02'],
  });
  assert.equal(wrongWord.errors.length, 1, '正文只有近似编号时必须报错');
  assert.match(wrongWord.errors[0], /D02/u, '报错要点名缺的编号');
  assert.deepEqual(
    contract({ body: bodyWith('## 变异证据', '- (D02) 改写后已变异'), changedRules: ['D02'] }).errors,
    [],
    '正文出现整词编号应通过',
  );
}

function c206MovedOrWhitespaceOnlyRuleRowsAreNotChanged() {
  const moved = [
    '-| D02  | 客户端闭包不许藏可变状态 | 闭包新增 let | 阻断 |',
    '+| D02  | 客户端闭包不许藏可变状态 | 闭包新增 let | 阻断 |',
  ].join('\n');
  assert.deepEqual(parseChangedRules(moved), [], '规则行原样挪位置不算改写');
  const realigned = [
    '-| B03  | controller、timer、监听器在所有可达路径释放 | 新增 AbortController       | 阻断 |',
    '+| B03   | controller、timer、监听器在所有可达路径释放 | 新增 AbortController        | 阻断 |',
  ].join('\n');
  assert.deepEqual(parseChangedRules(realigned), [], '只变空白的表格重排不算改写');
  const rewritten = [
    '-| B03   | controller、timer、监听器在所有可达路径释放 | 新增 AbortController        | 阻断 |',
    '+| B03   | controller、timer、监听器在所有可达路径释放 | 新增 AbortController、清理 | 阻断 |',
  ].join('\n');
  assert.deepEqual(parseChangedRules(rewritten), ['B03'], '正文真改了字眼照旧算改写');
}

function c208EmptyMutationSectionIsRejected() {
  const hollow = contract({
    body: bodyWith('## 变异证据', '## 描述', '删掉 D02'),
    changedRules: ['D02'],
  });
  assert.ok(
    hollow.errors.some((error) => /变异/u.test(error)),
    '空壳变异小节必须报错',
  );
  const commentOnly = contract({
    body: bodyWith('## 变异证据', '', '<!-- 把变异证据写这里 -->', '## 描述', '删掉 D02'),
    changedRules: ['D02'],
  });
  assert.ok(
    commentOnly.errors.some((error) => /变异/u.test(error)),
    '只有占位注释的变异小节必须报错',
  );
}

function c209ChangedRuleCodesMustAppearInMutationSection() {
  const elsewhere = contract({
    body: bodyWith('## 变异证据', '- 已经做了变异，细节见描述', '## 描述', '- D02 在这里'),
    changedRules: ['D02'],
  });
  assert.equal(elsewhere.errors.length, 1, '编号只写在别的小节必须报错');
  assert.match(elsewhere.errors[0], /D02/u, '报错要点名缺的编号');
  assert.match(elsewhere.errors[0], /变异小节/u, '报错要点名变异小节');
  assert.deepEqual(
    contract({ body: bodyWith('## 变异证据', '- D02 改写后已变异'), changedRules: ['D02'] }).errors,
    [],
    '编号在变异小节内应通过',
  );
}

function C225BudgetRaisesNeedSection() {
  assert.deepEqual(budgetRaisesBetween('{"README.md": 100}', '{"README.md": 150}'), ['README.md'], '同条目从 100 调到 150 应检出');
  assert.deepEqual(budgetRaisesBetween('{"README.md": 100}', '{"README.md": "9999"}'), ['README.md'], '上限写成字符串数字不应绕过数值比较');
  assert.deepEqual(budgetRaisesBetween('{"README.md": 100}', '{"README.md": 1e4}'), ['README.md'], '上限写成科学计数不应绕过数值比较');
  const missing = contract({ budgetRaises: ['README.md'] });
  assert.equal(missing.errors.length, 1, '调高上限而没有词数预算小节必须报错');
  assert.match(missing.errors[0], /词数预算/u, '报错要点名词数预算小节');
  assert.match(missing.errors[0], /README\.md/u, '报错要点名被调高的文档');
}

function C226BudgetLoweringPasses() {
  assert.deepEqual(budgetRaisesBetween('{"README.md": 150, "GUIDE.md": 500}', '{"README.md": 100}'), [], '降上限与删条目不该检出');
  assert.deepEqual(budgetRaisesBetween('{"README.md": 100}', '{"README.md": 100}'), [], '上限不变不该检出');
  assert.deepEqual(contract({ budgetRaises: [] }).errors, [], '没有调高上限不该要求词数预算小节');
  assert.deepEqual(contract({ body: bodyWith('## 描述', '只改 src'), budgetRaises: [] }).errors, [], '降上限或删条目不该要求词数预算小节');
}

function C227NewBudgetEntriesNeedSection() {
  assert.deepEqual(budgetRaisesBetween('', '{"docs/rules/LESSONS.md": 5000}'), ['docs/rules/LESSONS.md'], '新增条目应检出');
  assert.deepEqual(budgetRaisesBetween('', '{"docs/rules/LESSONS.md": "5000"}'), ['docs/rules/LESSONS.md'], '新增条目写成字符串也应检出');
  const missing = contract({ budgetRaises: ['docs/rules/LESSONS.md'] });
  assert.equal(missing.errors.length, 1, '新增条目没有词数预算小节必须报错');
  assert.match(missing.errors[0], /docs\/rules\/LESSONS\.md/u, '报错要点名新增条目的文档');
}

function C228BudgetSectionWithReasonPasses() {
  const unnamed = contract({ body: bodyWith('## 词数预算', '- 理由略。'), budgetRaises: ['README.md'] });
  assert.ok(
    unnamed.errors.some((error) => /README\.md/u.test(error)),
    '小节没点名被调高的文档必须报错',
  );
  assert.deepEqual(
    contract({ body: bodyWith('## 词数预算', '- README.md 上限上调：本批新增配对章节，理由见正文'), budgetRaises: ['README.md'] }).errors,
    [],
    '带词数预算小节与理由应通过',
  );
}

function C229EmptyBudgetSectionIsRejected() {
  const hollow = contract({ body: bodyWith('## 词数预算', '## 描述', '删掉一节'), budgetRaises: ['README.md'] });
  assert.ok(
    hollow.errors.some((error) => /词数预算/u.test(error)),
    '空壳词数预算小节必须报错',
  );
  const fenced = contract({
    body: bodyWith('## 描述', '```md', '## 词数预算', '- 理由在这里不算', '```'),
    budgetRaises: ['README.md'],
  });
  assert.ok(
    fenced.errors.some((error) => /词数预算/u.test(error)),
    '围栏里的同名标题不算词数预算小节',
  );
}

function C234LineCountExcludesGeneratedPaths() {
  const numstat = [
    '10\t5\tscripts/pr-contract.mjs',
    '100\t50\tpnpm-lock.yaml',
    '700\t0\tCODE-MAP.md',
    '3\t3\t.i18n/docs/rules/COMMIT.i18n.yaml',
    '-\t-\tsrc/assets.bin',
    '2\t1\tscripts/check-pr-contract.mjs',
  ].join('\n');
  assert.equal(parseChangedLineCount(numstat), 18, '锁文件、代码地图与配对记录不计入行数，二进制行记零');
  assert.equal(parseChangedLineCount(''), 0, '空 diff 应为零行');
}

function C235OverLimitNeedsSection() {
  const missing = contract({ changedLines: 437 });
  assert.equal(missing.errors.length, 1, '超过 400 行而没有超出行数小节必须报错');
  assert.match(missing.errors[0], /超出行数/u, '报错要点名超出行数小节');
  assert.match(missing.errors[0], /437/u, '报错要点名实际行数');
}

function C236OverLimitSectionPasses() {
  assert.deepEqual(
    contract({ body: bodyWith('## 超出行数', '- 共 437 行：生成文件占大头，余下为用例与文档，红绿输出见证据'), changedLines: 437 }).errors,
    [],
    '带超出行数小节与说明应通过',
  );
}

function C237AtLimitPasses() {
  assert.deepEqual(contract({ changedLines: 400 }).errors, [], '恰好 400 行应通过');
  assert.deepEqual(contract({ changedLines: 320 }).errors, [], '400 行以内应通过');
  assert.deepEqual(contract({ changedLines: 0 }).errors, [], '没有改动行数不该要求超出行数小节');
}

function C238EmptyOverLimitSectionIsRejected() {
  const hollow = contract({ body: bodyWith('## 超出行数', '## 描述', '超了'), changedLines: 401 });
  assert.ok(
    hollow.errors.some((error) => /超出行数/u.test(error)),
    '空壳超出行数小节必须报错',
  );
  const fenced = contract({
    body: bodyWith('## 描述', '```md', '## 超出行数', '- 理由在这里不算', '```'),
    changedLines: 401,
  });
  assert.ok(
    fenced.errors.some((error) => /超出行数/u.test(error)),
    '围栏里的同名标题不算超出行数小节',
  );
}

function C386PropositionsIsExcludedFromLineCount() {
  const numstat = ['300\t0\tPROPOSITIONS.md', '5\t1\tscripts/gen-propositions.mjs'].join('\n');
  assert.equal(parseChangedLineCount(numstat), 6, '命题清单不计入行数，手写脚本照算');
}

const CHECKS = [
  ['C118', c118UnsignedCommitsAreRejected],
  ['C119', c119ChineseTypesAndAliasesPass],
  ['C120', c120InvalidTitlesAreRejected],
  ['C121', c121RuleChangePathsAreDetected],
  ['C122', c122VerifiedByOnlyWarns],
  ['C200', C200ChangedRulesNeedPerRuleMutationEvidence],
  ['C201', C201UserVisibleChangeSectionIsRequired],
  ['C205', c205ChangedRuleRowsAreDetectedByWholeCode],
  ['C206', c206MovedOrWhitespaceOnlyRuleRowsAreNotChanged],
  ['C208', c208EmptyMutationSectionIsRejected],
  ['C209', c209ChangedRuleCodesMustAppearInMutationSection],
  ['C225', C225BudgetRaisesNeedSection],
  ['C226', C226BudgetLoweringPasses],
  ['C227', C227NewBudgetEntriesNeedSection],
  ['C228', C228BudgetSectionWithReasonPasses],
  ['C229', C229EmptyBudgetSectionIsRejected],
  ['C234', C234LineCountExcludesGeneratedPaths],
  ['C235', C235OverLimitNeedsSection],
  ['C236', C236OverLimitSectionPasses],
  ['C237', C237AtLimitPasses],
  ['C238', C238EmptyOverLimitSectionIsRejected],
  ['C386', C386PropositionsIsExcludedFromLineCount],
];

let passed = 0;
let failed = 0;
for (const [id, run] of CHECKS) {
  try {
    run();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
