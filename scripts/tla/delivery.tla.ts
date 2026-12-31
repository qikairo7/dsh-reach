import { allowDelivery } from '../delivery-policy.ts';

let current = true;
let healthy = false;
let merged = false;
let risky = false;
let reviewed = false;
let incomplete = false;

export function supersede() {
  if (!merged) current = false;
}

export function verify(success: boolean) {
  if (!merged) healthy = success;
}

export function attempt(eligible: boolean, redLine: boolean, accepted: boolean, full: boolean, verified: boolean) {
  if (merged) return;
  risky = !eligible || redLine;
  reviewed = accepted;
  incomplete = full && !verified;
  merged = allowDelivery(eligible, redLine, reviewed, current, full, verified, healthy);
}

export const authorizedMerge = () => !merged || (!risky && reviewed && current && !incomplete && healthy);
