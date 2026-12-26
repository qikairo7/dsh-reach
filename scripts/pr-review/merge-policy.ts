export const MIN_REVIEW_PERCENT = 75;

export function allowGreenMerge(currentBase: boolean, scorePercent: number, pendingCleanup: boolean): boolean {
  return currentBase && scorePercent >= MIN_REVIEW_PERCENT && scorePercent <= 100 && !pendingCleanup;
}
