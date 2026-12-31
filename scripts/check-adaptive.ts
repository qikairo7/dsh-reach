import { runStandalone, type Model } from './tla-runner.ts';

export const adaptiveModels: Model[] = [
  {
    fileName: 'scripts/tla/adaptive.tla.ts',
    policy: 'scripts/pr-review/merge-policy.ts',
    functions: 6,
    states: { moreThan: 5 },
    faults: [
      ['currentReview', 'confident(confidencePercent) &&', ''],
      ['boundedCleanup', '&& confident(confidencePercent)', ''],
      ['currentReview', 'scorePercent >= threshold', 'true'],
      ['boundedCleanup', 'permitted &&', ''],
      ['boundedCleanup', 'currentBase && permitted', 'permitted'],
    ],
  },
];

await runStandalone(import.meta.url, adaptiveModels);
