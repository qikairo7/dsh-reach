import type { RouteMode } from './routingPolicy.ts';

export function fastSearchLimit(fallbacks: number): number {
  return fallbacks === 0 ? 1 : 2;
}

export function canAttempt(attempts: number, limit: number): boolean {
  return attempts < limit;
}

export function preferFastSource(mode: RouteMode, eligible: boolean): boolean {
  return mode === 'fast' && eligible;
}

export function stopAfterCloudSkip(hasFailure: boolean, dispatched: boolean): boolean {
  return hasFailure && !dispatched;
}

export function cloudFetchLimit(enabled: boolean, mode: RouteMode, sources: number): number {
  if (!enabled) return 0;
  if (mode === 'fast') return 1;
  if (mode === 'auto') return 2;
  if (sources < 1) return 1;
  return sources > 3 ? 3 : sources;
}

export function attemptsAfterSkip(attempts: number, dispatched: boolean): number {
  return dispatched ? attempts + 1 : attempts;
}

export function cloudLimitAfterRejection(mode: RouteMode, limit: number, status: number): number {
  return mode === 'fast' && limit === 1 && status === 401 ? 2 : limit;
}
