import type { Clock } from './deadline.ts';
import type { AttemptContext, AttemptGuard, AttemptGuardDecision } from './providerRunner.ts';
import type { KeyPreflightHandle, KeyPreflightSkipObserver } from './keyring.ts';
import { classifyFailure } from './errors.ts';
import { fetchProviderQuota, tavilyConfirmedFreeRemaining, type parseTavilyQuota } from './quota.ts';
import { findConfirmedTavilySlot, type DetailedKeyResolver } from './tavilyConfirmation.ts';
import {
  evaluateKeenableMonthlyFree,
  fetchKeenableBilling,
  fetchKeenableMonthlyUsage,
  KEENABLE_FREE_SAFETY_MARGIN_UNITS,
  KEENABLE_MONTHLY_FREE_UNITS,
  type KeenableFreeOperation,
} from './keenableFree.ts';
import {
  availableQuota,
  beijingDayKey,
  commitQuotaReservation,
  nextUsageObservation,
  quarantineQuotaReservation,
  quotaCooldownUntil,
  readQuotaBucket,
  recordQuotaObservation,
  releaseQuotaReservation,
  reserveQuota,
  sharedFreeQuotaBlocked,
  utcMonthKey,
  type QuotaReservation,
} from './quotaStore.ts';
import { KEENABLE_OFFICIAL_BASE_URL, quotaIdentityFor, TAVILY_OFFICIAL_BASE_URL } from './quotaIdentity.ts';
import type { HealthSettings } from './probe.ts';
import { providerSettings } from './settings.ts';
import { hasHan } from './text.ts';

export type FreeAccessMode = 'keyless' | 'daily-quota' | 'local' | 'keyed' | 'prepaid';

interface FreeBudgetSettings {
  readonly requestTimeoutMs?: number;
  readonly breakerCooldownMs?: number;
}

interface FreeBudgetOptions {
  readonly settings: () => FreeBudgetSettings;
  readonly clock: Clock;
}

type BudgetRoute =
  | { readonly kind: 'keyless'; readonly reason: string }
  | { readonly kind: 'local'; readonly reason: string }
  | { readonly kind: 'keyed'; readonly reason: string }
  | { readonly kind: 'prepaid'; readonly reason: string }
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
    kind: 'keyed',
    reason: 'Crawl4AI uses the configured key directly; view the remaining balance in the provider dashboard.',
  },
  tinyfish: {
    kind: 'prepaid',
    reason: 'TinyFish uses a prepaid wallet balance; the key preflight checks the official balance before each automatic use.',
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

export class FreeBudgetGuard<Request, Result = unknown> implements AttemptGuard<Request, Result> {
  declare settings: () => FreeBudgetSettings;
  declare clock: Clock;
  constructor({ settings, clock }: FreeBudgetOptions) {
    this.settings = settings;
    this.clock = clock;
  }

  async begin(context: AttemptContext<Request>): Promise<AttemptGuardDecision<Request>> {
    const route = ROUTES[context.provider];
    if (route === undefined) return { skip: 'no verified free access route' };
    if (route.kind === 'blocked') return { skip: route.reason };
    if (route.kind === 'keyless') {
      return {
        permit: {
          source: 'free-budget',
          state: { provider: context.provider, access: 'keyless' },
        },
        request: withFreeAccess(context.request, 'keyless'),
      };
    }
    if (route.kind === 'local') {
      return {
        permit: {
          source: 'free-budget',
          state: { provider: context.provider, access: 'local' },
        },
      };
    }
    if (route.kind === 'keyed') {
      return {
        permit: {
          source: 'free-budget',
          state: { provider: context.provider, access: 'keyed' },
        },
        request: withFreeAccess(context.request, 'keyed'),
      };
    }
    if (route.kind === 'prepaid') {
      return {
        permit: {
          source: 'free-budget',
          state: { provider: context.provider, access: 'prepaid' },
        },
        request: withFreeAccess(context.request, 'prepaid'),
      };
    }
    return {
      permit: {
        source: 'free-budget',
        state: { provider: context.provider, access: 'daily-quota' },
      },
      request: withFreeAccess(context.request, 'daily-quota'),
    };
  }
}

export interface ZhihuKeyPreflightOptions {
  readonly settings: () => HealthSettings;
  readonly clock: Clock;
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

const CONNECTION_FAILURE_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'EPIPE',
]);

