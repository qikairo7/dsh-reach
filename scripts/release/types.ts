import type { RecoveryAction } from '../release-recovery.ts';

export type ReleasePlanAction = 'skip' | 'release' | 'dry-run';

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
