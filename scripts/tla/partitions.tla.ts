import { acceptsPartition, mergedHit } from '../e2e-ci-policy.ts';

type Hit = 0 | 1;
let left = false;
let right = false;
let expected = 0;
let observed = 0;
let wrongAttempt = false;
let misplaced = false;
let incomplete = false;

export function receive(first: boolean, current: boolean, assigned: boolean, complete: boolean, hit: Hit) {
  if (acceptsPartition(current, assigned, complete)) {
    if (!current) wrongAttempt = true;
    if (!assigned) misplaced = true;
    if (!complete) incomplete = true;
    if (first) left = true;
    else right = true;
    if (hit === 1) expected = 1;
    observed = mergedHit(observed, hit);
  }
}

export const sameAttempt = () => !wrongAttempt;
export const ownPartition = () => !misplaced;
export const completeEvidence = () => !incomplete;
export const coverageUnion = () => !(left && right) || expected === observed;