const INDETERMINATE_FAILURE_CODES: ReadonlySet<string> = new Set([
  'WEB_ABORTED',
  'ABORT_ERR',
  'WEB_FETCH_TIMEOUT',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_SOCKET_CONNECTION_TIMEOUT',
]);

const CONNECTION_FAILURE_MESSAGE =
  /^(?:(?:connect|read|write)\s+)?(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|EHOSTUNREACH|EHOSTDOWN|ENETUNREACH|ENETDOWN|ENETRESET|EPIPE)\b|^socket hang up$/u;

function errorCodeOf(error: object): string | undefined {
  if (!('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

function errorNameOf(error: object): string | undefined {
  if (!('name' in error)) return undefined;
  return typeof error.name === 'string' ? error.name : undefined;
}

function errorMessageOf(error: object): string {
  if (error instanceof Error) return error.message;
  if ('message' in error && typeof error.message === 'string') return error.message;
  return '';
}

function walkErrorChain(error: unknown, visit: (error: object) => boolean, visited: Set<object> = new Set<object>()): boolean {
  if (error === null || typeof error !== 'object') return false;
  if (visited.has(error)) return false;
  visited.add(error);
  if (visit(error)) return true;
  if ('cause' in error && walkErrorChain(error.cause, visit, visited)) return true;
  if ('errors' in error && Array.isArray(error.errors)) {
    for (const nested of error.errors) {
      if (walkErrorChain(nested, visit, visited)) return true;
    }
  }
  return false;
}

function isConnectionFailure(error: unknown): boolean {
  if (classifyFailure(error) !== 'unknown' || isIndeterminateOutcome(error)) return false;
  return walkErrorChain(error, (node) => {
    const code = errorCodeOf(node);
    if (code !== undefined && CONNECTION_FAILURE_CODES.has(code)) return true;
    return CONNECTION_FAILURE_MESSAGE.test(errorMessageOf(node));
  });
}

function networkModeKey(identity: string, networkMode: string | undefined): string {
  return `${identity}\u0000${networkMode ?? 'auto'}`;
}

function failureCooldownUntil(map: ReadonlyMap<string, number>, identity: string, networkMode: string | undefined): number {
  return Math.max(map.get(identity) ?? 0, map.get(networkModeKey(identity, networkMode)) ?? 0);
}

interface SharedProbeEntry<T> {
  readonly promise: Promise<T>;
  readonly controller: AbortController;
  waiters: number;
  settled: boolean;
  abandoned: boolean;
}

function createSharedProbe<T>(onSuccess: (identity: string, value: T) => void, onFailure: (identity: string, error: unknown) => void) {
  const active = new Map<string, SharedProbeEntry<T>>();

  const waitFor = (entry: SharedProbeEntry<T>, identity: string, signal: AbortSignal | undefined): Promise<T> => {
    entry.waiters += 1;
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const finish = () => {
        if (done) return false;
        done = true;
        signal?.removeEventListener('abort', onAbort);
        entry.waiters -= 1;
        return true;
      };
      const onAbort = () => {
        if (!finish()) return;
        if (entry.waiters === 0 && !entry.settled) {
          entry.abandoned = true;
          if (active.get(identity) === entry) active.delete(identity);
          entry.controller.abort(signal?.reason);
        }
        reject(signal?.reason ?? new Error('aborted'));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        (value) => {
          if (finish()) resolve(value);
        },
        (error) => {
          if (finish()) reject(error);
        },
      );
    });
  };

  const run = (
    identity: string,
    signal: AbortSignal | undefined,
    start: (signal: AbortSignal) => Promise<T>,
    failureIdentity?: (error: unknown) => string,
  ): Promise<T> => {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('aborted'));
    let entry = active.get(identity);
    if (entry === undefined) {
      let settle: (value: T) => void = () => undefined;
      let fail: (error: unknown) => void = () => undefined;
      const promise = new Promise<T>((resolve, reject) => {
        settle = resolve;
        fail = reject;
      });
      const created: SharedProbeEntry<T> = {
        promise,
        controller: new AbortController(),
        waiters: 0,
        settled: false,
        abandoned: false,
      };
      created.promise.catch(() => undefined);
      active.set(identity, created);
      (async () => {
        let value: T;
        try {
          value = await start(created.controller.signal);
        } catch (error) {
          if (!created.abandoned) onFailure(failureIdentity === undefined ? identity : failureIdentity(error), error);
          fail(error);
          return;
        } finally {
          created.settled = true;
          if (active.get(identity) === created) active.delete(identity);
        }
        if (!created.abandoned) onSuccess(identity, value);
        settle(value);
      })();
      entry = created;
    }
    return waitFor(entry, identity, signal);
  };

  return { run };
}

