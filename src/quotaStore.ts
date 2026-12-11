export interface ProviderUsageReading {
  readonly remaining: number;
  readonly at: number;
  readonly sku?: string;
  readonly paid?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

const readings: Map<string, ProviderUsageReading> = new Map();
const observations: Map<string, number> = new Map();

let lastObservation = 0;

export function nextUsageObservation(): number {
  lastObservation += 1;
  return lastObservation;
}

export function recordProviderUsage(providerId: string, usage: unknown, observed: number, now: number): void {
  if (!isRecord(usage)) return;
  const remaining = Number(usage.credits_remaining ?? usage.creditsRemaining ?? usage.remaining);
  if (!Number.isFinite(remaining)) return;
  const known = observations.get(providerId);
  if (known !== undefined && observed < known) return;
  observations.set(providerId, observed);
  readings.set(providerId, {
    remaining,
    at: now,
    ...(typeof usage.sku === 'string' && usage.sku.length > 0 ? { sku: usage.sku } : {}),
    ...(typeof usage.paid === 'boolean' ? { paid: usage.paid } : {}),
  });
}

export function readProviderUsage(providerId: string): ProviderUsageReading | undefined {
  return readings.get(providerId);
}

export function clearProviderUsage(providerId: string): void {
  readings.delete(providerId);
  observations.delete(providerId);
}
