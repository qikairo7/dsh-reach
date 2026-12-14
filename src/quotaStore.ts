export interface ProviderUsageReading {
  readonly remaining: number;
  readonly at: number;
  readonly sku?: string;
  readonly paid?: boolean;
  readonly freeEligible?: boolean;
  readonly reason?: string;
}

export interface QuotaBucketReading {
  readonly providerId: string;
  readonly bucket: string;
  readonly period: string;
  readonly remaining: number;
  readonly limit?: number;
  readonly used?: number;
  readonly at: number;
  readonly observed: number;
  readonly freeEligible: boolean;
  readonly reason?: string;
}

export interface QuotaReservation {
  readonly id: string;
  readonly providerId: string;
  readonly bucket: string;
  readonly period: string;
  readonly amount: number;
  readonly createdAt: number;
  readonly expiresAt: number;
}

interface QuotaObservation {
  readonly providerId: string;
  readonly bucket: string;
  readonly period: string;
  readonly remaining: number;
  readonly limit?: number;
  readonly used?: number;
  readonly at: number;
  readonly observed: number;
  readonly freeEligible?: boolean;
  readonly reason?: string;
}

interface CachedQuotaReading {
  readonly value: unknown;
  readonly at: number;
  readonly observed?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function bucketKey(providerId: string, bucket: string, period: string): string {
  return `${providerId}\u0000${bucket}\u0000${period}`;
}

function dayKey(now: number, offsetMinutes: number): string {
  const shifted = new Date(now + offsetMinutes * 60_000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function beijingDayKey(now: number): string {
  return dayKey(now, 8 * 60);
}

const readings: Map<string, ProviderUsageReading> = new Map();
const observations: Map<string, number> = new Map();
const quotaBuckets: Map<string, QuotaBucketReading> = new Map();
const reservations: Map<string, QuotaReservation> = new Map();
const cooldowns: Map<string, number> = new Map();
const cachedReadings: Map<string, CachedQuotaReading> = new Map();
const cacheWatermarks: Map<string, number> = new Map();
const cacheProviderFloors: Map<string, number> = new Map();
const bucketProviderFloors: Map<string, number> = new Map();
const bucketIdentities: Map<string, string> = new Map();

let lastObservation = 0;
let lastReservation = 0;

export function nextUsageObservation(): number {
  lastObservation += 1;
  return lastObservation;
}

export function recordProviderUsage(providerId: string, usage: unknown, observed: number, now: number): void {
  if (!isRecord(usage)) return;
  const raw = usage.credits_remaining ?? usage.creditsRemaining ?? usage.remaining;
  if (typeof raw !== 'number' && (typeof raw !== 'string' || raw.trim() === '')) return;
  const remaining = Number(raw);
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

export function recordQuotaObservation(observation: QuotaObservation): boolean {
  const key = bucketKey(observation.providerId, observation.bucket, observation.period);
  const known = quotaBuckets.get(key);
  const floor = Math.max(known?.observed ?? -1, bucketProviderFloors.get(observation.providerId) ?? -1);
  if (observation.observed < floor) return false;
  quotaBuckets.set(key, {
    providerId: observation.providerId,
    bucket: observation.bucket,
    period: observation.period,
    remaining: Math.max(0, observation.remaining),
    ...(observation.limit === undefined ? {} : { limit: observation.limit }),
    ...(observation.used === undefined ? {} : { used: observation.used }),
    at: observation.at,
    observed: observation.observed,
    freeEligible: observation.freeEligible === true,
    ...(observation.reason === undefined ? {} : { reason: observation.reason }),
  });
  return true;
}

export interface ZhihuQuotaWrite {
  readonly bucket: string;
  readonly remaining: number;
  readonly limit?: number;
  readonly used?: number;
  readonly freeEligible?: boolean;
  readonly reason?: string;
}

export function recordZhihuQuotaObservations(
  writes: readonly ZhihuQuotaWrite[],
  observed: number,
  now: number,
  identity = '',
): Readonly<Record<string, boolean>> {
  const period = beijingDayKey(now);
  const accepted: Record<string, boolean> = {};
  for (const write of writes) {
    accepted[write.bucket] = recordQuotaObservation({
      providerId: 'zhihu',
      bucket: write.bucket,
      period,
      remaining: write.remaining,
      limit: write.limit,
      used: write.used,
      at: now,
      observed,
      freeEligible: write.freeEligible,
      reason: write.reason,
    });
    if (accepted[write.bucket] === true) {
      bucketIdentities.set(bucketKey('zhihu', write.bucket, period), identity);
    }
  }
  return accepted;
}

export function readZhihuBucketByIdentity(bucket: string, now: number, identity: string): QuotaBucketReading | undefined {
  const reading = readQuotaBucket('zhihu', bucket, beijingDayKey(now));
  if (reading === undefined) return undefined;
  return bucketIdentities.get(bucketKey('zhihu', bucket, reading.period)) === identity ? reading : undefined;
}

export function readQuotaBucket(providerId: string, bucket: string, period: string): QuotaBucketReading | undefined {
  return quotaBuckets.get(bucketKey(providerId, bucket, period));
}

function clearExpiredReservations(now: number): void {
  for (const [id, reservation] of reservations) {
    if (reservation.expiresAt <= now) reservations.delete(id);
  }
}

function reservedAmount(providerId: string, bucket: string, period: string): number {
  let total = 0;
  for (const reservation of reservations.values()) {
    if (reservation.providerId === providerId && reservation.bucket === bucket && reservation.period === period) {
      total += reservation.amount;
    }
  }
  return total;
}

export function availableQuota(providerId: string, bucket: string, period: string, now: number): number | undefined {
  clearExpiredReservations(now);
  const reading = readQuotaBucket(providerId, bucket, period);
  if (reading === undefined || !reading.freeEligible) return undefined;
  return Math.max(0, reading.remaining - reservedAmount(providerId, bucket, period));
}

export function reserveQuota({
  providerId,
  bucket,
  period,
  amount,
  now,
  ttlMs,
}: {
  readonly providerId: string;
  readonly bucket: string;
  readonly period: string;
  readonly amount: number;
  readonly now: number;
  readonly ttlMs: number;
}): QuotaReservation | undefined {
  if (!Number.isSafeInteger(amount) || amount < 1) return undefined;
  clearExpiredReservations(now);
  const blockedUntil = cooldowns.get(bucketKey(providerId, bucket, period));
  if (blockedUntil !== undefined && blockedUntil > now) return undefined;
  const available = availableQuota(providerId, bucket, period, now);
  if (available === undefined || available < amount) return undefined;
  lastReservation += 1;
  const reservation = {
    id: `quota-${lastReservation}`,
    providerId,
    bucket,
    period,
    amount,
    createdAt: now,
    expiresAt: now + Math.max(1, ttlMs),
  };
  reservations.set(reservation.id, reservation);
  return reservation;
}

export function releaseQuotaReservation(id: string): void {
  reservations.delete(id);
}

export function commitQuotaReservation(id: string, now: number): void {
  const reservation = reservations.get(id);
  if (reservation === undefined) return;
  reservations.delete(id);
  const key = bucketKey(reservation.providerId, reservation.bucket, reservation.period);
  const reading = quotaBuckets.get(key);
  if (reading === undefined) return;
  quotaBuckets.set(key, {
    ...reading,
    remaining: Math.max(0, reading.remaining - reservation.amount),
    used: reading.used === undefined ? reservation.amount : reading.used + reservation.amount,
    at: now,
    observed: nextUsageObservation(),
  });
  for (const cacheKey of [...cachedReadings.keys()]) {
    const segment = cacheKey.split('|')[0];
    if (segment === reservation.providerId || (reservation.providerId === 'zhihu' && segment === 'zhihu-site')) {
      cachedReadings.delete(cacheKey);
    }
  }
}

export function quarantineQuotaReservation(id: string, until: number): void {
  const reservation = reservations.get(id);
  if (reservation === undefined) return;
  reservations.set(id, { ...reservation, expiresAt: Math.max(reservation.expiresAt, until) });
  cooldowns.set(bucketKey(reservation.providerId, reservation.bucket, reservation.period), until);
}

export function quotaCooldownUntil(providerId: string, bucket: string, period: string): number | undefined {
  return cooldowns.get(bucketKey(providerId, bucket, period));
}

export function recordQuotaReading(providerId: string, value: unknown, at: number, observed?: number): boolean {
  const segment = providerId.split('|')[0];
  const floor = Math.max(
    cachedReadings.get(providerId)?.observed ?? -1,
    cacheWatermarks.get(providerId) ?? -1,
    cacheProviderFloors.get(segment) ?? -1,
  );
  if (observed !== undefined && observed < floor) return false;
  cachedReadings.set(providerId, { value, at, ...(observed === undefined ? {} : { observed }) });
  if (observed !== undefined) cacheWatermarks.set(providerId, observed);
  return true;
}

export function readQuotaReading(providerId: string, now: number, ttlMs: number): unknown | undefined {
  const entry = cachedReadings.get(providerId);
  if (entry === undefined) return undefined;
  if (now - entry.at >= ttlMs) {
    cachedReadings.delete(providerId);
    return undefined;
  }
  return entry.value;
}

export function clearProviderUsage(providerId: string): void {
  readings.delete(providerId);
  observations.set(providerId, nextUsageObservation());
  bucketProviderFloors.set(providerId, nextUsageObservation());
  cacheProviderFloors.set(providerId, nextUsageObservation());
  cachedReadings.delete(providerId);
  const cachedPrefix = `${providerId}|`;
  for (const key of cachedReadings.keys()) {
    if (key.startsWith(cachedPrefix)) cachedReadings.delete(key);
  }
  const prefix = `${providerId}\u0000`;
  for (const key of quotaBuckets.keys()) {
    if (key.startsWith(prefix)) quotaBuckets.delete(key);
  }
  for (const key of bucketIdentities.keys()) {
    if (key.startsWith(prefix)) bucketIdentities.delete(key);
  }
  for (const [id, reservation] of reservations) {
    if (reservation.providerId === providerId) reservations.delete(id);
  }
  for (const key of cooldowns.keys()) {
    if (key.startsWith(prefix)) cooldowns.delete(key);
  }
}
