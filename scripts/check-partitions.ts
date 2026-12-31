import { reportGroup, runStandalone, verifyGroup, type Model } from './tla-runner.ts';

export const partitionModels: Model[] = [
  {
    fileName: 'scripts/tla/partitions.tla.ts',
    policy: 'scripts/e2e-ci-policy.ts',
    functions: 6,
    states: { generated: 29, distinct: 7 },
    faults: [
      ['sameAttempt', 'current && assigned', 'assigned'],
      ['ownPartition', 'assigned && complete', 'complete'],
      ['completeEvidence', ' && complete', ''],
      ['matchingCoverage', 'revision && plan', 'plan'],
      ['matchingCoverage', 'plan && position', 'position'],
      ['matchingCoverage', ' && position', ''],
      ['coverageUnion', 'incoming > previous ? incoming : previous', 'incoming'],
    ],
  },
];

export async function verifyPartitions() {
  await reportGroup(() => verifyGroup(partitionModels));
}

await runStandalone(import.meta.url, partitionModels);
