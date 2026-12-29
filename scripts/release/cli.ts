import { parseStableTag } from '../release-notes.ts';
import { ensureTag, peelCommitish, readPackageManifest } from './git.ts';
import { upsertRelease } from './github.ts';
import { verifyNpmIdentity } from './npm.ts';
import {
  assertPackageVersionWithinBounds,
  checkPublishedVersionBaseline,
  latestTag,
  planRelease,
  prepareReleaseVersion,
  previousStableTagBefore,
} from './planning.ts';
import { preflightRelease } from './preflight.ts';

const SCRIPT_PATH = 'scripts/publish-release.ts';
const USAGE = [
  `usage: node ${SCRIPT_PATH} tag <tag> <sha>`,
  `       node ${SCRIPT_PATH} release <tag> <notes-file> <asset>...`,
  `       node ${SCRIPT_PATH} check-baseline`,
  `       node ${SCRIPT_PATH} prepare-version <version>`,
  `       node ${SCRIPT_PATH} plan <latest|tag|-> <sha> <schedule|workflow_dispatch|push> <publish:true|false> [verify_only:true|false]`,
  `       node ${SCRIPT_PATH} preflight <prevTag|-> <sha> <version> <outputDir> <tarball>`,
  `       node ${SCRIPT_PATH} auth-check`,
].join('\n');

export async function main(argv: readonly string[]): Promise<void> {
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
  if (mode === 'check-baseline' && rest.length === 0) {
    const tag = checkPublishedVersionBaseline(process.cwd());
    console.log(`正式版本基线一致：${tag}`);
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
    const tagged = plan.prev === '-' ? undefined : readPackageManifest(process.cwd(), plan.prev);
    if (tagged && tagged.name !== manifest.name) throw new Error(`package.json 包名与 ${plan.prev} 不一致`);
    assertPackageVersionWithinBounds(manifest.version, plan.prev, plan.version, tagged?.version);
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
