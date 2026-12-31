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
import { KEY_CREDENTIAL_INSPECT } from '../keyring.ts';
import type { KeyCredentialInspector } from '../keyring.ts';
import { combineDeadlineSignal, internalDeadlineSignal } from '../deadline.ts';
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
  xSessionEnabled?: boolean;
  fxEmbedEnabled?: boolean;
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
  const headTimer = internalDeadlineSignal(budget);
  const boundedSignal = combineDeadlineSignal(signal, headTimer);
  const pending = provider.search(request, boundedSignal);
  pending.catch(() => {});
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        headTimer.addEventListener(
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
    if (signal?.aborted === true || !headTimer.aborted) throw error;
    throw webError(`${name} search exceeded the fast head budget (${budget} ms)`, 'WEB_PROVIDER_ERROR', { cause: error });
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

export async function currentPreferredCredentials(
  providers: Record<string, unknown>,
  settings: RouterSettings,
  names: readonly string[],
  method: 'search' | 'fetch',
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  await Promise.all(
    [...new Set(names)].sort().map(async (name) => {
      if (name === 'http' || name === 'zhihu-site') return;
      const provider = providers[name] as { [KEY_CREDENTIAL_INSPECT]?: KeyCredentialInspector } | undefined;
      const inspect = provider?.[KEY_CREDENTIAL_INSPECT];
      if (typeof inspect !== 'function') return;
      if (!providerCapabilityEnabled(settings, name, method)) return;
      const config = providerSettings(settings, name);
      if (!config || !isOfficialEndpoint(name, config)) return;
      const ref = typeof config.apiKeyEnv === 'string' ? config.apiKeyEnv.trim() : '';
      if (!ref) return;
      try {
        const map = await inspect(method);
        for (const [id, value] of map ?? []) result.set(id, value);
      } catch {}
    }),
  );
  return result;
}

export function segmentOfCredentials(credentials: ReadonlyMap<string, string>, poolSegment: string): string {
  if (credentials.size === 0) return poolSegment;
  const pairs = [...credentials.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, id]) => `${name}=${id}`)
    .join('|');
  return `${poolSegment}|used:${pairs}`;
}

export function writtenCredentialsMatch(written: ReadonlyMap<string, string> | undefined, current: ReadonlyMap<string, string>): boolean {
  if (written === undefined || written.size !== current.size) return false;
  for (const [providerId, keyId] of written) {
    if (current.get(providerId) !== keyId) return false;
  }
  return true;
}

export function cacheCandidateSegments(
  basePoolSegment: string,
  current: ReadonlyMap<string, string>,
  knownWritten: readonly ReadonlyMap<string, string>[],
): { readCandidates: string[]; runFallbackSegment: string } {
  const readCandidates: string[] = [];
  for (const written of knownWritten) {
    let ok = true;
    for (const [providerId, keyId] of written) {
      if (current.get(providerId) !== keyId) {
        ok = false;
        break;
      }
    }
    if (ok) readCandidates.push(segmentOfCredentials(written, basePoolSegment));
  }
  if (readCandidates.length === 0 && current.size === 0) readCandidates.push(basePoolSegment);
  return { readCandidates, runFallbackSegment: segmentOfCredentials(current, basePoolSegment) };
}

export function rememberWrittenSegment(
  store: Map<string, Map<string, string>[]>,
  baseKey: string,
  credentials: ReadonlyMap<string, string>,
  maxEntries: number,
): void {
  const next = store.get(baseKey)?.filter((existing) => !mapsEqual(existing, credentials)) ?? [];
  next.unshift(new Map(credentials));
  while (next.length > Math.max(1, maxEntries)) next.pop();
  store.set(baseKey, next);
  for (const oldest of store.keys()) {
    if (store.size <= 256) break;
    store.delete(oldest);
  }
}

function mapsEqual(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean {
  if (left.size !== right.size) return false;
  for (const [key, value] of left) if (right.get(key) !== value) return false;
  return true;
}
