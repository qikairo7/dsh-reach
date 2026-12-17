#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChecks, type CheckEntry } from './gates-lib.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const COMPILED = import.meta.url.endsWith('.js');
const SCRIPT_EXT = COMPILED ? '.js' : '.ts';
const TSX_LOADER = COMPILED ? '' : import.meta.resolve('tsx');
const CLI = join(ROOT, `scripts/publish-release${SCRIPT_EXT}`);
const GENERATOR = join(ROOT, `scripts/release-notes${SCRIPT_EXT}`);
const PACKAGE_NAME = '@test/dsh-reach';
interface RepoContext {
  root: string;
  cwd: string;
  env: Record<string, string>;
  git: (args: string[]) => string;
  origin: string;
  outputDir: string;
  tarball: string;
}
interface TemplateContext {
  base: string;
  head: string;
  prev: string;
  version: string;
}
interface PreflightInputs {
  prev: string;
  sha: string;
  version: string;
  outputDir: string;
  tarball: string;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const FAKE_TOOL = `
import { appendFileSync } from 'node:fs';

const [tool, ...args] = process.argv.slice(2);
if (process.env.FAKE_TOOL_LOG) appendFileSync(process.env.FAKE_TOOL_LOG, JSON.stringify({ tool, args }) + '\\n');

function fail(message) {
  process.stderr.write(message + '\\n');
  process.exit(1);
}

if (tool === 'gh') {
  if (args[0] !== 'release' || args[1] !== 'view' || args.length !== 3) {
    fail('unexpected gh invocation: ' + args.join(' '));
  }
  const state = process.env.FAKE_GH_RELEASE ?? 'missing';
  if (state === 'exists') {
    process.stdout.write(JSON.stringify({ tagName: args[2] }) + '\\n');
    process.exit(0);
  }
  if (state === 'missing') fail('release not found');
  if (state === 'ambiguous') fail('HTTP 404: repository not found');
  fail('HTTP 500: private-diagnostic');
}

if (tool === 'npm') {
  if (args[0] !== 'view' || args[2] !== 'version' || args.length !== 3) {
    fail('unexpected npm invocation: ' + args.join(' '));
  }
  const spec = args[1];
  const at = spec.lastIndexOf('@');
  const name = at > 0 ? spec.slice(0, at) : spec;
  const selector = at > 0 ? spec.slice(at + 1) : 'latest';
  if (process.env.FAKE_PACKAGE_NAME && name !== process.env.FAKE_PACKAGE_NAME) fail('unexpected package: ' + name);
  const state = selector === 'latest' ? process.env.FAKE_NPM_LATEST : process.env.FAKE_NPM_TARGET;
  if (state === 'missing') fail('npm error code E404\\nnpm error 404 Not Found');
  if (state === 'error') fail('npm error code ETIMEDOUT\\nnpm error private-diagnostic');
  if (state === 'ambiguous') fail('npm error code E403\\nnpm error upstream 404 Not Found');
  if (state !== undefined && state.startsWith('version:')) {
    process.stdout.write(state.slice('version:'.length) + '\\n');
    process.exit(0);
  }
  if (state === 'exists') {
    process.stdout.write(selector + '\\n');
    process.exit(0);
  }
  fail('FAKE npm state missing for ' + selector);
}

fail('unexpected tool: ' + tool);
`;

function nodeScriptArgs(script: string, args: string[]): string[] {
  return COMPILED ? [script, ...args] : ['--import', TSX_LOADER, script, ...args];
}

function writeShims(directory: string, script: string): void {
  if (process.platform === 'win32') {
    for (const tool of ['gh', 'npm']) {
      writeFileSync(join(directory, `${tool}.cmd`), `@echo off\r\n"${process.execPath}" "${script}" ${tool} %*\r\n`);
    }
    return;
  }
  for (const tool of ['gh', 'npm']) {
    const file = join(directory, tool);
    writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${script}" ${tool} "$@"\n`);
    chmodSync(file, 0o755);
  }
}

function buildEnv(root: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ['SystemRoot', 'ComSpec', 'PATHEXT', 'LANG', 'LC_ALL']) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  env.PATH = `${join(root, 'bin')}${delimiter}${process.env.PATH ?? ''}`;
  env.HOME = env.USERPROFILE = env.TEMP = env.TMP = env.TMPDIR = root;
  env.FAKE_TOOL_LOG = join(root, 'tool.log');
  env.FAKE_GH_RELEASE = 'missing';
  env.FAKE_NPM_LATEST = 'missing';
  env.FAKE_NPM_TARGET = 'missing';
  env.FAKE_PACKAGE_NAME = PACKAGE_NAME;
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig');
  env.GIT_ATTR_NOSYSTEM = '1';
  env.GIT_TEMPLATE_DIR = join(root, 'hooks');
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_ALLOW_PROTOCOL = 'file';
  env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = '2020-01-01T00:00:00Z';
  env.npm_config_offline = 'true';
  env.GH_HOST = '127.0.0.1';
  return env;
}

