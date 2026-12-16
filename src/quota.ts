import type { KeyResolver } from './credentials.ts';
import { joinURL, requestJSON } from './http.ts';
import { MAX_TEST_TIMEOUT_MS, type HealthProviders, type HealthSettings, type ProviderConfig, requestError } from './probe.ts';
import {
  CRAWL4AI_OFFICIAL_BASE_URL,
  fingerprintCredential,
  quotaFamily,
  quotaIdentityFor,
  TINYFISH_OFFICIAL_SEARCH_BASE_URL,
} from './quotaIdentity.ts';
import { providerSettings } from './settings.ts';
import {
  beijingDayKey,
  effectiveQuotaRemaining,
  nextUsageObservation,
  quotaCacheVersion,
  slotQuotaCacheKey,
  readProviderUsage,
  readQuotaReading,
  readZhihuBucketByIdentity,
  recordZhihuQuotaObservations,
  recordQuotaReading,
  type ZhihuQuotaWrite,
} from './quotaStore.ts';

const TINYFISH_WALLET_URL = 'https://agent.tinyfish.ai/v1/wallet';

interface TavilyQuotaResponse {
  readonly key?: { readonly usage?: unknown; readonly limit?: unknown };
  readonly account?: {
    readonly current_plan?: unknown;
    readonly plan_usage?: unknown;
    readonly plan_limit?: unknown;
    readonly paygo_enabled?: unknown;
    readonly paygo_limit?: unknown;
    readonly paygo_usage?: unknown;
  };
}

interface ZhihuQuotaItem {
  readonly [field: string]: unknown;
}

interface ZhihuQuotaResponse {
  readonly Data?: readonly ZhihuQuotaItem[];
}

interface FirecrawlQuotaResponse {
  readonly data?: { readonly remainingCredits?: unknown; readonly planCredits?: unknown };
}

interface TinyfishQuotaResponse {
  readonly available_balance?: unknown;
  readonly currency?: unknown;
}

interface Crawl4aiQuotaResponse {
  readonly credits?: unknown;
  readonly plan?: unknown;
  readonly balance?: {
    readonly credits?: unknown;
    readonly remaining?: unknown;
    readonly plan?: unknown;
  };
}

export const QUOTA_PROVIDER_IDS = [
  'anysearch',
  'keenable',
  'tavily',
  'exa',
  'firecrawl',
  'tinyfish',
  'crawl4ai',
  'zhihu',
  'zhihu-site',
  'http',
] as const;

export type QuotaProviderId = (typeof QUOTA_PROVIDER_IDS)[number];

const QUOTA_PROVIDERS: ReadonlySet<string> = new Set(QUOTA_PROVIDER_IDS);

export function isQuotaProviderId(value: string): value is QuotaProviderId {
  return QUOTA_PROVIDERS.has(value);
}

