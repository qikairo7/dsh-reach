import { githubReady, recoveryAction } from '../release-recovery.ts';
import { FULL_SHA, requireStableReleaseTag } from './git.ts';
import type { GitHubReleaseState, ReleaseRecoveryDecision, ReleaseRecoveryExpected, ReleaseRecoveryState } from './types.ts';

export function expectedReleaseAssets(packageName: string, version: string): string[] {
  const match = /^(?:@([^/]+)\/)?([^/]+)$/u.exec(packageName);
  if (match === null || match[2] === undefined) throw new Error(`包名不合法：${packageName}`);
  const tarballName = match[1] === undefined ? `${match[2]}-${version}.tgz` : `${match[1]}-${match[2]}-${version}.tgz`;
  return [tarballName, 'SHA256SUMS', 'engineering-changelog.json', 'engineering-changelog.md'];
}

function missingAssets(release: GitHubReleaseState, expected: ReleaseRecoveryExpected): string[] {
  const required =
    expected.requiredAssets ??
    (expected.version === undefined ? [] : expectedReleaseAssets(expected.packageName ?? '@qikairo7/dsh-reach', expected.version));
  const present = new Set(release.assetNames ?? []);
  return required.filter((asset) => !present.has(asset));
}

export function evaluateReleaseRecovery(state: ReleaseRecoveryState, expected: ReleaseRecoveryExpected): ReleaseRecoveryDecision {
  if (!FULL_SHA.test(expected.sha) || !FULL_SHA.test(state.sha)) throw new Error('恢复判定要求完整的 40 或 64 位提交 SHA');
  if (state.sha !== expected.sha) throw new Error(`发布提交 ${expected.sha} 与当前状态提交 ${state.sha} 不一致`);
  if (state.tagSha !== null) {
    if (!FULL_SHA.test(state.tagSha)) throw new Error('远端 tag SHA 格式非法');
    if (state.tagSha !== expected.sha) {
      throw new Error(`远端 tag 已存在但指向 ${state.tagSha}，与目标提交 ${expected.sha} 不同，拒绝移动 tag`);
    }
  }
  if (expected.version !== undefined) {
    const versionTag = `v${expected.version}`;
    requireStableReleaseTag(versionTag);
    if (expected.tag !== undefined && expected.tag !== versionTag) throw new Error(`tag ${expected.tag} 与版本 ${expected.version} 不一致`);
  }
  if (expected.requirePublishInput === true && String(expected.publishInput) !== 'true') {
    throw new Error('本次为非发布输入（publish != true），拒绝执行发布恢复动作');
  }
  const release = state.githubRelease;
  const missingReleaseAssets = release.exists ? missingAssets(release, expected) : [];
  const githubComplete = githubReady(
    state.tagSha !== null,
    release.exists,
    release.draft === true,
    release.prerelease === true,
    missingReleaseAssets.length,
  );
  const action = recoveryAction(state.npmVersionExists, state.npmTarballMatchesLocal === true, githubComplete);
  if (action === 'conflict') {
    throw new Error('npm 目标版本已存在，但其 tarball 与本地构建产物不一致或无法确认一致，拒绝跳过或覆盖 npm');
  }
  return {
    action,
    publishNpm: action === 'publish-npm-then-github',
    tagAndRelease: !githubComplete,
    missingReleaseAssets,
  };
}

export const planRecovery = evaluateReleaseRecovery;
