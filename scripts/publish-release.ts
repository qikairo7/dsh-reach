#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';

import { analyzeRange, hasFeature, hasUserVisible, parseStableTag, plannedPackageVersion } from './release-notes.ts';
import { repositoryReadmeVersionProblems } from './check-standards.ts';

const NPM_REGISTRY = 'https://registry.npmjs.org';
const NPM_METADATA_IGNORED_FIELDS = new Set([
  '_from',
  '_id',
  '_integrity',
  '_nodeVersion',
  '_npmUser',
  '_resolved',
  '_where',
  '_shasum',
  'gitHead',
  'npmCommand',
]);
const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const MANIFEST_LIMIT = 1024 * 1024;
const MAX_TARBALL_BYTES = 100 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const NPM_COMMAND = 'npm';
const NODE_COMMAND = 'node';
const SCRIPT_PATH = 'scripts/publish-release.ts';
const USAGE = [
  `usage: ${NODE_COMMAND} ${SCRIPT_PATH} tag <tag> <sha>`,
  `       ${NODE_COMMAND} ${SCRIPT_PATH} release <tag> <notes-file> <asset>...`,
  `       ${NODE_COMMAND} ${SCRIPT_PATH} prepare-version <version>`,
  `       ${NODE_COMMAND} ${SCRIPT_PATH} plan <latest|tag|-> <sha> <schedule|workflow_dispatch|push> <publish:true|false> [verify_only:true|false]`,
  `       ${NODE_COMMAND} ${SCRIPT_PATH} preflight <prevTag|-> <sha> <version> <outputDir> <tarball>`,
  `       ${NODE_COMMAND} ${SCRIPT_PATH} auth-check`,
].join('\n');
const RELEASE_NOTES_CLI = join(dirname(fileURLToPath(import.meta.url)), 'release-notes.ts');
const PREFLIGHT_ARTIFACTS = ['engineering-changelog.json', 'engineering-changelog.md', 'release-notes.md'];

type ReleasePlanAction = 'skip' | 'release' | 'dry-run';
type RecoveryAction = 'publish-npm-then-github' | 'resume-github-only' | 'already-published';

export interface ReleasePlan {
  prev: string;
  version: string;
  tag: string;
  action: ReleasePlanAction;
  commitCount: number;
  breaking: boolean;
  hasFeature: boolean;
  hasUserVisible: boolean;
  reason: string;
}

export interface GitHubReleaseState {
  exists: boolean;
  draft?: boolean;
  prerelease?: boolean;
  assetNames?: readonly string[];
}

export interface ReleaseRecoveryState {
  sha: string;
  tagSha: string | null;
  githubRelease: GitHubReleaseState;
  npmVersionExists: boolean;
  npmTarballMatchesLocal: boolean | null;
  npmLatest?: string | null;
}

export interface ReleaseRecoveryExpected {
  sha: string;
  tag?: string;
  version?: string;
  packageName?: string;
  requiredAssets?: readonly string[];
  requirePublishInput?: boolean;
  publishInput?: unknown;
}

export interface ReleaseRecoveryDecision {
  action: RecoveryAction;
  publishNpm: boolean;
  tagAndRelease: boolean;
  missingReleaseAssets: string[];
  githubReleaseNeedsUpdate: boolean;
}

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: unknown;
}

export interface CommandRunnerOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  input?: string;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: CommandRunnerOptions,
) => CommandResult | Promise<CommandResult>;

export interface NpmIdentityOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  runner?: CommandRunner;
}

export interface TarballMatchOptions {
  cwd?: string;
  packageName?: string;
  version?: string;
  env?: NodeJS.ProcessEnv;
  downloadPublished?: (targetPath: string) => void;
}

export interface PreflightOptions {
  cwd?: string;
  runner?: CommandRunner;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  verifyAuth?: boolean;
}

export interface PreflightResult {
  prev: string;
  version: string;
  tag: string;
  sha: string;
  package: string;
  commits: number;
  recovery: ReleaseRecoveryDecision;
  recoveryAction: RecoveryAction;
  publishNpm: boolean;
  tagAndRelease: boolean;
  githubTag: 'present' | 'absent';
  githubRelease: 'present' | 'absent';
  npmTarget: 'present' | 'absent';
}

interface ExpectedArtifacts {
  cwd: string;
  version: string;
  prev: string;
  sha: string;
  hashes: string[];
}

interface GitHubReleaseApi {
  exists: boolean;
  draft?: boolean;
  prerelease?: boolean;
  assetNames: string[];
}

const defaultRunner: CommandRunner = (command, args, options = {}) => {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd ?? process.cwd(),
    env: options.env,
    input: options.input,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 30_000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(result.error === undefined ? {} : { error: result.error }),
  };
};

function runSync(command: string, args: readonly string[], options: CommandRunnerOptions = {}): CommandResult {
  return defaultRunner(command, args, options) as CommandResult;
}

