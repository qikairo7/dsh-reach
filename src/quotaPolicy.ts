export function acceptQuotaObservation(observed: number, latest: number): boolean {
  return observed >= latest;
}

export function quotaRemaining(reported: number): number {
  return Math.max(0, reported);
}

export function sharedRemaining(current: number, reported: number): number {
  return Math.min(current, reported);
}
