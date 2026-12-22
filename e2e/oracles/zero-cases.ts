import { cloudFetchLimit, fastSearchLimit } from '../../src/attemptPolicy.ts';

const fast = [
  [0, 1],
  [1, 2],
  [2, 2],
  [3, 2],
  [4, 2],
  [5, 2],
].map(([fallbacks, attempts]) => ({
  name: 'fallbacks-' + fallbacks,
  inputs: { fallbacks },
  expected: { attempts },
}));

const modes = ['fast', 'auto', 'quality'] as const;
const limits = [
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2],
  [1, 1, 2, 3, 3, 3, 3, 3, 3, 3, 3],
];

const cloud = [0, 1].flatMap((available) =>
  modes.flatMap((label, mode) =>
    limits[mode].map((limit, sources) => ({
      name: [available, label, sources].join('-'),
      inputs: { sources, mode, available },
      expected: { attempts: available === 1 ? limit : 0 },
    })),
  ),
);

export const policies = [
  { id: 'fast-search', cases: fast, run: ([fallbacks]: readonly number[]) => fastSearchLimit(fallbacks) },
  {
    id: 'cloud-fetch',
    cases: cloud,
    run: ([available, mode, sources]: readonly number[]) => cloudFetchLimit(available === 1, modes[mode], sources),
  },
];
