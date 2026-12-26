import { canClearRestOnSuccess, isKeyAvailable, restDurationMs, shouldRotateFailure } from '../../src/keyRotation.ts';

type KeyIndex = 0 | 1;
type SlotIndex = 0 | 1;
type FailureKind = 0 | 1 | 2 | 3 | 4 | 5;

const MAX_STEPS = 5;

let steps = 0;
let now = 0;
let restStamp = 0;
let until0 = 0;
let until1 = 0;
let stamp0 = 0;
let stamp1 = 0;
let active0 = false;
let keyOf0: KeyIndex = 0;
let started0 = 0;
let active1 = false;
let keyOf1: KeyIndex = 0;
let started1 = 0;

let rotationOk = true;
let durationOk = true;
let availabilityOk = true;
let staleRestKeptOk = true;
let freshRestClearedOk = true;

function specRestMs(kind: FailureKind): number {
  if (kind === 0) return 30_000;
  if (kind === 1) return 10_000;
  if (kind === 3) return 1_200_000;
  return 1_800_000;
}

function checkAvailability() {
  if (isKeyAvailable(until0, now) !== until0 <= now) availabilityOk = false;
  if (isKeyAvailable(until1, now) !== until1 <= now) availabilityOk = false;
}

export function begin(slot: SlotIndex, preferred: KeyIndex) {
  if (steps >= MAX_STEPS) return;
  if (slot === 0 && active0) return;
  if (slot === 1 && active1) return;
  steps += 1;
  const other: KeyIndex = preferred === 0 ? 1 : 0;
  const preferredUntil = preferred === 0 ? until0 : until1;
  const otherUntil = other === 0 ? until0 : until1;
  let chosen: KeyIndex | undefined = undefined;
  if (isKeyAvailable(preferredUntil, now)) chosen = preferred;
  else if (isKeyAvailable(otherUntil, now)) chosen = other;
  if (chosen !== undefined) {
    const chosenUntil = chosen === 0 ? until0 : until1;
    if (chosenUntil > now) availabilityOk = false;
    if (slot === 0) {
      active0 = true;
      keyOf0 = chosen;
      started0 = restStamp;
    } else {
      active1 = true;
      keyOf1 = chosen;
      started1 = restStamp;
    }
  }
  checkAvailability();
}

export function fail(slot: SlotIndex, kind: FailureKind) {
  if (steps >= MAX_STEPS) return;
  if (slot === 0 && !active0) return;
  if (slot === 1 && !active1) return;
  steps += 1;
  const key: KeyIndex = slot === 0 ? keyOf0 : keyOf1;
  const failureClass = kind === 2 ? 'auth' : kind === 4 ? 'transient' : 'quota';
  const status = kind === 0 || kind === 1 ? 429 : kind === 2 ? 401 : kind === 3 ? 402 : kind === 5 ? 0 : 500;
  const retryAfterMs = kind === 1 ? 10_000 : kind === 5 ? 5_000_000 : 0;
  const code = kind === 5 ? 'WEB_RATE_LIMITED' : '';
  if (slot === 0) active0 = false;
  else active1 = false;

  const rotate = shouldRotateFailure(failureClass);
  if (rotate !== (kind !== 4)) rotationOk = false;
  if (rotate) {
    restStamp += 1;
    const duration = restDurationMs(retryAfterMs, status, code);
    if (duration !== specRestMs(kind)) durationOk = false;
    if (key === 0) {
      until0 = now + duration;
      stamp0 = restStamp;
    } else {
      until1 = now + duration;
      stamp1 = restStamp;
    }
  }

  checkAvailability();
}

export function succeed(slot: SlotIndex) {
  if (steps >= MAX_STEPS) return;
  if (slot === 0 && !active0) return;
  if (slot === 1 && !active1) return;
  steps += 1;
  const key: KeyIndex = slot === 0 ? keyOf0 : keyOf1;
  const startedStamp = slot === 0 ? started0 : started1;
  if (slot === 0) active0 = false;
  else active1 = false;

  const entryUntil = key === 0 ? until0 : until1;
  const entryStamp = key === 0 ? stamp0 : stamp1;
  if (entryUntil !== 0 && canClearRestOnSuccess(entryStamp, startedStamp)) {
    if (key === 0) {
      until0 = 0;
      stamp0 = 0;
    } else {
      until1 = 0;
      stamp1 = 0;
    }
  }

  const afterUntil = key === 0 ? until0 : until1;
  if (entryStamp > startedStamp && afterUntil !== entryUntil) staleRestKeptOk = false;
  if (entryStamp <= startedStamp && afterUntil !== 0) freshRestClearedOk = false;
  checkAvailability();
}

export function advanceToNextExpiry() {
  if (steps >= MAX_STEPS) return;
  if (until0 <= now && until1 <= now) return;
  steps += 1;
  if (until0 > now && (until1 <= now || until0 < until1)) now = until0;
  else now = until1;
  checkAvailability();
}

export const credentialFailureRotates = () => rotationOk;
export const cooldownDurationMatchesSpec = () => durationOk;
export const cooldownAvailabilityIsExact = () => availabilityOk;
export const staleSuccessPreservesNewerRest = () => staleRestKeptOk;
export const freshSuccessClearsRest = () => freshRestClearedOk;
