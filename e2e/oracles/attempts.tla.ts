import {
  attemptsAfterSkip,
  canAttempt,
  cloudFetchLimit,
  cloudLimitAfterRejection,
  fastSearchLimit,
  preferFastSource,
  stopAfterCloudSkip,
} from '../../src/attemptPolicy.ts';

let route: 'search' | 'fast' | 'auto' | 'quality' = 'search';
let limit = 0;
let expected = 0;
let attempts = 0;
let sent = 0;
let stopped = false;
let blockedAt = -1;
let preferenceMatches = true;

export function choosePrimary(mode: 'fast' | 'auto' | 'quality', eligible: boolean) {
  preferenceMatches = preferFastSource(mode, eligible) === (eligible && mode === 'fast');
}

export function startSearch(fallbacks: 0 | 1 | 2 | 3 | 4 | 5) {
  route = 'search';
  limit = fastSearchLimit(fallbacks);
  expected = fallbacks > 0 ? 2 : 1;
  attempts = 0;
  sent = 0;
  stopped = false;
  blockedAt = -1;
}

export function startFetch(
  enabled: boolean,
  mode: 'fast' | 'auto' | 'quality',
  sources: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10,
  sensitive: boolean,
) {
  route = mode;
  limit = cloudFetchLimit(enabled, mode, sources);
  if (!enabled) expected = 0;
  else if (mode === 'fast') expected = 1;
  else if (mode === 'auto') expected = 2;
  else if (sources <= 1) expected = 1;
  else if (sources === 2) expected = 2;
  else expected = 3;
  attempts = 0;
  sent = 0;
  stopped = stopAfterCloudSkip(sensitive, false);
  blockedAt = sensitive ? 0 : -1;
}

export function reject() {
  if (route === 'search' || stopped || !canAttempt(attempts, limit)) return;
  stopped = stopAfterCloudSkip(true, false);
  blockedAt = sent;
}

export function skip(dispatched: boolean, status: 0 | 401 | 402 | 403 | 429) {
  if (stopped || !canAttempt(attempts, limit) || sent >= 4) return;
  attempts = attemptsAfterSkip(attempts, dispatched);
  if (!dispatched) return;
  sent += 1;
  if (route !== 'search') {
    stopped = stopAfterCloudSkip(true, dispatched);
    limit = cloudLimitAfterRejection(route, limit, status);
  }
  if (route === 'fast' && sent === 1 && status === 401) expected = 2;
}

export function complete() {
  if (stopped || !canAttempt(attempts, limit) || sent >= 4) return;
  attempts += 1;
  sent += 1;
}

export const configuredLimit = () => limit === expected;
export const dispatchedOnly = () => attempts === sent;
export const neverOverspend = () => sent <= expected;
export const noDispatchAfterRejection = () => blockedAt < 0 || sent === blockedAt;
export const onlyFastPrefers = () => preferenceMatches;
