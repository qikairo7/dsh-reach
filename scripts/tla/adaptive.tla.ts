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

export function review(score: 74 | 75 | 89 | 90 | 100 | 101, threshold: 50 | 75 | 90 | 101, pending: boolean, confidence: 49 | 50 | 100) {
  if (merged || cleaned) return;
  rejected = threshold < 75 || score < threshold || score > 100 || pending || confidence < 50;
  merged = allowReviewedMerge(current, score, pending, threshold, confidence);
}

export function cleanup(candidate: boolean, recommended: boolean, confidence: 49 | 50 | 100) {
  if (merged || cleaned) return;
  cleaned = allowCleanup(current, permitted, candidate, recommended, confidence);
  rejected = !candidate || !recommended || confidence < 50;
}

export const currentReview = () => !merged || (current && !rejected);
export const boundedCleanup = () => !cleaned || (permitted && current && !rejected);
