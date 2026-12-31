import { runStandalone, type Model } from './tla-runner.ts';

export const deliveryModels: Model[] = [
  {
    fileName: 'scripts/tla/delivery.tla.ts',
    policy: 'scripts/delivery-policy.ts',
    functions: 4,
    states: { moreThan: 5 },
    faults: [
      ['authorizedMerge', 'eligible && ', ''],
      ['authorizedMerge', ' && !redLine', ''],
      ['authorizedMerge', 'reviewed && ', ''],
      ['authorizedMerge', 'current && ', ''],
      ['authorizedMerge', '(!fullRequired || fullVerified) && ', ''],
      ['authorizedMerge', ' && mainReady', ''],
    ],
  },
];

await runStandalone(import.meta.url, deliveryModels);