function repo(root: string): RepoContext {
  const cwd = join(root, 'repo');
  const env = buildEnv(root);
  const git = (args: string[]): string => execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true }).trim();
  return { root, cwd, env, git, origin: join(root, 'origin.git'), outputDir: join(root, 'artifacts'), tarball: join(root, 'release.tgz') };
}

function createTemplate(root: string, objectFormat: 'sha1' | 'sha256'): TemplateContext {
  const { cwd, env, git, outputDir, tarball } = repo(root);
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(root, 'bin'));
  mkdirSync(env.GIT_TEMPLATE_DIR);
  writeFileSync(join(root, 'fake-tool.mjs'), FAKE_TOOL);
  writeFileSync(
    env.GIT_CONFIG_GLOBAL,
    `[user]
  name = preflight-gate
  email = preflight-gate@example.invalid
[commit]
  gpgsign = false
  template =
[core]
  hooksPath = ../hooks
  autocrlf = false
`,
  );
  git(['init', '--bare', '--quiet', `--object-format=${objectFormat}`, '../origin.git']);
  git(['init', '--quiet', `--object-format=${objectFormat}`, '-b', 'main']);
  git(['remote', 'add', 'origin', '../origin.git']);
  writeFileSync(join(cwd, 'package.json'), `${JSON.stringify({ name: PACKAGE_NAME, version: '0.0.0' }, null, 2)}\n`, 'utf8');
  let files = 0;
  const commit = (message: string): void => {
    files += 1;
    writeFileSync(join(cwd, `change-${files}.txt`), `${files}\n`, 'utf8');
    git(['add', '--all']);
    git(['commit', '--quiet', '--no-verify', '-m', message]);
  };
  const first = objectFormat === 'sha256';
  const prev = first ? '-' : 'v1.0.0';
  const version = first ? '0.1.0' : '1.1.0';
  commit('chore: 初始化版本\n\n建立测试仓库。');
  if (first) {
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main']);
    commit('feat(search)!: 增加首版能力\n\n说明首版。');
  } else {
    git(['tag', prev]);
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main', `refs/tags/${prev}:refs/tags/${prev}`]);
    commit('feat(search): 增加缓存\n\n说明功能。');
    commit('fix(router): 修正回退\n\n说明修复。');
  }
  const [base, head] = git(['rev-parse', 'origin/main', 'HEAD']).split(/\r?\n/u);
  generate(cwd, env, prev, head, version, outputDir);
  writeTarball(tarball, { name: PACKAGE_NAME, version }, env);
  return { base, head, prev, version };
}

const templates = new Map<'sha1' | 'sha256', TemplateContext>();

