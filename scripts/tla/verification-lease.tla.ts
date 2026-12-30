import { canReleaseLease } from '../verification-policy.ts';

type Actor = 'first' | 'second';
let owner = 'none';
let ownershipPreserved = true;
let firstAcquired = false;
let secondAcquired = false;

export function acquire(actor: Actor) {
  if (owner === 'none') {
    owner = actor;
    if (actor === 'first') firstAcquired = true;
    else secondAcquired = true;
  }
}

export function release(actor: Actor) {
  if (owner !== 'none' && canReleaseLease(owner, actor)) {
    ownershipPreserved = ownershipPreserved && owner === actor;
    owner = 'none';
  }
}

export const onlyOwnerReleases = () => ownershipPreserved;
export const acquisitionPrecedesOwnership = () => (owner !== 'first' || firstAcquired) && (owner !== 'second' || secondAcquired);
