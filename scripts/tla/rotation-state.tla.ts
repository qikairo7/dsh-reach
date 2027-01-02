import { settleRestFailure } from '../../src/keyRotation.ts';

let safe = true;
let observedChanged: 0 | 1 = 0;
let observedUntil: number = 0;
let observedStamp: number = 0;
let observedRecovered: 0 | 1 = 0;

export function settle(
  priorUntil: 0 | 1 | 2,
  priorStamp: 0 | 1,
  recovered: boolean,
  startedStamp: 0 | 1,
  now: 0 | 1,
  durationMs: 1 | 2,
  nextStamp: 1 | 2,
) {
  const result = settleRestFailure(priorUntil, priorStamp, recovered, startedStamp, now, nextStamp, durationMs);
  const candidate = now + durationMs;
  const superseded = priorStamp > startedStamp;
  const unchanged = superseded && ((priorUntil > now && candidate < priorUntil) || (priorUntil <= now && recovered));
  const expectedUntil = unchanged || (superseded && candidate < priorUntil) ? priorUntil : candidate;
  if (
    result.changed !== !unchanged ||
    result.state.until !== expectedUntil ||
    result.state.stamp !== (unchanged ? priorStamp : nextStamp) ||
    result.state.recovered !== (unchanged ? recovered : false)
  ) {
    safe = false;
  }
  observedChanged = result.changed ? 1 : 0;
  observedUntil = result.state.until;
  observedStamp = result.state.stamp;
  observedRecovered = result.state.recovered ? 1 : 0;
}

export const settledTransitionIsSafe = () =>
  safe && observedChanged <= 1 && observedRecovered <= 1 && observedUntil <= 3 && observedStamp <= 2;
