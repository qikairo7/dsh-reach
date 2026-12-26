export type RecoveryAction = 'publish-npm-then-github' | 'resume-github-only' | 'already-published';

export function recoveryAction(npmExists: boolean, matches: boolean, githubComplete: boolean): RecoveryAction | 'conflict' {
  if (!npmExists) return 'publish-npm-then-github';
  if (!matches) return 'conflict';
  return githubComplete ? 'already-published' : 'resume-github-only';
}

export function githubReady(hasTag: boolean, exists: boolean, draft: boolean, prerelease: boolean, missingAssets: number): boolean {
  return hasTag && exists && !draft && !prerelease && missingAssets === 0;
}
