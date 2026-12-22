#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecks, type CheckEntry } from './gates-lib.ts';
import { analyzeRange, nextVersion, plannedPackageVersion } from './release-notes.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const COMPILED = import.meta.url.endsWith('.js');
const SCRIPT_EXT = COMPILED ? '.js' : '.ts';
const TSX_LOADER = COMPILED ? '' : import.meta.resolve('tsx');
const CLI = join(ROOT, `scripts/release-notes${SCRIPT_EXT}`);
const ARTIFACTS = ['engineering-changelog.json', 'engineering-changelog.md', 'release-notes.md'];

interface ChangelogCommit {
  hash: string;
  type: string | null;
  scope: string | null;
  summary: string;
  breaking: boolean;
}
interface ChangelogPayload {
  version: string;
  prev: string;
  sha: string;
  commits: ChangelogCommit[];
}
interface TempRepo {
  root: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  history: (tag: string | null, messages: string[]) => string[];
}

function cleanGitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
}

function withTempRepo<T>(run: (repo: TempRepo) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'changelog-gate-'));
  const cwd = join(root, 'repo');
  const hooks = join(root, 'hooks');
  const config = join(root, 'gitconfig');
  try {
    mkdirSync(cwd);
    mkdirSync(hooks);
    writeFileSync(
      config,
      `[user]
  name = changelog-gate
  email = changelog-gate@example.invalid
[core]
  hooksPath = ${JSON.stringify(hooks)}
  autocrlf = false
[commit]
  gpgsign = false
  template =
`,
    );
    const env: NodeJS.ProcessEnv = {
      ...cleanGitEnv(),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: config,
      GIT_ATTR_NOSYSTEM: '1',
      GIT_TEMPLATE_DIR: hooks,
      GIT_TERMINAL_PROMPT: '0',
    };
    const git = (args: string[], input?: string): string =>
      execFileSync('git', args, { cwd, env, input, encoding: 'utf8', windowsHide: true }).trim();
    git(['init', '--quiet', '-b', 'main']);
    if (!existsSync(join(cwd, '.git'))) throw new Error('临时仓库未在隔离目录初始化');
    const history = (tag: string | null, messages: string[]): string[] => {
      const data = (text: string): string => `data ${Buffer.byteLength(text)}\n${text}`;
      const commands = messages.flatMap((message, index) => {
        const mark = index + 1;
        return [
          'commit refs/heads/main',
          `mark :${mark}`,
          `committer changelog-gate <changelog-gate@example.invalid> ${1700000000 + index} +0000`,
          data(`${message}\n`),
          `M 100644 inline change-${mark}.txt`,
          data(`${mark}\n`),
          `get-mark :${mark}`,
        ];
      });
      if (tag) commands.push(`reset refs/tags/${tag}`, 'from :1');
      const hashes = git(['fast-import', '--quiet'], [...commands, 'done', ''].join('\n'));
      git(['restore', '--source=HEAD', '--staged', '--worktree', '.']);
      return hashes.split(/\r?\n/);
    };
    return run({ root, cwd, env, history });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runCli(cwd: string, env: NodeJS.ProcessEnv, args: string[]): SpawnSyncReturns<string> {
  const command = COMPILED ? [CLI, ...args] : ['--import', TSX_LOADER, CLI, ...args];
  return spawnSync(process.execPath, command, { cwd, env, encoding: 'utf8', windowsHide: true });
}

function mustRun(result: SpawnSyncReturns<string>, label: string): void {
  if (result.status !== 0) {
    throw new Error(`${label} 失败（退出码 ${result.status}）：${(result.stderr || result.stdout).trim()}`);
  }
}

function readArtifacts(directory: string): Record<string, string> {
  assert.deepEqual(readdirSync(directory).sort(), [...ARTIFACTS].sort());
  return Object.fromEntries(ARTIFACTS.map((name) => [name, readFileSync(join(directory, name), 'utf8')]));
}

const CASES: CheckEntry[] = [
  [
    'CHANGELOG_ARTIFACTS',
    () =>
      withTempRepo(({ root, cwd, env, history }) => {
        const [base, feature, injected, refactor, docs] = history('v1.0.0', [
          'chore: 初始化版本\n\n说明基础提交。',
          'feat(search): 增加多来源缓存',
          'fix(解析|器): 修复 <img src=x onerror=alert(1)> 与 [链接](https://evil.example) 和 `code`\n\n正文包含 SECRET_BODY_TOKEN_7f2a，不应出现在产物。\n\nBREAKING CHANGE: 内部说明 SECRET_FOOTER_TOKEN_91bc',
          'refactor: 提取公共渲染',
          'docs: 更新发布说明',
        ]);
        const head = docs;
        const firstOut = join(root, 'artifacts-a');
        const secondOut = join(root, 'artifacts-b');
        mustRun(runCli(cwd, env, ['generate', 'v1.0.0', head, '1.1.0', firstOut]), 'generate 首次执行');
        mustRun(runCli(cwd, env, ['generate', 'v1.0.0', head, '1.1.0', secondOut]), 'generate 重复执行');
        const first = readArtifacts(firstOut);
        const second = readArtifacts(secondOut);
        for (const name of ARTIFACTS) {
          assert.equal(first[name], second[name], `${name} 必须确定性输出`);
          assert.ok(!first[name].includes('\r'), `${name} 必须使用 LF`);
          assert.ok(!first[name].includes(root), `${name} 不得泄漏临时目录`);
          assert.ok(!first[name].includes('SECRET_BODY_TOKEN_7f2a'), `${name} 不得包含正文敏感信息`);
          assert.ok(!first[name].includes('SECRET_FOOTER_TOKEN_91bc'), `${name} 不得包含页脚敏感信息`);
          assert.ok(first[name].endsWith('\n'), `${name} 必须以换行结尾`);
        }
        const jsonText = first['engineering-changelog.json'];
        const payload: ChangelogPayload = JSON.parse(jsonText);
        assert.deepEqual(Object.keys(payload), ['version', 'prev', 'sha', 'commits']);
        assert.equal(payload.version, '1.1.0');
        assert.equal(payload.prev, 'v1.0.0');
        assert.equal(payload.sha, head);
        assert.equal(payload.commits.length, 4);
        assert.ok(!payload.commits.some((item) => item.hash === base), '范围不得包含上一个 tag 的提交');
        for (const key of ['raw', 'body', 'footer', 'notes', 'header', 'parents']) {
          assert.ok(!jsonText.includes(`"${key}"`), `JSON 不得输出 ${key} 字段`);
        }
        for (const item of payload.commits) {
          assert.deepEqual(Object.keys(item).sort(), ['breaking', 'hash', 'scope', 'summary', 'type']);
        }
        const byHash = new Map(payload.commits.map((item) => [item.hash, item] as const));
        assert.deepEqual(byHash.get(feature), {
          hash: feature,
          type: 'feat',
          scope: 'search',
          summary: '增加多来源缓存',
          breaking: false,
        });
        assert.deepEqual(byHash.get(injected), {
          hash: injected,
          type: 'fix',
          scope: '解析|器',
          summary: '修复 <img src=x onerror=alert(1)> 与 [链接](https://evil.example) 和 `code`',
          breaking: true,
        });
        assert.deepEqual(byHash.get(refactor), {
          hash: refactor,
          type: 'refactor',
          scope: null,
          summary: '提取公共渲染',
          breaking: false,
        });
        assert.deepEqual(byHash.get(docs), {
          hash: docs,
          type: 'docs',
          scope: null,
          summary: '更新发布说明',
          breaking: false,
        });
        const engineeringMd = first['engineering-changelog.md'];
        const releaseNotes = first['release-notes.md'];
        for (const item of payload.commits) {
          assert.ok(engineeringMd.includes(item.hash), '工程日志必须包含完整 hash');
        }
        assert.ok(engineeringMd.includes('解析&#124;器'), '工程日志必须转义 scope 中的竖线');
        assert.ok(engineeringMd.includes('&lt;img'), '工程日志必须转义 HTML');
        assert.ok(engineeringMd.includes('&#91;链接&#93;'), '工程日志必须转义 Markdown 链接');
        assert.ok(!engineeringMd.includes('<img'), '工程日志不得保留原始 HTML');
        assert.ok(!engineeringMd.includes('](https://evil.example)'), '工程日志不得保留原始 Markdown 链接');
        const breakingLine = engineeringMd.split('\n').find((line) => line.includes(injected));
        assert.ok(breakingLine?.includes('⚠ BREAKING CHANGE'), '工程日志必须醒目标记破坏性提交');
        assert.ok(engineeringMd.includes('破坏性变更'), '工程日志必须提示存在破坏性变更');
        assert.ok(releaseNotes.includes('本次更新包含 4 项变更。'));
        assert.ok(releaseNotes.includes('## 新增功能'));
        assert.ok(releaseNotes.includes('## 体验优化'));
        assert.ok(releaseNotes.includes('## 问题修复'));
        assert.ok(releaseNotes.includes('## 其他变更'));
        assert.ok(releaseNotes.includes('增加多来源缓存'));
        assert.ok(releaseNotes.includes('&lt;img'), '发布说明必须转义 HTML');
        assert.ok(releaseNotes.includes('&#91;链接&#93;'), '发布说明必须转义 Markdown 链接');
        assert.ok(!releaseNotes.includes('<img'), '发布说明不得保留原始 HTML');
        assert.ok(!releaseNotes.includes('](https://evil.example)'), '发布说明不得保留原始 Markdown 链接');
        assert.ok(releaseNotes.includes('⚠ BREAKING CHANGE'), '发布说明必须标记破坏性提交');
        assert.ok(releaseNotes.includes('完整变更：https://github.com/qikairo7/dsh-reach/compare/v1.0.0...v1.1.0'));
        return '三份产物字段安全、保留破坏性标记、覆盖完整范围、转义 Markdown/HTML、输出确定且不含正文';
      }),
  ],
  [
    'CHANGELOG_EMPTY_RANGE',
    () =>
      withTempRepo(({ root, cwd, env, history }) => {
        const [head] = history('v2.3.4', ['chore: 准备空范围\n\n说明基础提交。']);
        const empty = analyzeRange('v2.3.4', head, cwd);
        assert.equal(empty.commitCount, 0);
        assert.equal(plannedPackageVersion('v2.3.4', empty), '2.3.4');
        assert.throws(() => plannedPackageVersion('v2.3.4-rc.1', empty), /最新稳定标签不合法/u);
        assert.equal(plannedPackageVersion('v2.3.4', { ...empty, commitCount: 1 }), '2.3.5');
        assert.equal(plannedPackageVersion('v2.3.4', { ...empty, commitCount: 1, breaking: true }), '3.0.0');
        assert.equal(nextVersion('v2.3.4', new Map([['其他变更', ['docs']]])), '2.3.5');
        assert.equal(nextVersion('v2.3.4', new Map([['新增功能', ['feat']]])), '2.4.0');
        assert.equal(nextVersion('-', new Map<string, string[]>()), '0.0.1');
        const out = join(root, 'empty-artifacts');
        mustRun(runCli(cwd, env, ['generate', 'v2.3.4', head, '-', out]), '空范围自动版本');
        const automatic: ChangelogPayload = JSON.parse(readArtifacts(out)['engineering-changelog.json']);
        assert.deepEqual(automatic, { version: '2.3.4', prev: 'v2.3.4', sha: head, commits: [] });
        mustRun(runCli(cwd, env, ['generate', 'v2.3.4', head, '2.3.5', out]), '空范围 generate');
        const artifacts = readArtifacts(out);
        const payload: ChangelogPayload = JSON.parse(artifacts['engineering-changelog.json']);
        assert.deepEqual(payload, { version: '2.3.5', prev: 'v2.3.4', sha: head, commits: [] });
        assert.ok(artifacts['engineering-changelog.md'].includes('- 提交数：0'));
        assert.ok(artifacts['engineering-changelog.md'].includes('范围内没有提交。'));
        assert.ok(artifacts['release-notes.md'].includes('本次更新包含 0 项变更。'));
        assert.ok(artifacts['release-notes.md'].includes('https://github.com/qikairo7/dsh-reach/compare/v2.3.4...v2.3.5'));
        const original = runCli(cwd, env, ['v2.3.4', head, '2.3.5']);
        assert.notEqual(original.status, 0, '原 CLI 空范围仍应失败');
        assert.ok(original.stderr.includes('范围内没有任何提交'));
        return '空提交范围保持当前版本且可由 generate 生成三份产物，原 CLI 仍拒绝空范围';
      }),
  ],
  [
    'CHANGELOG_FIRST_RELEASE',
    () =>
      withTempRepo(({ root, cwd, env, history }) => {
        const [head] = history(null, ['feat(search): 增加首次发布能力\n\n说明首次发布。']);
        const out = join(root, 'first-artifacts');
        mustRun(runCli(cwd, env, ['generate', '-', head, '0.1.0', out]), '首版 generate');
        const artifacts = readArtifacts(out);
        const payload: ChangelogPayload = JSON.parse(artifacts['engineering-changelog.json']);
        assert.deepEqual(payload, {
          version: '0.1.0',
          prev: '-',
          sha: head,
          commits: [{ hash: head, type: 'feat', scope: 'search', summary: '增加首次发布能力', breaking: false }],
        });
        assert.ok(artifacts['release-notes.md'].includes('首个发布版本'));
        assert.ok(artifacts['release-notes.md'].includes('## 新增功能'));
        assert.ok(artifacts['release-notes.md'].includes('- 增加首次发布能力'));
        assert.ok(!artifacts['engineering-changelog.md'].includes('⚠ BREAKING CHANGE'));
        assert.ok(!artifacts['release-notes.md'].includes('/compare/'));
        return 'prevTag 为 - 时生成首版工程日志与发布说明';
      }),
  ],
  [
    'CHANGELOG_SECRET_TITLES',
    () =>
      withTempRepo(({ root, cwd, env, history }) => {
        const githubToken = ['ghp', 'A1b2C3d4'.repeat(4)].join('_');
        const openaiToken = ['sk', 'Z9y8X7w6'.repeat(3)].join('-');
        const awsKey = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
        const assignmentValue = 'A'.repeat(24);
        const bearerToken = 'D'.repeat(24);
        const chineseToken = 'F'.repeat(24);
        const [, scoped, assigned, docs] = history('v1.0.0', [
          'chore: 初始化版本\n\n说明基础提交。',
          `fix(${awsKey}): 轮换 ${githubToken} 与 ${openaiToken} 凭据`,
          `chore: 更新 api_key=${assignmentValue} 配置`,
          `docs: 说明 Bearer ${bearerToken} 与 令牌: ${chineseToken}`,
        ]);
        const head = docs;
        const out = join(root, 'secret-artifacts');
        mustRun(runCli(cwd, env, ['generate', 'v1.0.0', head, '1.0.1', out]), '含令牌标题 generate');
        const artifacts = readArtifacts(out);
        const secrets = [githubToken, openaiToken, awsKey, assignmentValue, bearerToken, chineseToken];
        for (const name of ARTIFACTS) {
          for (const secret of secrets) {
            assert.ok(!artifacts[name].includes(secret), `${name} 不得泄漏令牌/密钥样式标题`);
          }
          assert.ok(artifacts[name].toLowerCase().includes('redacted'), `${name} 应保留脱敏标记`);
        }
        const payload: ChangelogPayload = JSON.parse(artifacts['engineering-changelog.json']);
        assert.equal(payload.commits.length, 3);
        const byHash = new Map(payload.commits.map((item) => [item.hash, item] as const));
        assert.deepEqual(byHash.get(scoped), {
          hash: scoped,
          type: 'fix',
          scope: '[redacted]',
          summary: '轮换 [redacted] 与 [redacted] 凭据',
          breaking: false,
        });
        const assignedCommit = byHash.get(assigned);
        assert.ok(assignedCommit);
        assert.equal(assignedCommit.summary, '更新 api_key=[redacted] 配置');
        const docsCommit = byHash.get(docs);
        assert.ok(docsCommit);
        assert.equal(docsCommit.summary, '说明 Bearer [redacted] 与 令牌: [redacted]');
        for (const item of payload.commits) {
          assert.equal(typeof item.breaking, 'boolean');
          assert.ok(artifacts['engineering-changelog.md'].includes(item.hash), '工程日志必须包含提交 hash');
        }
        const original = runCli(cwd, env, ['v1.0.0', head, '1.0.1']);
        mustRun(original, '原 CLI 含令牌标题');
        for (const secret of secrets) {
          assert.ok(!original.stdout.includes(secret), '原 CLI 不得泄漏令牌/密钥样式标题');
        }
        assert.ok(original.stdout.toLowerCase().includes('redacted'), '原 CLI 应保留脱敏标记');
        return '令牌/密钥样式标题在 JSON、工程 Markdown、发布说明与原 CLI 中均脱敏';
      }),
  ],
  [
    'CHANGELOG_BREAKING_TITLE',
    () =>
      withTempRepo(({ root, cwd, env, history }) => {
        const safe = '更新 API key 和 token 的说明';
        const values = ['B', 'C', 'E'].map((letter) => letter.repeat(20));
        const [, ordinary, head] = history('v1.0.0', [
          'chore: 初始化版本',
          `docs: ${safe}`,
          `feat(api)!: 切换 "token": "${values[0]}" 和密钥：${values[1]} Authorization: Bearer "${values[2]}"`,
        ]);
        const out = join(root, 'breaking');
        mustRun(runCli(cwd, env, ['generate', 'v1.0.0', head, '-', out]), '破坏性标题 generate');
        const artifacts = readArtifacts(out);
        const original = runCli(cwd, env, ['v1.0.0', head, '2.0.0']);
        mustRun(original, '破坏性标题原 CLI');
        for (const text of [...Object.values(artifacts), original.stdout]) {
          assert.ok(!values.some((value) => text.includes(value)), '带引号或中文冒号的凭据值不得出现在输出中');
          assert.ok(text.includes(safe), '提及凭据名称的普通标题应保留');
        }
        const payload: ChangelogPayload = JSON.parse(artifacts['engineering-changelog.json']);
        assert.equal(payload.version, '2.0.0');
        assert.equal(payload.commits.find((item) => item.hash === head)?.breaking, true);
        const rows = artifacts['engineering-changelog.md'].split('\n').filter((line) => line.startsWith('| `'));
        assert.equal(rows.length, 2);
        assert.ok(rows.some((row) => row.includes(head) && row.includes('⚠ BREAKING CHANGE')));
        assert.ok(rows.some((row) => row.includes(ordinary) && !row.includes('⚠ BREAKING CHANGE')));
      }),
  ],
  [
    'CHANGELOG_ORIGINAL_CLI',
    () =>
      withTempRepo(({ cwd, env, history }) => {
        const [, head] = history('v1.0.0', ['chore: 初始化版本\n\n说明基础提交。', 'fix(router): 修正回退顺序\n\n说明修复。']);
        const result = runCli(cwd, env, ['v1.0.0', head, '1.0.1']);
        mustRun(result, '原 CLI');
        assert.equal(result.stderr, '');
        assert.ok(result.stdout.includes('本次更新包含 1 项变更。'));
        assert.ok(result.stdout.includes('## 问题修复'));
        assert.ok(result.stdout.includes('- 修正回退顺序'));
        assert.ok(result.stdout.includes('完整变更：https://github.com/qikairo7/dsh-reach/compare/v1.0.0...v1.0.1'));
        const first = runCli(cwd, env, ['-', head, '0.0.1']);
        mustRun(first, '原 CLI 首版');
        assert.ok(first.stdout.includes('首个发布版本'));
        assert.ok(first.stdout.includes('## 问题修复'));
        const invalid = runCli(cwd, env, ['generate', 'v1.0.0', head, '1.0.1']);
        assert.equal(invalid.status, 2, 'generate 缺参数应返回 2');
        assert.ok(invalid.stderr.includes('generate'));
        return '原 CLI 文本输出与首版行为保留，generate 参数缺失被拒绝';
      }),
  ],
];

await runChecks(CASES);
