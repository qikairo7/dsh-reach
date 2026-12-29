import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseStableTag } from '../release-notes.ts';
import { defaultRunner, errorMessage, exitStatus, isPlainObject, runSyncOrThrow } from './process.ts';

export const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
export const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;

export function requireStableReleaseTag(tag: string): void {
  if (parseStableTag(tag) === null) throw new Error(`发布标签必须是合法的稳定版本 vX.Y.Z：${tag}`);
}

export function requireGitText(cwd: string, args: readonly string[]): string {
  const result = defaultRunner('git', args, { cwd });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args[0] ?? ''} 执行失败（退出码 ${exitStatus(result)}）`);
  }
  return result.stdout;
}

export function readPackageManifest(cwd: string, tag?: string): { name: string; version: string } {
  let parsed: unknown;
  try {
    const source =
      tag === undefined ? readFileSync(join(cwd, 'package.json'), 'utf8') : requireGitText(cwd, ['show', `refs/tags/${tag}:package.json`]);
    parsed = JSON.parse(source);
  } catch (error) {
    throw new Error(`无法读取 package.json：${errorMessage(error)}`);
  }
  if (!isPlainObject(parsed) || typeof parsed.name !== 'string' || typeof parsed.version !== 'string') {
    throw new Error('package.json 缺少合法的 name 或 version');
  }
  if (parsed.name.length > 214 || !PACKAGE_NAME_PATTERN.test(parsed.name)) throw new Error('package.json 包名不合法');
  return { name: parsed.name, version: parsed.version };
}

export function assertCompleteHistory(cwd: string): void {
  const result = defaultRunner('git', ['rev-parse', '--is-shallow-repository'], { cwd });
  if (result.status !== 0) throw new Error(`git rev-parse --is-shallow-repository 失败（退出码 ${exitStatus(result)}）`);
  if (result.stdout.trim() === 'true') throw new Error('当前仓库是浅克隆，缺少完整历史，拒绝正式发布');
  if (result.stdout.trim() !== 'false') throw new Error('无法确认仓库历史是否完整');
}

export function originExists(cwd: string): boolean {
  const result = defaultRunner('git', ['remote', 'get-url', 'origin'], { cwd });
  return result.status === 0 && result.stdout.trim() !== '';
}

export function peelCommitish(cwd: string, objectish: string): string | null {
  const result = defaultRunner('git', ['rev-parse', '--verify', '--quiet', `${objectish}^{commit}`], { cwd });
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
  const result = defaultRunner('git', ['ls-remote', '--tags', 'origin'], { cwd, timeoutMs: 30_000 });
  if (result.error || result.status !== 0) throw new Error(`无法读取 origin 标签（退出码 ${exitStatus(result)}）`);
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

export function assertRemoteTagsInSync(cwd: string, targetTag?: string): void {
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

export function isAncestor(cwd: string, ancestor: string, descendant: string): boolean {
  const result = defaultRunner('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd });
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new Error(`git merge-base --is-ancestor ${ancestor} ${descendant} 失败（退出码 ${exitStatus(result)}）`);
}

export function tagTarget(tag: string, cwd = process.cwd()): string | null {
  const result = defaultRunner('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { cwd });
  return result.status === 0 && result.stdout.trim() !== '' ? result.stdout.trim() : null;
}

export function remoteTagTarget(tag: string, cwd = process.cwd()): string | null {
  if (!originExists(cwd)) return tagTarget(tag, cwd);
  const { commits, objectShas } = remoteTagMap(cwd);
  const remoteCommit = commits.get(tag);
  if (remoteCommit !== undefined) return remoteCommit;
  if (objectShas.has(tag)) throw new Error(`远端 tag ${tag} 存在但无法解析目标 commit`);
  return tagTarget(tag, cwd);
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
      if (tagTarget(tag, cwd) !== target) runSyncOrThrow('git', ['tag', tag, target], cwd);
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
