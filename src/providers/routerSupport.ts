import type { WebFetchResult, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { fetchCacheAccess } from '../turnPolicy.ts';
import { failureStatus, hasErrorCode, internalErrorMark, webError } from '../errors.ts';
import { providerCapabilityEnabled } from '../providerRunner.ts';
import type { RunnerSettings } from '../providerRunner.ts';
import type { CacheEligibility, CacheSettings } from '../cache.ts';
import { PROVIDER_IDS } from '../catalog.ts';
import { htmlToText } from '../clean.ts';
import type { RoutingFacts } from '../routing.ts';
import type { QualitySettings } from '../quality.ts';
import type { SourceFetcher } from '../enrich.ts';
import type { KeyResolver } from '../credentials.ts';
import { quotaFamily, quotaIdentityFor } from '../quotaIdentity.ts';
import { isOfficialEndpoint, providerSettings } from '../settings.ts';
import type { RoutedFetchRequest } from './shared.ts';
import type { RoutedSearchRequest } from './guards.ts';

export interface RouterSettings extends QualitySettings, CacheSettings, RunnerSettings {
  readonly cacheEligibility?: boolean | CacheEligibility;
  requestTimeoutMs: number;
  intentRouting?: boolean;
  chineseSearchOrder: readonly string[];
  defaultSearchOrder: readonly string[];
  searchMode: string;
  fetchMode: string;
  fastPrimaryProvider: string;
  fastMaxFallbacks: number;
  fetchOrder: readonly string[];
  cleanFetchOrder: readonly string[];
  cleanExtractProviders: readonly string[];
  http: { enabled?: boolean };
}

export interface SearchRegistryEntry {
  id: string;
  available(): boolean;
  ready(): Promise<boolean>;
  search?(request: RoutedSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  searchWithDomains?(request: RoutedSearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
}

export interface SearchBackend extends SearchRegistryEntry {
  search(request: RoutedSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
}

export interface FetchRegistryEntry {
  id: string;
  available(): boolean;
  ready(): Promise<boolean>;
  fetch: (request: RoutedFetchRequest, signal?: AbortSignal) => Promise<WebFetchResult>;
}

export interface AutoSearchProviderOptions {
  settings: () => RouterSettings;
  providers: Record<string, SearchRegistryEntry>;
  resolveKey?: KeyResolver;
  fetcher?: SourceFetcher;
  debug?: unknown;
}

export interface AutoFetchProviderOptions {
  settings: () => RouterSettings;
  providers: Record<string, FetchRegistryEntry>;
  resolveKey?: KeyResolver;
  debug?: unknown;
}

const MAX_WEAK_FALLBACKS = 1;
export const AUTO_MAX_ENGINES = 3;

export function isWeakSearch(result: WebSearchResult): boolean {
  return (result?.sources?.length ?? 0) === 0;
}

export function fetchResultText(result: WebFetchResult): string | undefined {
  const content = result?.body?.content;
  return result?.body?.kind === 'html' ? htmlToText(content) : content;
}

export function isWeakFetch(result: WebFetchResult, precomputedText?: string): boolean {
  const text = precomputedText ?? fetchResultText(result);
  return typeof text !== 'string' || text.trim().length === 0;
}

export const WEAK_SEARCH = { isWeak: isWeakSearch, maxFallbacks: MAX_WEAK_FALLBACKS };

export interface CloudFailure {
  readonly provider: string;
  readonly status?: number;
  readonly upstreamNetworkRestriction: boolean;
}

export function cloudFailureSummary(failure: CloudFailure): string {
  const outcome = failure.status === undefined ? 'request failed' : `HTTP ${failure.status}`;
  const hint = failure.upstreamNetworkRestriction ? ' (upstream rejected anonymous request from a suspected VPN or proxy exit)' : '';
  return `${failure.provider}: ${outcome}${hint}`;
}

export function directFailureSummary(error: unknown): string {
  const status = failureStatus(error);
  if (status !== undefined && Number.isInteger(status) && status >= 400 && status <= 599)
    return `Direct HTTP fetch failed (HTTP ${status})`;
  if (hasErrorCode(error, 'WEB_FETCH_TIMEOUT')) return 'Direct HTTP fetch timed out';
  if (hasErrorCode(error, 'WEB_FETCH_TOO_LARGE')) return 'Direct HTTP response exceeded the size limit';
  if (hasErrorCode(error, 'WEB_UNSUPPORTED_CONTENT_TYPE')) return 'Direct HTTP fetch returned an unsupported content type';
  if (hasErrorCode(error, 'WEB_REDIRECT_BLOCKED')) return 'Direct HTTP fetch could not follow a redirect';
  if (internalErrorMark(error)?.source === 'fetch-target-dynamic') return 'Direct HTTP fetch returned a page that requires JavaScript';
  if (hasErrorCode(error, 'WEB_INVALID_RESPONSE')) return 'Direct HTTP fetch returned no readable content';
  return 'Direct HTTP fetch failed';
}

export function stopsCloudFetchFallback(error: unknown): boolean {
  return internalErrorMark(error)?.source === 'fetch-target-access' || hasErrorCode(error, 'WEB_BLOCKED_URL');
}

export function fastHeadBudgetMs(settings: RouterSettings): number {
  return Math.max(1, Math.floor((settings.requestTimeoutMs ?? 30_000) / 2));
}

export async function searchWithHeadBudget(
  provider: SearchBackend,
  name: string,
  request: RoutedSearchRequest,
  signal?: AbortSignal,
): Promise<WebSearchResult> {
  const head = request.fastHead;
  if (head === undefined || head.name !== name) return provider.search(request, signal);
  const budget = head.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budget);
  try {
    const boundedSignal = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]);
    const pending = provider.search(request, boundedSignal);
    pending.catch(() => {});
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => {
              if (signal?.aborted === true) return;
              reject(webError(`${name} search exceeded the fast head budget (${budget} ms)`, 'WEB_PROVIDER_ERROR'));
            },
            { once: true },
          );
        }),
      ]);
    } catch (error) {
      if (signal?.aborted === true || !controller.signal.aborted) throw error;
      throw webError(`${name} search exceeded the fast head budget (${budget} ms)`, 'WEB_PROVIDER_ERROR', { cause: error });
    }
  } finally {
    clearTimeout(timer);
  }
}

