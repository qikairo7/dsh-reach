import { resolve } from 'node:path';

import { verifyPreflightArtifacts, verifyTarball } from './artifacts.ts';
import {
  assertCompleteHistory,
  assertRemoteTagsInSync,
  FULL_SHA,
  originExists,
  peelCommitish,
  readPackageManifest,
  requireStableReleaseTag,
  tagTarget,
} from './git.ts';
import { verifyNpmIdentity } from './npm.ts';
import { commitsInRange, planRelease } from './planning.ts';
import { defaultRunner, errorMessage } from './process.ts';
import { evaluateReleaseRecovery, expectedReleaseAssets } from './recovery.ts';
import {
  fetchGitHubReleaseState,
  fetchGitHubTagCommitSha,
  fetchNpmTargetVersion,
  queryGithubReleaseCli,
  queryNpmVersionCli,
  remoteTagCommitSha,
  type GitHubReleaseApi,
} from './remote.ts';
import { verifyPublishedTarballMatches } from './tarball.ts';
import type { PreflightOptions, PreflightResult } from './types.ts';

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

  const plan = planRelease('latest', target, 'workflow_dispatch', 'true', cwd);
  if (plan.prev !== prevArg) throw new Error(`上一版本 tag ${prevArg} 与计划 ${plan.prev} 不一致`);
  if (plan.version !== version || plan.tag !== tag) {
    throw new Error(`目标版本 ${version}（${tag}）与计划版本 ${plan.version}（${plan.tag}）不一致`);
  }
  const hashes = commitsInRange(prevArg, target, cwd);
  if (hashes.some((hash) => !FULL_SHA.test(hash))) throw new Error('提交范围包含非法 commit hash');
  if (plan.commitCount !== hashes.length) {
    throw new Error(`提交数量 ${hashes.length} 与计划 commitCount ${plan.commitCount} 不一致`);
  }

  const expectedArtifacts = { cwd, version, prev: prevArg, sha: target, hashes };
  verifyPreflightArtifacts(outputDirArg, expectedArtifacts);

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

  if (options.fetchImpl !== undefined) {
    tagSha = await fetchGitHubTagCommitSha(repository, tag, token, fetchImpl);
    releaseInfo = await fetchGitHubReleaseState(repository, tag, token, fetchImpl);
    npmVersionExists = await fetchNpmTargetVersion(packageName, version, fetchImpl);
  } else {
    const runner = options.runner ?? defaultRunner;
    if (originExists(cwd)) {
      tagSha = await remoteTagCommitSha(runner, tag, cwd, env);
    } else {
      tagSha = localTag;
    }
    releaseInfo = await queryGithubReleaseCli(runner, tag, cwd, env);
    npmVersionExists = await queryNpmVersionCli(runner, packageName, version, cwd, env);
  }

  if (tagSha !== null && tagSha !== target) {
    throw new Error(`远端 tag ${tag} 已存在但指向 ${tagSha}，与目标提交 ${target} 不同，拒绝继续`);
  }

  let npmTarballMatchesLocal: boolean | null = null;
  if (npmVersionExists) {
    try {
      await verifyPublishedTarballMatches(packageName, version, localTarballPath, {
        cwd,
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      });
      npmTarballMatchesLocal = true;
    } catch (error) {
      throw new Error(`npm 目标版本内容与本地 tarball 比对失败：${errorMessage(error)}`);
    }
  }

  const recovery = evaluateReleaseRecovery(
    { sha: target, tagSha, githubRelease: releaseInfo, npmVersionExists, npmTarballMatchesLocal },
    { sha: target, tag, version, packageName, requiredAssets: expectedReleaseAssets(packageName, version) },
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
    githubTag: tagSha === null ? 'absent' : 'present',
    githubRelease: releaseInfo.exists ? 'present' : 'absent',
    npmTarget: npmVersionExists ? 'present' : 'absent',
  };
}
