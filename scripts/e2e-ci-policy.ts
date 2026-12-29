export function acceptsPartition(current: boolean, assigned: boolean, complete: boolean): boolean {
  return current && assigned && complete;
}

export function mergedHit(previous: number, incoming: number): number {
  return incoming > previous ? incoming : previous;
}
