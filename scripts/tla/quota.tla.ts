import { acceptQuotaObservation, quotaRemaining, sharedRemaining } from '../../src/quotaPolicy.ts';

let latestA = 0;
let latestB = 0;
let balance = 2;
let inOrder = true;
let bounded = true;
let minimumKept = true;

export function receive(key: 'a' | 'b', sequence: 1 | 2 | 3, reported: -1 | 0 | 1 | 2) {
  const latest = key === 'a' ? latestA : latestB;
  const accepted = acceptQuotaObservation(sequence, latest);
  if (accepted !== sequence >= latest) inOrder = false;
  if (!accepted) return;
  if (key === 'a') latestA = sequence;
  else latestB = sequence;
  const previous = balance;
  const remaining = quotaRemaining(reported);
  if (remaining < 0 || remaining !== (reported < 0 ? 0 : reported)) bounded = false;
  balance = sharedRemaining(previous, remaining);
  if (balance > previous || balance > remaining || (balance !== previous && balance !== remaining)) minimumKept = false;
}

export const latestResponseWins = () => inOrder;
export const nonnegativeQuota = () => bounded;
export const sharedLowWaterMark = () => minimumKept;