function withRepo<T>(run: (context: RepoContext & TemplateContext) => T, objectFormat: 'sha1' | 'sha256' = 'sha1'): T {
  const templateRoot = join(suite, objectFormat);
  let template = templates.get(objectFormat);
  if (template === undefined) {
    template = createTemplate(templateRoot, objectFormat);
    templates.set(objectFormat, template);
  }
  const root = mkdtempSync(join(suite, 'case-'));
  try {
    cpSync(templateRoot, root, { recursive: true, preserveTimestamps: true });
    writeShims(join(root, 'bin'), join(root, 'fake-tool.mjs'));
    return run({ ...repo(root), ...template });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function generate(cwd: string, env: Record<string, string>, prev: string, sha: string, version: string, outputDir: string): void {
  const result = spawnSync(process.execPath, nodeScriptArgs(GENERATOR, ['generate', prev, sha, version, outputDir]), {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`生成产物失败：${(result.stderr || result.stdout).trim()}`);
}

function writeTarball(path: string, manifest: Record<string, unknown> | null, env: Record<string, string>): void {
  const cwd = dirname(path);
  const entry = manifest === null ? 'package/index.js' : 'package/package.json';
  mkdirSync(join(cwd, 'package'), { recursive: true });
  writeFileSync(join(cwd, entry), manifest === null ? 'export {};\n' : JSON.stringify(manifest));
  execFileSync('tar', ['-czf', path, entry], { cwd, env, windowsHide: true });
}

function preflight(
  cwd: string,
  env: Record<string, string>,
  { prev, sha, version, outputDir, tarball }: PreflightInputs,
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, nodeScriptArgs(CLI, ['preflight', prev, sha, version, outputDir, tarball]), {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
  });
}

function expectOk(result: SpawnSyncReturns<string>): void {
  assert.equal(result.status, 0, `preflight 应成功：${(result.stderr || result.stdout).trim()}`);
  assert.ok(result.stdout.includes('preflight=ok'), `成功输出应包含 preflight=ok：${result.stdout}`);
}

function expectFail(result: SpawnSyncReturns<string>, fragment?: string): void {
  assert.equal(result.status, 1, `preflight 应拒绝发布：${result.stderr || result.stdout}`);
  const output = `${result.stderr}\n${result.stdout}`;
  assert.doesNotMatch(output, /private-diagnostic|preflight=ok/u);
  if (fragment !== undefined) assert.ok(output.includes(fragment), `错误信息应包含 ${fragment}：${output}`);
}

interface FakeToolCall {
  tool: string;
  args: string[];
}

function tailLog(path: string): FakeToolCall[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => {
      const parsed: unknown = JSON.parse(line);
      assert.ok(isRecord(parsed));
      const tool: unknown = parsed.tool;
      const rawArgs: unknown = parsed.args;
      assert.ok(typeof tool === 'string');
      assert.ok(Array.isArray(rawArgs));
      const args: unknown[] = rawArgs;
      assert.ok(args.every((arg: unknown): arg is string => typeof arg === 'string'));
      return { tool, args };
    });
}

function baseEnv(env: Record<string, string>, latest = 'version:1.0.0'): Record<string, string> {
  return { ...env, FAKE_GH_RELEASE: 'missing', FAKE_NPM_LATEST: latest, FAKE_NPM_TARGET: 'missing' };
}

const CASES: CheckEntry[] = [
  [
    'PREFLIGHT_ISOLATION',
    () => {
      const files = ['repo/.git/config', 'origin.git/config', 'repo/package.json', 'artifacts/engineering-changelog.json', 'release.tgz'];
      const originals = withRepo(({ root, env }) => {
        assert.ok(!env.GH_TOKEN && !env.GITHUB_TOKEN && !env.NPM_TOKEN && !env.NODE_AUTH_TOKEN, '预检不得继承宿主凭据');
        const contents = files.map((file) => readFileSync(join(root, file)));
        for (const file of files) writeFileSync(join(root, file), 'changed');
        writeFileSync(env.FAKE_TOOL_LOG, 'changed');
        return contents;
      });
      withRepo(({ root, env }) => {
        for (const [index, file] of files.entries()) assert.deepEqual(readFileSync(join(root, file)), originals[index], file);
        assert.equal(existsSync(env.FAKE_TOOL_LOG), false);
      });
      return '修改仓库、远端、产物与日志不影响下一例';
    },
  ],
  [
    'PREFLIGHT_DRY_RUN',
    () =>
      withRepo((ctx) => {
        const { base, head } = ctx;
        const plan = (sha: string): string =>
          execFileSync(process.execPath, nodeScriptArgs(CLI, ['plan', 'latest', sha, 'workflow_dispatch', 'false']), {
            cwd: ctx.cwd,
            env: ctx.env,
            encoding: 'utf8',
            windowsHide: true,
          });
        const empty = plan(base);
        assert.match(empty, /^commit_count=0$/mu);
        assert.match(empty, /^action=skip$/mu, '空范围 dry-run 应返回 skip');
        assert.match(plan(head), /^action=dry-run$/mu);
        assert.deepEqual(tailLog(ctx.env.FAKE_TOOL_LOG), []);
        return '空范围预演跳过打包和预检，非空范围继续预演';
      }),
  ],
  [
    'PREFLIGHT_OK',
    () =>
      withRepo((ctx) => {
        const { root, cwd, env, git, origin, head, prev, version, outputDir } = ctx;
        const tarball = join(root, '预发布 & release.tgz');
        renameSync(ctx.tarball, tarball);
        const runEnv = baseEnv(env);
        const refsBefore = git(['show-ref']);
        const remoteBefore = git(['ls-remote', 'origin']);
        const artifactBefore = readFileSync(join(outputDir, 'engineering-changelog.json'), 'utf8');
        const result = preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball });
        expectOk(result);
        assert.ok(result.stdout.includes(`sha=${head}`));
        assert.ok(result.stdout.includes(`tag=v${version}`));
        assert.ok(result.stdout.includes('github_tag=absent'));
        assert.ok(result.stdout.includes('github_release=absent'));
        assert.ok(result.stdout.includes('npm_target=absent'));
        assert.equal(git(['show-ref']), refsBefore);
        assert.equal(git(['ls-remote', 'origin']), remoteBefore);
        assert.equal(git(['tag', '-l', `v${version}`]), '');
        assert.equal(readFileSync(join(outputDir, 'engineering-changelog.json'), 'utf8'), artifactBefore);
        const calls = tailLog(join(root, 'tool.log'));
        assert.ok(calls.some((call) => call.tool === 'gh' && call.args[0] === 'release' && call.args[1] === 'view'));
        assert.ok(calls.some((call) => call.tool === 'npm' && call.args[1] === `${PACKAGE_NAME}@latest`));
        assert.ok(calls.some((call) => call.tool === 'npm' && call.args[1] === `${PACKAGE_NAME}@${version}`));
        assert.equal(origin.startsWith(root), true);
        assert.equal(resolve(cwd, git(['remote', 'get-url', 'origin'])), origin);
        return '三产物、tarball 与远端只读核对通过';
      }),
  ],
  [
    'PREFLIGHT_FIRST_RELEASE',
    () =>
      withRepo((ctx) => {
        const { cwd, env, git, head, prev, version, outputDir, tarball } = ctx;
        const runEnv = baseEnv(env, 'missing');
        const result = preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball });
        expectOk(result);
        assert.ok(result.stdout.includes('npm_latest=-'));
        assert.equal(git(['ls-remote', '--tags', '--refs', 'origin']), '');
        assert.equal(head.length, 64);
        const payload: unknown = JSON.parse(readFileSync(join(outputDir, 'engineering-changelog.json'), 'utf8'));
        assert.ok(isRecord(payload));
        const rawCommits: unknown = payload.commits;
        assert.ok(Array.isArray(rawCommits));
        const commits: unknown[] = rawCommits;
        const first: unknown = commits[0];
        assert.ok(isRecord(first));
        assert.equal(first.breaking, true);
        const existingLatest = preflight(
          cwd,
          { ...runEnv, FAKE_NPM_LATEST: 'version:0.9.0' },
          { prev, sha: head, version, outputDir, tarball },
        );
        expectFail(existingLatest, 'npm');
        return '首版允许 npm 无 latest，已有 latest 时拒绝';
      }, 'sha256'),
  ],
  [
    'PREFLIGHT_PLAN_AND_TAG',
    () =>
      withRepo((ctx) => {
        const { cwd, env, git, base, head, prev, version, outputDir, tarball } = ctx;
        const runEnv = baseEnv(env);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version: '1.0.1', outputDir, tarball }), '计划');
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version: '1.1', outputDir, tarball }), '稳定版本');
        expectFail(preflight(cwd, runEnv, { prev: 'v1.0', sha: head, version, outputDir, tarball }), '稳定版本');
        expectFail(preflight(cwd, runEnv, { prev: 'latest', sha: head, version, outputDir, tarball }), '稳定版本');
        expectFail(preflight(cwd, runEnv, { prev: '-', sha: head, version, outputDir, tarball }), '计划');
        git(['tag', `v${version}`, base]);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'tag');
        git(['tag', '-d', `v${version}`]);
        git(['tag', `v${version}`, head]);
        expectFail(preflight(cwd, { ...runEnv }, { prev: `v${version}`, sha: head, version: '1.1.1', outputDir, tarball }), '没有可发布');
        return '复用 plan 与 tag 校验，拒绝版本漂移、非法标签和本地错指标签';
      }),
  ],
  [
    'PREFLIGHT_INPUTS',
    () =>
      withRepo((ctx) => {
        const { cwd, env, head, prev, version, outputDir, tarball } = ctx;
        rmSync(tarball);
        const check = (overrides: Partial<PreflightInputs>) =>
          preflight(cwd, baseEnv(env), { prev, sha: head, version, outputDir, tarball, ...overrides });
        for (const sha of ['HEAD', head.slice(0, 12), `${head}0`, 'z'.repeat(40)]) expectFail(check({ sha }), 'sha');
        expectFail(check({ version: '1.1.0&echo' }), '稳定版本');
        for (const name of ['@test/pkg%PATH%', 'pkg&echo', '@test/K']) {
          writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name, version }));
          writeTarball(tarball, { name, version }, env);
          expectFail(check({}), '包名');
        }
        assert.deepEqual(tailLog(env.FAKE_TOOL_LOG), []);
        return '只接受完整提交哈希、稳定版本和安全的 npm 包名';
      }),
  ],
  [
    'PREFLIGHT_CHANGELOG',
    () =>
      withRepo((ctx) => {
        const { cwd, env, base, head, prev, version, outputDir, tarball } = ctx;
        const runEnv = baseEnv(env);
        const jsonFile = join(outputDir, 'engineering-changelog.json');
        const original = readFileSync(jsonFile, 'utf8');
        const runMutated = (mutate: (payload: Record<string, unknown>, commits: unknown[]) => void, fragment: string): void => {
          const parsed: unknown = JSON.parse(original);
          assert.ok(isRecord(parsed));
          const rawCommits: unknown = parsed.commits;
          assert.ok(Array.isArray(rawCommits));
          const commits: unknown[] = rawCommits;
          mutate(parsed, commits);
          writeFileSync(jsonFile, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
          try {
            expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), fragment);
          } finally {
            writeFileSync(jsonFile, original, 'utf8');
          }
        };
        runMutated((payload) => {
          payload.version = '9.9.9';
        }, 'version');
        runMutated((payload) => {
          payload.prev = 'v0.9.0';
        }, 'prev');
        runMutated((payload) => {
          payload.sha = base;
        }, 'sha');
        runMutated((_payload, commits) => {
          commits.pop();
        }, 'commits');
        runMutated((_payload, commits) => {
          commits.push({ hash: base, type: 'fix', scope: null, summary: '越界提交' });
        }, 'commits');
        runMutated((_payload, commits) => {
          const commit = commits[0];
          assert.ok(isRecord(commit));
          commit.hash = base;
        }, 'commits');
        runMutated((_payload, commits) => {
          commits[0] = 'invalid';
        }, 'commits[0]');
        runMutated((_payload, commits) => {
          const commit = commits[0];
          assert.ok(isRecord(commit));
          commit.breaking = !commit.breaking;
        }, 'engineering-changelog.json');
        runMutated((_payload, commits) => {
          const commit = commits[0];
          assert.ok(isRecord(commit));
          commit.summary = '错误摘要';
        }, 'engineering-changelog.json');
        writeFileSync(jsonFile, '{broken', 'utf8');
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'JSON');
        writeFileSync(jsonFile, original, 'utf8');
        rmSync(jsonFile);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'engineering-changelog.json');
        writeFileSync(jsonFile, original, 'utf8');
        return '拒绝缺失、坏 JSON、字段漂移及提交范围不一致';
      }),
  ],
  [
    'PREFLIGHT_THREE_ARTIFACTS',
    () =>
      withRepo((ctx) => {
        const { cwd, env, head, prev, version, outputDir, tarball } = ctx;
        const runEnv = baseEnv(env);
        const notesFile = join(outputDir, 'release-notes.md');
        const markdownFile = join(outputDir, 'engineering-changelog.md');
        const notes = readFileSync(notesFile, 'utf8');
        const markdown = readFileSync(markdownFile, 'utf8');
        writeFileSync(notesFile, `${notes}\n摘要被篡改\n`, 'utf8');
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'release-notes.md');
        writeFileSync(notesFile, notes, 'utf8');
        rmSync(notesFile);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'release-notes.md');
        writeFileSync(notesFile, notes, 'utf8');
        writeFileSync(markdownFile, markdown.replace('提交数：2', '提交数：3'), 'utf8');
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'engineering-changelog.md');
        writeFileSync(markdownFile, markdown, 'utf8');
        expectOk(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }));
        return '三份产物必须完整且与 CLI 再生成结果一致';
      }),
  ],
  [
    'PREFLIGHT_TARBALL',
    () =>
      withRepo((ctx) => {
        const { cwd, env, head, prev, version, outputDir, tarball } = ctx;
        const runEnv = baseEnv(env);
        const original = readFileSync(tarball);
        writeTarball(tarball, { name: '@test/other', version }, env);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), '包名');
        writeTarball(tarball, { name: PACKAGE_NAME, version: '1.0.0' }, env);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), '版本');
        writeTarball(tarball, { name: PACKAGE_NAME, version, extra: 'x'.repeat(1024 * 1024) }, env);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), '上限');
        writeTarball(tarball, null, env);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'package/package.json');
        writeFileSync(tarball, 'not a gzip tarball', 'utf8');
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'tarball');
        rmSync(tarball);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'tarball');
        writeFileSync(tarball, original);
        expectOk(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }));
        return '核对 tarball 包名、版本与可解析性';
      }),
  ],
  [
    'PREFLIGHT_GITHUB',
    () =>
      withRepo((ctx) => {
        const { cwd, env, git, base, head, prev, version, outputDir, tarball } = ctx;
        const runEnv = baseEnv(env);
        const check = (state: string) =>
          preflight(cwd, { ...runEnv, FAKE_GH_RELEASE: state }, { prev, sha: head, version, outputDir, tarball });
        expectFail(check('exists'), 'Release');
        expectFail(check('ambiguous'), '失败关闭');
        expectFail(check('error'), '失败关闭');
        git(['tag', `v${version}`, base]);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'tag');
        git(['tag', '-d', `v${version}`]);
        git(['tag', `v${version}`, head]);
        git(['push', '--quiet', 'origin', `refs/tags/v${version}:refs/tags/v${version}`]);
        git(['tag', '-d', `v${version}`]);
        expectFail(preflight(cwd, runEnv, { prev, sha: head, version, outputDir, tarball }), 'tag');
        return 'GitHub Release/tag 已存在或状态未知时失败关闭';
      }),
  ],
  [
    'PREFLIGHT_GITHUB_OFFLINE',
    () =>
      withRepo((ctx) => {
        const { root, cwd, env, git, head, prev, version, outputDir, tarball } = ctx;
        git(['remote', 'set-url', 'origin', join(root, 'missing.git')]);
        expectFail(preflight(cwd, baseEnv(env), { prev, sha: head, version, outputDir, tarball }), '无法读取 origin 标签');
        return '远端标签无法读取时拒绝放行';
      }),
  ],
  [
    'PREFLIGHT_NPM',
    () =>
      withRepo((ctx) => {
        const { cwd, env, head, prev, version, outputDir, tarball } = ctx;
        const runEnv = baseEnv(env);
        const check = (overrides: Record<string, string>) =>
          preflight(cwd, { ...runEnv, ...overrides }, { prev, sha: head, version, outputDir, tarball });
        expectFail(check({ FAKE_NPM_LATEST: 'version:1.0.1' }), 'latest');
        expectFail(check({ FAKE_NPM_LATEST: 'missing' }), 'npm');
        expectFail(check({ FAKE_NPM_LATEST: 'error' }), '失败关闭');
        expectFail(check({ FAKE_NPM_TARGET: 'exists' }), '已发布');
        expectFail(check({ FAKE_NPM_TARGET: 'ambiguous' }), '失败关闭');
        expectFail(check({ FAKE_NPM_TARGET: 'error' }), '失败关闭');
        expectFail(check({ FAKE_NPM_TARGET: 'version:9.9.9' }), '异常');
        expectOk(check({}));
        return 'npm latest、目标版本已发与未知错误均按预期处理';
      }),
  ],
  [
    'PREFLIGHT_USAGE',
    () =>
      withRepo(({ cwd, env }) => {
        const result = spawnSync(process.execPath, nodeScriptArgs(CLI, ['preflight', 'v1.0.0']), {
          cwd,
          env,
          encoding: 'utf8',
          windowsHide: true,
        });
        assert.equal(result.status, 2, 'preflight 参数不足应返回 2');
        assert.ok(result.stderr.includes('preflight'), '用法应列出 preflight');
        return 'CLI 参数不足返回 2';
      }),
  ],
];

const suite = mkdtempSync(join(tmpdir(), 'preflight-gate-'));
try {
  await runChecks(CASES, { note: 'colon' });
} finally {
  rmSync(suite, { recursive: true, force: true });
}
