#!/usr/bin/env node

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

import { main } from './release/cli.ts';
import { errorMessage, redactForCli } from './release/process.ts';

export type {
  CommandResult,
  CommandRunner,
  CommandRunnerOptions,
  GitHubReleaseState,
  NpmIdentityOptions,
  PreflightOptions,
  PreflightResult,
  ReleasePlan,
  ReleasePlanAction,
  ReleaseRecoveryDecision,
  ReleaseRecoveryExpected,
  ReleaseRecoveryState,
  TarballMatchOptions,
} from './release/types.ts';
export { ensureTag, remoteTagTarget, tagTarget } from './release/git.ts';
export { buildNpmRunnerArgs, verifyNpmIdentity } from './release/npm.ts';
export { upsertRelease } from './release/github.ts';
export {
  assertPackageVersionWithinBounds,
  assertPublishedVersionSync,
  checkPublishedVersionBaseline,
  latestTag,
  planRelease,
  prepareReleaseVersion,
} from './release/planning.ts';
export { evaluateReleaseRecovery, expectedReleaseAssets, planRecovery } from './release/recovery.ts';
export {
  fetchNpmTarballViaHttp,
  fetchPublishedNpmTarball,
  verifyPublishedTarballMatches,
  verifyTarballContentsMatch,
} from './release/tarball.ts';
export { preflightRelease } from './release/preflight.ts';

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`::error::${redactForCli(errorMessage(error))}`);
    process.exitCode = 1;
  });
}
