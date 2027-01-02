import { canClearRestOnSuccess, isKeyAvailable, settleRestFailure } from '../../src/keyRotation.ts';

type SlotIndex = 0 | 1;
type Duration = 1 | 2;

const MAX_STEPS = 7;

let steps = 0;
let now = 0;
let restStamp = 0;
let until = 0;
let stamp = 0;
let recovered = false;
let active0 = false;
let started0 = 0;
let active1 = false;
let started1 = 0;
let freshFailureRecorded = true;
let activeRestPreserved = true;
let recoveryPreserved = true;

export function begin(slot: SlotIndex) {
  if (steps >= MAX_STEPS) return;
  if (slot === 0 && active0) return;
  if (slot === 1 && active1) return;
  if (!isKeyAvailable(until, now)) return;
  steps += 1;
  if (slot === 0) {
    active0 = true;
    started0 = restStamp;
  } else {
    active1 = true;
    started1 = restStamp;
  }
}

export function fail(slot: SlotIndex, duration: Duration) {
  if (steps >= MAX_STEPS) return;
  if (slot === 0 && !active0) return;
  if (slot === 1 && !active1) return;
  steps += 1;
  const startedStamp = slot === 0 ? started0 : started1;
  const priorUntil = until;
  const priorStamp = stamp;
  const priorRecovered = recovered;
  const nextStamp = restStamp + 1;
  const candidate = now + duration;
  const settled = settleRestFailure(priorUntil, priorStamp, priorRecovered, startedStamp, now, nextStamp, duration);
  if (slot === 0) {
    active0 = false;
    started0 = 0;
  } else {
    active1 = false;
    started1 = 0;
  }
  if (settled.changed) {
    restStamp = settled.state.stamp;
    until = settled.state.until;
    stamp = settled.state.stamp;
    recovered = settled.state.recovered;
  }
  if (priorStamp <= startedStamp) {
    if (!settled.changed || until !== candidate || stamp !== nextStamp || recovered || restStamp !== nextStamp) {
      freshFailureRecorded = false;
    }
  }
  if (priorStamp > startedStamp && priorUntil > now && candidate < priorUntil) {
    if (until !== priorUntil || stamp !== priorStamp || recovered !== priorRecovered) activeRestPreserved = false;
  }
  if (priorStamp > startedStamp && priorRecovered) {
    if (until !== priorUntil || stamp !== priorStamp || !recovered) recoveryPreserved = false;
  }
}

export function succeed(slot: SlotIndex) {
  if (steps >= MAX_STEPS) return;
  if (slot === 0 && !active0) return;
  if (slot === 1 && !active1) return;
  steps += 1;
  const startedStamp = slot === 0 ? started0 : started1;
  if (slot === 0) {
    active0 = false;
    started0 = 0;
  } else {
    active1 = false;
    started1 = 0;
  }
  if (stamp > 0 && canClearRestOnSuccess(stamp, startedStamp)) {
    restStamp += 1;
    until = 0;
    stamp = restStamp;
    recovered = true;
  }
}

export function advance() {
  if (steps >= MAX_STEPS) return;
  steps += 1;
  now += 1;
}

export const freshFailureRecordsRest = () => freshFailureRecorded;
export const staleFailureKeepsActiveRest = () => activeRestPreserved;
export const staleFailureKeepsRecovery = () => recoveryPreserved;
