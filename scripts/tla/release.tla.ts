import { githubReady, recoveryAction } from '../release-recovery.ts';

type Npm = 'missing' | 'matches' | 'mismatch';
type Release = 'absent' | 'draft' | 'prerelease' | 'public';

let npm: Npm = 'missing';
let tag = false;
let release: Release = 'absent';
let missing = 1;
let attempts = -1;
let safe = true;
let npmOnce = true;
let finished = true;
let resumes = true;

export function observe(registry: Npm, hasTag: boolean, status: Release, missingAssets: 0 | 1 | 2) {
  if (attempts !== -1) return;
  attempts = 0;
  npm = registry;
  tag = hasTag;
  release = status;
  missing = missingAssets;
}

export function retry() {
  if (attempts < 0 || attempts >= 7) return;
  attempts += 1;
  const ready = githubReady(tag, release !== 'absent', release === 'draft', release === 'prerelease', missing);
  const action = recoveryAction(npm !== 'missing', npm === 'matches', ready);
  if (npm === 'mismatch') {
    if (action !== 'conflict') safe = false;
    return;
  }
  if (npm === 'missing') {
    if (action !== 'publish-npm-then-github') npmOnce = false;
    else npm = 'matches';
    return;
  }
  if (action === 'publish-npm-then-github') npmOnce = false;
  else if (tag && release === 'public' && missing === 0) {
    if (action !== 'already-published') finished = false;
  } else if (action !== 'resume-github-only') resumes = false;
  else if (!tag) tag = true;
  else if (release === 'absent') release = 'draft';
  else if (missing > 0) missing -= 1;
  else release = 'public';
}

export const refuseConflict = () => safe;
export const publishOnlyMissing = () => npmOnce;
export const completeIsIdempotent = () => finished;
export const resumePartial = () =>
  resumes && (attempts < 7 || npm === 'mismatch' || (npm === 'matches' && tag && release === 'public' && missing === 0));
