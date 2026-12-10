#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PUBLIC_TITLE_TYPES, TITLE_TYPES, TYPE_ALIASES, canonicalType, parseTitle } from './commit-title.mjs';
import { latestTag } from './publish-release.mjs';
import { BUCKET_ORDER, TYPE_TO_BUCKET, bucketOf, entryLines } from './release-notes.mjs';

const CLI = fileURLToPath(new URL('./commit-title.mjs', import.meta.url));
const EXPECTED_BUCKET = new Map([
  ['功能', '新增功能'],
  ['优化', '体验优化'],
  ['重构', '体验优化'],
  ['修复', '问题修复'],
  ['文档', '其他变更'],
  ['维护', '其他变更'],
  ['验证', '其他变更'],
]);
const UNKNOWN_TYPES = ['未知', 'feature', 'hotfix', 'FEAT', '修复x'];
const CHINESE_TITLE = '修复(设置页): 保存失败后重开设置页不再残留横幅';
const ALIAS_TITLE = 'feat(search-routing): keep the chosen backend across a retry';
const CHINESE_ENTRY = '- 功能(搜索路由): 新增按语言选择后端顺序';
const ALIAS_ENTRY = '- feat(搜索路由): 新增按语言选择后端顺序';

function c113ChineseTypesLandInTheirBucket() {
  assert.equal(TITLE_TYPES.length, 7, `中文类型应为 7 个，实际 ${TITLE_TYPES.length} 个`);
  assert.deepEqual([...TITLE_TYPES].sort(), [...TYPE_TO_BUCKET.keys()].sort(), '两个脚本的类型表必须逐项对齐');
  for (const type of TITLE_TYPES) {
    const bucket = TYPE_TO_BUCKET.get(type);
    assert.ok(BUCKET_ORDER.includes(bucket), `${type} 没有归进四栏之一`);
    assert.equal(bucket, EXPECTED_BUCKET.get(type), `${type} 归错了栏`);
  }
  for (const type of PUBLIC_TITLE_TYPES) {
    assert.ok(TITLE_TYPES.includes(type), `公开发布集里的 ${type} 不在七个类型里`);
  }
  assert.deepEqual([...PUBLIC_TITLE_TYPES].sort(), [...TITLE_TYPES].sort(), '公开发布集必须与全量类型一致');
}

function c114EnglishAliasesShareTheBucket() {
  for (const [alias, type] of TYPE_ALIASES) {
    assert.ok(TITLE_TYPES.includes(type), `别名 ${alias} 指向的 ${type} 不在七个类型里`);
    assert.equal(canonicalType(alias), type, `别名 ${alias} 没有归到 ${type}`);
    assert.equal(bucketOf(alias), bucketOf(type), `别名 ${alias} 与 ${type} 进了不同的栏`);
  }
  for (const type of TITLE_TYPES) {
    const aliases = [...TYPE_ALIASES].filter(([, target]) => target === type).map(([alias]) => alias);
    assert.ok(aliases.length > 0, `${type} 没有英文别名，外部贡献者写不了`);
  }
  const parsed = parseTitle(ALIAS_TITLE);
  assert.notEqual(parsed, null, `英文别名标题没有通过：${ALIAS_TITLE}`);
  assert.equal(parsed.type, '功能', '英文别名标题没有归到中文类型');
  assert.equal(bucketOf(parsed.type), '新增功能', '英文别名标题没有进新增功能');
  const fromBody = entryLines(`${CHINESE_ENTRY}\n${ALIAS_ENTRY}`).map((item) => bucketOf(item.type));
  assert.deepEqual(fromBody, ['新增功能', '新增功能'], '正文条目行的中英写法没有进同一栏');
}

function c115UnknownTypesAreRejected() {
  for (const unknown of UNKNOWN_TYPES) {
    assert.equal(canonicalType(unknown), undefined, `${unknown} 被当成了已知类型`);
    assert.equal(TYPE_TO_BUCKET.get(unknown), undefined, `${unknown} 在四栏表里占了位置`);
    assert.equal(bucketOf(unknown), undefined, `${unknown} 被归进了某一栏`);
    assert.equal(parseTitle(`${unknown}(设置页): 一段足够长的摘要`), null, `${unknown} 这种标题没有被拒绝`);
  }
  assert.deepEqual(entryLines('- 未知(设置页): 一段足够长的摘要'), [], '正文里的未知类型没有被丢掉');
}

