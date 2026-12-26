export const MIN_REVIEW_PERCENT = 75;

export function allowGreenMerge(currentBase: boolean, scorePercent: number, pendingCleanup: boolean): boolean {
  return currentBase && scorePercent >= MIN_REVIEW_PERCENT && scorePercent <= 100 && !pendingCleanup;
}

export function confident(confidencePercent: number) {
  return confidencePercent >= 50 && confidencePercent <= 100;
}

export function allowReviewedMerge(
  currentBase: boolean,
  scorePercent: number,
  pendingCleanup: boolean,
  threshold: number,
  confidencePercent: number,
): boolean {
  return (
    confident(confidencePercent) &&
    allowGreenMerge(currentBase, scorePercent, pendingCleanup) &&
    threshold >= MIN_REVIEW_PERCENT &&
    scorePercent >= threshold
  );
}

export function allowCleanup(
  currentBase: boolean,
  permitted: boolean,
  candidate: boolean,
  recommended: boolean,
  confidencePercent: number,
): boolean {
  return currentBase && permitted && candidate && recommended && confident(confidencePercent);
}
