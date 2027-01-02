const MAX_REST_MS = 30 * 60_000;

export interface KeyRestState {
  readonly until: number;
  readonly stamp: number;
  readonly recovered: boolean;
}

export interface KeyRestFailure {
  readonly changed: boolean;
  readonly state: KeyRestState;
}

function objectField(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' && key in value ? Reflect.get(value, key) : undefined;
}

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

export function failureRestMs(error: unknown): number {
  const cause = objectField(error, 'cause');
  const retryAfterMs = objectField(error, 'retryAfterMs') ?? objectField(cause, 'retryAfterMs');
  const status = objectField(error, 'status') ?? objectField(cause, 'status');
  const code = status === undefined ? (objectField(error, 'code') ?? objectField(cause, 'code')) : undefined;
  return restDurationMs(
    typeof retryAfterMs === 'number' ? retryAfterMs : 0,
    typeof status === 'number' ? status : 0,
    typeof code === 'string' ? code : '',
  );
}

export function isKeyAvailable(restingUntil: number, now: number): boolean {
  return restingUntil <= now;
}

export function canClearRestOnSuccess(entryStamp: number, startedStamp: number): boolean {
  return entryStamp <= startedStamp;
}

export function settleRestFailure(
  priorUntil: number,
  priorStamp: number,
  priorRecovered: boolean,
  startedStamp: number,
  now: number,
  nextStamp: number,
  durationMs: number,
): KeyRestFailure {
  const candidate = now + durationMs;
  if (priorStamp <= startedStamp) return { changed: true, state: { until: candidate, stamp: nextStamp, recovered: false } };
  if (priorUntil > now && candidate < priorUntil)
    return { changed: false, state: { until: priorUntil, stamp: priorStamp, recovered: priorRecovered } };
  if (priorUntil <= now && priorRecovered)
    return { changed: false, state: { until: priorUntil, stamp: priorStamp, recovered: priorRecovered } };
  return {
    changed: true,
    state: { until: candidate < priorUntil ? priorUntil : candidate, stamp: nextStamp, recovered: false },
  };
}