function c116TitlesFollowTheShape() {
  assert.deepEqual(parseTitle(CHINESE_TITLE), {
    type: '修复',
    scope: '设置页',
    subject: '保存失败后重开设置页不再残留横幅',
  });
  assert.notEqual(parseTitle('功能(搜索路由): 新增按语言选择后端顺序'), null, '中文类型与中文范围没有通过');
  assert.notEqual(parseTitle(ALIAS_TITLE), null, '英文别名加英文范围没有通过');
  assert.notEqual(parseTitle('维护(deps-dev): bump the deepseek-harness group with 2 updates'), null, '维护别名没有通过');
  const rejected = [
    '修复 设置页: 保存失败后重开设置页不再残留横幅',
    '修复(设置页)：保存失败后重开设置页不再残留横幅',
    '修复(设置页): 横幅',
    '修复(设置页):保存失败后重开设置页不再残留横幅',
    '修复(设置 页): 保存失败后重开设置页不再残留横幅',
    '修复(设置页): ',
  ];
  for (const bad of rejected) assert.equal(parseTitle(bad), null, `${bad} 应当被拒绝`);
  assert.equal(parseTitle(CHINESE_TITLE).type, '修复', '中文类型标题没有通过');
  assert.equal(parseTitle(ALIAS_TITLE).type, '功能', '英文别名标题没有通过');
  const publicTitles = [
    ['维护(依赖): 升级依赖版本', '维护'],
    ['chore(依赖): 升级依赖版本', '维护'],
    ['验证(门禁): 补一条标题检查的用例', '验证'],
    ['test(回放): 补一条未命中夹具的用例', '验证'],
  ];
  for (const [title, type] of publicTitles) {
    const output = execFileSync(process.execPath, [CLI, '--check', '--public', title], { encoding: 'utf8' });
    assert.equal(output.trim(), `${type}: ${title.slice(title.indexOf(': ') + 2)}`, `公开检查没有放行 ${title}`);
  }
}

function c117PrTitleAndBodyAgree() {
  const zh = entryLines(`- fix(设置页): 失败横幅不再跨挂载残留`).map((item) => bucketOf(item.type));
  const alias = entryLines(`- 修复(设置页): 失败横幅不再跨挂载残留`).map((item) => bucketOf(item.type));
  assert.deepEqual(zh, ['问题修复'], '英文别名条目没有进问题修复');
  assert.deepEqual(alias, ['问题修复'], '中文类型条目没有进问题修复');
  assert.deepEqual(entryLines('不是条目行\n- 随便一段话\n## 标题'), [], '正文里不像条目的行必须原样跳过');
  const mixed = entryLines(['- 优化(检索): 缩短首个结果返回时间', '- perf(检索): 缩短首个结果返回时间'].join('\n'));
  assert.deepEqual(
    mixed.map((item) => bucketOf(item.type)),
    ['体验优化', '体验优化'],
    '优化与 perf 没有落进同一栏',
  );
}

function gitIn(cwd, args) {
  const config = join(cwd, 'probe.gitconfig');
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_SYSTEM: config, GIT_CONFIG_NOSYSTEM: '1' },
  });
}

function commitIn(cwd, message) {
  gitIn(cwd, ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '--allow-empty', '-m', message]);
}

function headOf(cwd) {
  return gitIn(cwd, ['rev-parse', 'HEAD']).trim();
}

