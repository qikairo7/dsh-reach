import { policyModel, runStandalone, type Model } from './tla-runner.ts';

export const policyModels: readonly Model[] = [
  policyModel<typeof import('../src/attemptPolicy.ts')>({
    fileName: 'scripts/tla/attempts.tla.ts',
    policy: 'src/attemptPolicy.ts',
    functions: 11,
    states: { generated: 5626, distinct: 38 },
    faults: [
      ['configuredLimit', 'fastSearchLimit', '() => 2'],
      [
        'configuredLimit',
        'cloudFetchLimit',
        "(enabled, mode, sources) => enabled && mode === 'quality' && sources > 3 ? 4 : real.cloudFetchLimit(enabled, mode, sources)",
      ],
      [
        'configuredLimit',
        'cloudLimitAfterRejection',
        '(mode, limit, status) => real.cloudLimitAfterRejection(mode, limit, status === 403 ? 401 : 0)',
      ],
      ['dispatchedOnly', 'attemptsAfterSkip', '(attempts) => attempts'],
      ['neverOverspend', 'canAttempt', '(attempts, limit) => attempts === 2 || real.canAttempt(attempts, limit)'],
      ['noDispatchAfterRejection', 'stopAfterCloudSkip', '() => false'],
      ['onlyFastPrefers', 'preferFastSource', '(mode, eligible) => eligible'],
    ],
  }),

  policyModel<typeof import('../src/keyRotation.ts')>({
    fileName: 'scripts/tla/keyRotation.tla.ts',
    policy: 'src/keyRotation.ts',
    functions: 9,
    states: { generated: 3321, distinct: 1660 },
    faults: [
      ['credentialFailureRotates', 'shouldRotateFailure', '() => false'],
      ['cooldownDurationMatchesSpec', 'restDurationMs', '() => 30_000'],
      ['cooldownAvailabilityIsExact', 'isKeyAvailable', '(until, now) => until === 0 || until < now'],
      ['staleSuccessPreservesNewerRest', 'canClearRestOnSuccess', '() => true'],
      ['freshSuccessClearsRest', 'canClearRestOnSuccess', '() => false'],
    ],
  }),

  {
    fileName: 'scripts/tla/rotation-state.tla.ts',
    policy: 'src/keyRotation.ts',
    functions: 2,
    states: { moreThan: 10 },
    faults: [
      ['settledTransitionIsSafe', 'if (priorStamp <= startedStamp)', 'if (priorStamp < startedStamp)', 'boundary'],
      ['settledTransitionIsSafe', 'if (priorUntil <= now && priorRecovered)', 'if (false)', 'recovery'],
    ],
  },

  policyModel<typeof import('../src/quotaPolicy.ts')>({
    fileName: 'scripts/tla/quota.tla.ts',
    policy: 'src/quotaPolicy.ts',
    functions: 4,
    states: { generated: 817, distinct: 46 },
    faults: [
      ['latestResponseWins', 'acceptQuotaObservation', '() => true'],
      ['nonnegativeQuota', 'quotaRemaining', '(reported) => reported'],
      ['sharedLowWaterMark', 'sharedRemaining', '(current, reported) => reported'],
    ],
  }),

  policyModel<typeof import('./release-recovery.ts')>({
    fileName: 'scripts/tla/release.tla.ts',
    policy: 'scripts/release-recovery.ts',
    functions: 6,
    states: { generated: 339, distinct: 292 },
    faults: [
      ['refuseConflict', 'recoveryAction', '(exists, matches, complete) => real.recoveryAction(exists, true, complete)'],
      ['publishOnlyMissing', 'recoveryAction', '(exists, matches, complete) => real.recoveryAction(true, matches, complete)'],
      ['completeIsIdempotent', 'githubReady', '() => false'],
      ['resumePartial', 'githubReady', '(tag, exists, draft, prerelease) => real.githubReady(tag, exists, draft, prerelease, 0)'],
    ],
  }),
];

await runStandalone(import.meta.url, policyModels);
