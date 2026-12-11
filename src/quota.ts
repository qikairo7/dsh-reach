import type { KeyResolver } from './credentials.ts';
import { joinURL, requestJSON } from './http.ts';
import {
  isRecord,
  MAX_TEST_TIMEOUT_MS,
  type HealthProviders,
  type HealthSettings,
  type ProviderConfig,
  probeTimeoutMs,
  requestError,
} from './probe.ts';
import { nextUsageObservation, readProviderUsage, recordProviderUsage } from './quotaStore.ts';

interface TavilyQuotaResponse {
  readonly key?: { readonly usage?: unknown; readonly limit?: unknown };
  readonly account?: { readonly plan_usage?: unknown; readonly plan_limit?: unknown };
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

interface GithubQuotaResponse {
  readonly resources?: { readonly search?: { readonly remaining?: unknown; readonly limit?: unknown } };
}

export const QUOTA_PROVIDER_IDS = ['keenable', 'github', 'tavily', 'zhihu', 'firecrawl', 'siliconflow', 'crawl4ai'] as const;

export type QuotaProviderId = (typeof QUOTA_PROVIDER_IDS)[number];

const QUOTA_PROVIDERS: ReadonlySet<string> = new Set(QUOTA_PROVIDER_IDS);

export function isQuotaProviderId(value: string): value is QuotaProviderId {
  return QUOTA_PROVIDERS.has(value);
}

export function parseTavilyQuota(data: TavilyQuotaResponse | undefined, providerId: string) {
  const usage = Number(data?.key?.usage);
  const limit = Number(data?.key?.limit);
  const planUsage = Number(data?.account?.plan_usage);
  const planLimit = Number(data?.account?.plan_limit);
  const keyRemaining = Number.isFinite(limit) && limit > 0 && Number.isFinite(usage) ? Math.max(0, limit - usage) : undefined;
  const planRemaining =
    Number.isFinite(planLimit) && planLimit > 0 && Number.isFinite(planUsage) ? Math.max(0, planLimit - planUsage) : undefined;
  return {
    ok: true,
    providerId,
    remaining: planRemaining ?? keyRemaining,
    limit: planLimit > 0 ? planLimit : limit > 0 ? limit : undefined,
    used: planLimit > 0 ? planUsage : usage,
  };
}

export function parseZhihuQuota(data: ZhihuQuotaResponse | undefined, providerId: string) {
  const items = Array.isArray(data?.Data) ? data.Data : [];
  const sum = (key: string) =>
    items.reduce((total: number, item) => {
      const value = Number(item?.[key]);
      return Number.isFinite(value) ? total + value : total;
    }, 0);
  return {
    ok: true,
    providerId,
    remaining: items.length > 0 ? sum('RemainingQuota') : undefined,
    limit: items.length > 0 ? sum('TotalQuota') : undefined,
    used: items.length > 0 ? sum('TotalUsed') : undefined,
  };
}

export function parseFirecrawlQuota(data: FirecrawlQuotaResponse | undefined, providerId: string) {
  return {
    ok: true,
    providerId,
    remaining: typeof data?.data?.remainingCredits === 'number' ? data.data.remainingCredits : undefined,
    limit: typeof data?.data?.planCredits === 'number' ? data.data.planCredits : undefined,
  };
}

export function parseGithubQuota(data: GithubQuotaResponse | undefined, providerId: string) {
  const search = data?.resources?.search;
  const remaining = search?.remaining;
  const limit = search?.limit;
  return {
    ok: true,
    providerId,
    remaining: Number.isFinite(remaining) ? remaining : undefined,
    limit: Number.isFinite(limit) ? limit : undefined,
  };
}

interface QuotaContext {
  readonly providerId: QuotaProviderId;
  readonly config: ProviderConfig;
  readonly settings: () => HealthSettings;
  readonly resolveKey: KeyResolver;
  readonly providers: HealthProviders | undefined;
}

type QuotaProbe = (context: QuotaContext) => Promise<unknown>;

async function requiredKey({ config, resolveKey }: QuotaContext): Promise<string> {
  const apiKey = await resolveKey(config?.apiKeyEnv);
  if (apiKey === undefined) throw requestError('Provider API key is not configured', 'WEB_PROVIDER_UNAVAILABLE');
  return apiKey;
}

function errorCodeOf(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' ? error.code : 'unknown';
}

async function keenableQuota({ providerId, settings, providers }: QuotaContext) {
  const provider = providers?.keenable;
  let probeFailure: unknown;
  if (provider !== undefined && (typeof provider.available !== 'function' || provider.available())) {
    try {
      const observed = nextUsageObservation();
      const result = await provider.search({ query: 'DeepSeek Harness', maxResults: 1 }, AbortSignal.timeout(probeTimeoutMs(settings)));
      const reading = result?.usage;
      const usage = isRecord(reading) ? reading : undefined;
      if (usage !== undefined) recordProviderUsage(providerId, usage, observed, Date.now());
      const remaining = Number(usage?.credits_remaining);
      if (Number.isFinite(remaining)) {
        return {
          ok: true,
          providerId,
          remaining,
          at: Date.now(),
          ...(typeof usage?.sku === 'string' ? { sku: usage.sku } : {}),
          ...(typeof usage?.paid === 'boolean' ? { paid: usage.paid } : {}),
        };
      }
    } catch (error) {
      probeFailure = error;
      console.warn(
        `[dsh-reach] Keenable quota probe failed (${errorCodeOf(error)}); falling back to the cached reading when available`,
        error,
      );
    }
  }
  const cached = readProviderUsage(providerId);
  if (cached !== undefined) {
    return { ok: true, providerId, remaining: cached.remaining, at: cached.at, cached: true };
  }
  if (probeFailure !== undefined) {
    const detail = probeFailure instanceof Error ? probeFailure.message : String(probeFailure);
    throw Object.assign(requestError(`Keenable quota probe failed and no cached reading exists: ${detail}`, 'WEB_PROVIDER_UNAVAILABLE'), {
      cause: probeFailure,
    });
  }
  throw requestError('Keenable has no quota reading yet; run a search first', 'WEB_PROVIDER_UNAVAILABLE');
}

async function crawl4aiQuota({ providerId }: QuotaContext) {
  const cached = readProviderUsage(providerId);
  if (cached !== undefined) {
    return { ok: true, providerId, remaining: cached.remaining, at: cached.at, cached: true };
  }
  throw requestError('Crawl4AI has no credit reading yet; fetch one page first', 'WEB_PROVIDER_UNAVAILABLE');
}

async function githubQuota({ providerId, config, resolveKey }: QuotaContext) {
  const token = await resolveKey(config?.apiKeyEnv);
  const { data } = await requestJSON<GithubQuotaResponse>(joinURL(config.baseURL, '/rate_limit'), {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'GitHub',
    operation: 'rate_limit',
  });
  return parseGithubQuota(data, providerId);
}

async function tavilyQuota(context: QuotaContext) {
  const apiKey = await requiredKey(context);
  const { data } = await requestJSON<TavilyQuotaResponse>(joinURL(context.config.baseURL, '/usage'), {
    headers: { authorization: `Bearer ${apiKey}` },
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'Tavily',
    operation: 'usage',
  });
  return parseTavilyQuota(data, context.providerId);
}

async function zhihuQuota(context: QuotaContext) {
  const apiKey = await requiredKey(context);
  const now = Math.floor(Date.now() / 1_000);
  const url = `${joinURL(context.config.baseURL, '/api/v1/quota')}?APIIDs=${encodeURIComponent('global_search,zhihu_search')}`;
  const { data } = await requestJSON<ZhihuQuotaResponse>(url, {
    headers: {
      authorization: `Bearer ${apiKey}`,
      'x-request-timestamp': String(now),
    },
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'Zhihu',
    operation: 'quota',
  });
  return parseZhihuQuota(data, context.providerId);
}

async function firecrawlQuota(context: QuotaContext) {
  const apiKey = await requiredKey(context);
  const { data } = await requestJSON<FirecrawlQuotaResponse>(joinURL(context.config.baseURL, '/v2/team/credit-usage'), {
    headers: { authorization: `Bearer ${apiKey}` },
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'Firecrawl',
    operation: 'usage',
  });
  return parseFirecrawlQuota(data, context.providerId);
}

async function siliconflowQuota(context: QuotaContext) {
  await requiredKey(context);
  throw requestError('SiliconFlow balance is available in the provider console', 'WEB_PROVIDER_UNAVAILABLE');
}

const QUOTA_PROBES: Record<QuotaProviderId, QuotaProbe> = {
  keenable: keenableQuota,
  github: githubQuota,
  tavily: tavilyQuota,
  zhihu: zhihuQuota,
  firecrawl: firecrawlQuota,
  siliconflow: siliconflowQuota,
  crawl4ai: crawl4aiQuota,
};

export async function fetchProviderQuota(
  providerId: string,
  deps: { settings: () => HealthSettings; resolveKey: KeyResolver; providers: HealthProviders | undefined },
) {
  if (!isQuotaProviderId(providerId)) {
    throw requestError('This provider does not expose a quota endpoint', 'WEB_PROVIDER_UNAVAILABLE');
  }
  const config = deps.settings()[providerId];
  if (providerId !== 'keenable' && config?.enabled === false) {
    throw requestError('Provider is disabled', 'WEB_PROVIDER_UNAVAILABLE');
  }
  return QUOTA_PROBES[providerId]({ providerId, config, ...deps });
}
