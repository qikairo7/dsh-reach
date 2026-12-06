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

export function recordProviderUsage(providerId: string, usage: unknown): void {
  if (!isRecord(usage)) return;
  const remaining = Number(usage.credits_remaining ?? usage.creditsRemaining ?? usage.remaining);
  if (!Number.isFinite(remaining)) return;
  readings.set(providerId, {
    remaining,
    at: Date.now(),
    ...(typeof usage.sku === 'string' && usage.sku.length > 0 ? { sku: usage.sku } : {}),
    ...(typeof usage.paid === 'boolean' ? { paid: usage.paid } : {}),
  });
}

export function readProviderUsage(providerId: string): ProviderUsageReading | undefined {
  return readings.get(providerId);
}
