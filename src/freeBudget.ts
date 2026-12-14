import type { Clock } from './deadline.ts';
import type { AttemptContext, AttemptGuard, AttemptGuardDecision, AttemptPermit } from './providerRunner.ts';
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
import { hasHan } from './text.ts';

export type FreeAccessMode = 'keyless' | 'daily-quota' | 'local';

export type FreeBudgetQuotaLoader = (providerId: string, signal?: AbortSignal) => Promise<unknown>;

interface FreeBudgetSettings {
  readonly requestTimeoutMs?: number;
  readonly breakerCooldownMs?: number;
}

interface FreeBudgetOptions {
  readonly settings: () => FreeBudgetSettings;
  readonly clock: Clock;
  readonly loadQuota?: FreeBudgetQuotaLoader;
  readonly quotaRefreshWindowMs?: number;
  readonly reservationTtlMs?: number;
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
  declare loadQuota: FreeBudgetQuotaLoader | undefined;
  declare quotaRefreshWindowMs: number;
  declare reservationTtlMs: number;
  declare failureCooldownMs: number;
  declare quotaInFlight: Map<string, Promise<unknown>>;
  declare quotaFailureUntil: Map<string, number>;

  constructor({
    settings,
    clock,
    loadQuota,
    quotaRefreshWindowMs = 300_000,
    reservationTtlMs = 120_000,
    failureCooldownMs,
  }: FreeBudgetOptions) {
    this.settings = settings;
    this.clock = clock;
    this.loadQuota = loadQuota;
    this.quotaRefreshWindowMs = quotaRefreshWindowMs;
    this.reservationTtlMs = reservationTtlMs;
    this.failureCooldownMs = failureCooldownMs ?? settings().breakerCooldownMs ?? 300_000;
    this.quotaInFlight = new Map();
    this.quotaFailureUntil = new Map();
  }

  private async refreshZhihu(signal?: AbortSignal): Promise<void> {
    if (this.loadQuota === undefined) return;
    const active = this.quotaInFlight.get('zhihu');
    if (active !== undefined) {
      await active;
      return;
    }
    const observed = nextUsageObservation();
    const initiatedAt = this.clock();
    const pending = this.loadQuota('zhihu', signal);
    this.quotaInFlight.set('zhihu', pending);
    try {
      const reading = await pending;
      this.observeZhihu(reading, observed, initiatedAt);
      this.quotaFailureUntil.delete('zhihu');
    } catch (error) {
      this.quotaFailureUntil.set('zhihu', this.clock() + this.failureCooldownMs);
      throw error;
    } finally {
      if (this.quotaInFlight.get('zhihu') === pending) this.quotaInFlight.delete('zhihu');
    }
  }

  private observeZhihu(reading: unknown, observed: number, now: number): void {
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
    recordZhihuQuotaObservations(writes, observed, now);
  }

  private async ensureZhihuQuota(
    buckets: readonly ('global' | 'site')[],
    signal?: AbortSignal,
    now: number = this.clock(),
  ): Promise<string | undefined> {
    const period = beijingDayKey(now);
    const fresh = buckets.every((bucket) => {
      const reading = readQuotaBucket('zhihu', bucket, period);
      return reading !== undefined && now - reading.at < this.quotaRefreshWindowMs;
    });
    if (!fresh) {
      const failedUntil = this.quotaFailureUntil.get('zhihu');
      if (failedUntil !== undefined && failedUntil > now) return 'quota refresh is cooling down';
      if (this.loadQuota === undefined) return 'free quota cannot be verified';
      try {
        await this.refreshZhihu(signal);
      } catch {
        return 'quota refresh failed';
      }
    }
    for (const bucket of buckets) {
      const blockedUntil = quotaCooldownUntil('zhihu', bucket, period);
      if (blockedUntil !== undefined && blockedUntil > now) return `${bucket} quota is cooling down`;
      const available = availableQuota('zhihu', bucket, period, now);
      if (available === undefined) return `${bucket} free quota is unavailable`;
      if (available < 1) return `${bucket} free quota is exhausted`;
    }
    return undefined;
  }

  private reserveZhihu(providerId: string, request: unknown, now: number = this.clock()): { state?: FreeBudgetState; reason?: string } {
    const period = beijingDayKey(now);
    const reserved: QuotaReservation[] = [];
    for (const bucket of zhihuBuckets(providerId, request)) {
      const reservation = reserveQuota({
        providerId: 'zhihu',
        bucket,
        period,
        amount: 1,
        now,
        ttlMs: this.reservationTtlMs,
      });
      if (reservation === undefined) {
        for (const held of reserved) releaseQuotaReservation(held.id);
        return { reason: `${bucket} free quota could not be reserved` };
      }
      reserved.push(reservation);
    }
    return { state: { provider: 'zhihu', access: 'daily-quota', reservations: reserved } };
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
    const buckets = zhihuBuckets(context.provider, context.request);
    const initiatedAt = this.clock();
    const problem = await this.ensureZhihuQuota(buckets, context.signal, initiatedAt);
    if (problem !== undefined) return { skip: `Zhihu ${problem}` };
    const reserved = this.reserveZhihu(context.provider, context.request, initiatedAt);
    if (reserved.state === undefined) return { skip: `Zhihu ${reserved.reason ?? 'free quota could not be reserved'}` };
    return {
      permit: {
        source: 'free-budget',
        state: reserved.state,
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
