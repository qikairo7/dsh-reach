import { acceptQuotaObservation, quotaRemaining, sharedRemaining } from './quotaPolicy.ts';
import { SETTINGS_SPEC } from './settings.ts';
export interface ProviderUsageReading {
  readonly remaining: number;
  readonly at: number;
  readonly sku?: string;
  readonly paid?: boolean;
}
export interface QuotaBucketReading {
  readonly providerId: string;
  readonly identity: string;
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
  readonly providerId: string;
  readonly identity: string;
}
interface QuotaObservation {
  readonly providerId: string;
  readonly identity?: string;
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
interface CachedQuotaVersion {
  readonly version: number;
  readonly at: number;
}
const QUOTA_CACHE_VERSION_RETENTION_MS = 60_000;
const QUOTA_CACHE_NETWORK_MODES = (() => {
  const spec = SETTINGS_SPEC.find((candidate) => candidate.kind === 'enum' && candidate.path.endsWith('.networkMode'));
  if (spec === undefined || spec.kind !== 'enum') throw new TypeError('missing networkMode setting spec');
  return spec.values;
})();
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}
function bucketKey(providerId: string, bucket: string, period: string, identity = ''): string {
  return `${providerId}\u0000${identity}\u0000${bucket}\u0000${period}`;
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
export function slotQuotaCacheKey(providerId: string, slot: number, fingerprint: string, networkMode?: string): string {
  return `${providerId}|slot${slot}|${fingerprint.slice(0, 16)}|${networkMode ?? 'auto'}`;
}
const readings: Map<string, ProviderUsageReading> = new Map();
const observations: Map<string, number> = new Map();
const quotaBuckets: Map<string, QuotaBucketReading> = new Map();
const cachedReadings: Map<string, CachedQuotaReading> = new Map();
const quotaCacheVersions: Map<string, CachedQuotaVersion> = new Map();
const cacheWatermarks: Map<string, number> = new Map();
interface SharedQuotaLedger {
  remaining: number;
}
const sharedLedgers: Map<string, SharedQuotaLedger> = new Map();
function sharedLedgerKey(providerId: string, bucket: string, period: string, identity: string): string {
  const parts = identity.split('|');
  return `${providerId}\u0000${parts[0] ?? ''}\u0000${parts[1] ?? ''}\u0000${bucket}\u0000${period}`;
}
let lastObservation = 0;
export function nextUsageObservation(): number {
  lastObservation += 1;
  return lastObservation;
}
export function recordProviderUsage(providerId: string, usage: unknown, observed: number, now: number, identity = ''): void {
  if (!isRecord(usage)) return;
  const raw = usage.credits_remaining ?? usage.creditsRemaining ?? usage.remaining;
  if (typeof raw !== 'number' && (typeof raw !== 'string' || raw.trim() === '')) return;
  const remaining = Number(raw);
  if (!Number.isFinite(remaining)) return;
  const key = identity ? `${providerId}|${identity}` : providerId;
  const known = observations.get(key);
  if (known !== undefined && observed < known) return;
  observations.set(key, observed);
  readings.set(key, {
    remaining,
    at: now,
    ...(typeof usage.sku === 'string' && usage.sku.length > 0 ? { sku: usage.sku } : {}),
    ...(typeof usage.paid === 'boolean' ? { paid: usage.paid } : {}),
  });
}
export function readProviderUsage(providerId: string, identity = ''): ProviderUsageReading | undefined {
  return readings.get(identity ? `${providerId}|${identity}` : providerId);
}
export function recordQuotaObservation(observation: QuotaObservation): boolean {
  const identity = observation.identity ?? '';
  const key = bucketKey(observation.providerId, observation.bucket, observation.period, identity);
  const known = quotaBuckets.get(key);
  const floor = known?.observed ?? -1;
  if (!acceptQuotaObservation(observation.observed, floor)) return false;
  const remaining = quotaRemaining(observation.remaining);
  quotaBuckets.set(key, {
    providerId: observation.providerId,
    identity,
    bucket: observation.bucket,
    period: observation.period,
    remaining,
    ...(observation.limit === undefined ? {} : { limit: observation.limit }),
    ...(observation.used === undefined ? {} : { used: observation.used }),
    at: observation.at,
    observed: observation.observed,
    freeEligible: observation.freeEligible === true,
    ...(observation.reason === undefined ? {} : { reason: observation.reason }),
  });
  const ledgerKey = sharedLedgerKey(observation.providerId, observation.bucket, observation.period, identity);
  const ledger = sharedLedgers.get(ledgerKey);
  if (ledger === undefined) sharedLedgers.set(ledgerKey, { remaining });
  else ledger.remaining = sharedRemaining(ledger.remaining, remaining);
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
      identity,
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
  }
  return accepted;
}
export function readZhihuBucketByIdentity(bucket: string, now: number, identity: string): QuotaBucketReading | undefined {
  return readQuotaBucket('zhihu', bucket, beijingDayKey(now), identity);
}
export function readQuotaBucket(providerId: string, bucket: string, period: string, identity = ''): QuotaBucketReading | undefined {
  return quotaBuckets.get(bucketKey(providerId, bucket, period, identity));
}
export function invalidateQuotaCaches(reservation: Pick<QuotaReservation, 'providerId' | 'identity'>, now: number): void {
  let pruned = false;
  const invalidate = (cacheId: string): void => {
    if (!pruned) {
      pruneQuotaCacheVersions(now);
      pruned = true;
    }
    invalidateQuotaCache(cacheId, now);
  };
  const identityParts = reservation.identity.split('|');
  for (const cacheKey of [...cachedReadings.keys()]) {
    if (identityParts.length >= 3 && identityParts[2] !== '') {
      const [cacheProvider, cacheBaseURL, cacheFingerprint] = cacheKey.split('|');
      const familyMatches =
        cacheProvider === identityParts[0] ||
        (identityParts[0] === 'zhihu' && (cacheProvider === 'zhihu' || cacheProvider === 'zhihu-site'));
      if (familyMatches && cacheBaseURL === identityParts[1] && cacheFingerprint === identityParts[2]) {
        invalidate(cacheKey);
      }
      continue;
    }
    const segment = cacheKey.split('|')[0];
    if (segment === reservation.providerId || (reservation.providerId === 'zhihu' && segment === 'zhihu-site')) {
      invalidate(cacheKey);
    }
  }
  if (identityParts.length >= 3 && identityParts[2] !== '') {
    const [family, baseURL, fingerprint] = identityParts;
    if (family !== undefined && baseURL !== undefined && fingerprint !== undefined) {
      const providers = new Set([family, ...(family === 'zhihu' ? ['zhihu-site'] : [])]);
      for (const providerId of providers) {
        for (const networkMode of QUOTA_CACHE_NETWORK_MODES) {
          invalidate(`${providerId}|${baseURL}|${fingerprint}|${networkMode}`);
        }
      }
    }
  }
  if (identityParts.length >= 3 && identityParts[2].length >= 16) {
    const providers = new Set([identityParts[0], ...(identityParts[0] === 'zhihu' ? ['zhihu-site'] : [])]);
    for (const providerId of providers) {
      for (let slot = 1; slot <= 8; slot += 1) {
        for (const networkMode of QUOTA_CACHE_NETWORK_MODES) {
          invalidate(slotQuotaCacheKey(providerId, slot, identityParts[2], networkMode));
        }
      }
    }
  }
}
function pruneQuotaCacheVersions(now: number): void {
  for (const [cacheId, entry] of quotaCacheVersions) {
    if (now - entry.at >= QUOTA_CACHE_VERSION_RETENTION_MS) quotaCacheVersions.delete(cacheId);
  }
}
function invalidateQuotaCache(cacheId: string, now: number): void {
  cachedReadings.delete(cacheId);
  quotaCacheVersions.set(cacheId, { version: (quotaCacheVersions.get(cacheId)?.version ?? 0) + 1, at: now });
}
export function quotaCacheVersion(cacheId: string, now: number): number {
  pruneQuotaCacheVersions(now);
  return quotaCacheVersions.get(cacheId)?.version ?? 0;
}
export function effectiveQuotaRemaining(providerId: string, bucket: string, period: string, identity = ''): number | undefined {
  const reading = readQuotaBucket(providerId, bucket, period, identity);
  if (reading === undefined) return undefined;
  const ledger = sharedLedgers.get(sharedLedgerKey(providerId, bucket, period, identity));
  if (ledger === undefined) return reading.remaining;
  return sharedRemaining(reading.remaining, ledger.remaining);
}
export function recordQuotaReading(providerId: string, value: unknown, at: number, observed?: number): boolean {
  const floor = Math.max(cachedReadings.get(providerId)?.observed ?? -1, cacheWatermarks.get(providerId) ?? -1);
  if (observed !== undefined && !acceptQuotaObservation(observed, floor)) return false;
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
