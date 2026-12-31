import { runStandalone, type Model } from './tla-runner.ts';

export const cooldownModels: Model[] = [
  {
    fileName: 'scripts/tla/cooldown.tla.ts',
    policy: 'src/cooldownPolicy.ts',
    functions: 7,
    states: { moreThan: 20 },
    faults: [
      ['longestDeadline', 'candidate > current ? candidate : current', 'candidate'],
      ['expiresOnTime', 'until > now', 'until >= now'],
      ['independentKey', 'otherDeadline = now + 1;', 'otherDeadline = latest;', 'independent deadline', 'model'],
    ],
  },
];

await runStandalone(import.meta.url, cooldownModels);
