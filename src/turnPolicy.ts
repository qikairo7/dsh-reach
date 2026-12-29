export function canRetainDocument(active: boolean, owner: boolean, cancelled: boolean): boolean {
  return active && owner && !cancelled;
}

export function endsTurn(active: number, ending: number): boolean {
  return active === ending;
}

export function reusableInTurn(age: number, ttl: number, cancelled: boolean): boolean {
  return !cancelled && age >= 0 && age < ttl;
}

export function reuseMissing(status: number, age: number, ttl: number, cancelled: boolean): boolean {
  return (status === 404 || status === 410) && reusableInTurn(age, ttl, cancelled);
}

export function fetchCacheAccess(eligible: boolean, requestScoped: boolean): 'enabled' | 'bypass' | 'disabled' {
  if (eligible) return 'enabled';
  return requestScoped ? 'bypass' : 'disabled';
}
