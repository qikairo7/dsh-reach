export function canStartVerification(ready: boolean, stopped: boolean, active: number, limit: number): boolean {
  return ready && !stopped && active < limit;
}

export function canReleaseLease(current: string, expected: string): boolean {
  return current === expected;
}
