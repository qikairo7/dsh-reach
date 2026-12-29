import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { check, compile } from 'tla';

type Fault<Policy> = readonly [invariant: string, name: keyof Policy & string, replacement: string];

interface Model<Policy> {
  fileName: string;
  policy: string;
  functions: number;
  generated: number;
  distinct: number;
  faults: readonly Fault<Policy>[];
}

await verify<typeof import('../src/attemptPolicy.ts')>({
  fileName: 'scripts/tla/attempts.tla.ts',
  policy: 'src/attemptPolicy.ts',
  functions: 11,
  generated: 5626,
  distinct: 38,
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
});

await verify<typeof import('../src/keyRotation.ts')>({
  fileName: 'scripts/tla/keyRotation.tla.ts',
  policy: 'src/keyRotation.ts',
  functions: 9,
  generated: 3321,
  distinct: 1660,
  faults: [
    ['credentialFailureRotates', 'shouldRotateFailure', '() => false'],
    ['cooldownDurationMatchesSpec', 'restDurationMs', '() => 30_000'],
    ['cooldownAvailabilityIsExact', 'isKeyAvailable', '(until, now) => until === 0 || until < now'],
    ['staleSuccessPreservesNewerRest', 'canClearRestOnSuccess', '() => true'],
    ['freshSuccessClearsRest', 'canClearRestOnSuccess', '() => false'],
  ],
});

await verify<typeof import('../src/quotaPolicy.ts')>({
  fileName: 'scripts/tla/quota.tla.ts',
  policy: 'src/quotaPolicy.ts',
  functions: 4,
  generated: 817,
  distinct: 46,
  faults: [
    ['latestResponseWins', 'acceptQuotaObservation', '() => true'],
    ['nonnegativeQuota', 'quotaRemaining', '(reported) => reported'],
    ['sharedLowWaterMark', 'sharedRemaining', '(current, reported) => reported'],
  ],
});

await verify<typeof import('./release-recovery.ts')>({
  fileName: 'scripts/tla/release.tla.ts',
  policy: 'scripts/release-recovery.ts',
  functions: 6,
  generated: 339,
  distinct: 292,
  faults: [
    ['refuseConflict', 'recoveryAction', '(exists, matches, complete) => real.recoveryAction(exists, true, complete)'],
    ['publishOnlyMissing', 'recoveryAction', '(exists, matches, complete) => real.recoveryAction(true, matches, complete)'],
    ['completeIsIdempotent', 'githubReady', '() => false'],
    ['resumePartial', 'githubReady', '(tag, exists, draft, prerelease) => real.githubReady(tag, exists, draft, prerelease, 0)'],
  ],
});

async function verify<Policy>({ fileName, policy, functions, generated, distinct, faults }: Model<Policy>) {
  const source = await readFile(fileName, 'utf8');
  const implementation = await readFile(policy, 'utf8');

  async function explore(code: string, label: string) {
    const files = new Map([[policy, code]]);
    if (code !== implementation) files.set(posix.join(posix.dirname(policy), 'original.ts'), implementation);
    const spec = await compile({ fileName, source, files });
    assert.ok('notes' in spec && 'exportCounts' in spec, 'Missing TLA-ts compiler diagnostics');
    assert.deepEqual(spec.notes, [], 'TLA-ts reported incomplete translation');
    assert.deepEqual(spec.exportCounts, { called: functions, functions, partlyCalled: 0, calledOnLiterals: 0, partlyChecked: 0 }, policy);
    const invariants = [...spec.config.matchAll(/^INVARIANT (\w+)$/gmu)].map((match) => match[1]);
    assert.deepEqual(invariants.sort(), [...new Set(faults.map(([rule]) => rule))].sort());
    const result = await check(spec);
    if (result.failure) throw new Error(result.failure.message);
    if (result.violation) {
      const trace = result.violation.trace.map((step) => step.label?.split(' line ')[0] ?? step.action ?? 'init').join(' -> ');
      console.log(`${label} ${result.violation.name}: ${trace}`);
      if (label === policy) console.error(result.violation.trace.at(-1)?.state);
    }
    return result;
  }

  const result = await explore(implementation, policy);
  assert.equal(result.status, 'success');
  assert.equal(result.queuedStates, 0);
  assert.equal(result.generatedStates, generated, policy);
  assert.equal(result.distinctStates, distinct, policy);
  console.log(
    `TLA-ts ${fileName} generated=${result.generatedStates} distinct=${result.distinctStates} depth=${result.depth} queued=${result.queuedStates}`,
  );

  for (const [rule, name, replacement] of faults) {
    const mutant = `import * as real from './original.ts'; export * from './original.ts'; export const ${name}: typeof real.${name} = ${replacement};`;
    const counterexample = await explore(mutant, name);
    assert.equal(counterexample.status, 'invariant-violation', name);
    assert.ok(counterexample.violation && counterexample.violation.trace.length > 1, name);
    assert.equal(counterexample.violation.name, rule, name);
  }
  console.log(`TLA-ts caught ${faults.length} counterexamples`);
}
