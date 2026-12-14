import type { Clock } from './deadline.ts';
import type { AttemptContext, AttemptGuard, AttemptGuardDecision, AttemptPermit } from './providerRunner.ts';
import type { KeyPreflightHandle } from './keyring.ts';
import { fetchProviderQuota } from './quota.ts';
import {
  availableQuota,
  beijingDayKey,
  commitQuotaReservation,
  nextUsageObservation,
  quarantineQuotaReservation,
  quotaCooldownUntil,
  readQuotaBucket,
  recordZhihuQuotaObservations,
  releaseQuotaReservation,
  reserveQuota,
  type QuotaReservation,
  type ZhihuQuotaWrite,
} from './quotaStore.ts';
import { quotaIdentityFor } from './quotaIdentity.ts';
import type { HealthSettings } from './probe.ts';
import { providerSettings } from './settings.ts';
import { hasHan } from './text.ts';

export type FreeAccessMode = 'keyless' | 'daily-quota' | 'local';

interface FreeBudgetSettings {
  readonly requestTimeoutMs?: number;
  readonly breakerCooldownMs?: number;
}

interface FreeBudgetOptions {
  readonly settings: () => FreeBudgetSettings;
  readonly clock: Clock;
  readonly failureCooldownMs?: number;
}

interface FreeBudgetState {
  readonly provider: string;
  readonly access: FreeAccessMode;
  readonly reservations: readonly QuotaReservation[];
}

interface ZhihuQuotaReading {
  readonly global?: { readonly remaining?: unknown; readonly limit?: unknown; readonly used?: unknown };
  readonly site?: { readonly remaining?: unknown; readonly limit?: unknown; readonly used?: unknown };
}

type BudgetRoute =
  | { readonly kind: 'keyless'; readonly reason: string }
  | { readonly kind: 'local'; readonly reason: string }
  | { readonly kind: 'zhihu' }
  | { readonly kind: 'blocked'; readonly reason: string };

