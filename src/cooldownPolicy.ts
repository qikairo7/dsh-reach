export function newerDeadline(current: number, candidate: number) {
  return candidate > current ? candidate : current;
}

export function activeDeadline(until: number, now: number) {
  return until > now ? until : 0;
}
