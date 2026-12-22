#!/usr/bin/env node

import {
  execFileSync,
  spawnSync,
  type ExecFileSyncOptionsWithStringEncoding,
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
} from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';

import { analyzeRange, hasFeature, hasUserVisible, parseStableTag, plannedPackageVersion } from './release-notes.ts';

const COMPILED = import.meta.url.endsWith('.js');
const SCRIPT_EXT = COMPILED ? '.js' : '.ts';
const TSX_LOADER = COMPILED ? '' : import.meta.resolve('tsx');
const NODE_COMMAND = COMPILED ? 'node' : 'node --import tsx';
const USAGE = [
  `usage: ${NODE_COMMAND} scripts/publish-release${SCRIPT_EXT} tag <tag> <sha>`,
  `       ${NODE_COMMAND} scripts/publish-release${SCRIPT_EXT} release <tag> <notes-file> <asset>...`,
  `       ${NODE_COMMAND} scripts/publish-release${SCRIPT_EXT} plan <latest|tag|-> <sha> <schedule|workflow_dispatch> <publish:true|false>`,
  `       ${NODE_COMMAND} scripts/publish-release${SCRIPT_EXT} preflight <prevTag|-> <sha> <version> <outputDir> <tarball>`,
].join('\n');
const RELEASE_NOTES_CLI = join(dirname(fileURLToPath(import.meta.url)), `release-notes${SCRIPT_EXT}`);
const PREFLIGHT_ARTIFACTS = ['engineering-changelog.json', 'engineering-changelog.md', 'release-notes.md'];
const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const MANIFEST_LIMIT = 1024 * 1024;
type RunOptions = Omit<ExecFileSyncOptionsWithStringEncoding, 'encoding'>;
interface ReleasePlan {
  prev: string;
  version: string;
  tag: string;
  action: 'skip' | 'release' | 'dry-run';
  commitCount: number;
  breaking: boolean;
  hasFeature: boolean;
  hasUserVisible: boolean;
  reason: string;
}
interface ExpectedRelease {
  cwd: string;
  version: string;
  prev: string;
  sha: string;
  hashes: string[];
}

