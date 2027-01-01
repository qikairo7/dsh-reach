import type { WebFetchRequest, WebFetchResult, WebSearchRequest, WebSearchResult } from '@deepseek-ai/dsh-web/types';
import { trackOutcome } from '../turn.ts';
import { classifyAttemptError, sharedCallAnnotations } from '../callAnnotations.ts';
import { failureStatus, retryAfterMilliseconds } from '../errors.ts';
import { ENTER_KEY_SLOT, KEY_CREDENTIAL_INSPECT } from '../keyring.ts';
import type { KeyCredentialInspector } from '../keyring.ts';
import { ProviderSkipError, providerCapabilityEnabled } from '../providerRunner.ts';
import type { AttemptContext, AttemptGuard, AttemptPermit, ProviderSkipFailure } from '../providerRunner.ts';
import type { RoutingFacts } from '../routing.ts';

export interface ProviderEntry {
  readonly id: string;
  readonly title?: string;
  readonly description?: { readonly en: string; readonly zh: string };
  readonly probeUrl?: string;
  readonly [ENTER_KEY_SLOT]?: () => void;
  readonly [KEY_CREDENTIAL_INSPECT]?: KeyCredentialInspector;
  lastKeySlot?(): number | undefined;
  available(): boolean;
  ready(): Promise<boolean>;
  search?(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult>;
  searchWithDomains?(request: WebSearchRequest, domains: string[], signal?: AbortSignal): Promise<WebSearchResult>;
  fetch?(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult>;
}

export type SearchProvider = ProviderEntry & Required<Pick<ProviderEntry, 'search'>>;

export type FetchProvider = ProviderEntry & Required<Pick<ProviderEntry, 'fetch'>>;

export interface RoutedSearchRequest extends WebSearchRequest {
  routing?: RoutingFacts;
  fastHead?: { name: string; timeoutMs: number };
}

async function guardedCall<Request, Result extends WebSearchResult | WebFetchResult>(
  providerId: string,
  capability: 'search' | 'fetch',
  request: Request,
  signal: AbortSignal | undefined,
  settings: object,
  guards: readonly AttemptGuard<Request, Result>[],
  call: (request: Request, signal?: AbortSignal) => Promise<Result>,
): Promise<Result> {
  if (!providerCapabilityEnabled(settings, providerId, capability)) {
    throw new ProviderSkipError(`${providerId}: ${capability} is disabled for this service`);
  }
  let guardedRequest = request;
  const context: AttemptContext<Request> = { provider: providerId, capability, request, signal, settings };
  const acquired: Array<{ guard: AttemptGuard<Request, Result>; permit: AttemptPermit }> = [];
  let dispatched = false;
  try {
    for (const guard of guards) {
      const decision = await guard.begin({ ...context, request: guardedRequest });
      if ('skip' in decision) throw new ProviderSkipError(`${providerId}: ${decision.skip}`, decision.failure);
      acquired.push({ guard, permit: decision.permit });
      if (decision.request !== undefined) guardedRequest = decision.request;
    }
    dispatched = true;
    let result = await call(guardedRequest, signal);
    for (const { guard, permit } of [...acquired].reverse()) {
      if (guard.commit !== undefined) result = await guard.commit(permit, result, { ...context, request: guardedRequest });
    }
    trackOutcome(providerId, capability, result);
    const httpStatus = 'statusCode' in result && typeof result.statusCode === 'number' ? result.statusCode : undefined;
    const nonEmpty =
      'sources' in result
        ? result.sources.length > 0
        : (result.statusCode ?? 0) >= 200 && (result.statusCode ?? 0) < 300 && (result.body?.content?.trim().length ?? 0) > 0;
    sharedCallAnnotations.current?.noteAttempt(providerId, capability, nonEmpty ? 'succeeded' : 'empty', {
      ...(httpStatus === undefined ? {} : { httpStatus }),
      ...(nonEmpty ? {} : { reason: 'empty-result' }),
    });
    return result;
  } catch (error) {
    const skipped = error instanceof ProviderSkipError && error.failure?.attempted !== true;
    if (dispatched && !skipped) trackOutcome(providerId, capability);
    if (skipped) {
      sharedCallAnnotations.current?.noteAttempt(providerId, capability, 'skipped', {
        reason: /cooling down|deadline|budget/u.test(error.message) ? 'cooldown' : 'unavailable',
      });
    } else {
      sharedCallAnnotations.current?.noteAttempt(providerId, capability, 'failed', classifyAttemptError(error));
    }
    for (const { guard, permit } of [...acquired].reverse()) {
      try {
        await guard.fail?.(permit, error, { ...context, request: guardedRequest });
      } catch {}
    }
    throw error;
  }
}

export function safeKeyedFailure(providerId: string, method: string, error: unknown): ProviderSkipFailure {
  const status = failureStatus(error);
  const retryAfterMs = retryAfterMilliseconds(error);
  let code = 'WEB_PROVIDER_ERROR';
  if (error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code.startsWith('WEB_')) {
    code = error.code;
  }
  if (status === 429) code = 'WEB_RATE_LIMITED';
  const statusText = status === undefined ? '' : ` (HTTP ${status})`;
  return {
    attempted: true,
    code,
    message: `${providerId} ${method} failed${statusText}`,
    ...(status === undefined ? {} : { status }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  };
}

export function keyedSkip(failure: ProviderSkipFailure) {
  return new ProviderSkipError(failure.message, failure);
}

export function guardProvider(
  provider: ProviderEntry,
  settings: () => object,
  searchGuards: readonly AttemptGuard<WebSearchRequest, WebSearchResult>[],
  fetchGuards: readonly AttemptGuard<WebFetchRequest, WebFetchResult>[],
): ProviderEntry {
  const prepareKeySlot = provider[ENTER_KEY_SLOT]?.bind(provider);
  const inspectKey = provider[KEY_CREDENTIAL_INSPECT]?.bind(provider);
  const search = provider.search?.bind(provider);
  const searchWithDomains = provider.searchWithDomains?.bind(provider);
  const fetch = provider.fetch?.bind(provider);
  return {
    id: provider.id,
    ...(provider.title === undefined ? {} : { title: provider.title }),
    ...(provider.description === undefined ? {} : { description: provider.description }),
    ...(provider.probeUrl === undefined ? {} : { probeUrl: provider.probeUrl }),
    ...(provider.lastKeySlot === undefined ? {} : { lastKeySlot: provider.lastKeySlot.bind(provider) }),
    ...(inspectKey === undefined ? {} : { [KEY_CREDENTIAL_INSPECT]: inspectKey }),
    available: () => {
      try {
        return provider.available();
      } catch (error) {
        if (error instanceof ProviderSkipError && !error.failure?.attempted) return false;
        throw error;
      }
    },
    ready: () => provider.ready(),
    ...(search === undefined
      ? {}
      : {
          search: (request, signal) => {
            prepareKeySlot?.();
            return guardedCall(provider.id, 'search', request, signal, settings(), searchGuards, search);
          },
        }),
    ...(searchWithDomains === undefined
      ? {}
      : {
          searchWithDomains: (request, domains, signal) => {
            prepareKeySlot?.();
            return guardedCall(provider.id, 'search', request, signal, settings(), searchGuards, (guardedRequest, guardedSignal) =>
              searchWithDomains(guardedRequest, domains, guardedSignal),
            );
          },
        }),
    ...(fetch === undefined
      ? {}
      : {
          fetch: (request, signal) => {
            prepareKeySlot?.();
            return guardedCall(provider.id, 'fetch', request, signal, settings(), fetchGuards, fetch);
          },
        }),
  };
}

export function isProviderEntry(value: unknown): value is ProviderEntry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'available' in value &&
    typeof value.available === 'function' &&
    'ready' in value &&
    typeof value.ready === 'function'
  );
}

export function isSearchProvider(value: ProviderEntry): value is SearchProvider {
  return typeof value.search === 'function';
}

export function isFetchProvider(value: ProviderEntry): value is FetchProvider {
  return typeof value.fetch === 'function';
}
