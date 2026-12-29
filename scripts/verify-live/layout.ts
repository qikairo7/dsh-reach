import { isAbsolute, join, normalize, relative } from 'node:path';

import { artifactDirOf, assertOwnedArtifactPath, claimOf } from './shared.ts';

export interface ClaimPaths {
  artifact: string;
  run: string;
  home: string;
  profile: string;
  session: string;
}

export interface TeardownSession {
  pid: unknown;
  port: unknown;
  pidStartedAt: unknown;
  hasPidStartedAt: boolean;
}

export interface TeardownLayout {
  paths: ClaimPaths;
  session: TeardownSession;
}

export function claimPaths(claim: string): ClaimPaths {
  const artifact = artifactDirOf(claim);
  const run = join(artifact, 'run');
  const home = join(run, 'home');
  return { artifact, run, home, profile: join(home, 'profiles', 'web'), session: join(artifact, 'session.json') };
}

export async function validateTeardownLayout(rawSession: unknown, claim: string): Promise<TeardownLayout> {
  if (rawSession === null || typeof rawSession !== 'object' || Array.isArray(rawSession)) throw new Error('会话缺少 claim');
  if (!('claim' in rawSession) || typeof rawSession.claim !== 'string') throw new Error('会话缺少 claim');
  if (claimOf(rawSession.claim, '') !== claim) throw new Error('会话 claim 与目录不一致');
  const paths = claimPaths(claim);
  const records: Array<[label: string, value: unknown, expected: string]> = [
    ['artifactDir', 'artifactDir' in rawSession ? rawSession.artifactDir : undefined, paths.artifact],
    ['tempDir', 'tempDir' in rawSession ? rawSession.tempDir : undefined, paths.run],
    ['homeDir', 'homeDir' in rawSession ? rawSession.homeDir : undefined, paths.home],
    ['profileDir', 'profileDir' in rawSession ? rawSession.profileDir : undefined, paths.profile],
  ];
  for (const [label, value, expected] of records) {
    if (typeof value !== 'string' || !isAbsolute(value) || normalize(value) !== value || relative(value, expected) !== '') {
      throw new Error(`${label} 不属于会话 claim`);
    }
  }
  await assertOwnedArtifactPath(paths.profile);
  return {
    paths,
    session: {
      pid: 'pid' in rawSession ? rawSession.pid : undefined,
      port: 'port' in rawSession ? rawSession.port : undefined,
      pidStartedAt: 'pidStartedAt' in rawSession ? rawSession.pidStartedAt : undefined,
      hasPidStartedAt: Object.hasOwn(rawSession, 'pidStartedAt'),
    },
  };
}
