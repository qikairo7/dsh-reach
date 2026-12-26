import { allowGreenMerge } from '../pr-review/merge-policy.ts';

let reviewed = false;
let current = true;
let score = -1;
let pending = false;
let merged = false;

export function grade(value: -1 | 0 | 74 | 75 | 100 | 101, cleanup: boolean) {
  if (reviewed || merged) return;
  reviewed = true;
  score = value;
  pending = cleanup;
}

export function advanceBase() {
  if (!merged) current = false;
}

export function merge() {
  if (allowGreenMerge(current, score, pending)) merged = true;
}

export const reviewedCurrentCommit = () => !merged || (reviewed && current);
export const vetoBlocksMerge = () => !merged || (score >= 75 && score <= 100 && !pending);
