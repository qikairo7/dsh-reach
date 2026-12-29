import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { marked } from 'marked';
import semver from 'semver';

import { analyzeRange, hasFeature, hasUserVisible, parseStableTag, plannedPackageVersion } from '../release-notes.ts';
import { assertCompleteHistory, isAncestor, peelCommitish, readPackageManifest, requireGitText, requireStableReleaseTag } from './git.ts';
import { errorMessage } from './process.ts';
import type { ReleasePlan, ReleasePlanAction } from './types.ts';

function latestStableTag(cwd: string, sha: string, accept: (version: semver.SemVer) => boolean): string {
  const output = requireGitText(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/tags/v*']).trim();
  let best: string | null = null;
  let bestVersion: string | null = null;
  for (const tag of output === '' ? [] : output.split(/\r?\n/u)) {
    const parsed = parseStableTag(tag);
    if (parsed === null || !accept(parsed)) continue;
    if (!isAncestor(cwd, tag, sha)) continue;
    if (bestVersion === null || semver.gt(parsed.version, bestVersion)) {
      best = tag;
      bestVersion = parsed.version;
    }
  }
  return best ?? '-';
}

export function latestTag(cwd: string, sha: string): string {
  assertCompleteHistory(cwd);
  return latestStableTag(cwd, sha, () => true);
}

export function assertPublishedVersionSync(cwd: string, tag: string): void {
  const parsed = parseStableTag(tag);
  if (parsed === null) throw new Error(`已发布标签不是合法稳定版本：${tag}`);
  const version = parsed.version;
  const manifest = readPackageManifest(cwd);
  if (manifest.version !== version) throw new Error(`${tag} 的 package.json version ${manifest.version} 与正式标签 ${tag} 不一致`);
  let changelog: string;
  try {
    changelog = readFileSync(join(cwd, 'CHANGELOG.md'), 'utf8');
  } catch (error) {
    throw new Error(`无法读取 CHANGELOG.md：${errorMessage(error)}`);
  }
  const stableHeading = marked
    .lexer(changelog)
    .find((token) => token.type === 'heading' && token.depth === 2 && parseStableTag(token.text.split(/\s+/u)[0]) !== null);
  if (stableHeading?.type !== 'heading') throw new Error(`${tag} 的 CHANGELOG.md 缺少首个稳定版本标题`);
  const headingVersion = stableHeading.text.split(/\s+/u)[0]?.slice(1) ?? '';
  if (headingVersion !== version) throw new Error(`${tag} 的 CHANGELOG.md 首个稳定标题为 ${stableHeading.text}，与正式标签 ${tag} 不一致`);
}

export function checkPublishedVersionBaseline(cwd: string): string {
  const tag = latestTag(cwd, 'HEAD');
  if (tag === '-') throw new Error('没有从 HEAD 可达的稳定版本标签，无法核对正式清单、标签与 CHANGELOG.md');
  assertPublishedVersionSync(cwd, tag);
  return tag;
}

export function assertPackageVersionWithinBounds(
  packageVersion: string,
  latestStableTag: string,
  plannedVersion: string,
  taggedSourceVersion?: string,
): void {
  const actual = semver.parse(packageVersion);
  const planned = semver.parse(plannedVersion);
  if (actual === null) throw new Error(`package.json version 不是合法版本：${packageVersion}`);
  if (planned === null) throw new Error(`计划版本不合法：${plannedVersion}`);
  if (semver.gt(actual, planned)) throw new Error(`package.json version ${packageVersion} 高于计划版本 ${plannedVersion}`);
  if (latestStableTag !== '-') {
    const latest = parseStableTag(latestStableTag);
    if (latest === null) throw new Error(`最近稳定 tag 不合法：${latestStableTag}`);
    if (semver.lt(actual, latest) && packageVersion !== taggedSourceVersion) {
      throw new Error(`package.json version ${packageVersion} 低于最近稳定 tag ${latestStableTag}`);
    }
  }
}

export function commitsInRange(prevTag: string, sha: string, cwd: string): string[] {
  const range = prevTag === '-' ? sha : `refs/tags/${prevTag}..${sha}`;
  const output = requireGitText(cwd, ['rev-list', '--first-parent', range, '--']).trim();
  return output === '' ? [] : output.split(/\r?\n/u);
}

export function previousStableTagBefore(cwd: string, tag: string, sha: string): string {
  const targetVersion = parseStableTag(tag);
  if (targetVersion === null) throw new Error(`非法目标 tag：${tag}`);
  return latestStableTag(cwd, sha, (version) => semver.lt(version, targetVersion.version));
}

function tagTargetOrNull(cwd: string, sha: string): string | null {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(sha)) return null;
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

export function prepareReleaseVersion(version: string, cwd = process.cwd()): void {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version) || !semver.valid(version)) throw new Error(`非法的发布版本号：${version}`);
  const readmes = (['README.md', 'README.en.md'] as const).map((fileName) => ({
    fileName,
    content: readFileSync(join(cwd, fileName), 'utf8'),
  }));
  const versionLine = /(?:当前版本[:：]|Current version:)\s*v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/u;
  const declared = readmes.map(({ content }) => versionLine.test(content));
  if (declared.some(Boolean) && !declared.every(Boolean)) throw new Error('中英文 README 的开发版本声明必须一致');
  const manifestPath = join(cwd, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  manifest.version = version;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  for (const { fileName, content } of readmes) {
    if (!versionLine.test(content)) continue;
    writeFileSync(
      join(cwd, fileName),
      content.replace(versionLine, (line) => (line.startsWith('当前版本') ? `当前版本：v${version}` : `Current version: v${version}`)),
      'utf8',
    );
  }
}
