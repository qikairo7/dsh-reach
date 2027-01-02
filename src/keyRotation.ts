const MAX_REST_MS = 30 * 60_000;

export type KeyRestState =
  | { readonly until: number; readonly stamp: number; readonly recovered: false }
  | { readonly until: number; readonly stamp: number; readonly recovered: true };

export type KeyRestFailure =
  | { readonly changed: false; readonly state: KeyRestState }
  | { readonly changed: true; readonly state: Extract<KeyRestState, { readonly recovered: false }> };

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
  return status === 402 ? 20 * 60_000 : status === 429 || code === 'WEB_RATE_LIMITED' ? 30_000 : MAX_REST_MS;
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
