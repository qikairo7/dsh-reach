import { runStandalone, type Model } from './tla-runner.ts';

export const reviewModels: Model[] = [
  {
    fileName: 'scripts/tla/review.tla.ts',
    policy: 'scripts/pr-review/merge-policy.ts',
    functions: 5,
    states: { moreThan: 20 },
    faults: [
      ['reviewedCurrentCommit', 'currentBase &&', ''],
      ['vetoBlocksMerge', '!pendingCleanup', 'true'],
    ],
  },
];

await runStandalone(import.meta.url, reviewModels);
