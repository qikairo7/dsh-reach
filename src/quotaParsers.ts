export interface TavilyQuotaResponse {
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

export interface ZhihuQuotaResponse {
  readonly Data?: readonly ZhihuQuotaItem[];
}

export interface FirecrawlQuotaResponse {
  readonly data?: { readonly remainingCredits?: unknown; readonly planCredits?: unknown };
}

export interface TinyfishQuotaResponse {
  readonly available_balance?: unknown;
  readonly currency?: unknown;
}

export function finiteNumber(value: unknown): number | undefined {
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
