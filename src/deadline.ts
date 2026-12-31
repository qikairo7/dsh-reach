export const HOST_TOOL_DEADLINE_MS = 30_000;

const SEARCH_RETURN_MARGIN_MS = 7_000;

const FETCH_RETURN_MARGIN_MS = 5_000;

export type Clock = () => number;

interface DeadlineSettings {
  readonly requestTimeoutMs?: number;
}

function cappedBudgetMs(settings: DeadlineSettings, returnMarginMs: number): number {
  const configured = 3 * (settings.requestTimeoutMs ?? HOST_TOOL_DEADLINE_MS);
  return Math.min(configured, HOST_TOOL_DEADLINE_MS - returnMarginMs);
}

export function internalDeadlineMs(settings: DeadlineSettings): number {
  return cappedBudgetMs(settings, SEARCH_RETURN_MARGIN_MS);
}

export function fetchDeadlineMs(settings: DeadlineSettings): number {
  return cappedBudgetMs(settings, FETCH_RETURN_MARGIN_MS);
}

export function remainingMs(deadlineAt: number, now: number): number {
  return Math.max(1, deadlineAt - now);
}

const internalDeadlines = new WeakMap<AbortSignal, AbortSignal>();

export function internalDeadlineSignal(ms: number): AbortSignal {
  const signal = AbortSignal.timeout(ms);
  internalDeadlines.set(signal, signal);
  return signal;
}

export function combineDeadlineSignal(caller: AbortSignal | undefined, internal: AbortSignal): AbortSignal {
  internalDeadlines.set(internal, internal);
  if (caller === undefined) return internal;
  const combined = AbortSignal.any([caller, internal]);
  internalDeadlines.set(combined, internal);
  return combined;
}

export function registerInternalDeadline(signal: AbortSignal, source: AbortSignal = signal): AbortSignal {
  internalDeadlines.set(signal, source);
  return signal;
}

export function isInternalDeadline(signal: AbortSignal | undefined): boolean {
  if (signal?.aborted !== true) return false;
  const internal = internalDeadlines.get(signal);
  return internal !== undefined && signal.reason === internal.reason;
}

export function attemptTimeoutMs(requestTimeoutMs: number, deadlineAt: number | undefined, now: number): number {
  if (deadlineAt === undefined) return requestTimeoutMs;
  return Math.min(requestTimeoutMs, remainingMs(deadlineAt, now));
}