async function runMaybeAsync(
  runner: CommandRunner,
  command: string,
  args: readonly string[],
  options: CommandRunnerOptions = {},
): Promise<CommandResult> {
  return runner(command, args, options);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errnoCode(error: Error | undefined): string | undefined {
  if (error === undefined || !('code' in error)) return undefined;
  const code: unknown = error.code;
  return typeof code === 'string' ? code : undefined;
}

function exitStatus(result: Pick<CommandResult, 'status' | 'error'> & { signal?: string | null }): string {
  if (typeof result.status === 'number') return String(result.status);
  if (result.signal) return `signal ${result.signal}`;
  return 'unknown';
}

function redactSecrets(text: string, secrets: readonly string[]): string {
  let output = text;
  const ordered = [...new Set(secrets.filter((secret) => secret.trim().length > 0))].sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    output = output.split(secret).join('[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) output = output.split(encoded).join('[REDACTED]');
  }
  return output
    .replace(/(https?:\/\/[^:/\s]+:)[^@\s/]+(@)/giu, '$1[REDACTED]$2')
    .replace(/\b(?:npm_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{16,})\b/gu, '[REDACTED]');
}

function redactForCli(text: string): string {
  return redactSecrets(text, [
    process.env.NODE_AUTH_TOKEN ?? '',
    process.env.NPM_TOKEN ?? '',
    process.env.GH_TOKEN ?? '',
    process.env.GITHUB_TOKEN ?? '',
  ]);
}

function requireGitText(cwd: string, args: readonly string[]): string {
  const result = runSync('git', args, { cwd });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args[0] ?? ''} 执行失败（退出码 ${exitStatus(result)}）`);
  }
  return result.stdout;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireStableReleaseTag(tag: string): void {
  if (parseStableTag(tag) === null) throw new Error(`发布标签必须是合法的稳定版本 vX.Y.Z：${tag}`);
}

function assertCompleteHistory(cwd: string): void {
  const result = runSync('git', ['rev-parse', '--is-shallow-repository'], { cwd });
  if (result.status !== 0) throw new Error(`git rev-parse --is-shallow-repository 失败（退出码 ${exitStatus(result)}）`);
  if (result.stdout.trim() === 'true') throw new Error('当前仓库是浅克隆，缺少完整历史，拒绝正式发布');
  if (result.stdout.trim() !== 'false') throw new Error('无法确认仓库历史是否完整');
}

function originExists(cwd: string): boolean {
  const result = runSync('git', ['remote', 'get-url', 'origin'], { cwd });
  return result.status === 0 && result.stdout.trim() !== '';
}

function peelCommitish(cwd: string, objectish: string): string | null {
  const result = runSync('git', ['rev-parse', '--verify', '--quiet', `${objectish}^{commit}`], { cwd });
  return result.status === 0 && result.stdout.trim() !== '' ? result.stdout.trim() : null;
}

function localStableTags(cwd: string): Map<string, string> {
  const output = requireGitText(cwd, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(*objectname)', 'refs/tags']);
  const tags = new Map<string, string>();
  for (const line of output.split(/\r?\n/u)) {
    if (line === '') continue;
    const [ref, objectSha, peeledSha] = line.split('\0');
    if (ref === undefined || !ref.startsWith('refs/tags/')) continue;
    const tag = ref.slice('refs/tags/'.length);
    if (parseStableTag(tag) === null) continue;
    const commitSha = peeledSha !== undefined && peeledSha !== '' ? peeledSha : objectSha;
    if (commitSha === undefined || commitSha === '') continue;
    tags.set(tag, commitSha);
  }
  return tags;
}

function remoteTagMap(cwd: string): { commits: Map<string, string>; objectShas: Map<string, string> } {
  const result = runSync('git', ['ls-remote', '--tags', 'origin'], { cwd, timeoutMs: 30_000 });
  if (result.error || result.status !== 0) {
    throw new Error(`无法读取 origin 标签（退出码 ${exitStatus(result)}）`);
  }
  const direct = new Map<string, string>();
  const peeled = new Map<string, string>();
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (line === '') continue;
    const match = /^(\S+)\trefs\/tags\/([^^]+)(\^\{\})?$/u.exec(line);
    if (match === null || !FULL_SHA.test(match[1] ?? '')) throw new Error('无法读取 origin 标签，返回格式异常');
    const sha = match[1] ?? '';
    const tag = match[2] ?? '';
    if (match[3] !== undefined) peeled.set(tag, sha);
    else direct.set(tag, sha);
  }
  const commits = new Map<string, string>();
  for (const tag of direct.keys()) {
    const target = peeled.get(tag) ?? direct.get(tag);
    if (target !== undefined) commits.set(tag, target);
  }
  return { commits, objectShas: direct };
}

function remoteStableTags(cwd: string): Map<string, string> {
  const { commits } = remoteTagMap(cwd);
  const tags = new Map<string, string>();
  for (const [tag, sha] of commits) {
    if (parseStableTag(tag) !== null) tags.set(tag, sha);
  }
  return tags;
}

function assertRemoteTagsInSync(cwd: string, targetTag?: string): void {
  if (!originExists(cwd)) {
    if (targetTag !== undefined) throw new Error('无法读取 origin 标签，未找到 origin');
    return;
  }
  const local = localStableTags(cwd);
  const remote = remoteStableTags(cwd);
  const problems: string[] = [];
  for (const [tag, sha] of remote) {
    if (tag === targetTag) continue;
    const localSha = local.get(tag);
    if (localSha === undefined) problems.push(`本地缺少 ${tag}`);
    else if (localSha !== sha) problems.push(`${tag} 本地目标 ${localSha} 与 origin 目标 ${sha} 不同`);
  }
  for (const [tag, sha] of local) {
    if (tag === targetTag) continue;
    if (!remote.has(tag)) problems.push(`origin 缺少 ${tag}（本地指向 ${sha}）`);
  }
  if (problems.length > 0) {
    throw new Error(`本地与 origin 稳定标签不一致：${problems.join('；')}。请执行 git fetch --tags origin 后再发版`);
  }
}

function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  const result = runSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd });
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new Error(`git merge-base --is-ancestor ${ancestor} ${descendant} 失败（退出码 ${exitStatus(result)}）`);
}

export function tagTarget(tag: string, cwd = process.cwd()): string | null {
  const result = runSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { cwd });
  return result.status === 0 && result.stdout.trim() !== '' ? result.stdout.trim() : null;
}

export function remoteTagTarget(tag: string, cwd = process.cwd()): string | null {
  if (!originExists(cwd)) return tagTarget(tag, cwd);
  const { commits, objectShas } = remoteTagMap(cwd);
  const remoteCommit = commits.get(tag);
  if (remoteCommit !== undefined) return remoteCommit;
  if (objectShas.has(tag)) throw new Error(`远端 tag ${tag} 存在但无法解析目标 commit`);
  const localTarget = tagTarget(tag, cwd);
  return localTarget !== null && !originExists(cwd) ? localTarget : null;
}

export function ensureTag(tag: string, sha: string): boolean {
  requireStableReleaseTag(tag);
  if (!FULL_SHA.test(sha)) throw new Error('提交 sha 必须是完整哈希');
  const cwd = process.cwd();
  assertCompleteHistory(cwd);
  const target = peelCommitish(cwd, `${sha}^{commit}`);
  if (target === null) throw new Error(`本地找不到提交 ${sha}`);
  if (originExists(cwd)) {
    const remoteTarget = remoteTagTarget(tag, cwd);
    if (remoteTarget !== null) {
      if (remoteTarget !== target) throw new Error(`远端 tag ${tag} 指向 ${remoteTarget}，不是目标提交 ${target}，拒绝改 tag`);
      const localTarget = tagTarget(tag, cwd);
      if (localTarget !== target) {
        runSyncOrThrow('git', ['tag', tag, target], cwd);
      }
      console.log(`远端 tag ${tag} 已指向 ${target}`);
      return false;
    }
  }
  const localTarget = tagTarget(tag, cwd);
  if (localTarget !== null && localTarget !== target) {
    throw new Error(`本地 tag ${tag} 指向 ${localTarget}，与目标提交 ${target} 不一致，拒绝改 tag`);
  }
  if (localTarget === null) runSyncOrThrow('git', ['tag', tag, target], cwd);
  if (originExists(cwd)) runSyncOrThrow('git', ['push', 'origin', `refs/tags/${tag}:refs/tags/${tag}`], cwd);
  console.log(`tag ${tag} 就绪于 ${target}`);
  return true;
}

function runSyncOrThrow(command: string, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): string {
  const result = runSync(command, args, { cwd, ...(env === undefined ? {} : { env }) });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} ${args[0] ?? ''} 执行失败（退出码 ${exitStatus(result)}）`);
  }
  return result.stdout;
}

interface ReleaseSummary {
  exists: boolean;
  draft: boolean;
  assetNames: string[];
}

function queryReleaseSummary(runner: CommandRunner, tag: string, cwd: string, env?: NodeJS.ProcessEnv): ReleaseSummary {
  const result = runSyncWithRunner(runner, 'gh', ['release', 'view', tag, '--json', 'tagName,isDraft,assets'], {
    cwd,
    ...(env === undefined ? {} : { env }),
  });
  if (result.status !== 0) {
    const stderr = result.stderr.toLowerCase();
    if (result.status === 1 && stderr.includes('not found')) return { exists: false, draft: false, assetNames: [] };
    throw new Error(`查询 GitHub Release ${tag} 失败（退出码 ${exitStatus(result)}），拒绝在状态未知时继续发布`);
  }
  const raw: unknown = JSON.parse(result.stdout);
  if (!isPlainObject(raw)) throw new Error(`GitHub Release ${tag} 查询结果格式异常`);
  const assetNames = Array.isArray(raw.assets)
    ? raw.assets
        .map((asset) => (isPlainObject(asset) && typeof asset.name === 'string' ? asset.name : null))
        .filter((name): name is string => name !== null)
    : [];
  return { exists: true, draft: raw.isDraft === true, assetNames };
}

