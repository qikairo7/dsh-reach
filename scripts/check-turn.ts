import { runStandalone, type Model } from './tla-runner.ts';

export const turnModels: Model[] = [
  {
    fileName: 'scripts/tla/turn.tla.ts',
    policy: 'src/turnPolicy.ts',
    functions: 13,
    states: { generated: 198891, distinct: 1326 },
    invariants: [
      'boundedTurnReuse',
      'privateRequestBypassesCache',
      'publicDocumentOwnerOnly',
      'sessionAndTurnIsolated',
      'transientFailuresRetry',
    ],
    faults: [
      ['publicDocumentOwnerOnly', 'if (owner) {', 'if (reading(session) === slot) {', 'read id confused with slot', 'model'],
      [
        'privateRequestBypassesCache',
        "return requestScoped ? 'bypass' : 'disabled';",
        "return requestScoped ? 'enabled' : 'disabled';",
        'private request reads cache',
      ],
      [
        'privateRequestBypassesCache',
        "return requestScoped ? 'bypass' : 'disabled';",
        "return 'disabled';",
        'private request invalidates cache',
      ],
      ['sessionAndTurnIsolated', 'return active === ending;', 'return true;', 'endsTurn accepts every turn'],
      ['publicDocumentOwnerOnly', 'return active && owner && !cancelled;', 'return owner && !cancelled;', 'retention ignores active'],
      ['publicDocumentOwnerOnly', 'return active && owner && !cancelled;', 'return active && !cancelled;', 'retention ignores owner'],
      ['publicDocumentOwnerOnly', 'return active && owner && !cancelled;', 'return !cancelled;', 'retention ignores active and owner'],
      [
        'boundedTurnReuse',
        'return !cancelled && age >= 0 && age < ttl;',
        'return !cancelled && age >= 0 && age <= ttl;',
        'reuse includes TTL boundary',
      ],
      ['boundedTurnReuse', 'return !cancelled && age >= 0 && age < ttl;', 'return age >= 0 && age < ttl;', 'reuse ignores cancellation'],
      [
        'boundedTurnReuse',
        'return !cancelled && age >= 0 && age < ttl;',
        'return !cancelled && age > 0 && age < ttl;',
        'reuse excludes age zero',
      ],
      [
        'transientFailuresRetry',
        'return (status === 404 || status === 410) && reusableInTurn(age, ttl, cancelled);',
        'return (status === 404 || status === 410 || status === 503) && reusableInTurn(age, ttl, cancelled);',
        'missing reuse includes 503',
      ],
      [
        'transientFailuresRetry',
        'return (status === 404 || status === 410) && reusableInTurn(age, ttl, cancelled);',
        'return (status === 404 || status === 410 || status === 429) && reusableInTurn(age, ttl, cancelled);',
        'missing reuse includes 429',
      ],
    ],
  },
];

await runStandalone(import.meta.url, turnModels);
