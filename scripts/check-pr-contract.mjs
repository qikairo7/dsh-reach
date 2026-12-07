#!/usr/bin/env node

import assert from 'node:assert/strict';

import { TITLE_TYPES, TYPE_ALIASES } from './commit-title.mjs';
import { evaluateContract, parseCommits } from './pr-contract.mjs';
import { isRuleChangePath } from './review-rules.mjs';

const SIGNED = [
  '修复(门禁): 缺签名的提交不许合入',
  '',
  'Signed-off-by: Friday <friday@example.com>',
  'Verified-by: node scripts/check-pr-contract.mjs',
].join('\n');
const UNSIGNED = ['修复(门禁): 没有签名的提交', '', 'Verified-by: 手工构造'].join('\n');
const GOOD_TITLE = '维护(持续集成): 整理工作流';

function commit(sha, body) {
  return { sha, subject: body.split('\n')[0], body };
}

function contract(overrides = {}) {
  return evaluateContract({
    title: GOOD_TITLE,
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
  const result = evaluateContract({ title: GOOD_TITLE, commits: parsed, changedFiles: [] });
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
  assert.equal(isRuleChangePath('docs/CONTRIBUTING.en.md'), true, '英文贡献指南应算规则变更');
  assert.equal(isRuleChangePath('CONTRIBUTING.en.md'), false, '仓库根没有这份文件，不该再匹配');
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

const CHECKS = [
  ['C118', c118UnsignedCommitsAreRejected],
  ['C119', c119ChineseTypesAndAliasesPass],
  ['C120', c120InvalidTitlesAreRejected],
  ['C121', c121RuleChangePathsAreDetected],
  ['C122', c122VerifiedByOnlyWarns],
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
