import { allowCleanup, allowReviewedMerge } from '../pr-review/merge-policy.ts';

let current = true;
let permitted = true;
let merged = false;
let cleaned = false;
let rejected = false;

export function changeBase() {
  if (!merged && !cleaned) current = false;
}

export function revoke() {
  if (!merged && !cleaned) permitted = false;
}

export function review(score: 74 | 75 | 89 | 90 | 100 | 101, threshold: 50 | 75 | 90 | 101, pending: boolean) {
  if (merged || cleaned) return;
  rejected = threshold < 75 || score < threshold || score > 100 || pending;
  merged = allowReviewedMerge(current, score, pending, threshold);
}

export function cleanup(candidate: boolean, recommended: boolean) {
  if (merged || cleaned) return;
  cleaned = allowCleanup(current, permitted, candidate, recommended);
  rejected = !candidate || !recommended;
}

export const currentReview = () => !merged || (current && !rejected);
export const boundedCleanup = () => !cleaned || (permitted && current && !rejected);
