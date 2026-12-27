import type { KeyResolver } from './credentials.ts';
import { failureStatus, safeServiceFailureReason } from './errors.ts';
import { joinURL, requestJSON } from './http.ts';
import { MAX_TEST_TIMEOUT_MS, type HealthProviders, type HealthSettings, type ProviderConfig, requestError } from './probe.ts';
import { fingerprintCredential, quotaFamily, quotaIdentityFor, TINYFISH_OFFICIAL_SEARCH_BASE_URL } from './quotaIdentity.ts';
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
export const QUOTA_PROVIDER_IDS = [
  'anysearch',
  'keenable',
  'tavily',
  'exa',
  'firecrawl',
  'tinyfish',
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
    access: 'keyed',
    reason: freeEligible
      ? 'The account reports a free plan with pay-as-you-go disabled and remaining credits.'
      : 'Tavily charges the configured account according to its plan.',
  };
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
    access: 'keyed',
    reason: 'TinyFish wallet balance does not show the free allowance. Billing depends on the account plan.',
  };
}
interface QuotaContext {
  readonly providerId: QuotaProviderId;
  readonly config: ProviderConfig | undefined;
  readonly networkMode?: string;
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
    reason: 'The anonymous daily quota applies only to requests without a key.',
  });
}
async function officialBillingGet(
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
  networkMode?: string,
): Promise<unknown> {
  const { data } = await requestJSON(url, {
    method: 'GET',
    headers,
    signal,
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'quota',
    operation: 'billing',
    redirect: 'error',
    ...(networkMode === undefined ? {} : { networkMode }),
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
    const data = await officialBillingGet(
      `${baseURL}/v1/billing`,
      { 'X-API-Key': apiKey, accept: 'application/json' },
      context.signal,
      context.networkMode,
    );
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
  } catch (error) {
    return {
      ok: false,
      providerId: context.providerId,
      status: 'unavailable',
      reason: safeServiceFailureReason('Keenable', 'billing', failureStatus(error)),
    };
  }
}
async function keenableQuotaEntry(context: QuotaContext) {
  if (context.slot !== undefined) return keenableBillingQuota(context);
  const { providerId, config } = context;
  const reference = config?.apiKeyEnv;
  const credential = reference?.trim() ? (await context.resolveKey.all(reference))[0] : undefined;
  const cached = readProviderUsage(providerId, quotaIdentityFor('keenable', config?.baseURL ?? '', credential));
  if (credential !== undefined) {
    return {
      ...cached,
      ok: true,
      providerId,
      access: 'account',
      freeEligible: false,
      balanceMixed: true,
      balanceLagging: true,
      cached: true,
      reason: 'Cached usage for the first configured credential. Query a specific slot for its balance.',
    };
  }
  return {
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
  };
}
function exaQuota({ providerId }: QuotaContext) {
  return Promise.reject(requestError('Check the Exa dashboard for the balance of this account.', 'WEB_PROVIDER_UNAVAILABLE')).catch(
    (error: unknown) => {
      throw Object.assign(error as Error, { providerId });
    },
  );
}
async function tavilyQuota(context: QuotaContext) {
  const apiKey = await requiredKey(context);
  const { data } = await requestJSON<TavilyQuotaResponse>(joinURL(context.config?.baseURL ?? '', '/usage'), {
    headers: { authorization: `Bearer ${apiKey}` },
    signal: context.signal,
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'Tavily',
    operation: 'usage',
    ...(context.networkMode === undefined ? {} : { networkMode: context.networkMode }),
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
    ...(context.networkMode === undefined ? {} : { networkMode: context.networkMode }),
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
    ...(context.networkMode === undefined ? {} : { networkMode: context.networkMode }),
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
    ...(context.networkMode === undefined ? {} : { networkMode: context.networkMode }),
  });
  return parseTinyfishQuota(data, context.providerId);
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
  zhihu: zhihuQuota,
  'zhihu-site': zhihuQuota,
  http: localQuota,
};
const CREDENTIAL_QUOTA_PROVIDERS: ReadonlySet<string> = new Set(['tavily', 'firecrawl', 'tinyfish', 'zhihu', 'zhihu-site']);
export function quotaReadingCacheKey(providerId: string, baseURL: string, credential?: string, networkMode?: string): string {
  return `${quotaIdentityFor(providerId, baseURL, credential)}|${networkMode ?? 'auto'}`;
}
export const SLOT_QUOTA_PROVIDERS: ReadonlySet<string> = new Set(['zhihu', 'zhihu-site', 'tavily', 'firecrawl', 'tinyfish', 'keenable']);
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
  return undefined;
}
function slotUnit(providerId: string, source: Record<string, unknown>): string | undefined {
  if (providerId === 'tavily' || providerId === 'firecrawl') return 'credits';
  if (providerId === 'tinyfish') return typeof source.currency === 'string' ? source.currency : 'usd';
  if (providerId === 'keenable') return typeof source.currency === 'string' ? source.currency : undefined;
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
function recordDispatchQuota(providerId: string, reading: unknown, identity: string, now: number, observed: number): void {
  if (reading === null || typeof reading !== 'object') return;
  if (providerId === 'tavily') {
    const exhausted =
      ('keyRemaining' in reading && reading.keyRemaining === 0) ||
      ('planRemaining' in reading && reading.planRemaining === 0 && 'paygoEnabled' in reading && reading.paygoEnabled === false);
    recordQuotaReading(identity, exhausted, now, observed);
  } else if (providerId === 'firecrawl') {
    recordQuotaReading(identity, 'remaining' in reading && reading.remaining === 0, now, observed);
  }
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
  const config = providerSettings(deps.settings(), providerId) as (ProviderConfig & Record<string, unknown>) | undefined;
  if (config?.enabled === false) {
    throw requestError('Provider is disabled', 'WEB_PROVIDER_UNAVAILABLE');
  }
  const networkMode = typeof config?.networkMode === 'string' ? config.networkMode : undefined;
  const now = deps.now?.() ?? Date.now();
  const cacheTtlMs = deps.cacheTtlMs ?? 60_000;
  const configuredBaseURL = typeof config?.baseURL === 'string' ? config.baseURL.replace(/\/+$/u, '') : '';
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
    if (expectedBaseURL === undefined || configuredBaseURL !== expectedBaseURL) {
      return { ok: false, providerId, slot, status: 'rejected', reason: 'Official endpoint required.' };
    }
    const baseReference = typeof config?.apiKeyEnv === 'string' ? config.apiKeyEnv.trim() : '';
    if (baseReference === '') {
      return { ok: false, providerId, slot, status: 'unconfigured', reason: 'slot is not configured' };
    }
    const credential = (await deps.resolveKey(quotaSlotRef(baseReference, slot)))?.trim();
    if (!credential) {
      return { ok: false, providerId, slot, status: 'unconfigured', reason: 'slot is not configured' };
    }
    const slotCacheKey = slotQuotaCacheKey(providerId, slot, fingerprintCredential(credential), networkMode);
    const cacheableSlot = providerId !== 'keenable';
    const cacheVersion = quotaCacheVersion(slotCacheKey, now);
    const slotCached = cacheableSlot ? readQuotaReading(slotCacheKey, now, cacheTtlMs) : undefined;
    if (slotCached !== undefined) {
      return slotCached !== null && typeof slotCached === 'object' ? { ...slotCached, cached: true } : slotCached;
    }
    const observed = cacheableSlot ? nextUsageObservation() : undefined;
    const reading = await QUOTA_PROBES[providerId]({
      providerId,
      config,
      networkMode,
      settings: deps.settings,
      resolveKey: deps.resolveKey,
      providers: deps.providers,
      signal: deps.signal,
      apiKey: credential,
      slot,
    });
    const wrapped = publicSlotReading(providerId, reading, slot);
    if (observed !== undefined && wrapped.ok === true && cacheVersion === quotaCacheVersion(slotCacheKey, now)) {
      const identity = quotaIdentityFor(quotaFamily(providerId), config?.baseURL ?? '', credential);
      if (recordQuotaReading(slotCacheKey, wrapped, now, observed)) {
        observeZhihuBuckets(providerId, reading, now, observed, identity);
        recordDispatchQuota(providerId, reading, identity, now, observed);
      }
    }
    return wrapped;
  }
  const credentialRequired = CREDENTIAL_QUOTA_PROVIDERS.has(providerId);
  if (credentialRequired && configuredBaseURL !== officialSlotBaseURL(providerId)) {
    return { ok: false, providerId, status: 'rejected', reason: 'Official endpoint required.' };
  }
  const credential = credentialRequired ? (await deps.resolveKey(config?.apiKeyEnv))?.trim() : undefined;
  if (credentialRequired && !credential) {
    throw requestError('Provider API key is not configured', 'WEB_PROVIDER_UNAVAILABLE');
  }
  const identity = quotaIdentityFor(quotaFamily(providerId), config?.baseURL ?? '', credential);
  const cacheKey = quotaReadingCacheKey(providerId, config?.baseURL ?? '', credential, networkMode);
  const cacheable = providerId !== 'keenable' && providerId !== 'anysearch' && providerId !== 'http';
  const cacheVersion = cacheable ? quotaCacheVersion(cacheKey, now) : 0;
  const cached = cacheable ? readQuotaReading(cacheKey, now, cacheTtlMs) : undefined;
  if (cached !== undefined) {
    if (cached === null || typeof cached !== 'object') return cached;
    const corrected =
      providerId === 'zhihu' || providerId === 'zhihu-site' ? correctedZhihuReading(cached, [], now, identity) : { ...cached };
    return { ...(corrected as object), cached: true };
  }
  const observed = cacheable ? nextUsageObservation() : undefined;
  const reading = await QUOTA_PROBES[providerId]({
    providerId,
    config,
    networkMode,
    settings: deps.settings,
    resolveKey: deps.resolveKey,
    providers: deps.providers,
    signal: deps.signal,
    apiKey: credential,
  });
  let stale = false;
  let effectiveReading: unknown = reading;
  const current = cacheable && cacheVersion === quotaCacheVersion(cacheKey, now);
  if ((providerId === 'zhihu' || providerId === 'zhihu-site') && observed !== undefined && current) {
    const accepted = observeZhihuBuckets(providerId, reading, now, observed, identity);
    const rejected = Object.keys(accepted).filter((bucket) => accepted[bucket] !== true);
    if (rejected.length > 0) stale = true;
    effectiveReading = correctedZhihuReading(reading, rejected, now, identity);
  }
  if (current && observed !== undefined && !stale && recordQuotaReading(cacheKey, reading, now, observed)) {
    recordDispatchQuota(providerId, reading, identity, now, observed);
  }
  return effectiveReading;
}