export function hasSearch(provider: SearchRegistryEntry): provider is SearchBackend {
  return typeof provider.search === 'function';
}

export function headBudgetedProviders(providers: Record<string, SearchRegistryEntry>): Record<string, SearchRegistryEntry> {
  const wrapped: Record<string, SearchRegistryEntry> = {};
  for (const [name, provider] of Object.entries(providers)) {
    const domainSearch = provider.searchWithDomains?.bind(provider);
    wrapped[name] = hasSearch(provider)
      ? {
          id: provider.id,
          available: () => provider.available(),
          ready: () => provider.ready(),
          search: (request, signal) => searchWithHeadBudget(provider, name, request, signal),
          ...(domainSearch === undefined
            ? {}
            : {
                searchWithDomains: (request: RoutedSearchRequest, domains: string[], signal?: AbortSignal) =>
                  searchWithHeadBudget(
                    { ...provider, search: (query, active) => domainSearch(query, domains, active) },
                    name,
                    request,
                    signal,
                  ),
              }),
        }
      : provider;
  }
  return wrapped;
}

export function emptySyntax(): RoutingFacts['syntax'] {
  return { site: undefined, lang: undefined, after: undefined, before: undefined };
}

export function accessGateError(provider: string, cause: unknown) {
  const challenge = `${provider} fetch stopped at a challenge or login page; cloud fallback was not attempted`;
  const blocked = hasErrorCode(cause, 'WEB_BLOCKED_URL') && internalErrorMark(cause)?.source !== 'fetch-target-access';
  return webError(blocked ? `${provider} fetch blocked by safety policy. No cloud fallback was attempted.` : challenge, 'WEB_BLOCKED_URL', {
    cause,
  });
}

export function fetchCachePolicy(settings: RouterSettings): 'enabled' | 'disabled' | 'bypass' {
  const eligibility = settings.cacheEligibility;
  if (typeof eligibility === 'object') return fetchCacheAccess(eligibility.fetch, eligibility.scope === 'request');
  return fetchCacheAccess(eligibility !== false, false);
}

export async function credentialSegments(
  providers: Record<string, unknown>,
  resolveKey: KeyResolver | undefined,
  settings: RouterSettings,
  capability: 'search' | 'fetch',
): Promise<Map<string, string>> {
  if (!resolveKey) return new Map();
  const accounts = await Promise.all(
    PROVIDER_IDS.map(async (providerId) => {
      if (providerId === 'http' || providerId === 'zhihu-site') return;
      const registered = providerId in providers || (providerId === 'zhihu' && 'zhihu-site' in providers);
      if (!registered || !providerCapabilityEnabled(settings, providerId, capability)) return;
      const config = providerSettings(settings, providerId);
      if (!config || !isOfficialEndpoint(providerId, config)) return;
      const reference = typeof config.apiKeyEnv === 'string' ? config.apiKeyEnv.trim() : '';
      if (!reference) return;
      const baseURL = typeof config.baseURL === 'string' ? config.baseURL : '';
      let values: readonly (string | undefined)[];
      try {
        values = typeof resolveKey.all === 'function' ? await resolveKey.all(reference) : [await resolveKey(reference)];
      } catch {
        return;
      }
      const unique = [...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0))];
      if (!unique.length) return;
      return { providerId, identity: quotaIdentityFor(quotaFamily(providerId), baseURL, unique.join('\n')) };
    }),
  );
  const segments = new Map<string, string>();
  for (const account of accounts) if (account) segments.set(account.providerId, account.identity);
  return segments;
}
