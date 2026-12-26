const MAX_REST_MS = 30 * 60_000;

export function shouldRotateFailure(failureClass: string): boolean {
  return failureClass === 'quota' || failureClass === 'auth';
}

export function restDurationMs(retryAfterMs: number, status: number, code: string): number {
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    return Math.min(retryAfterMs, MAX_REST_MS);
  }
  if (status === 429) return 30_000;
  if (status === 402) return 20 * 60_000;
  if (code === 'WEB_RATE_LIMITED') return 30_000;
  return MAX_REST_MS;
}

export function isKeyAvailable(restingUntil: number, now: number): boolean {
  return restingUntil <= now;
}

export function canClearRestOnSuccess(entryStamp: number, startedStamp: number): boolean {
  return entryStamp <= startedStamp;
}