function nodeScriptArgs(script: string, args: string[]): string[] {
  return COMPILED ? [script, ...args] : ['--import', TSX_LOADER, script, ...args];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusOf(error: unknown): number | undefined {
  if (error === null || typeof error !== 'object' || !('status' in error) || typeof error.status !== 'number') return undefined;
  return error.status;
}

function errnoCode(error: Error | undefined): string | undefined {
  if (error === undefined || !('code' in error)) return undefined;
  const code: unknown = error.code;
  return typeof code === 'string' ? code : undefined;
}

function run(command: string, args: readonly string[], options: RunOptions = {}): string {
  try {
    const merged: ExecFileSyncOptionsWithStringEncoding = { cwd: process.cwd(), ...options, encoding: 'utf8' };
    return execFileSync(command, args, merged);
  } catch (error) {
    const status = statusOf(error) ?? 'unknown';
    throw new Error(`${command} 执行失败（退出码 ${status}）`);
  }
}

function gitText(cwd: string, args: readonly string[]): string {
  try {
    const options: ExecFileSyncOptionsWithStringEncoding = { cwd, encoding: 'utf8' };
    return execFileSync('git', args, options);
  } catch (error) {
    const status = statusOf(error) ?? 'unknown';
    throw new Error(`git ${args[0] ?? ''} 执行失败（退出码 ${status}）`);
  }
}

function exitStatus(result: Pick<SpawnSyncReturns<unknown>, 'status' | 'signal'>): number | string {
  return typeof result.status === 'number' ? result.status : result.signal ? `signal ${result.signal}` : 'unknown';
}

function assertCompleteHistory(cwd: string): void {
  const result = spawnSync('git', ['rev-parse', '--is-shallow-repository'], { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git rev-parse --is-shallow-repository 失败（退出码 ${exitStatus(result)}）`);
  }
  if (result.stdout.trim() === 'true') throw new Error('当前仓库是浅克隆，缺少完整历史，拒绝正式发布');
  if (result.stdout.trim() !== 'false') throw new Error('无法确认仓库历史是否完整');
}

function requireStableReleaseTag(tag: string): void {
  if (parseStableTag(tag) === null) throw new Error(`发布标签必须是合法的稳定版本 vX.Y.Z：${tag}`);
}

function originExists(cwd: string): boolean {
  const result = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8' });
  return result.status === 0 && result.stdout.trim() !== '';
}

function localStableTags(cwd: string): Map<string, string> {
  const output = gitText(cwd, ['for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/tags']);
  const tags = new Map<string, string>();
  for (const line of output.split(/\r?\n/u)) {
    if (line === '') continue;
    const [ref, sha] = line.split('\0');
    if (ref === undefined || sha === undefined || !ref.startsWith('refs/tags/')) continue;
    const tag = ref.slice('refs/tags/'.length);
    if (parseStableTag(tag) === null) continue;
    tags.set(tag, sha);
  }
  return tags;
}

function remoteStableTags(cwd: string): Map<string, string> {
  const result = spawnSync('git', ['ls-remote', '--tags', '--refs', 'origin'], { cwd, encoding: 'utf8', timeout: 30_000 });
  if (result.error || result.status !== 0) {
    throw new Error(`无法读取 origin 标签（可能离线或无权访问，退出码 ${exitStatus(result)}）。请恢复连接后执行 git fetch --tags origin`);
  }
  const tags = new Map<string, string>();
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (line === '') continue;
    const match = /^(\S+)\trefs\/tags\/(.+)$/u.exec(line);
    if (!match || !FULL_SHA.test(match[1])) throw new Error('无法读取 origin 标签，返回格式异常');
    const [, sha, tag] = match;
    if (parseStableTag(tag) === null) continue;
    tags.set(tag, sha);
  }
  return tags;
}

function assertRemoteTagsInSync(cwd: string, targetTag?: string) {
  if (!originExists(cwd)) {
    if (targetTag) throw new Error('无法读取 origin 标签，未找到 origin');
    return;
  }
  const local = localStableTags(cwd);
  const remote = remoteStableTags(cwd);
  if (targetTag && (remote.has(targetTag) || local.has(targetTag))) throw new Error(`发布 tag ${targetTag} 已存在`);
  const problems: string[] = [];
  for (const [tag, sha] of remote) {
    const localSha = local.get(tag);
    if (localSha === undefined) problems.push(`本地缺少 ${tag}`);
    else if (localSha !== sha) problems.push(`${tag} 本地目标 ${localSha} 与 origin 目标 ${sha} 不同`);
  }
  for (const [tag, sha] of local) {
    if (!remote.has(tag)) problems.push(`origin 缺少 ${tag}（本地指向 ${sha}）`);
  }
  if (problems.length > 0) {
    throw new Error(`本地与 origin 稳定标签不一致：${problems.join('；')}。请执行 git fetch --tags origin 后再发版`);
  }
}

export function tagTarget(tag: string): string | null {
  const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

export function ensureTag(tag: string, sha: string): boolean {
  requireStableReleaseTag(tag);
  assertCompleteHistory(process.cwd());
  const existing = tagTarget(tag);
  const target = run('git', ['rev-parse', '--verify', `${sha}^{commit}`]).trim();
  if (existing !== null) {
    if (existing !== target) throw new Error(`tag ${tag} points at ${existing}, not the commit being published ${target}`);
    console.log(`tag ${tag} already points at ${target}`);
    return false;
  }
  run('git', ['tag', tag, target]);
  run('git', ['push', 'origin', tag]);
  console.log(`tag ${tag} created at ${target}`);
  return true;
}

export function releaseExists(tag: string): boolean {
  const result = spawnSync('gh', ['release', 'view', tag], { cwd: process.cwd(), stdio: 'ignore' });
  return result.status === 0;
}

export function upsertRelease(tag: string, notesFile: string, assets: readonly string[]): boolean {
  requireStableReleaseTag(tag);
  if (releaseExists(tag)) {
    run('gh', ['release', 'edit', tag, '--title', tag, '--notes-file', notesFile], { stdio: 'inherit' });
    run('gh', ['release', 'upload', tag, ...assets, '--clobber'], { stdio: 'inherit' });
    console.log(`release ${tag} updated`);
    return false;
  }
  run('gh', ['release', 'create', tag, ...assets, '--title', tag, '--notes-file', notesFile, '--verify-tag'], {
    stdio: 'inherit',
  });
  console.log(`release ${tag} created`);
  return true;
}

export function latestTag(cwd: string, sha: string): string {
  assertCompleteHistory(cwd);
  const lines = gitText(cwd, ['tag', '-l', 'v*']).trim().split(/\r?\n/u).filter(Boolean);
  let best: string | null = null;
  let bestVersion: string | null = null;
  for (const tag of lines) {
    const parsed = parseStableTag(tag);
    if (parsed === null) continue;
    const check = spawnSync('git', ['merge-base', '--is-ancestor', tag, sha], { cwd, encoding: 'utf8' });
    if (check.status === 1) continue;
    if (check.status !== 0) throw new Error(`git merge-base --is-ancestor ${tag} ${sha} failed with status ${exitStatus(check)}`);
    if (bestVersion === null || semver.gt(parsed.version, bestVersion)) {
      best = tag;
      bestVersion = parsed.version;
    }
  }
  return best ?? '-';
}

export function planRelease(prevArg: string, sha: string, eventName: string, publishInput: unknown): ReleasePlan {
  if (eventName === 'schedule' || String(publishInput) === 'true') assertCompleteHistory(process.cwd());
  const prev = prevArg === 'latest' ? latestTag(process.cwd(), sha) : prevArg;
  const range = analyzeRange(prev, sha);
  const { buckets, commitCount, breaking } = range;
  const feature = hasFeature(buckets);
  const visible = hasUserVisible(buckets, breaking);
  const version = plannedPackageVersion(prev, range);
  let action: ReleasePlan['action'];
  let reason: string;
  if (commitCount === 0) {
    action = 'skip';
    reason = '自上个版本以来没有新提交，跳过发版';
  } else if (eventName === 'schedule') {
    if (!visible) {
      action = 'skip';
      reason = '这一批只有文档、维护、验证类变更，没有用户可见的变化，继续攒';
    } else if (breaking) {
      action = 'release';
      reason = '这一批有破坏性变更，发版并提升版本号';
    } else if (feature) {
      action = 'release';
      reason = '这一批有新功能，发版并动次版本号';
    } else {
      action = 'release';
      reason = '这一批有修复、优化或重构，发版并动修订版本号';
    }
  } else if (String(publishInput) === 'true') {
    action = 'release';
    reason = '手动触发且要求发版，不看类型照发';
  } else {
    action = 'dry-run';
    reason = '手动触发但未要求发版，只打包检查，不建 tag';
  }
  return { prev, version, tag: `v${version}`, action, commitCount, breaking, hasFeature: feature, hasUserVisible: visible, reason };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function readTarballManifest(tarballPath: string): Record<string, unknown> {
  const result = spawnSync('tar', ['-xOzf', tarballPath, 'package/package.json'], {
    maxBuffer: MANIFEST_LIMIT,
    timeout: 30_000,
    windowsHide: true,
  });
  if (errnoCode(result.error) === 'ENOBUFS' || (result.stdout?.length ?? 0) > MANIFEST_LIMIT) {
    throw new Error('tarball 中的 package/package.json 超过 1 MiB 上限');
  }
  if (result.error || result.status !== 0 || !result.stdout.length) {
    throw new Error(`无法从 tarball 读取 package/package.json（退出码 ${exitStatus(result)}）`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout.toString('utf8'));
  } catch {
    throw new Error('tarball 中的 package/package.json 不是合法 JSON');
  }
  if (!isPlainObject(parsed)) throw new Error('tarball package.json 顶层必须是对象');
  return parsed;
}

function readRootPackageName(cwd: string): string {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  } catch (error) {
    throw new Error(`无法读取 package.json 包名：${errorMessage(error)}`);
  }
  if (!isPlainObject(manifest) || typeof manifest.name !== 'string' || manifest.name.trim() === '') {
    throw new Error('package.json 缺少合法包名');
  }
  if (manifest.name.length > 214 || !PACKAGE_NAME_PATTERN.test(manifest.name)) throw new Error('package.json 包名不合法');
  return manifest.name;
}

function verifyTarball(tarballPath: string, expectedName: string, version: string): void {
  const manifest = readTarballManifest(tarballPath);
  if (typeof manifest.name !== 'string' || manifest.name.trim() === '') {
    throw new Error('tarball package.json 缺少包名');
  }
  if (manifest.name !== expectedName) {
    throw new Error(`tarball 包名 ${manifest.name} 与 package.json 的 ${expectedName} 不一致`);
  }
  if (manifest.version !== version) {
    throw new Error(`tarball 版本 ${String(manifest.version ?? '(缺失)')} 与目标版本 ${version} 不一致`);
  }
}

function verifyEngineeringChangelog(outputDir: string, expected: ExpectedRelease): void {
  const file = join(resolve(expected.cwd, outputDir), 'engineering-changelog.json');
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`无法读取 engineering-changelog.json：${errorMessage(error)}`);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    throw new Error(`engineering-changelog.json 不是合法 JSON：${errorMessage(error)}`);
  }
  if (!isPlainObject(payload)) throw new Error('engineering-changelog.json 顶层必须是对象');
  if (payload.version !== expected.version) {
    throw new Error(`engineering-changelog.json version ${String(payload.version)} 与目标版本 ${expected.version} 不一致`);
  }
  if (payload.prev !== expected.prev) {
    throw new Error(`engineering-changelog.json prev ${String(payload.prev)} 与 ${expected.prev} 不一致`);
  }
  if (typeof payload.sha !== 'string' || !FULL_SHA.test(payload.sha)) {
    throw new Error('engineering-changelog.json sha 不是完整提交哈希');
  }
  if (payload.sha !== expected.sha) {
    throw new Error(`engineering-changelog.json sha ${payload.sha} 与实际提交 ${expected.sha} 不一致`);
  }
  if (!isUnknownArray(payload.commits)) throw new Error('engineering-changelog.json commits 必须是数组');
  if (payload.commits.length !== expected.hashes.length) throw new Error('engineering-changelog.json commits 数量与实际范围不一致');
  for (const [index, entry] of payload.commits.entries()) {
    if (!isPlainObject(entry) || entry.hash !== expected.hashes[index]) {
      throw new Error(`engineering-changelog.json commits[${index}].hash 与实际范围不一致`);
    }
    if (typeof entry.breaking !== 'boolean') {
      throw new Error(`engineering-changelog.json commits[${index}].breaking 必须是布尔值`);
    }
  }
}

function verifyArtifactFiles(outputDir: string, expected: ExpectedRelease): void {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-preflight-'));
  try {
    const result = spawnSync(
      process.execPath,
      nodeScriptArgs(RELEASE_NOTES_CLI, ['generate', expected.prev, expected.sha, expected.version, tempDir]),
      {
        cwd: expected.cwd,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    if (result.error || result.status !== 0) throw new Error(`无法重新生成预发布产物（退出码 ${exitStatus(result)}）`);
    const actualDir = resolve(expected.cwd, outputDir);
    for (const name of PREFLIGHT_ARTIFACTS) {
      let actual: Buffer;
      try {
        actual = readFileSync(join(actualDir, name));
      } catch (error) {
        throw new Error(`无法读取预发布产物 ${name}：${errorMessage(error)}`);
      }
      if (!actual.equals(readFileSync(join(tempDir, name)))) throw new Error(`预发布产物 ${name} 与重新生成结果不一致`);
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function queryRemote(tool: 'gh' | 'npm', selector: string, cwd: string): SpawnSyncReturns<string> {
  const options: SpawnSyncOptionsWithStringEncoding = { cwd, encoding: 'utf8', timeout: 30_000, windowsHide: true };
  const github = tool === 'gh';
  if (process.platform !== 'win32') {
    return spawnSync(tool, github ? ['release', 'view', selector] : ['view', selector, 'version'], options);
  }
  if (!/^[a-z0-9@._/-]+$/u.test(selector)) throw new Error('远端查询参数不合法');
  const command = github ? 'gh release view %RELEASE_QUERY%' : 'npm view %RELEASE_QUERY% version';
  return spawnSync('cmd.exe', ['/d', '/v:off', '/s', '/c', command], {
    ...options,
    env: { ...process.env, RELEASE_QUERY: selector, NoDefaultCurrentDirectoryInExePath: '1' },
  });
}

function verifyGithub(tag: string, cwd: string): void {
  assertRemoteTagsInSync(cwd, tag);
  const result = queryRemote('gh', tag, cwd);
  if (result.status === 0) throw new Error(`GitHub Release ${tag} 已存在`);
  if (result.error || result.status !== 1 || result.stdout.trim() || result.stderr.trim() !== 'release not found') {
    throw new Error(`无法确认 GitHub Release ${tag} 状态（退出码 ${exitStatus(result)}），按失败关闭处理`);
  }
}

function npmView(spec: string, cwd: string): string | null {
  const result = queryRemote('npm', spec, cwd);
  if (!result.error && result.status === 0) {
    const version = result.stdout.trim();
    if (parseStableTag(`v${version}`) === null) throw new Error(`npm ${spec} 返回异常版本`);
    return version;
  }
  if (!result.error && result.status === 1 && !result.stdout.trim()) {
    const codes = [...result.stderr.matchAll(/^npm (?:error|ERR!) code (\S+)\s*$/gmu)];
    if (codes.length === 1 && codes[0][1] === 'E404') return null;
  }
  throw new Error(`无法确认 npm ${spec} 状态（退出码 ${exitStatus(result)}），按失败关闭处理`);
}

function verifyNpm(packageName: string, prev: string, version: string, cwd: string): string {
  const previous = prev === '-' ? null : parseStableTag(prev);
  if (prev !== '-' && previous === null) throw new Error(`无法解析上一版本 tag：${prev}`);
  const expectedLatest = previous?.version ?? null;
  const latest = npmView(`${packageName}@latest`, cwd);
  if (latest !== expectedLatest) throw new Error(`npm latest 为 ${latest ?? '-'}，与上一版本 ${prev} 不一致`);
  const target = npmView(`${packageName}@${version}`, cwd);
  if (target === version) throw new Error(`npm 目标版本 ${packageName}@${version} 已发布`);
  if (target !== null) throw new Error(`npm 查询 ${packageName}@${version} 返回异常版本`);
  return latest ?? '-';
}

function preflightRelease(prevArg: string, shaArg: string, version: string, outputDirArg: string, tarballArg: string): void {
  const cwd = process.cwd();
  if (prevArg !== '-') requireStableReleaseTag(prevArg);
  const tag = `v${version}`;
  requireStableReleaseTag(tag);
  if (!FULL_SHA.test(shaArg)) throw new Error('提交 sha 必须是 40 或 64 位十六进制完整哈希');
  if (outputDirArg.trim() === '') throw new Error('输出目录不能为空');
  if (tarballArg.trim() === '') throw new Error('tarball 路径不能为空');
  const target = gitText(cwd, ['rev-parse', '--verify', `${shaArg}^{commit}`]).trim();
  if (target !== shaArg) throw new Error('提交 sha 与实际提交不一致');
  if (tagTarget(tag) !== null) throw new Error(`本地已存在发布 tag ${tag}`);
  const plan = planRelease('latest', target, 'workflow_dispatch', 'true');
  if (plan.prev !== prevArg) throw new Error(`上一版本 tag ${prevArg} 与计划 ${plan.prev} 不一致`);
  if (plan.action !== 'release' || plan.commitCount === 0) throw new Error(`当前范围没有可发布的提交：${plan.reason}`);
  if (plan.version !== version || plan.tag !== tag) {
    throw new Error(`目标版本 ${version}（${tag}）与计划版本 ${plan.version}（${plan.tag}）不一致`);
  }
  const range = prevArg === '-' ? target : `refs/tags/${prevArg}..${target}`;
  const hashes = gitText(cwd, ['rev-list', '--first-parent', range, '--']).trim().split(/\r?\n/u);
  if (hashes.length !== plan.commitCount || hashes.some((hash) => !FULL_SHA.test(hash))) throw new Error('实际提交范围与发布计划不一致');
  const expected = { cwd, version, prev: prevArg, sha: target, hashes };
  verifyEngineeringChangelog(outputDirArg, expected);
  const packageName = readRootPackageName(cwd);
  verifyTarball(resolve(cwd, tarballArg), packageName, version);
  verifyArtifactFiles(outputDirArg, expected);
  verifyGithub(tag, cwd);
  const npmLatest = verifyNpm(packageName, prevArg, version, cwd);
  console.log(
    [
      `prev=${prevArg}`,
      `version=${version}`,
      `tag=${tag}`,
      `sha=${target}`,
      `package=${packageName}@${version}`,
      `commits=${hashes.length}`,
      'github_tag=absent',
      'github_release=absent',
      `npm_latest=${npmLatest}`,
      'npm_target=absent',
      'preflight=ok',
    ].join('\n'),
  );
}

function main(argv: readonly string[]): void {
  const [mode, ...rest] = argv;
  if (mode === 'tag' && rest.length === 2) {
    ensureTag(rest[0], rest[1]);
    return;
  }
  if (mode === 'release' && rest.length >= 3) {
    upsertRelease(rest[0], rest[1], rest.slice(2));
    return;
  }
  if (mode === 'plan' && rest.length === 4) {
    if (rest[0] === 'latest' && rest[2] === 'workflow_dispatch') assertRemoteTagsInSync(process.cwd());
    const plan = planRelease(rest[0], rest[1], rest[2], rest[3]);
    console.log(
      [
        `prev=${plan.prev}`,
        `version=${plan.version}`,
        `tag=${plan.tag}`,
        `action=${plan.action}`,
        `commit_count=${plan.commitCount}`,
        `breaking=${plan.breaking}`,
        `has_feature=${plan.hasFeature}`,
        `has_user_visible=${plan.hasUserVisible}`,
        `reason=${plan.reason}`,
      ].join('\n'),
    );
    return;
  }
  if (mode === 'preflight' && rest.length === 5) {
    preflightRelease(rest[0], rest[1], rest[2], rest[3], rest[4]);
    return;
  }
  console.error(USAGE);
  process.exitCode = 2;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${errorMessage(error)}`);
    process.exitCode = 1;
  }
}