function withProbeRepo(build, probe) {
  const cwd = mkdtempSync(join(tmpdir(), 'publish-release-probe-'));
  try {
    writeFileSync(join(cwd, 'probe.gitconfig'), '');
    gitIn(cwd, ['init', '-b', 'main']);
    build(cwd);
    return probe(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function c480SideBranchTagsAreIgnored() {
  const tag = withProbeRepo(
    (cwd) => {
      commitIn(cwd, 'one');
      gitIn(cwd, ['tag', 'v0.1.0']);
      commitIn(cwd, 'two');
      commitIn(cwd, 'three');
      gitIn(cwd, ['checkout', '-q', '-b', 'side']);
      commitIn(cwd, 'side one');
      gitIn(cwd, ['tag', 'v0.2.0']);
      gitIn(cwd, ['checkout', '-q', 'main']);
    },
    (cwd) => latestTag(cwd, headOf(cwd)),
  );
  assert.equal(tag, 'v0.1.0', `旁支上的 v0.2.0 不是 main 的祖先，不能当成上一个版本，实际拿到 ${tag}`);
  return 'a higher tag on a side branch is not treated as the previous release';
}

function c481HighestAncestorTagWins() {
  const tag = withProbeRepo(
    (cwd) => {
      commitIn(cwd, 'one');
      gitIn(cwd, ['tag', 'v0.1.0']);
      commitIn(cwd, 'two');
      gitIn(cwd, ['tag', 'v0.1.1']);
      commitIn(cwd, 'three');
      gitIn(cwd, ['checkout', '-q', '-b', 'side']);
      commitIn(cwd, 'side one');
      gitIn(cwd, ['tag', 'v9.9.9']);
      gitIn(cwd, ['checkout', '-q', 'main']);
    },
    (cwd) => latestTag(cwd, headOf(cwd)),
  );
  assert.equal(tag, 'v0.1.1', `祖先标签里要取版本号最大的那一个，实际拿到 ${tag}`);
  return 'the highest tag among ancestors wins over side-branch tags';
}

function c482NoAncestorTagFallsBackToDash() {
  const onlySide = withProbeRepo(
    (cwd) => {
      commitIn(cwd, 'one');
      gitIn(cwd, ['checkout', '-q', '-b', 'side']);
      commitIn(cwd, 'side one');
      gitIn(cwd, ['tag', 'v0.2.0']);
      gitIn(cwd, ['checkout', '-q', 'main']);
    },
    (cwd) => latestTag(cwd, headOf(cwd)),
  );
  assert.equal(onlySide, '-', `main 上没有任何祖先标签时要回到 -，实际拿到 ${onlySide}`);
  const noTags = withProbeRepo(
    (cwd) => {
      commitIn(cwd, 'one');
    },
    (cwd) => latestTag(cwd, headOf(cwd)),
  );
  assert.equal(noTags, '-', `仓库没有任何标签时要回到 -，实际拿到 ${noTags}`);
  withProbeRepo(
    (cwd) => {
      commitIn(cwd, 'one');
      gitIn(cwd, ['checkout', '-q', '-b', 'side']);
      commitIn(cwd, 'side one');
      gitIn(cwd, ['tag', 'v0.2.0']);
      gitIn(cwd, ['checkout', '-q', 'main']);
      const sha = gitIn(cwd, ['rev-parse', 'v0.2.0']).trim();
      unlinkSync(join(cwd, '.git', 'objects', sha.slice(0, 2), sha.slice(2)));
    },
    (cwd) => {
      assert.throws(() => latestTag(cwd, headOf(cwd)), /v0\.2\.0/, '指向不存在对象的标签必须抛错点名，不能被当成不是祖先静默忽略');
      return 'broken tag throws';
    },
  );
  return 'no ancestor tag on main and no tags at all fall back to -; a tag with a missing object throws instead of being skipped';
}

function c483LightweightAndAnnotatedTagsBothCount() {
  const tag = withProbeRepo(
    (cwd) => {
      commitIn(cwd, 'one');
      gitIn(cwd, ['tag', 'v0.1.0']);
      commitIn(cwd, 'two');
      gitIn(cwd, ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'tag', '-a', 'v0.1.1', '-m', 'annotated']);
      commitIn(cwd, 'three');
    },
    (cwd) => latestTag(cwd, headOf(cwd)),
  );
  assert.equal(tag, 'v0.1.1', `轻量标签与附注标签都要认，实际拿到 ${tag}`);
  return 'lightweight and annotated ancestor tags are both recognized';
}

function c484TagsOutsideTheShapeAreIgnored() {
  const tag = withProbeRepo(
    (cwd) => {
      commitIn(cwd, 'one');
      gitIn(cwd, ['tag', 'v0.1.0']);
      commitIn(cwd, 'two');
      gitIn(cwd, ['tag', 'v0.2']);
      gitIn(cwd, ['tag', 'v0.3.0-rc1']);
      gitIn(cwd, ['tag', 'release-9']);
      gitIn(cwd, ['tag', 'v4']);
      commitIn(cwd, 'three');
    },
    (cwd) => latestTag(cwd, headOf(cwd)),
  );
  assert.equal(tag, 'v0.1.0', `不符合 vX.Y.Z 的标签要照旧忽略，实际拿到 ${tag}`);
  return 'tags outside vX.Y.Z stay ignored';
}

const CHECKS = [
  ['C113', c113ChineseTypesLandInTheirBucket],
  ['C114', c114EnglishAliasesShareTheBucket],
  ['C115', c115UnknownTypesAreRejected],
  ['C116', c116TitlesFollowTheShape],
  ['C117', c117PrTitleAndBodyAgree],
  ['C480', c480SideBranchTagsAreIgnored],
  ['C481', c481HighestAncestorTagWins],
  ['C482', c482NoAncestorTagFallsBackToDash],
  ['C483', c483LightweightAndAnnotatedTagsBothCount],
  ['C484', c484TagsOutsideTheShapeAreIgnored],
];

let passed = 0;
let failed = 0;
for (const [id, run] of CHECKS) {
  try {
    await run();
    passed += 1;
    console.log(`${id} ok`);
  } catch (error) {
    failed += 1;
    console.log(`${id} FAIL: ${String(error.message).split('\n')[0]}`);
  }
}
console.log(`passed ${passed} / failed ${failed} / skipped 0`);
if (failed > 0) process.exitCode = 1;