export function createZhihuKeyPreflight(options: ZhihuKeyPreflightOptions) {
  const refreshWindowMs = options.quotaRefreshWindowMs ?? 300_000;
  const reservationTtlMs = options.reservationTtlMs ?? 120_000;
  const failureCooldownMs = options.failureCooldownMs ?? 300_000;
  const probeFailureUntil = new Map<string, number>();
  const probeWork = createSharedProbe<void>(
    (workKey) => {
      probeFailureUntil.delete(workKey.split('\u0000')[0] ?? workKey);
    },
    (identity) => {
      probeFailureUntil.set(identity, options.clock() + failureCooldownMs);
    },
  );

  const probeOnce = async (
    providerId: string,
    key: string,
    identity: string,
    signal: AbortSignal | undefined,
    networkMode: string | undefined,
  ): Promise<void> => {
    await probeWork.run(
      networkModeKey(identity, networkMode),
      signal,
      async (workSignal) => {
        await fetchProviderQuota(providerId, {
          settings: options.settings,
          resolveKey: Object.assign(async () => key, { all: async () => [key] }),
          providers: undefined,
          signal: workSignal,
          now: options.clock,
        });
      },
      (error) => (isConnectionFailure(error) ? networkModeKey(identity, networkMode) : identity),
    );
    probeFailureUntil.delete(networkModeKey(identity, networkMode));
  };

  const beforeKey = async (
    providerId: string,
    key: string,
    method: string,
    args: readonly unknown[],
    onSkip?: KeyPreflightSkipObserver,
  ): Promise<KeyPreflightHandle | null> => {
    const signal = abortSignalOf(args);
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const config = providerSettings(options.settings(), 'zhihu');
    const baseURL = typeof config?.baseURL === 'string' ? config.baseURL : '';
    const networkMode = typeof config?.networkMode === 'string' ? config.networkMode : undefined;
    const identity = quotaIdentityFor('zhihu', baseURL, key);
    const buckets = zhihuBuckets(providerId, args[0]);
    const initiatedAt = options.clock();
    const period = beijingDayKey(initiatedAt);
    const trusted = buckets.every((bucket) => {
      const reading = readQuotaBucket('zhihu', bucket, period, identity);
      return reading !== undefined && initiatedAt - reading.at < refreshWindowMs;
    });
    if (!trusted) {
      if (failureCooldownUntil(probeFailureUntil, identity, networkMode) > initiatedAt) {
        onSkip?.('paused');
        return null;
      }
      try {
        await probeOnce(providerId, key, identity, signal, networkMode);
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        onSkip?.('unconfirmed');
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
        onSkip?.('paused');
        releasePartial();
        return null;
      }
      const available = availableQuota('zhihu', bucket, period, initiatedAt, identity);
      if (available === undefined || available < 1) {
        onSkip?.('unconfirmed');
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
        onSkip?.('unconfirmed');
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

export interface KeenableKeyPreflightOptions {
  readonly settings: () => HealthSettings;
  readonly clock: Clock;
  readonly quotaRefreshWindowMs?: number;
  readonly reservationTtlMs?: number;
  readonly failureCooldownMs?: number;
}

interface KeenableProbe {
  readonly usage: unknown;
  readonly billing: unknown;
  readonly at: number;
  readonly period: string;
}

export function createKeenableKeyPreflight(options: KeenableKeyPreflightOptions) {
  const refreshWindowMs = options.quotaRefreshWindowMs ?? 300_000;
  const reservationTtlMs = options.reservationTtlMs ?? 120_000;
  const failureCooldownMs = options.failureCooldownMs ?? 300_000;
  const probes = new Map<string, KeenableProbe>();
  const probeFailureUntil = new Map<string, number>();
  let sharedQuotaBlockedUntil = 0;
  const blocked = (identity: string) => sharedFreeQuotaBlocked('keenable', 'monthly', utcMonthKey(options.clock()), identity);
  const probeWork = createSharedProbe<KeenableProbe | undefined>(
    (workKey, probe) => {
      if (probe !== undefined) {
        probes.set(workKey, probe);
        probeFailureUntil.delete(workKey);
      }
    },
    (identity) => {
      probeFailureUntil.set(identity, options.clock() + failureCooldownMs);
    },
  );

  const probeOnce = async (
    identity: string,
    key: string,
    now: number,
    signal: AbortSignal | undefined,
    networkMode: string | undefined,
  ): Promise<KeenableProbe | undefined> => {
    const probe = await probeWork.run(
      networkModeKey(identity, networkMode),
      signal,
      async (workSignal) => {
        const usage = await fetchKeenableMonthlyUsage({
          apiKey: key,
          now,
          signal: workSignal,
          ...(networkMode === undefined ? {} : { networkMode }),
        });
        if (blocked(identity)) return undefined;
        const billing = await fetchKeenableBilling({
          apiKey: key,
          signal: workSignal,
          ...(networkMode === undefined ? {} : { networkMode }),
        });
        if (blocked(identity)) return undefined;
        return { usage, billing, at: options.clock(), period: utcMonthKey(now) };
      },
      (error) => (isConnectionFailure(error) ? networkModeKey(identity, networkMode) : identity),
    );
    probeFailureUntil.delete(networkModeKey(identity, networkMode));
    return probe;
  };

  const beforeKey = async (key: string, method: string, args: readonly unknown[]): Promise<KeyPreflightHandle | null> => {
    const signal = signalOf(args);
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const operation: KeenableFreeOperation | undefined = method === 'search' ? 'search' : method === 'fetch' ? 'fetch' : undefined;
    if (operation === undefined) return null;
    const config = providerSettings(options.settings(), 'keenable');
    if (config?.enabled === false) return null;
    const baseURL = typeof config?.baseURL === 'string' ? config.baseURL.replace(/\/+$/u, '') : '';
    if (baseURL !== KEENABLE_OFFICIAL_BASE_URL || key.trim().length === 0) return null;
    const networkMode = typeof config?.networkMode === 'string' ? config.networkMode : undefined;
    if (options.clock() < sharedQuotaBlockedUntil) return null;

    const now = options.clock();
    const identity = quotaIdentityFor('keenable', KEENABLE_OFFICIAL_BASE_URL, key);
    if (blocked(identity)) return null;
    let probe = probes.get(networkModeKey(identity, networkMode));
    const trusted = probe !== undefined && probe.period === utcMonthKey(now) && now - probe.at < refreshWindowMs;
    if (!trusted) {
      if (failureCooldownUntil(probeFailureUntil, identity, networkMode) > now) return null;
      try {
        probe = await probeOnce(identity, key, now, signal, networkMode);
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        if (classifyFailure(error) === 'quota' || isIndeterminateOutcome(error)) {
          sharedQuotaBlockedUntil = options.clock() + failureCooldownMs;
        }
        return null;
      }
      if (signal?.aborted) throw signal.reason ?? new Error('aborted');
      if (blocked(identity)) return null;
    }
    if (probe === undefined) return null;

    const request = isRecord(args[0]) ? args[0] : undefined;
    const evaluation = evaluateKeenableMonthlyFree({
      usage: probe.usage,
      billing: probe.billing,
      operation,
      maxResults: typeof request?.maxResults === 'number' ? request.maxResults : undefined,
      now: options.clock(),
    });
    if (!evaluation.eligible || evaluation.used === undefined || evaluation.remaining === undefined) return null;

    const observedAt = options.clock();
    recordQuotaObservation({
      providerId: 'keenable',
      identity,
      bucket: 'monthly',
      period: evaluation.window.period,
      remaining: evaluation.remaining,
      limit: KEENABLE_MONTHLY_FREE_UNITS,
      used: evaluation.used,
      at: observedAt,
      observed: nextUsageObservation(),
      freeEligible: true,
      reason: evaluation.reason,
    });
    const available = availableQuota('keenable', 'monthly', evaluation.window.period, observedAt, identity);
    if (available === undefined || available <= KEENABLE_FREE_SAFETY_MARGIN_UNITS) return null;
    const reservation = reserveQuota({
      providerId: 'keenable',
      bucket: 'monthly',
      period: evaluation.window.period,
      amount: 1,
      now: observedAt,
      ttlMs: reservationTtlMs,
      identity,
    });
    if (reservation === undefined) return null;
    return {
      token: reservation,
      usable: () => !blocked(identity),
      discard: (token) => releaseQuotaReservation((token as QuotaReservation).id),
      commit: (token) => commitQuotaReservation((token as QuotaReservation).id, options.clock()),
      release: (token, error) => {
        const held = token as QuotaReservation;
        if (classifyFailure(error) === 'quota') sharedQuotaBlockedUntil = options.clock() + failureCooldownMs;
        quarantineQuotaReservation(held.id, options.clock() + failureCooldownMs);
      },
    };
  };

  return { beforeKey };
}

export interface TavilyKeyPreflightOptions {
  readonly settings: () => HealthSettings;
  readonly clock: Clock;
  readonly resolveDetailed?: DetailedKeyResolver;
  readonly reservationTtlMs?: number;
  readonly failureCooldownMs?: number;
}

type TavilyReading = ReturnType<typeof parseTavilyQuota>;

function tavilyPeriodKey(now: number): string {
  return beijingDayKey(now).slice(0, 7);
}

function tavilyPointAmount(method: string, args: readonly unknown[]): number {
  if (method !== 'extractMany') return 1;
  const urls = args[0];
  return Array.isArray(urls) && urls.length > 0 ? urls.length : 1;
}

function signalOf(args: readonly unknown[]): AbortSignal | undefined {
  for (const candidate of args) {
    if (
      candidate !== null &&
      typeof candidate === 'object' &&
      'aborted' in candidate &&
      typeof (candidate as AbortSignal).addEventListener === 'function'
    ) {
      return candidate as AbortSignal;
    }
  }
  return undefined;
}

function isIndeterminateOutcome(error: unknown): boolean {
  return walkErrorChain(error, (node) => {
    const code = errorCodeOf(node);
    if (code !== undefined && INDETERMINATE_FAILURE_CODES.has(code)) return true;
    const name = errorNameOf(node);
    if (name === 'AbortError' || name === 'TimeoutError') return true;
    const message = errorMessageOf(node);
    return /timed out/iu.test(message) || /aborted/iu.test(message);
  });
}

export function createTavilyKeyPreflight(options: TavilyKeyPreflightOptions) {
  const reservationTtlMs = options.reservationTtlMs ?? 120_000;
  const failureCooldownMs = options.failureCooldownMs ?? 300_000;
  const probeFailureUntil = new Map<string, number>();
  let sharedQuotaBlockedUntil = 0;
  const probeWork = createSharedProbe<TavilyReading>(
    (workKey) => {
      probeFailureUntil.delete(workKey.split('\u0000')[0] ?? workKey);
    },
    (failureKey) => {
      probeFailureUntil.set(failureKey, options.clock() + failureCooldownMs);
    },
  );

  const probeOnce = async (
    key: string,
    identity: string,
    period: string,
    signal: AbortSignal | undefined,
    networkMode: string | undefined,
  ): Promise<TavilyReading> => {
    const reading = await probeWork.run(
      `${identity}\u0000${period}\u0000${networkMode ?? 'auto'}`,
      signal,
      async (workSignal) => {
        const reading = await fetchProviderQuota('tavily', {
          settings: options.settings,
          resolveKey: Object.assign(async () => key, { all: async () => [key] }),
          providers: undefined,
          signal: workSignal,
          now: options.clock,
          cacheTtlMs: 0,
        });
        return reading as TavilyReading;
      },
      (error) => (isConnectionFailure(error) ? networkModeKey(identity, networkMode) : identity),
    );
    probeFailureUntil.delete(networkModeKey(identity, networkMode));
    return reading;
  };

  const beforeKey = async (key: string, method: string, args: readonly unknown[]): Promise<KeyPreflightHandle | null> => {
    const signal = signalOf(args);
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const config = providerSettings(options.settings(), 'tavily');
    if (config?.enabled === false) return null;
    const baseURL = typeof config?.baseURL === 'string' ? config.baseURL : '';
    if (baseURL !== TAVILY_OFFICIAL_BASE_URL) return null;
    const networkMode = typeof config?.networkMode === 'string' ? config.networkMode : undefined;
    if (options.clock() < sharedQuotaBlockedUntil) return null;
    const identity = quotaIdentityFor('tavily', baseURL, key);
    const amount = tavilyPointAmount(method, args);
    const initiatedAt = options.clock();
    const period = tavilyPeriodKey(initiatedAt);
    const baseReference = typeof config?.apiKeyEnv === 'string' ? config.apiKeyEnv : '';
    const confirmed = await findConfirmedTavilySlot({
      resolveDetailed: options.resolveDetailed,
      baseReference,
      apiKey: key,
    });
    if (confirmed === null) return null;
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    if (failureCooldownUntil(probeFailureUntil, identity, networkMode) > initiatedAt) return null;
    let reading: TavilyReading;
    try {
      reading = await probeOnce(key, identity, period, signal, networkMode);
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? new Error('aborted');
      if (classifyFailure(error) === 'quota') sharedQuotaBlockedUntil = options.clock() + failureCooldownMs;
      return null;
    }
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const remaining = tavilyConfirmedFreeRemaining(reading, true);
    if (remaining === undefined || remaining < amount) return null;
    recordQuotaObservation({
      providerId: 'tavily',
      identity,
      bucket: 'account',
      period,
      remaining,
      limit: reading.limit,
      used: reading.used,
      at: options.clock(),
      observed: nextUsageObservation(),
      freeEligible: true,
      reason: reading.reason,
    });
    const reconfirmed = await findConfirmedTavilySlot({
      resolveDetailed: options.resolveDetailed,
      baseReference,
      apiKey: key,
    });
    if (reconfirmed === null) return null;
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const now = options.clock();
    const blockedUntil = quotaCooldownUntil('tavily', 'account', period, identity);
    if (blockedUntil !== undefined && blockedUntil > now) return null;
    const reservation = reserveQuota({
      providerId: 'tavily',
      bucket: 'account',
      period,
      amount,
      now,
      ttlMs: reservationTtlMs,
      identity,
    });
    if (reservation === undefined) return null;
    return {
      token: reservation,
      commit: (token) => commitQuotaReservation((token as QuotaReservation).id, options.clock()),
      release: (token, error) => {
        const held = token as QuotaReservation;
        if (classifyFailure(error) === 'quota' || isIndeterminateOutcome(error)) {
          sharedQuotaBlockedUntil = options.clock() + failureCooldownMs;
        }
        quarantineQuotaReservation(held.id, options.clock() + failureCooldownMs);
      },
    };
  };

  return { beforeKey };
}

export interface PrepaidReading {
  readonly remaining?: number;
  readonly reason: string;
}

export interface PrepaidKeyPreflightOptions {
  readonly providerId: string;
  readonly settings: () => HealthSettings;
  readonly clock: Clock;
  readonly failureCooldownMs?: number;
  readonly validateBaseURL: (settings: HealthSettings) => string | null;
  readonly readBalance: (key: string, signal: AbortSignal) => Promise<PrepaidReading>;
}

export function createPrepaidKeyPreflight(options: PrepaidKeyPreflightOptions) {
  const failureCooldownMs = options.failureCooldownMs ?? 300_000;
  const probeFailureUntil = new Map<string, number>();
  let sharedQuotaBlockedUntil = 0;
  const probeWork = createSharedProbe<PrepaidReading>(
    (workKey) => {
      probeFailureUntil.delete(workKey.split('\u0000')[0] ?? workKey);
    },
    (identity) => {
      probeFailureUntil.set(identity, options.clock() + failureCooldownMs);
    },
  );

  const probeOnce = async (
    key: string,
    identity: string,
    signal: AbortSignal | undefined,
    networkMode: string | undefined,
  ): Promise<PrepaidReading> => {
    const reading = await probeWork.run(
      networkModeKey(identity, networkMode),
      signal,
      (workSignal) => options.readBalance(key, workSignal),
      (error) => (isConnectionFailure(error) ? networkModeKey(identity, networkMode) : identity),
    );
    probeFailureUntil.delete(networkModeKey(identity, networkMode));
    return reading;
  };

  const beforeKey = async (
    key: string,
    method: string,
    args: readonly unknown[],
    onSkip?: KeyPreflightSkipObserver,
  ): Promise<KeyPreflightHandle | null> => {
    const signal = signalOf(args);
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const settings = options.settings();
    const config = providerSettings(settings, options.providerId);
    if (config?.enabled === false) return null;
    const networkMode = typeof config?.networkMode === 'string' ? config.networkMode : undefined;
    const baseURL = options.validateBaseURL(settings);
    if (baseURL === null || key.trim().length === 0) return null;
    if (options.clock() < sharedQuotaBlockedUntil) {
      onSkip?.('paused');
      return null;
    }
    const identity = quotaIdentityFor(options.providerId, baseURL, key);
    const initiatedAt = options.clock();
    if (failureCooldownUntil(probeFailureUntil, identity, networkMode) > initiatedAt) {
      onSkip?.('paused');
      return null;
    }
    let reading: PrepaidReading;
    try {
      reading = await probeOnce(key, identity, signal, networkMode);
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      if (classifyFailure(error) === 'quota') sharedQuotaBlockedUntil = options.clock() + failureCooldownMs;
      onSkip?.('unconfirmed');
      return null;
    }
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    if (reading.remaining === undefined || reading.remaining <= 0) {
      onSkip?.('unconfirmed');
      return null;
    }
    recordQuotaObservation({
      providerId: options.providerId,
      identity,
      bucket: 'prepaid',
      period: 'prepaid',
      remaining: reading.remaining,
      at: options.clock(),
      observed: nextUsageObservation(),
      freeEligible: false,
      reason: reading.reason,
    });
    return {
      token: identity,
      commit: () => undefined,
      release: (_token, error) => {
        if (classifyFailure(error) === 'quota' || isIndeterminateOutcome(error)) {
          sharedQuotaBlockedUntil = options.clock() + failureCooldownMs;
        }
      },
    };
  };

  return { beforeKey };
}