function finiteNumber(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function remainingFrom(limit: number | undefined, used: number | undefined): number | undefined {
  return limit !== undefined && limit > 0 && used !== undefined ? Math.max(0, limit - used) : undefined;
}

export function parseTavilyQuota(data: TavilyQuotaResponse | undefined, providerId: string) {
  const usage = finiteNumber(data?.key?.usage);
  const limit = finiteNumber(data?.key?.limit);
  const planUsage = finiteNumber(data?.account?.plan_usage);
  const planLimit = finiteNumber(data?.account?.plan_limit);
  const paygoLimit = finiteNumber(data?.account?.paygo_limit);
  const paygoUsage = finiteNumber(data?.account?.paygo_usage);
  const paygoLimitPresent = data?.account !== null && typeof data?.account === 'object' && Object.hasOwn(data.account, 'paygo_limit');
  const paygoLimitNull = paygoLimitPresent && data?.account?.paygo_limit === null;
  const paygoEnabled = data?.account?.paygo_enabled === true ? true : data?.account?.paygo_enabled === false ? false : undefined;
  const currentPlan = typeof data?.account?.current_plan === 'string' ? data.account.current_plan.trim() : '';
  const keyRemaining = remainingFrom(limit, usage);
  const planRemaining = remainingFrom(planLimit, planUsage);
  const remaining = planRemaining ?? keyRemaining;
  const explicitFreePlan = currentPlan.toLowerCase() === 'free' || currentPlan.toLowerCase() === 'researcher';
  const paygoDisabled = paygoUsage === 0 && (paygoLimit === 0 || paygoEnabled === false);
  const freeEligible =
    explicitFreePlan && paygoDisabled && planRemaining !== undefined && planRemaining > 0 && keyRemaining !== undefined && keyRemaining > 0;
  return {
    ok: true,
    providerId,
    remaining,
    limit: planLimit !== undefined && planLimit > 0 ? planLimit : limit !== undefined && limit > 0 ? limit : undefined,
    used: planLimit !== undefined && planLimit > 0 ? planUsage : usage,
    currentPlan: currentPlan.length > 0 ? currentPlan : undefined,
    keyUsage: usage,
    keyLimit: limit,
    planRemaining,
    keyRemaining,
    paygoEnabled,
    paygoLimitPresent,
    paygoLimitNull,
    paygoLimit,
    paygoUsage,
    freeEligible,
    access: freeEligible ? 'account-free' : 'keyless',
    reason: freeEligible
      ? 'The account reports a free plan with pay-as-you-go disabled and remaining credits.'
      : 'Account credits are not proven to be free; automatic routing uses Tavily keyless access instead.',
  };
}

export function tavilyConfirmedFreeRemaining(reading: ReturnType<typeof parseTavilyQuota>, confirmed: boolean): number | undefined {
  if (!confirmed) return undefined;
  const plan = reading.currentPlan?.toLowerCase();
  if (plan !== 'free' && plan !== 'researcher') return undefined;
  if (reading.planRemaining === undefined || reading.keyRemaining === undefined) return undefined;
  if (reading.paygoEnabled === true) return undefined;
  if (reading.paygoUsage !== 0) return undefined;
  if (!(reading.paygoLimit === 0 || reading.paygoLimitNull)) return undefined;
  const remaining = Math.min(reading.planRemaining, reading.keyRemaining);
  return remaining >= 1 ? remaining : undefined;
}

export function parseZhihuQuota(data: ZhihuQuotaResponse | undefined, providerId: string) {
  const items = Array.isArray(data?.Data) ? data.Data : [];
  const readingFor = (apiId: string) => {
    const item = items.find((candidate) => candidate?.APIID === apiId);
    return {
      remaining: finiteNumber(item?.RemainingQuota),
      limit: finiteNumber(item?.TotalQuota),
      used: finiteNumber(item?.TotalUsed),
    };
  };
  const global = readingFor('global_search');
  const site = readingFor('zhihu_search');
  return {
    ok: true,
    providerId,
    period: 'natural-day',
    timeZone: 'Asia/Shanghai',
    freeEligible: {
      global: global.remaining !== undefined && global.remaining > 0,
      site: site.remaining !== undefined && site.remaining > 0,
    },
    global,
    site,
  };
}

export function parseFirecrawlQuota(data: FirecrawlQuotaResponse | undefined, providerId: string) {
  return {
    ok: true,
    providerId,
    remaining: typeof data?.data?.remainingCredits === 'number' ? data.data.remainingCredits : undefined,
    limit: typeof data?.data?.planCredits === 'number' ? data.data.planCredits : undefined,
    freeEligible: false,
    reason: 'Firecrawl planCredits and remainingCredits do not identify which credits are free.',
  };
}

export function parseTinyfishQuota(data: TinyfishQuotaResponse | undefined, providerId: string) {
  const currency = typeof data?.currency === 'string' && data.currency.trim().length > 0 ? data.currency.trim().toLowerCase() : undefined;
  const remaining = finiteNumber(data?.available_balance);
  return {
    ok: true,
    providerId,
    remaining,
    ...(currency === undefined ? {} : { currency }),
    freeEligible: false,
    access: remaining !== undefined && remaining > 0 ? 'prepaid' : 'blocked',
    reason:
      remaining === undefined
        ? 'TinyFish prepaid balance is unavailable; automatic use is skipped.'
        : remaining > 0
          ? 'TinyFish uses a prepaid balance; automatic use is allowed while the balance is positive.'
          : 'TinyFish prepaid balance is zero; automatic use is skipped.',
  };
}

export function parseCrawl4aiQuota(data: Crawl4aiQuotaResponse | undefined, providerId: string) {
  const plan = typeof data?.plan === 'string' ? data.plan : typeof data?.balance?.plan === 'string' ? data.balance.plan : undefined;
  const remaining = finiteNumber(data?.credits ?? data?.balance?.credits ?? data?.balance?.remaining);
  return {
    ok: true,
    providerId,
    remaining,
    plan,
    freeEligible: false,
    access: remaining !== undefined && remaining > 0 ? 'prepaid' : 'blocked',
    reason:
      remaining === undefined
        ? 'Crawl4AI prepaid balance is unavailable; automatic use is skipped.'
        : remaining > 0
          ? 'Crawl4AI uses a prepaid balance; automatic use is allowed while the balance is positive.'
          : 'Crawl4AI prepaid balance is zero; automatic use is skipped.',
  };
}

interface QuotaContext {
  readonly providerId: QuotaProviderId;
  readonly config: ProviderConfig | undefined;
  readonly settings: () => HealthSettings;
  readonly resolveKey: KeyResolver;
  readonly providers: HealthProviders | undefined;
  readonly signal?: AbortSignal;
  readonly apiKey?: string;
  readonly slot?: number;
}

type QuotaProbe = (context: QuotaContext) => Promise<unknown>;

async function requiredKey({ config, resolveKey, apiKey: capturedKey }: QuotaContext): Promise<string> {
  const apiKey = capturedKey ?? (await resolveKey(config?.apiKeyEnv));
  if (apiKey === undefined) throw requestError('Provider API key is not configured', 'WEB_PROVIDER_UNAVAILABLE');
  return apiKey;
}

function anysearchQuota({ providerId }: QuotaContext) {
  return Promise.resolve({
    ok: true,
    providerId,
    access: 'keyless',
    freeEligible: true,
    period: 'utc-day',
    freePath: 'anonymous',
    reason: 'Automatic calls must omit Authorization so they use AnySearch anonymous daily quota, not Pro credits.',
  });
}

async function officialBillingGet(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<unknown> {
  const { data } = await requestJSON(url, {
    method: 'GET',
    headers,
    signal,
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'quota',
    operation: 'billing',
    redirect: 'error',
  });
  return data;
}

async function keenableBillingQuota(context: QuotaContext) {
  let baseURL = context.config?.baseURL ?? '';
  while (baseURL.endsWith('/')) baseURL = baseURL.slice(0, -1);
  if (baseURL !== 'https://api.keenable.ai') {
    return { ok: false, providerId: context.providerId, status: 'rejected', reason: 'Official endpoint required.' };
  }
  let apiKey: string;
  try {
    apiKey = await requiredKey(context);
  } catch {
    return { ok: false, providerId: context.providerId, status: 'unavailable', reason: 'Billing endpoint unavailable.' };
  }
  try {
    const data = await officialBillingGet(`${baseURL}/v1/billing`, { 'X-API-Key': apiKey, accept: 'application/json' }, context.signal);
    const record = data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    const account = record.account !== null && typeof record.account === 'object' ? (record.account as Record<string, unknown>) : undefined;
    const balance =
      account?.balance !== null && typeof account?.balance === 'object' ? (account.balance as Record<string, unknown>) : undefined;
    const available =
      balance?.available !== null && typeof balance?.available === 'object' ? (balance.available as Record<string, unknown>) : undefined;
    const amount = finiteNumber(available?.amount) ?? finiteNumber(available?.amount_decimal);
    const currency =
      typeof available?.currency === 'string' && /^[a-z]{3}$/iu.test(available.currency) ? available.currency.toLowerCase() : undefined;
    return {
      ok: true,
      providerId: context.providerId,
      access: 'account',
      freeEligible: false,
      balanceMixed: true,
      ...(amount !== undefined && currency !== undefined ? { remaining: amount, currency } : { unconfirmed: true }),
      reason: 'Balance cannot be proven free; slot values are not summed.',
    };
  } catch {
    return { ok: false, providerId: context.providerId, status: 'unavailable', reason: 'Billing endpoint unavailable.' };
  }
}

async function crawl4aiBillingQuota(context: QuotaContext) {
  let baseURL = context.config?.baseURL ?? '';
  while (baseURL.endsWith('/')) baseURL = baseURL.slice(0, -1);
  if (baseURL !== CRAWL4AI_OFFICIAL_BASE_URL) {
    return { ok: false, providerId: context.providerId, status: 'rejected', reason: 'Official endpoint required.' };
  }
  let apiKey: string;
  try {
    apiKey = await requiredKey(context);
  } catch {
    return { ok: false, providerId: context.providerId, status: 'unavailable', reason: 'Billing endpoint unavailable.' };
  }
  try {
    const data = await officialBillingGet(
      `${baseURL}/v1/billing/balance`,
      { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      context.signal,
    );
    const reading = parseCrawl4aiQuota(data as Crawl4aiQuotaResponse | undefined, context.providerId);
    return {
      ...reading,
      status: 'connected',
      ...(reading.remaining === undefined ? { unconfirmed: true } : {}),
    };
  } catch (error) {
    if (context.slot !== undefined) {
      return { ok: false, providerId: context.providerId, status: 'unavailable', reason: 'Billing endpoint unavailable.' };
    }
    throw error;
  }
}

function keenableQuotaEntry(context: QuotaContext) {
  if (context.slot !== undefined) return keenableBillingQuota(context);
  const { providerId, config } = context;
  const cached = readProviderUsage(providerId, quotaIdentityFor('keenable', config?.baseURL ?? ''));
  return Promise.resolve({
    ...cached,
    ok: true,
    providerId,
    access: 'keyless',
    freeEligible: true,
    freePath: 'keyless',
    balanceMixed: true,
    balanceLagging: true,
    cached: true,
    reason: 'Keyless Keenable requests are free; account balance and credits mix allowance with prepaid funds.',
  });
}

function exaQuota({ providerId }: QuotaContext) {
  return Promise.reject(
    requestError(
      'Exa credit balance mixes monthly free credits with prepaid credits; automatic free use cannot be verified',
      'WEB_PROVIDER_UNAVAILABLE',
    ),
  ).catch((error: unknown) => {
    throw Object.assign(error as Error, { providerId });
  });
}

async function tavilyQuota(context: QuotaContext) {
  const apiKey = await requiredKey(context);
  const { data } = await requestJSON<TavilyQuotaResponse>(joinURL(context.config?.baseURL ?? '', '/usage'), {
    headers: { authorization: `Bearer ${apiKey}` },
    signal: context.signal,
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'Tavily',
    operation: 'usage',
  });
  return parseTavilyQuota(data, context.providerId);
}

async function zhihuQuota(context: QuotaContext) {
  const apiKey = await requiredKey(context);
  const now = Math.floor(Date.now() / 1_000);
  const url = `${joinURL(context.config?.baseURL ?? '', '/api/v1/quota')}?APIIDs=${encodeURIComponent('global_search,zhihu_search')}`;
  const { data } = await requestJSON<ZhihuQuotaResponse>(url, {
    headers: {
      authorization: `Bearer ${apiKey}`,
      'x-request-timestamp': String(now),
    },
    signal: context.signal,
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'Zhihu',
    operation: 'quota',
  });
  return parseZhihuQuota(data, context.providerId);
}

async function firecrawlQuota(context: QuotaContext) {
  const apiKey = await requiredKey(context);
  const { data } = await requestJSON<FirecrawlQuotaResponse>(joinURL(context.config?.baseURL ?? '', '/v2/team/credit-usage'), {
    headers: { authorization: `Bearer ${apiKey}` },
    signal: context.signal,
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'Firecrawl',
    operation: 'usage',
  });
  return parseFirecrawlQuota(data, context.providerId);
}

async function tinyfishQuota(context: QuotaContext) {
  const apiKey = await requiredKey(context);
  const { data } = await requestJSON<TinyfishQuotaResponse>(TINYFISH_WALLET_URL, {
    headers: { 'X-API-Key': apiKey },
    signal: context.signal,
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'TinyFish',
    operation: 'wallet',
  });
  return parseTinyfishQuota(data, context.providerId);
}

async function crawl4aiQuota(context: QuotaContext) {
  return crawl4aiBillingQuota(context);
}

function localQuota({ providerId }: QuotaContext) {
  return Promise.resolve({
    ok: true,
    providerId,
    access: 'local',
    freeEligible: true,
    reason: 'Direct HTTP does not spend a third-party account balance.',
  });
}

const QUOTA_PROBES: Record<QuotaProviderId, QuotaProbe> = {
  anysearch: anysearchQuota,
  keenable: keenableQuotaEntry,
  tavily: tavilyQuota,
  exa: exaQuota,
  firecrawl: firecrawlQuota,
  tinyfish: tinyfishQuota,
  crawl4ai: crawl4aiQuota,
  zhihu: zhihuQuota,
  'zhihu-site': zhihuQuota,
  http: localQuota,
};

const CREDENTIAL_QUOTA_PROVIDERS: ReadonlySet<string> = new Set(['tavily', 'firecrawl', 'tinyfish', 'crawl4ai', 'zhihu', 'zhihu-site']);

function quotaCacheKey(providerId: QuotaProviderId, config: ProviderConfig | undefined, credential?: string): string {
  return quotaIdentityFor(providerId, config?.baseURL ?? '', credential);
}

export const SLOT_QUOTA_PROVIDERS: ReadonlySet<string> = new Set([
  'zhihu',
  'zhihu-site',
  'tavily',
  'firecrawl',
  'tinyfish',
  'keenable',
  'crawl4ai',
]);

export function quotaSlotRef(reference: string, slot: number): string {
  return slot === 1 ? reference : `${reference}_${slot}`;
}

export function isValidQuotaSlot(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8;
}

function slotScope(providerId: string): 'organization' | 'team' | 'account' {
  if (providerId === 'keenable') return 'organization';
  return providerId === 'firecrawl' ? 'team' : 'account';
}

function officialSlotBaseURL(providerId: string): string | undefined {
  if (providerId === 'zhihu' || providerId === 'zhihu-site') return 'https://developer.zhihu.com';
  if (providerId === 'tavily') return 'https://api.tavily.com';
  if (providerId === 'firecrawl') return 'https://api.firecrawl.dev';
  if (providerId === 'tinyfish') return TINYFISH_OFFICIAL_SEARCH_BASE_URL;
  if (providerId === 'keenable') return 'https://api.keenable.ai';
  if (providerId === 'crawl4ai') return CRAWL4AI_OFFICIAL_BASE_URL;
  return undefined;
}

function slotUnit(providerId: string, source: Record<string, unknown>): string | undefined {
  if (providerId === 'tavily' || providerId === 'firecrawl') return 'credits';
  if (providerId === 'tinyfish') return typeof source.currency === 'string' ? source.currency : 'usd';
  if (providerId === 'keenable') return typeof source.currency === 'string' ? source.currency : undefined;
  if (providerId === 'crawl4ai') return 'credits';
  return undefined;
}

function publicSlotReading(providerId: string, reading: unknown, slot: number): Record<string, unknown> {
  const source = reading !== null && typeof reading === 'object' ? (reading as Record<string, unknown>) : {};
  const result: Record<string, unknown> = {
    ok: source.ok === true,
    providerId,
    slot,
    scope: slotScope(providerId),
    status: typeof source.status === 'string' ? source.status : source.ok === true ? 'connected' : 'unavailable',
  };
  for (const field of ['remaining', 'limit', 'used', 'access', 'period', 'timeZone', 'reason', 'unconfirmed', 'currency']) {
    if (source[field] !== undefined) result[field] = source[field];
  }
  if (providerId === 'zhihu' || providerId === 'zhihu-site') {
    for (const field of ['global', 'site', 'freeEligible']) {
      if (source[field] !== undefined) result[field] = source[field];
    }
  } else {
    result.freeEligible = false;
  }
  const unit = slotUnit(providerId, source);
  if (unit !== undefined) result.unit = unit;
  return result;
}

function observeZhihuBuckets(
  providerId: QuotaProviderId,
  reading: unknown,
  now: number,
  observed: number,
  identity: string,
): Readonly<Record<string, boolean>> {
  if (providerId !== 'zhihu' && providerId !== 'zhihu-site') return {};
  if (reading === null || typeof reading !== 'object') return {};
  const grouped = reading as {
    readonly global?: { readonly remaining?: unknown; readonly limit?: unknown; readonly used?: unknown };
    readonly site?: { readonly remaining?: unknown; readonly limit?: unknown; readonly used?: unknown };
  };
  const writes: ZhihuQuotaWrite[] = [];
  for (const bucket of ['global', 'site'] as const) {
    const value = grouped[bucket];
    const remaining = finiteNumber(value?.remaining);
    if (remaining === undefined) continue;
    writes.push({
      bucket,
      remaining,
      limit: finiteNumber(value?.limit),
      used: finiteNumber(value?.used),
      freeEligible: remaining > 0,
      reason: 'Zhihu quota is a natural-day free bucket reported by the official quota endpoint.',
    });
  }
  return recordZhihuQuotaObservations(writes, observed, now, identity);
}

function correctedZhihuReading(reading: unknown, rejected: readonly string[], now: number, identity: string): unknown {
  if (reading === null || typeof reading !== 'object') return reading;
  const grouped = reading as Record<string, unknown>;
  const corrected: Record<string, unknown> = { ...grouped };
  const freeEligible: Record<string, unknown> = {
    ...(grouped.freeEligible !== null && typeof grouped.freeEligible === 'object' ? (grouped.freeEligible as Record<string, unknown>) : {}),
  };
  for (const bucket of rejected) {
    const authoritative = readZhihuBucketByIdentity(bucket, now, identity);
    corrected[bucket] =
      authoritative === undefined
        ? { remaining: undefined, limit: undefined, used: undefined }
        : { remaining: authoritative.remaining, limit: authoritative.limit, used: authoritative.used };
    freeEligible[bucket] = authoritative?.freeEligible ?? false;
  }
  for (const bucket of ['global', 'site'] as const) {
    const current = corrected[bucket] as { readonly remaining?: unknown } | undefined;
    if (typeof current?.remaining !== 'number') continue;
    const effective = effectiveQuotaRemaining('zhihu', bucket, beijingDayKey(now), identity);
    if (effective !== undefined && effective < current.remaining) {
      corrected[bucket] = { ...(current as object), remaining: effective };
      freeEligible[bucket] = effective > 0;
    }
  }
  corrected.freeEligible = freeEligible;
  return corrected;
}

export async function fetchProviderQuota(
  providerId: string,
  deps: {
    settings: () => HealthSettings;
    resolveKey: KeyResolver;
    providers: HealthProviders | undefined;
    signal?: AbortSignal;
    now?: () => number;
    cacheTtlMs?: number;
    slot?: unknown;
  },
) {
  if (!isQuotaProviderId(providerId)) {
    throw requestError('This provider does not expose a quota endpoint', 'WEB_PROVIDER_UNAVAILABLE');
  }
  const config = providerSettings(deps.settings(), providerId) as ProviderConfig | undefined;
  if (config?.enabled === false) {
    throw requestError('Provider is disabled', 'WEB_PROVIDER_UNAVAILABLE');
  }
  const now = deps.now?.() ?? Date.now();
  const cacheTtlMs = deps.cacheTtlMs ?? 60_000;
  if (deps.slot !== undefined) {
    const slot = deps.slot;
    const slotNumber = Number.isInteger(slot) ? (slot as number) : null;
    if (!isValidQuotaSlot(slot)) {
      return { ok: false, providerId, slot: slotNumber, status: 'rejected', reason: 'slot must be an integer from 1 to 8' };
    }
    if (!SLOT_QUOTA_PROVIDERS.has(providerId)) {
      return { ok: false, providerId, slot, status: 'rejected', reason: 'slot quota is not supported for this provider' };
    }
    const expectedBaseURL = officialSlotBaseURL(providerId);
    const configuredBaseURL = typeof config?.baseURL === 'string' ? config.baseURL : '';
    if (expectedBaseURL === undefined || configuredBaseURL !== expectedBaseURL) {
      return { ok: false, providerId, slot, status: 'rejected', reason: 'Official endpoint required.' };
    }
    const baseReference = typeof config?.apiKeyEnv === 'string' ? config.apiKeyEnv.trim() : '';
    if (baseReference === '') {
      return { ok: false, providerId, slot, status: 'unconfigured', reason: 'slot is not configured' };
    }
    const credential = await deps.resolveKey(quotaSlotRef(baseReference, slot));
    if (credential === undefined) {
      return { ok: false, providerId, slot, status: 'unconfigured', reason: 'slot is not configured' };
    }
    const slotCacheKey = slotQuotaCacheKey(providerId, slot, fingerprintCredential(credential));
    const cacheableSlot = providerId !== 'keenable';
    const cacheVersion = quotaCacheVersion(slotCacheKey, now);
    const slotCached = cacheableSlot ? readQuotaReading(slotCacheKey, now, cacheTtlMs) : undefined;
    if (slotCached !== undefined) {
      return slotCached !== null && typeof slotCached === 'object' ? { ...slotCached, cached: true } : slotCached;
    }
    const reading = await QUOTA_PROBES[providerId]({
      providerId,
      config,
      settings: deps.settings,
      resolveKey: deps.resolveKey,
      providers: deps.providers,
      signal: deps.signal,
      apiKey: credential,
      slot,
    });
    const wrapped = publicSlotReading(providerId, reading, slot);
    if (cacheableSlot && wrapped.ok === true && cacheVersion === quotaCacheVersion(slotCacheKey, now)) {
      recordQuotaReading(slotCacheKey, wrapped, now);
    }
    return wrapped;
  }
  const credentialRequired = CREDENTIAL_QUOTA_PROVIDERS.has(providerId);
  const credential = credentialRequired ? await deps.resolveKey(config?.apiKeyEnv) : undefined;
  if (credentialRequired && credential === undefined) {
    throw requestError('Provider API key is not configured', 'WEB_PROVIDER_UNAVAILABLE');
  }
  const identity = quotaIdentityFor(quotaFamily(providerId), config?.baseURL ?? '', credential);
  const cacheKey = quotaCacheKey(providerId, config, credential);
  const cacheable = providerId !== 'keenable' && providerId !== 'anysearch' && providerId !== 'http';
  const cacheVersion = cacheable ? quotaCacheVersion(cacheKey, now) : 0;
  const cached = cacheable ? readQuotaReading(cacheKey, now, cacheTtlMs) : undefined;
  if (cached !== undefined) {
    if (cached === null || typeof cached !== 'object') return cached;
    const corrected =
      providerId === 'zhihu' || providerId === 'zhihu-site' ? correctedZhihuReading(cached, [], now, identity) : { ...cached };
    return { ...(corrected as object), cached: true };
  }
  const observed = providerId === 'zhihu' || providerId === 'zhihu-site' ? nextUsageObservation() : undefined;
  const reading = await QUOTA_PROBES[providerId]({
    providerId,
    config,
    settings: deps.settings,
    resolveKey: deps.resolveKey,
    providers: deps.providers,
    signal: deps.signal,
    apiKey: credential,
  });
  let stale = false;
  let effectiveReading: unknown = reading;
  if (observed !== undefined) {
    const accepted = observeZhihuBuckets(providerId, reading, now, observed, identity);
    const rejected = Object.keys(accepted).filter((bucket) => accepted[bucket] !== true);
    if (rejected.length > 0) stale = true;
    effectiveReading = correctedZhihuReading(reading, rejected, now, identity);
  }
  if (cacheable && cacheVersion === quotaCacheVersion(cacheKey, now)) {
    if (observed !== undefined) {
      if (!stale && !recordQuotaReading(cacheKey, reading, now, observed)) stale = true;
    } else {
      recordQuotaReading(cacheKey, reading, now);
    }
  }
  return effectiveReading;
}
