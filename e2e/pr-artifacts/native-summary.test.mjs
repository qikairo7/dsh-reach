import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewSummary } from '../../scripts/pr-artifacts/native-summary.ts';
import { artifactPlan } from '../../scripts/pr-artifacts/native-plan.ts';

const sha = 'a'.repeat(40);
const base = 'b'.repeat(40);
const s = {
  repo: 'test/repo',
  number: 3,
  runId: 21,
  attempt: 2,
  sha,
  base,
  target: 'main',
  files: [{ filename: 'docs/GUIDE.md', status: 'modified', additions: 5, deletions: 1 }],
  total: 1,
  title: '改进验证',
  conclusion: 'success',
  checks: '## 01. Checks\n\n离线测试（PR 自报） · 通过 30 项',
  body: [
    'Closes #12',
    '## 变更',
    '<script>alert(1)</script> <ScRiPt src=x>演示</ScRiPt> ![1](https://example.com/unsafe) @team',
    '## 验收证据',
    '- [x] A1 已检查 3 个状态',
    '## 验证',
    '- Open Code Review 已核对 2 个文件',
    '## 未测范围',
    '未执行发布',
    '## 风险与回退',
    '回退本单脚本',
  ].join('\n'),
};
const pending = { label: '待定（尚未创建）', link: 'https://github.com/test/repo/commit/' + sha + '/checks' };
const row = (name, conclusion, status = 'completed') => ({ name, status, conclusion, url: 'https://github.com/test/repo/runs/42' });
const report = (input, rows, complete = true, ui = pending) => reviewSummary(input, artifactPlan(input, []), { rows, complete }, ui);
test('summary separates independent checks, claims and evidence at the exact run', () => {
  const out = report(s, [row('check', 'success'), row('CodeQL', 'success')]);
  assert.match(out, /^## 检查通过/mu);
  assert.match(out, /actions\/runs\/21\/attempts\/2/u);
  assert.ok(out.includes(sha) && out.includes(base));
  assert.match(out, /Review Summary/u);
  assert.doesNotMatch(out, /Visual Diff|Code Tour|Behavior Diff|[<>]|@team|https:\/\/example/u);
  assert.ok(out.includes('&#60;script&#62;alert&#40;1&#41;&#60;/script&#62;'));
  assert.ok(out.includes('&#60;ScRiPt src=x&#62;演示&#60;/ScRiPt&#62;'));
  assert.match(out, /A1 已检查 3 个状态/u);
  assert.match(out, /Open Code Review 已核对 2 个文件/u);
  assert.match(out, /未执行发布/u);
  assert.match(out, /UI Smoke.*未触发/u);
});
test('来自 Git 目录的路径不虚报文件数和行数', () => {
  const files = [
    { filename: 'src/old.ts', status: 'removed', countsKnown: false, additions: 0, deletions: 0 },
    { filename: 'src/new.ts', status: 'added', countsKnown: false, additions: 0, deletions: 0 },
  ];
  const text = report({ ...s, files, total: files.length }, [row('check', 'success')]);
  assert.match(text, /2 条变更路径.*重命名/u);
  assert.doesNotMatch(text, /2 个文件，|\+0 −0/u);
});

test('failures win over pending rows and only observed successes can pass', () => {
  for (const [code, status, expected] of [
    ['failure', 'completed', '检查失败'],
    ['', 'missing', '检查不完整'],
    ['', 'in_progress', '检查进行中'],
    ['skipped', 'completed', '检查不完整'],
    ['', 'invalid', '检查不完整'],
  ]) {
    const out = report(s, [row('check', 'success'), row('CodeQL', code, status)], false);
    assert.ok(out.includes('## ' + expected), out.slice(0, 90));
    assert.doesNotMatch(out, /^## 检查通过/mu);
  }
  assert.match(report(s, [row('check', 'success'), row('ui-smoke', '', 'queued'), row('CodeQL', 'failure')], false), /^## 检查失败/mu);
  assert.match(report({ ...s, conclusion: 'failure' }, [row('check', 'success')]), /^## 检查失败/mu);
  assert.match(report(s, [row('check', 'success')], false), /^## 检查不完整/mu);
  assert.match(report({ ...s, local: true }, [], false), /^## 本地预览/mu);
  assert.match(report(s, [row('check', 'success'), row('ui-smoke', 'success')], true), /^## 检查进行中/mu);
});
test('published summaries require a check record and show missing UI links as unverified', () => {
  for (const checks of [undefined, '', '  ']) {
    assert.throws(() => report({ ...s, checks }, [row('check', 'success')]), /检查记录/u);
    assert.match(report({ ...s, checks, local: true }, [], false), /^## 本地预览/mu);
  }
  const out = report(s, [row('check', 'success'), row('ui-smoke', 'success')], true, { label: '未知', link: '' });
  assert.match(out, /^## 检查不完整/mu);
  assert.match(out, /^\| UI Smoke \| 无法核实 \|$/mu);
  assert.doesNotMatch(out, /\]\(\)/u);
});

test('the last acceptance item and the end of long Chinese observations stay readable', () => {
  const proof = Array.from({ length: 45 }, (_, i) => '- [x] A' + (i + 1) + ' ' + '完整证据'.repeat(150) + '末尾' + (i + 1)).join('\n');
  const out = report({ ...s, body: '## 验收证据\n' + proof }, [], false);
  assert.ok(out.includes('末尾45'));
  assert.equal(out.match(/完整证据/gu)?.length, 6750);
  assert.doesNotMatch(out, /…|截断|另有 [0-9]+ 项/u);
});