function runSyncWithRunner(runner: CommandRunner, command: string, args: readonly string[], options: CommandRunnerOptions): CommandResult {
  const result = runner(command, args, options);
  if (result instanceof Promise) throw new Error('upsertRelease 需要同步 CommandRunner');
  return result;
}

function runGhStep(runner: CommandRunner, args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): void {
  const result = runSyncWithRunner(runner, 'gh', args, { cwd, ...(env === undefined ? {} : { env }) });
  if (result.error || result.status !== 0) {
    throw new Error(`gh ${args.join(' ')} 执行失败（退出码 ${exitStatus(result)}）：${redactForCli(result.stderr).slice(0, 300)}`);
  }
}

export function upsertRelease(
  tag: string,
  notesFile: string,
  assets: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; runner?: CommandRunner } = {},
): boolean {
  requireStableReleaseTag(tag);
  if (assets.length === 0) throw new Error('GitHub Release 至少需要一个资产文件');
  for (const asset of assets) {
    if (!existsSync(asset)) throw new Error(`Release 资产不存在：${asset}`);
  }
  const cwd = options.cwd ?? process.cwd();
  const runner = options.runner ?? defaultRunner;
  const initial = queryReleaseSummary(runner, tag, cwd, options.env);
  if (!initial.exists) {
    runGhStep(runner, ['release', 'create', tag, '--draft', '--verify-tag', '--title', tag, '--notes-file', notesFile], cwd, options.env);
    runGhStep(runner, ['release', 'upload', tag, ...assets, '--clobber'], cwd, options.env);
    runGhStep(runner, ['release', 'edit', tag, '--draft=false', '--prerelease=false'], cwd, options.env);
    console.log(`release ${tag} 草稿资产就绪并已公开`);
    return true;
  }

  if (initial.draft) {
    runGhStep(runner, ['release', 'upload', tag, ...assets, '--clobber'], cwd, options.env);
    runGhStep(
      runner,
      ['release', 'edit', tag, '--title', tag, '--notes-file', notesFile, '--draft=false', '--prerelease=false'],
      cwd,
      options.env,
    );
    console.log(`release ${tag} 草稿已补齐资产并公开`);
    return false;
  }

  const present = new Set(initial.assetNames);
  const missing = assets.filter((asset) => !present.has(basename(asset)));
  if (missing.length > 0) {
    runGhStep(runner, ['release', 'upload', tag, ...missing], cwd, options.env);
  }
  runGhStep(runner, ['release', 'edit', tag, '--title', tag, '--notes-file', notesFile], cwd, options.env);
  console.log(`release ${tag} 已公开版本仅补齐缺失资产（保留已有不可变资产）`);
  return false;
}

export function latestTag(cwd: string, sha: string): string {
  assertCompleteHistory(cwd);
  const output = requireGitText(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/tags/v*']).trim();
  let best: string | null = null;
  let bestVersion: string | null = null;
  for (const tag of output === '' ? [] : output.split(/\r?\n/u)) {
    const parsed = parseStableTag(tag);
    if (parsed === null) continue;
    if (!isAncestor(cwd, tag, sha)) continue;
    if (bestVersion === null || semver.gt(parsed.version, bestVersion)) {
      best = tag;
      bestVersion = parsed.version;
    }
  }
  return best ?? '-';
}

export function assertPackageVersionWithinBounds(packageVersion: string, latestStableTag: string, plannedVersion: string): void {
  const actual = semver.parse(packageVersion);
  const planned = semver.parse(plannedVersion);
  if (actual === null) throw new Error(`package.json version 不是合法版本：${packageVersion}`);
  if (planned === null) throw new Error(`计划版本不合法：${plannedVersion}`);
  if (semver.gt(actual, planned)) {
    throw new Error(`package.json version ${packageVersion} 高于计划版本 ${plannedVersion}`);
  }
  if (latestStableTag !== '-') {
    const latest = parseStableTag(latestStableTag);
    if (latest === null) throw new Error(`最近稳定 tag 不合法：${latestStableTag}`);
    if (semver.lt(actual, latest)) {
      throw new Error(`package.json version ${packageVersion} 低于最近稳定 tag ${latestStableTag}`);
    }
  }
}

function readPackageManifest(cwd: string): { name: string; version: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  } catch (error) {
    throw new Error(`无法读取 package.json：${errorMessage(error)}`);
  }
  if (!isPlainObject(parsed) || typeof parsed.name !== 'string' || typeof parsed.version !== 'string') {
    throw new Error('package.json 缺少合法的 name 或 version');
  }
  if (parsed.name.length > 214 || !PACKAGE_NAME_PATTERN.test(parsed.name)) throw new Error('package.json 包名不合法');
  return { name: parsed.name, version: parsed.version };
}

function commitsInRange(prevTag: string, sha: string, cwd: string): string[] {
  const range = prevTag === '-' ? sha : `refs/tags/${prevTag}..${sha}`;
  const output = requireGitText(cwd, ['rev-list', '--first-parent', range, '--']).trim();
  return output === '' ? [] : output.split(/\r?\n/u);
}