const ROUTES: Readonly<Record<string, BudgetRoute>> = Object.freeze({
  anysearch: {
    kind: 'keyless',
    reason: 'AnySearch anonymous access uses the daily free quota and must omit the API key.',
  },
  keenable: {
    kind: 'keyless',
    reason: 'Keenable keyless requests are free and do not draw on mixed or lagging account balance.',
  },
  tavily: {
    kind: 'keyless',
    reason: 'Tavily keyless Search and Extract are free; account credits are not spent.',
  },
  exa: {
    kind: 'keyless',
    reason: 'Exa MCP web_search_exa and web_fetch_exa are officially keyless and rate limited.',
  },
  firecrawl: {
    kind: 'keyless',
    reason: 'Firecrawl Search and Scrape are officially keyless and rate limited per IP.',
  },
  crawl4ai: {
    kind: 'blocked',
    reason: 'Crawl4AI balance combines monthly plan and purchased credits, so automatic use cannot prove it spends free credit.',
  },
  zhihu: { kind: 'zhihu' },
  'zhihu-site': { kind: 'zhihu' },
  http: { kind: 'local', reason: 'Direct HTTP does not spend a provider account balance.' },
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function withFreeAccess<Request>(request: Request, freeAccess: FreeAccessMode): Request {
  if (!isRecord(request)) return request;
  return { ...request, freeAccess };
}

function queryOf(request: unknown): string {
  return isRecord(request) && typeof request.query === 'string' ? request.query : '';
}

function explicitZhihuSite(query: string): boolean {
  return /(?:^|\s)site:(?:www\.)?zhihu\.com(?:\s|$)/iu.test(query);
}

function zhihuBuckets(provider: string, request: unknown): readonly ('global' | 'site')[] {
  if (provider === 'zhihu-site') return ['site'];
  const query = queryOf(request);
  if (explicitZhihuSite(query)) return ['site'];
  return hasHan(query) ? ['global', 'site'] : ['global'];
}

function isBudgetState(value: object | undefined): value is FreeBudgetState {
  if (value === undefined || !('provider' in value) || !('access' in value) || !('reservations' in value)) return false;
  return Array.isArray(value.reservations);
}

export class FreeBudgetGuard<Request, Result = unknown> implements AttemptGuard<Request, Result> {
  declare settings: () => FreeBudgetSettings;
  declare clock: Clock;
  declare failureCooldownMs: number;

  constructor({ settings, clock, failureCooldownMs }: FreeBudgetOptions) {
    this.settings = settings;
    this.clock = clock;
    this.failureCooldownMs = failureCooldownMs ?? settings().breakerCooldownMs ?? 300_000;
  }

  async begin(context: AttemptContext<Request>): Promise<AttemptGuardDecision<Request>> {
    const route = ROUTES[context.provider];
    if (route === undefined) return { skip: 'no verified free access route' };
    if (route.kind === 'blocked') return { skip: route.reason };
    if (route.kind === 'keyless') {
      return {
        permit: {
          source: 'free-budget',
          state: { provider: context.provider, access: 'keyless', reservations: [] },
        },
        request: withFreeAccess(context.request, 'keyless'),
      };
    }
    if (route.kind === 'local') {
      return {
        permit: {
          source: 'free-budget',
          state: { provider: context.provider, access: 'local', reservations: [] },
        },
      };
    }
    return {
      permit: {
        source: 'free-budget',
        state: { provider: context.provider, access: 'daily-quota', reservations: [] },
      },
      request: withFreeAccess(context.request, 'daily-quota'),
    };
  }

  commit(permit: AttemptPermit, result: Result): Result {
    if (!isBudgetState(permit.state)) return result;
    const now = this.clock();
    for (const reservation of permit.state.reservations) commitQuotaReservation(reservation.id, now);
    return result;
  }

  fail(permit: AttemptPermit, _error: unknown): void {
    if (!isBudgetState(permit.state)) return;
    const until = this.clock() + this.failureCooldownMs;
    for (const reservation of permit.state.reservations) quarantineQuotaReservation(reservation.id, until);
  }
}

export interface ZhihuKeyPreflightOptions {
  readonly settings: () => HealthSettings;
  readonly clock: Clock;
  readonly probeQuota?: (providerId: string, key: string, signal?: AbortSignal) => Promise<unknown>;
  readonly quotaRefreshWindowMs?: number;
  readonly reservationTtlMs?: number;
  readonly failureCooldownMs?: number;
}

function abortSignalOf(args: readonly unknown[]): AbortSignal | undefined {
  const candidate = args[1];
  if (candidate !== null && typeof candidate === 'object' && 'aborted' in candidate) {
    return candidate as AbortSignal;
  }
  return undefined;
}

function observeZhihuReading(reading: unknown, observed: number, now: number, identity: string): void {
  if (!isRecord(reading)) return;
  const grouped = reading as ZhihuQuotaReading;
  const writes: ZhihuQuotaWrite[] = [];
  for (const bucket of ['global', 'site'] as const) {
    const value = grouped[bucket];
    const remaining = typeof value?.remaining === 'number' ? value.remaining : Number.NaN;
    if (!Number.isFinite(remaining)) continue;
    writes.push({
      bucket,
      remaining,
      ...(typeof value?.limit === 'number' ? { limit: value.limit } : {}),
      ...(typeof value?.used === 'number' ? { used: value.used } : {}),
      freeEligible: remaining > 0,
      reason: 'Zhihu reports independent natural-day free buckets for global and site search.',
    });
  }
  recordZhihuQuotaObservations(writes, observed, now, identity);
}

export function createZhihuKeyPreflight(options: ZhihuKeyPreflightOptions) {
  const refreshWindowMs = options.quotaRefreshWindowMs ?? 300_000;
  const reservationTtlMs = options.reservationTtlMs ?? 120_000;
  const failureCooldownMs = options.failureCooldownMs ?? 300_000;
  const probesInFlight = new Map<string, Promise<void>>();
  const probeFailureUntil = new Map<string, number>();

  const probeOnce = async (providerId: string, key: string, identity: string, signal?: AbortSignal): Promise<void> => {
    const active = probesInFlight.get(identity);
    if (active !== undefined) {
      await active;
      return;
    }
    const initiatedAt = options.clock();
    const pending = (async (): Promise<void> => {
      if (options.probeQuota !== undefined) {
        const reading = await options.probeQuota(providerId, key, signal);
        observeZhihuReading(reading, nextUsageObservation(), initiatedAt, identity);
      } else {
        await fetchProviderQuota(providerId, {
          settings: options.settings,
          resolveKey: Object.assign(async () => key, { all: async () => [key] }),
          providers: undefined,
          signal,
          now: options.clock,
        });
      }
    })();
    probesInFlight.set(identity, pending);
    try {
      await pending;
      probeFailureUntil.delete(identity);
    } catch (error) {
      probeFailureUntil.set(identity, options.clock() + failureCooldownMs);
      throw error;
    } finally {
      if (probesInFlight.get(identity) === pending) probesInFlight.delete(identity);
    }
  };

  const beforeKey = async (
    providerId: string,
    key: string,
    method: string,
    args: readonly unknown[],
  ): Promise<KeyPreflightHandle | null> => {
    const signal = abortSignalOf(args);
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const config = providerSettings(options.settings(), 'zhihu');
    const baseURL = typeof config?.baseURL === 'string' ? config.baseURL : '';
    const identity = quotaIdentityFor('zhihu', baseURL, key);
    const buckets = zhihuBuckets(providerId, args[0]);
    const initiatedAt = options.clock();
    const period = beijingDayKey(initiatedAt);
    const trusted = buckets.every((bucket) => {
      const reading = readQuotaBucket('zhihu', bucket, period, identity);
      return reading !== undefined && initiatedAt - reading.at < refreshWindowMs;
    });
    if (!trusted) {
      const failedUntil = probeFailureUntil.get(identity);
      if (failedUntil !== undefined && failedUntil > initiatedAt) return null;
      try {
        await probeOnce(providerId, key, identity, signal);
      } catch {
        return null;
      }
      if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    }
    const reserved: QuotaReservation[] = [];
    const releasePartial = () => {
      for (const held of reserved) releaseQuotaReservation(held.id);
    };
    for (const bucket of buckets) {
      const blockedUntil = quotaCooldownUntil('zhihu', bucket, period, identity);
      if (blockedUntil !== undefined && blockedUntil > initiatedAt) {
        releasePartial();
        return null;
      }
      const available = availableQuota('zhihu', bucket, period, initiatedAt, identity);
      if (available === undefined || available < 1) {
        releasePartial();
        return null;
      }
      const reservation = reserveQuota({
        providerId: 'zhihu',
        bucket,
        period,
        amount: 1,
        now: initiatedAt,
        ttlMs: reservationTtlMs,
        identity,
      });
      if (reservation === undefined) {
        releasePartial();
        return null;
      }
      reserved.push(reservation);
    }
    return {
      token: reserved,
      commit: (token) => {
        for (const reservation of token as QuotaReservation[]) commitQuotaReservation(reservation.id, options.clock());
      },
      release: (token) => {
        const until = options.clock() + failureCooldownMs;
        for (const reservation of token as QuotaReservation[]) quarantineQuotaReservation(reservation.id, until);
      },
    };
  };

  return { beforeKey };
}
