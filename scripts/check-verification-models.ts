import { policyModel, runStandalone } from './tla-runner.ts';
import type { canReleaseLease, canStartVerification } from './verification-policy.ts';

type StartPolicy = { canStartVerification: typeof canStartVerification };
type LeasePolicy = { canReleaseLease: typeof canReleaseLease };

export const verificationModels = [
  policyModel<StartPolicy>({
    fileName: 'scripts/tla/verification.tla.ts',
    policy: 'scripts/verification-policy.ts',
    functions: 15,
    states: { moreThan: 3 },
    faults: [
      ['dependencyBeforeUse', 'canStartVerification', '(ready, stopped, active, limit) => !stopped && active < limit'],
      ['boundedConcurrency', 'canStartVerification', '(ready, stopped) => ready && !stopped'],
      ['failureStopsNewWork', 'canStartVerification', '(ready, stopped, active, limit) => ready && active < limit'],
    ],
  }),
  policyModel<LeasePolicy>({
    fileName: 'scripts/tla/verification-lease.tla.ts',
    policy: 'scripts/verification-policy.ts',
    functions: 4,
    states: { moreThan: 3 },
    invariants: ['onlyOwnerReleases', 'acquisitionPrecedesOwnership'],
    faults: [['onlyOwnerReleases', 'canReleaseLease', "(current) => current !== 'none'"]],
  }),
];

await runStandalone(import.meta.url, verificationModels);
