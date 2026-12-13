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

export function isInternalDeadline(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true && signal.reason?.name === 'TimeoutError';
}

export function attemptTimeoutMs(requestTimeoutMs: number, deadlineAt: number | undefined, now: number): number {
  if (deadlineAt === undefined) return requestTimeoutMs;
  return Math.min(requestTimeoutMs, remainingMs(deadlineAt, now));
}