function previousStableTagBefore(cwd: string, tag: string, sha: string): string {
  const targetVersion = parseStableTag(tag);
  if (targetVersion === null) throw new Error(`非法目标 tag：${tag}`);
  const output = requireGitText(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/tags/v*']).trim();
  let best: string | null = null;
  let bestVersion: string | null = null;
  for (const candidate of output === '' ? [] : output.split(/\r?\n/u)) {
    const parsed = parseStableTag(candidate);
    if (parsed === null || semver.gte(parsed.version, targetVersion.version)) continue;
    if (!isAncestor(cwd, candidate, sha)) continue;
    if (bestVersion === null || semver.gt(parsed.version, bestVersion)) {
      best = candidate;
      bestVersion = parsed.version;
    }
  }
  return best ?? '-';
}

function planReleaseInternal(prevArg: string, sha: string, eventName: string, publishInput: unknown, cwd: string): ReleasePlan {
  if (eventName === 'schedule' || String(publishInput) === 'true') assertCompleteHistory(cwd);
  const targetCommit = peelCommitish(cwd, `${sha}^{commit}`);
  if (targetCommit === null) throw new Error(`提交 ${sha} 在本地不存在`);
  if (prevArg !== 'latest' && prevArg !== '-') requireStableReleaseTag(prevArg);
  const basePrev = prevArg === 'latest' ? latestTag(cwd, targetCommit) : prevArg;
  const targetTag = prevArg === 'latest' ? tagTargetOrNull(cwd, targetCommit) : null;
  let version: string;
  let notesPrev: string;
  let commitCount: number;
  let breaking: boolean;
  let feature: boolean;
  let visible: boolean;
  const taggedVersion: string | null = (targetTag === null ? null : parseStableTag(targetTag)?.version) ?? null;
  const baseVersion: string | null = (basePrev === '-' ? null : parseStableTag(basePrev)?.version) ?? null;
  if (targetTag !== null && taggedVersion !== null && (baseVersion === null || semver.gte(taggedVersion, baseVersion))) {
    notesPrev = previousStableTagBefore(cwd, targetTag, targetCommit);
    version = taggedVersion;
    const range = analyzeRange(notesPrev, targetCommit, cwd);
    commitCount = range.commitCount;
    breaking = range.breaking;
    feature = hasFeature(range.buckets);
    visible = hasUserVisible(range.buckets, breaking);
  } else {
    const range = analyzeRange(basePrev, targetCommit, cwd);
    notesPrev = basePrev;
    version = plannedPackageVersion(basePrev, range);
    commitCount = range.commitCount;
    breaking = range.breaking;
    feature = hasFeature(range.buckets);
    visible = hasUserVisible(range.buckets, breaking);
  }
  let action: ReleasePlanAction;
  let reason: string;
  if (commitCount === 0 && targetTag === null) {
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
  return {
    prev: notesPrev,
    version,
    tag: `v${version}`,
    action,
    commitCount,
    breaking,
    hasFeature: feature,
    hasUserVisible: visible,
    reason,
  };
}

function tagTargetOrNull(cwd: string, sha: string): string | null {
  if (!FULL_SHA.test(sha)) return null;
  const output = requireGitText(cwd, ['tag', '--points-at', sha]).trim();
  if (output === '') return null;
  const stable = output
    .split(/\r?\n/u)
    .map((tag) => ({ tag, parsed: parseStableTag(tag) }))
    .filter((entry): entry is { tag: string; parsed: NonNullable<ReturnType<typeof parseStableTag>> } => entry.parsed !== null)
    .sort((a, b) => semver.rcompare(a.parsed, b.parsed));
  return stable[0]?.tag ?? null;
}

export function planRelease(prevArg: string, sha: string, eventName: string, publishInput: unknown, cwd = process.cwd()): ReleasePlan {
  return planReleaseInternal(prevArg, sha, eventName, publishInput, cwd);
}

export function prepareReleaseVersion(version: string, cwd = process.cwd()): void {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version) || !semver.valid(version)) {
    throw new Error(`非法的发布版本号：${version}`);
  }
  const manifestPath = join(cwd, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  manifest.version = version;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const updateReadme = (fileName: string, pattern: RegExp, label: string): void => {
    const filePath = join(cwd, fileName);
    const content = readFileSync(filePath, 'utf8');
    if (!pattern.test(content)) throw new Error(`${fileName} 未声明当前版本行`);
    writeFileSync(filePath, content.replace(pattern, `${label}v${version}`), 'utf8');
  };
  updateReadme('README.md', /当前版本[:：]\s*v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/u, '当前版本：');
  updateReadme('README.en.md', /Current version:\s*v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/u, 'Current version: ');

  const problems = repositoryReadmeVersionProblems(cwd);
  if (problems.length > 0) throw new Error(`发布版本同步后校验失败：${problems.join('；')}`);
}

export function expectedReleaseAssets(packageName: string, version: string): string[] {
  const match = /^(?:@([^/]+)\/)?([^/]+)$/u.exec(packageName);
  if (match === null || match[2] === undefined) throw new Error(`包名不合法：${packageName}`);
  const tarballName = match[1] === undefined ? `${match[2]}-${version}.tgz` : `${match[1]}-${match[2]}-${version}.tgz`;
  return [tarballName, 'SHA256SUMS', 'engineering-changelog.json', 'engineering-changelog.md'];
}

export function evaluateReleaseRecovery(state: ReleaseRecoveryState, expected: ReleaseRecoveryExpected): ReleaseRecoveryDecision {
  if (!FULL_SHA.test(expected.sha) || !FULL_SHA.test(state.sha)) {
    throw new Error('恢复判定要求完整的 40 或 64 位提交 SHA');
  }
  if (state.sha !== expected.sha) {
    throw new Error(`发布提交 ${expected.sha} 与当前状态提交 ${state.sha} 不一致`);
  }
  if (state.tagSha !== null) {
    if (!FULL_SHA.test(state.tagSha)) throw new Error('远端 tag SHA 格式非法');
    if (state.tagSha !== expected.sha) {
      throw new Error(`远端 tag 已存在但指向 ${state.tagSha}，与目标提交 ${expected.sha} 不同，拒绝移动 tag`);
    }
  }
  if (expected.version !== undefined) {
    const versionTag = `v${expected.version}`;
    requireStableReleaseTag(versionTag);
    if (expected.tag !== undefined && expected.tag !== versionTag) {
      throw new Error(`tag ${expected.tag} 与版本 ${expected.version} 不一致`);
    }
  }
  if (expected.requirePublishInput === true && String(expected.publishInput) !== 'true') {
    throw new Error('本次为非发布输入（publish != true），拒绝执行发布恢复动作');
  }

  const release = state.githubRelease;
  const missingReleaseAssets = release.exists ? missingAssets(release, expected) : [];
  const githubComplete =
    state.tagSha !== null && release.exists && release.draft !== true && release.prerelease !== true && missingReleaseAssets.length === 0;

  if (!state.npmVersionExists) {
    return {
      action: 'publish-npm-then-github',
      publishNpm: true,
      tagAndRelease: state.tagSha === null || !githubComplete,
      missingReleaseAssets,
      githubReleaseNeedsUpdate: true,
    };
  }

  if (state.npmTarballMatchesLocal !== true) {
    throw new Error('npm 目标版本已存在，但其 tarball 与本地构建产物不一致或无法确认一致，拒绝跳过或覆盖 npm');
  }

  if (githubComplete) {
    return {
      action: 'already-published',
      publishNpm: false,
      tagAndRelease: false,
      missingReleaseAssets: [],
      githubReleaseNeedsUpdate: false,
    };
  }

  return {
    action: 'resume-github-only',
    publishNpm: false,
    tagAndRelease: true,
    missingReleaseAssets,
    githubReleaseNeedsUpdate: true,
  };
}

function missingAssets(release: GitHubReleaseState, expected: ReleaseRecoveryExpected): string[] {
  const required =
    expected.requiredAssets ??
    (expected.version === undefined ? [] : expectedReleaseAssets(expected.packageName ?? '@qikairo7/dsh-reach', expected.version));
  const present = new Set(release.assetNames ?? []);
  return required.filter((asset) => !present.has(asset));
}

export const planRecovery = evaluateReleaseRecovery;

function resolveNpmInvocation(): { command: string; argsPrefix: string[] } {
  const execPath = process.env.npm_execpath;
  if (execPath !== undefined && execPath.endsWith('.js') && existsSync(execPath)) {
    return { command: process.execPath, argsPrefix: [execPath] };
  }
  const bundled = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (existsSync(bundled)) return { command: process.execPath, argsPrefix: [bundled] };
  if (process.platform === 'win32') return { command: 'npm.cmd', argsPrefix: [] };
  return { command: NPM_COMMAND, argsPrefix: [] };
}

export function buildNpmRunnerArgs(args: readonly string[]): { command: string; args: string[] } {
  const invocation = resolveNpmInvocation();
  return { command: invocation.command, args: [...invocation.argsPrefix, ...args] };
}

function tokenValues(env: NodeJS.ProcessEnv): string[] {
  return [env.NODE_AUTH_TOKEN ?? '', env.NPM_TOKEN ?? ''].filter((token) => token.length > 0);
}

function npmEnvForAuth(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const token = env.NODE_AUTH_TOKEN || env.NPM_TOKEN || '';
  if (token !== '') {
    next.NODE_AUTH_TOKEN = token;
    next.NPM_TOKEN = token;
  }
  return next;
}

export async function verifyNpmIdentity(optionsOrRunner: NpmIdentityOptions | CommandRunner = {}): Promise<{ username: string }> {
  const options: NpmIdentityOptions = typeof optionsOrRunner === 'function' ? { runner: optionsOrRunner } : optionsOrRunner;
  const env = options.env ?? process.env;
  const runner = options.runner ?? defaultRunner;
  const secrets = tokenValues(env);
  const invocation = buildNpmRunnerArgs(['whoami', `--registry=${NPM_REGISTRY}`]);
  const result = await runMaybeAsync(runner, invocation.command, invocation.args, {
    cwd: options.cwd ?? process.cwd(),
    env: npmEnvForAuth(env),
    timeoutMs: 30_000,
  });
  const output = `${result.stdout}\n${result.stderr}`;
  const rawClean = redactSecrets(output, secrets);
  const statusCodeMatch = /\b(?:E401|E403|401|403)\b/u.exec(output);
  if (result.error !== undefined || result.status !== 0 || statusCodeMatch !== null) {
    const statusText = result.status === null ? 'unknown' : String(result.status);
    const reason = statusCodeMatch !== null ? `凭据无效或无发布权限（${statusCodeMatch[0]}）` : 'npm whoami 失败';
    const detail = rawClean.replace(/\s+/gu, ' ').trim().slice(0, 300);
    throw new Error(`npm 凭据预检未通过：${reason}（退出码 ${statusText}）${detail === '' ? '' : `：${detail}`}`);
  }
  const username = result.stdout.trim();
  if (username === '' || /\s/u.test(username)) {
    throw new Error('npm whoami 返回了空用户名或异常输出，按失败关闭处理');
  }
  return { username: redactSecrets(username, secrets) };
}

function isInsideDir(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

function assertSafeArchiveEntries(listOutput: string): void {
  for (const rawLine of listOutput.split(/\r?\n/u)) {
    const entry = rawLine.trim();
    if (entry === '') continue;
    if (entry.startsWith('/') || /^[A-Za-z]:/u.test(entry) || entry.includes('\\') || entry.includes('\0')) {
      throw new Error(`tarball 含有非法路径条目：${entry}`);
    }
    const segments = entry.replace(/\/$/u, '').split('/');
    if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) {
      throw new Error(`tarball 含有目录穿越或异常条目：${entry}`);
    }
  }
}

function collectRegularFiles(dir: string, baseDir = dir, output = new Map<string, string>()): Map<string, string> {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isSymbolicLink()) throw new Error(`解包目录不允许符号链接：${full}`);
    if (stat.isDirectory()) {
      collectRegularFiles(full, baseDir, output);
    } else if (stat.isFile()) {
      const rel = relative(baseDir, full).split(sep).join('/');
      if (!rel.startsWith('package/')) throw new Error(`tarball 包含 package/ 之外的文件：${rel}`);
      output.set(rel, full);
    } else {
      throw new Error(`tarball 包含不支持的文件类型：${full}`);
    }
  }
  return output;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function packageJsonEquivalent(localBuf: Buffer, publishedBuf: Buffer): boolean {
  if (localBuf.equals(publishedBuf)) return true;
  try {
    const localJson: unknown = JSON.parse(localBuf.toString('utf8'));
    const publishedJson: unknown = JSON.parse(publishedBuf.toString('utf8'));
    if (!isPlainObject(localJson) || !isPlainObject(publishedJson)) return false;
    const strip = (record: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(Object.entries(record).filter(([key]) => !NPM_METADATA_IGNORED_FIELDS.has(key)));
    return stableJson(strip(localJson)) === stableJson(strip(publishedJson));
  } catch {
    return false;
  }
}

function extractTarball(tarballPath: string, label: string): Map<string, Buffer> {
  const stat = statSync(tarballPath);
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_TARBALL_BYTES) {
    throw new Error(`${label} tarball 大小不合法：${stat.size}`);
  }
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-tar-verify-'));
  try {
    const list = spawnSync('tar', ['-tzf', tarballPath], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    if (list.error || list.status !== 0) throw new Error(`无法列出 ${label} tarball 内容`);
    assertSafeArchiveEntries(list.stdout);
    const extract = spawnSync('tar', ['-xzf', tarballPath, '-C', tempDir, '--no-same-owner', '--no-same-permissions'], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    if (extract.error || extract.status !== 0) throw new Error(`无法解包 ${label} tarball`);
    const files = collectRegularFiles(tempDir);
    const buffers = new Map<string, Buffer>();
    let totalBytes = 0;
    for (const [name, filePath] of files) {
      const full = resolve(filePath);
      if (!isInsideDir(resolve(tempDir), full)) throw new Error(`${label} tarball 解包路径越界`);
      const content = readFileSync(full);
      totalBytes += content.byteLength;
      if (totalBytes > MAX_ARCHIVE_BYTES) throw new Error(`${label} tarball 解压后超过大小上限`);
      buffers.set(name, content);
    }
    if (!buffers.has('package/package.json')) throw new Error(`${label} tarball 缺少 package/package.json`);
    return buffers;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export function compareTarballBuffers(localBuffer: Buffer, publishedBuffer: Buffer): void {
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-tar-buf-'));
  try {
    const localPath = join(tempDir, 'local.tgz');
    const publishedPath = join(tempDir, 'published.tgz');
    writeFileSync(localPath, localBuffer);
    writeFileSync(publishedPath, publishedBuffer);
    verifyTarballContentsMatch(localPath, publishedPath);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

export function verifyTarballContentsMatch(
  localTarballPath: string,
  publishedTarballPath: string,
  options: { label?: string } = {},
): { comparedFiles: number } {
  const label = options.label ?? 'npm';
  const localFiles = extractTarball(localTarballPath, '本地');
  const publishedFiles = extractTarball(publishedTarballPath, label);
  const localKeys = [...localFiles.keys()].sort();
  const publishedKeys = [...publishedFiles.keys()].sort();
  const localSet = new Set(localKeys);
  const publishedSet = new Set(publishedKeys);
  const onlyLocal = localKeys.filter((key) => !publishedSet.has(key));
  const onlyPublished = publishedKeys.filter((key) => !localSet.has(key));
  if (onlyLocal.length > 0 || onlyPublished.length > 0) {
    const details = [...onlyLocal.map((key) => `仅本地有 ${key}`), ...onlyPublished.map((key) => `仅 ${label} 有 ${key}`)];
    throw new Error(`本地 tarball 与 npm 已发布 tarball 文件列表不一致：${details.slice(0, 10).join('；')}`);
  }
  for (const key of localKeys) {
    const localContent = localFiles.get(key);
    const publishedContent = publishedFiles.get(key);
    if (localContent === undefined || publishedContent === undefined) continue;
    if (localContent.equals(publishedContent)) continue;
    if (key === 'package/package.json' && packageJsonEquivalent(localContent, publishedContent)) continue;
    throw new Error(`本地 tarball 与 npm 已发布 tarball 文件内容不一致：${key}`);
  }
  return { comparedFiles: localKeys.length };
}

function expectedTarballBaseName(packageName: string, version: string): string {
  const base = packageName.includes('/') ? packageName.slice(packageName.indexOf('/') + 1) : packageName;
  return `${base}-${version}.tgz`;
}

function publishedTarballUrl(packageName: string, version: string): string {
  if (!PACKAGE_NAME_PATTERN.test(packageName) || parseStableTag(`v${version}`) === null) {
    throw new Error(`非法的包名或版本，拒绝构造 npm tarball URL：${packageName}@${version}`);
  }
  return `${NPM_REGISTRY}/${packageName}/-/${expectedTarballBaseName(packageName, version)}`;
}

function downloadPublishedTarball(packageName: string, version: string, targetDir: string, cwd: string, env: NodeJS.ProcessEnv): string {
  const url = publishedTarballUrl(packageName, version);
  const invocation = buildNpmRunnerArgs(['pack', url, '--pack-destination', targetDir, '--registry', NPM_REGISTRY, '--ignore-scripts']);
  const result = runSync(invocation.command, invocation.args, { cwd, env, timeoutMs: 60_000 });
  if (result.error || result.status !== 0) {
    throw new Error(`无法从 npm 拉取 ${packageName}@${version} tarball（退出码 ${exitStatus(result)}）`);
  }
  const produced = result.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.tgz'))
    .pop();
  if (produced === undefined) throw new Error('npm pack 未返回 tarball 文件名');
  const producedPath = join(targetDir, produced);
  const targetPath = join(targetDir, 'published.tgz');
  if (resolve(producedPath) !== resolve(targetPath)) renameSync(producedPath, targetPath);
  return targetPath;
}

export function fetchPublishedNpmTarball(packageName: string, version: string, fetchImpl: typeof fetch): Promise<Buffer> {
  const url = publishedTarballUrl(packageName, version);
  return (async () => {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    if (response.status !== 200) throw new Error(`npm tarball 下载返回 HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_TARBALL_BYTES) throw new Error('npm tarball 大小超出允许范围');
    return buffer;
  })();
}

export async function fetchNpmTarballViaHttp(
  packageName: string,
  version: string,
  targetPath: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const buffer = await fetchPublishedNpmTarball(packageName, version, fetchImpl);
  writeFileSync(targetPath, buffer);
}

export async function verifyPublishedTarballMatches(
  packageName: string,
  version: string,
  localTarballPath: string,
  options: TarballMatchOptions & { fetchImpl?: typeof fetch } = {},
): Promise<{ comparedFiles: number }> {
  const cwd = options.cwd ?? process.cwd();
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-npm-fetch-'));
  try {
    const targetPath = join(tempDir, 'published.tgz');
    if (options.downloadPublished !== undefined) {
      options.downloadPublished(targetPath);
    } else if (options.fetchImpl !== undefined) {
      await fetchNpmTarballViaHttp(packageName, version, targetPath, options.fetchImpl);
    } else {
      downloadPublishedTarball(packageName, version, tempDir, cwd, options.env ?? process.env);
    }
    return verifyTarballContentsMatch(localTarballPath, targetPath, { label: 'npm' });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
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
  if (result.error || result.status !== 0 || result.stdout.length === 0) {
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

function verifyTarball(tarballPath: string, expectedName: string, version: string): void {
  const manifest = readTarballManifest(tarballPath);
  if (manifest.name !== expectedName) {
    throw new Error(`tarball 包名 ${String(manifest.name)} 与 package.json 的 ${expectedName} 不一致`);
  }
  if (manifest.version !== version) {
    throw new Error(`tarball 版本 ${String(manifest.version ?? '(缺失)')} 与目标版本 ${version} 不一致`);
  }
}

function verifyEngineeringChangelog(outputDir: string, expected: ExpectedArtifacts): void {
  const file = join(resolve(expected.cwd, outputDir), 'engineering-changelog.json');
  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`无法读取或解析 engineering-changelog.json：${errorMessage(error)}`);
  }
  if (!isPlainObject(payload)) throw new Error('engineering-changelog.json 顶层必须是对象');
  if (payload.version !== expected.version) {
    throw new Error(`engineering-changelog.json version ${String(payload.version)} 与目标版本 ${expected.version} 不一致`);
  }
  if (payload.prev !== expected.prev) {
    throw new Error(`engineering-changelog.json prev ${String(payload.prev)} 与 ${expected.prev} 不一致`);
  }
  if (typeof payload.sha !== 'string' || !FULL_SHA.test(payload.sha) || payload.sha !== expected.sha) {
    throw new Error('engineering-changelog.json sha 与实际提交不一致');
  }
  if (!Array.isArray(payload.commits)) throw new Error('engineering-changelog.json commits 必须是数组');
  if (payload.commits.length !== expected.hashes.length) throw new Error('engineering-changelog.json commits 数量与实际范围不一致');
  for (const [index, entry] of payload.commits.entries()) {
    if (!isPlainObject(entry) || entry.hash !== expected.hashes[index]) {
      throw new Error(`engineering-changelog.json commits[${index}].hash 与实际范围不一致`);
    }
    if (typeof entry.breaking !== 'boolean') throw new Error(`engineering-changelog.json commits[${index}].breaking 必须是布尔值`);
  }
}

function verifyArtifactFiles(outputDir: string, expected: ExpectedArtifacts): void {
  const tempDir = mkdtempSync(join(tmpdir(), 'release-preflight-'));
  try {
    const result = spawnSync(process.execPath, [RELEASE_NOTES_CLI, 'generate', expected.prev, expected.sha, expected.version, tempDir], {
      cwd: expected.cwd,
      stdio: 'ignore',
      windowsHide: true,
    });
    if (result.error || result.status !== 0) throw new Error(`无法重新生成预发布产物（退出码 ${result.status ?? 'unknown'}）`);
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

async function fetchGitHubTagCommitSha(repository: string, tag: string, token: string, fetchImpl: typeof fetch): Promise<string | null> {
  const api = 'https://api.github.com';
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dsh-reach-publish-release',
  };
  if (token !== '') headers.Authorization = `Bearer ${token}`;
  const getJson = async (url: string): Promise<unknown | null> => {
    const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (response.status === 404) return null;
    if (response.status !== 200) throw new Error(`GitHub API 查询失败（HTTP ${response.status}）`);
    return response.json();
  };
  const refRaw = await getJson(`${api}/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`);
  if (refRaw === null) return null;
  if (!isPlainObject(refRaw) || !isPlainObject(refRaw.object)) throw new Error('GitHub tag ref 响应格式异常');
  const objectSha = refRaw.object.sha;
  const objectType = refRaw.object.type;
  if (typeof objectSha !== 'string' || !FULL_SHA.test(objectSha)) throw new Error('GitHub tag object SHA 格式异常');
  if (objectType === 'commit') return objectSha;
  if (objectType !== 'tag') throw new Error(`GitHub tag 指向不支持的对象类型 ${String(objectType)}`);
  const tagRaw = await getJson(`${api}/repos/${repository}/git/tags/${objectSha}`);
  if (!isPlainObject(tagRaw) || !isPlainObject(tagRaw.object) || typeof tagRaw.object.sha !== 'string') {
    throw new Error('GitHub 附注 tag 响应格式异常');
  }
  return tagRaw.object.sha;
}

async function fetchGitHubReleaseState(repository: string, tag: string, token: string, fetchImpl: typeof fetch): Promise<GitHubReleaseApi> {
  const url = `https://api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dsh-reach-publish-release',
  };
  if (token !== '') headers.Authorization = `Bearer ${token}`;
  const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (response.status === 404) return { exists: false, assetNames: [] };
  if (response.status !== 200) throw new Error(`查询 GitHub Release ${tag} 失败（HTTP ${response.status}），按失败关闭处理`);
  const raw: unknown = await response.json();
  if (!isPlainObject(raw)) throw new Error('GitHub Release 响应格式异常');
  const draft = raw.draft === true;
  const prerelease = raw.prerelease === true;
  const publishedAt = raw.published_at;
  const assetNames = Array.isArray(raw.assets)
    ? raw.assets
        .map((asset) => (isPlainObject(asset) && asset.state === 'uploaded' && typeof asset.name === 'string' ? asset.name : null))
        .filter((name): name is string => name !== null)
    : [];
  return {
    exists: publishedAt !== null && publishedAt !== undefined && publishedAt !== '',
    draft,
    prerelease,
    assetNames,
  };
}

async function fetchNpmTargetVersion(packageName: string, version: string, fetchImpl: typeof fetch): Promise<boolean> {
  const response = await fetchImpl(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/${encodeURIComponent(version)}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return false;
  if (response.status !== 200) {
    throw new Error(`无法确认 npm ${packageName}@${version} 状态（HTTP ${response.status}），按失败关闭处理`);
  }
  const raw: unknown = await response.json();
  if (!isPlainObject(raw) || raw.version !== version) {
    throw new Error(`npm 查询 ${packageName}@${version} 返回异常版本信息`);
  }
  return true;
}

export async function preflightRelease(
  prevArg: string,
  shaArg: string,
  version: string,
  outputDirArg: string,
  tarballArg: string,
  options: PreflightOptions = {},
): Promise<PreflightResult> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  if (prevArg !== '-') requireStableReleaseTag(prevArg);
  const tag = `v${version}`;
  requireStableReleaseTag(tag);
  if (!FULL_SHA.test(shaArg)) throw new Error('提交 sha 必须是 40 或 64 位十六进制完整哈希');
  if (outputDirArg.trim() === '') throw new Error('输出目录不能为空');
  if (tarballArg.trim() === '') throw new Error('tarball 路径不能为空');

  const target = peelCommitish(cwd, `${shaArg}^{commit}`);
  if (target !== shaArg) throw new Error('提交 sha 与实际提交不一致');
  assertCompleteHistory(cwd);

  const localTag = tagTarget(tag, cwd);
  if (localTag !== null && localTag !== target) {
    throw new Error(`本地 tag ${tag} 指向 ${localTag}，与目标提交 ${target} 不一致，拒绝继续`);
  }

  const plan = planReleaseInternal('latest', target, 'workflow_dispatch', 'true', cwd);
  if (plan.prev !== prevArg) {
    throw new Error(`上一版本 tag ${prevArg} 与计划 ${plan.prev} 不一致`);
  }
  if (plan.version !== version || plan.tag !== tag) {
    throw new Error(`目标版本 ${version}（${tag}）与计划版本 ${plan.version}（${plan.tag}）不一致`);
  }
  const hashes = commitsInRange(prevArg, target, cwd);
  if (hashes.some((hash) => !FULL_SHA.test(hash))) throw new Error('提交范围包含非法 commit hash');
  if (plan.commitCount !== hashes.length) {
    throw new Error(`提交数量 ${hashes.length} 与计划 commitCount ${plan.commitCount} 不一致`);
  }

  const expectedArtifacts: ExpectedArtifacts = { cwd, version, prev: prevArg, sha: target, hashes };
  verifyEngineeringChangelog(outputDirArg, expectedArtifacts);
  verifyArtifactFiles(outputDirArg, expectedArtifacts);

  const packageName = readPackageManifest(cwd).name;
  const localTarballPath = resolve(cwd, tarballArg);
  verifyTarball(localTarballPath, packageName, version);

  if (originExists(cwd)) assertRemoteTagsInSync(cwd, tag);

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const repository = env.GITHUB_REPOSITORY || 'qikairo7/dsh-reach';
  const token = env.GH_TOKEN || env.GITHUB_TOKEN || '';

  let tagSha: string | null;
  let releaseInfo: GitHubReleaseApi;
  let npmVersionExists: boolean;
  let githubTagLabel: 'present' | 'absent';
  let npmTargetLabel: 'present' | 'absent';

  if (options.fetchImpl !== undefined) {
    tagSha = await fetchGitHubTagCommitSha(repository, tag, token, fetchImpl);
    releaseInfo = await fetchGitHubReleaseState(repository, tag, token, fetchImpl);
    npmVersionExists = await fetchNpmTargetVersion(packageName, version, fetchImpl);
    githubTagLabel = tagSha === null ? 'absent' : 'present';
    npmTargetLabel = npmVersionExists ? 'present' : 'absent';
  } else {
    const runner = options.runner ?? defaultRunner;
    if (originExists(cwd)) {
      tagSha = await remoteTagCommitSha(runner, tag, cwd, env);
    } else {
      tagSha = localTag;
    }
    githubTagLabel = tagSha === null ? 'absent' : 'present';
    releaseInfo = await queryGithubReleaseCli(runner, tag, cwd, env);
    npmVersionExists = await queryNpmVersionCli(runner, packageName, version, cwd, env);
    npmTargetLabel = npmVersionExists ? 'present' : 'absent';
  }

  if (tagSha !== null && tagSha !== target) {
    throw new Error(`远端 tag ${tag} 已存在但指向 ${tagSha}，与目标提交 ${target} 不同，拒绝继续`);
  }

  let npmTarballMatchesLocal: boolean | null = null;
  if (npmVersionExists) {
    try {
      await verifyPublishedTarballMatches(packageName, version, localTarballPath, {
        cwd,
        packageName,
        version,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      });
      npmTarballMatchesLocal = true;
    } catch (error) {
      throw new Error(`npm 目标版本内容与本地 tarball 比对失败：${errorMessage(error)}`);
    }
  }

  const recovery = evaluateReleaseRecovery(
    {
      sha: target,
      tagSha,
      githubRelease: releaseInfo,
      npmVersionExists,
      npmTarballMatchesLocal,
    },
    {
      sha: target,
      tag,
      version,
      packageName,
      requiredAssets: expectedReleaseAssets(packageName, version),
    },
  );

  if (options.verifyAuth === true && recovery.publishNpm) {
    await verifyNpmIdentity({ env, cwd, ...(options.runner === undefined ? {} : { runner: options.runner }) });
  }

  return {
    prev: prevArg,
    version,
    tag,
    sha: target,
    package: `${packageName}@${version}`,
    commits: hashes.length,
    recovery,
    recoveryAction: recovery.action,
    publishNpm: recovery.publishNpm,
    tagAndRelease: recovery.tagAndRelease,
    githubTag: githubTagLabel,
    githubRelease: releaseInfo.exists ? 'present' : 'absent',
    npmTarget: npmTargetLabel,
  };
}

async function remoteTagCommitSha(runner: CommandRunner, tag: string, cwd: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const result = await runMaybeAsync(runner, 'git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`], {
    cwd,
    env,
    timeoutMs: 30_000,
  });
  if (result.error || result.status !== 0) throw new Error(`无法读取远端 tag ${tag}（退出码 ${exitStatus(result)}）`);
  let direct: string | null = null;
  let peeled: string | null = null;
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (line.trim() === '') continue;
    const match = /^(\S+)\trefs\/tags\/(.+?)(\^\{\})?$/u.exec(line.trim());
    if (match === null || match[2] !== tag) continue;
    const sha = match[1] ?? '';
    if (!FULL_SHA.test(sha)) throw new Error(`远端 tag ${tag} 返回异常 SHA`);
    if (match[3] !== undefined) peeled = sha;
    else direct = sha;
  }
  return peeled ?? direct;
}

async function queryGithubReleaseCli(runner: CommandRunner, tag: string, cwd: string, env: NodeJS.ProcessEnv): Promise<GitHubReleaseApi> {
  const result = await runMaybeAsync(runner, 'gh', ['release', 'view', tag, '--json', 'tagName,isDraft,isPrerelease,assets'], {
    cwd,
    env,
    timeoutMs: 30_000,
  });
  if (result.status === 0) {
    const raw: unknown = JSON.parse(result.stdout);
    const record = isPlainObject(raw) ? raw : {};
    const assets = Array.isArray(record.assets)
      ? record.assets
          .map((asset) => (isPlainObject(asset) && typeof asset.name === 'string' ? asset.name : null))
          .filter((name): name is string => name !== null)
      : [];
    return {
      exists: true,
      draft: record.isDraft === true,
      prerelease: record.isPrerelease === true,
      assetNames: assets,
    };
  }
  const stderr = result.stderr.toLowerCase();
  if (result.status === 1 && (stderr.includes('release not found') || stderr.includes('not found'))) {
    return { exists: false, assetNames: [] };
  }
  throw new Error(`无法确认 GitHub Release ${tag} 状态（退出码 ${exitStatus(result)}），按失败关闭处理`);
}

async function queryNpmVersionCli(
  runner: CommandRunner,
  packageName: string,
  version: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const invocation = buildNpmRunnerArgs(['view', `${packageName}@${version}`, 'version', '--json', `--registry=${NPM_REGISTRY}`]);
  const result = await runMaybeAsync(runner, invocation.command, invocation.args, {
    cwd,
    env: npmEnvForAuth(env),
    timeoutMs: 30_000,
  });
  if (result.status === 0) {
    const value: unknown = JSON.parse(result.stdout);
    if (value === version) return true;
    if (Array.isArray(value) && value.length === 0) return false;
    throw new Error(`npm 查询 ${packageName}@${version} 返回异常结果`);
  }
  const stderr = result.stderr;
  if (/E404|\b404\b/u.test(stderr)) return false;
  throw new Error(
    `无法确认 npm ${packageName}@${version} 状态（退出码 ${exitStatus(result)}）：${redactSecrets(stderr, tokenValues(env)).slice(0, 200)}`,
  );
}

async function main(argv: readonly string[]): Promise<void> {
  const [mode, ...rest] = argv;
  if (mode === 'tag' && rest.length === 2 && rest[0] !== undefined && rest[1] !== undefined) {
    ensureTag(rest[0], rest[1]);
    return;
  }
  if (mode === 'release' && rest.length >= 3) {
    const [tag, notesFile, ...assets] = rest;
    if (tag === undefined || notesFile === undefined) throw new Error(USAGE);
    upsertRelease(tag, notesFile, assets);
    return;
  }
  if (mode === 'prepare-version' && rest.length === 1 && rest[0] !== undefined) {
    prepareReleaseVersion(rest[0]);
    return;
  }
  if (mode === 'plan' && (rest.length === 4 || rest.length === 5)) {
    const [prevArg, sha, eventName, publishInput, verifyOnly] = rest;
    if (!prevArg || !sha || !eventName || publishInput === undefined) throw new Error(USAGE);
    if (String(verifyOnly) === 'true') {
      const latest = latestTag(process.cwd(), 'HEAD');
      if (latest === '-') throw new Error('当前仓库没有任何稳定版本 tag，无法执行 verify_only');
      const parsed = parseStableTag(latest);
      if (parsed === null) throw new Error(`无法解析稳定版本 tag：${latest}`);
      const tagCommit = peelCommitish(process.cwd(), `refs/tags/${latest}^{commit}`);
      if (tagCommit === null) throw new Error(`无法解析 tag ${latest} 指向的提交`);
      console.log(
        [
          `prev=${previousStableTagBefore(process.cwd(), latest, tagCommit)}`,
          `version=${parsed.version}`,
          `tag=${latest}`,
          `sha=${tagCommit}`,
          'action=verify-only',
          'commit_count=0',
          'breaking=false',
          'has_feature=false',
          'has_user_visible=false',
          'reason=verify_only=true，直接核验最近已发布稳定版本',
        ].join('\n'),
      );
      return;
    }
    const plan = planRelease(prevArg, sha, eventName, publishInput);
    const manifest = readPackageManifest(process.cwd());
    assertPackageVersionWithinBounds(manifest.version, plan.prev, plan.version);
    const planTarget =
      plan.action === 'skip'
        ? (peelCommitish(process.cwd(), `refs/tags/${plan.tag}^{commit}`) ?? peelCommitish(process.cwd(), `${sha}^{commit}`) ?? sha)
        : (peelCommitish(process.cwd(), `${sha}^{commit}`) ?? sha);
    console.log(
      [
        `prev=${plan.prev}`,
        `version=${plan.version}`,
        `tag=${plan.tag}`,
        `sha=${planTarget}`,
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
  if (mode === 'auth-check' && rest.length === 0) {
    const identity = await verifyNpmIdentity({ env: process.env });
    console.log(`npm auth ok: ${identity.username}`);
    return;
  }
  if (mode === 'preflight' && rest.length === 5) {
    const [prevArg, shaArg, version, outputDirArg, tarballArg] = rest;
    if (!prevArg || !shaArg || !version || !outputDirArg || !tarballArg) throw new Error(USAGE);
    const result = await preflightRelease(prevArg, shaArg, version, outputDirArg, tarballArg, { env: process.env });
    console.log(
      [
        `prev=${result.prev}`,
        `version=${result.version}`,
        `tag=${result.tag}`,
        `sha=${result.sha}`,
        `package=${result.package}`,
        `commits=${result.commits}`,
        `recovery_action=${result.recoveryAction}`,
        `publish_npm=${String(result.publishNpm)}`,
        `tag_and_release=${String(result.tagAndRelease)}`,
        `github_tag=${result.githubTag}`,
        `github_release=${result.githubRelease}`,
        `npm_target=${result.npmTarget}`,
        'preflight=ok',
      ].join('\n'),
    );
    return;
  }
  console.error(USAGE);
  process.exitCode = 2;
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`::error::${redactForCli(errorMessage(error))}`);
    process.exitCode = 1;
  });
}
