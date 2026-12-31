import type { WebFetchResult } from '@deepseek-ai/dsh-web/types';
import type { RoutedFetchRequest } from './shared.ts';
import { httpExpiry, missingPageError, reusePublicDocument } from './httpCache.ts';
import { currentTurn, fingerprint } from '../turn.ts';
import { reuseMissing } from '../turnPolicy.ts';
import { canFallbackFailure, errorMessage, failureStatus, hasErrorCode, internalErrorMark, webError } from '../errors.ts';
import { ProviderRunner, ProviderSkipError, providerCapabilityEnabled } from '../providerRunner.ts';
import { attemptsAfterSkip, canAttempt, cloudFetchLimit, cloudLimitAfterRejection, stopAfterCloudSkip } from '../attemptPolicy.ts';
import { CacheWaitInterrupted, ResultCache } from '../cache.ts';
import { fetchCacheKey } from '../cacheKey.ts';
import { combineDeadlineSignal, fetchDeadlineMs, isInternalDeadline, remainingMs } from '../deadline.ts';
import { DEFAULT_SEARCH_ORDERS, usesPresetOrder } from '../roles.ts';
import { isXUrl, validateXFetchInput, xSpecialistEnabled } from './x.ts';
import {
  activeCloudFetchOrder,
  activeFetchOrder,
  isChallengeOrLoginError,
  isChallengeOrLoginResult,
  normalizeRouteMode,
} from '../routingPolicy.ts';
import type { RouteMode } from '../routingPolicy.ts';
import type { KeyResolver } from '../credentials.ts';
import {
  accessGateError,
  cloudFailureSummary,
  directFailureSummary,
  fetchCachePolicy,
  fetchResultText,
  isWeakFetch,
  stopsCloudFetchFallback,
  currentPreferredCredentials,
  segmentOfCredentials,
  cacheCandidateSegments,
  rememberWrittenSegment,
  credentialSegments,
} from './routerSupport.ts';
import { trackerCredentials, withCredentialTracker } from '../keyring.ts';
import type { AutoFetchProviderOptions, CloudFailure, FetchRegistryEntry, RouterSettings } from './routerSupport.ts';

export { AutoSearchProvider } from './autoSearch.ts';
export class AutoFetchProvider {
  declare settings: () => RouterSettings;
  declare providers: Record<string, FetchRegistryEntry>;
  declare resolveKey: KeyResolver | undefined;
  declare cache: ResultCache<WebFetchResult>;
  declare runner: ProviderRunner<RoutedFetchRequest, WebFetchResult>;
  private fetchCacheEnabled: boolean | undefined;
  private readonly writtenCredentials = new Map<string, Map<string, string>[]>();

  constructor({ settings, providers, resolveKey, debug }: AutoFetchProviderOptions) {
    this.settings = settings;
    this.providers = providers;
    this.resolveKey = resolveKey;
    this.cache = new ResultCache('fetch', Date.now);
    this.runner = new ProviderRunner({ settings, providers, debug, clock: Date.now });
  }

  get id(): string {
    return 'auto';
  }

  get title(): string {
    return '自动路由';
  }

  get description(): { en: string; zh: string } {
    return {
      en: 'Try direct HTTP first. Enabled services can extract public pages when needed.',
      zh: '先尝试 HTTP 直连。需要时，用已启用的抓取服务读取公开网页。',
    };
  }

  defaultOrder(settings: RouterSettings): string[] {
    const mode = normalizeRouteMode(settings.fetchMode);
    const configured =
      mode === 'quality'
        ? [...(settings.cleanExtractProviders ?? []), ...(settings.cleanFetchOrder ?? [])]
        : [...(settings.fetchOrder ?? [])];
    const direct = activeFetchOrder(['http'], settings);
    const cloud = activeCloudFetchOrder(configured, settings).filter((name) => providerCapabilityEnabled(settings, name, 'fetch'));
    return [...direct, ...cloud];
  }

  private effectiveOrder(order: readonly string[] | undefined, settings: RouterSettings): string[] {
    const base = order === undefined ? this.defaultOrder(settings) : activeFetchOrder(order, settings);
    return base.filter((name) => name !== 'x' && providerCapabilityEnabled(settings, name, 'fetch'));
  }

  available(): boolean {
    const settings = this.settings();
    return this.runner.available('fetch', this.defaultOrder(settings));
  }

  async ready(): Promise<boolean> {
    const settings = this.settings();
    return this.runner.ready('fetch', this.defaultOrder(settings));
  }

  private async cloudFetch(
    order: readonly string[],
    request: RoutedFetchRequest,
    signal: AbortSignal,
    settings: RouterSettings,
    mode: RouteMode,
    directWeak: WebFetchResult | undefined,
  ): Promise<WebFetchResult> {
    const names = this.runner.candidates('fetch', order);
    let maxAttempts = cloudFetchLimit(names.length > 0, mode, settings.cleanExtractProviders?.length ?? 0);
    const tried: string[] = [];
    const failures: CloudFailure[] = [];
    let safetySkip: ProviderSkipError | undefined;
    let attempts = 0;
    let weakResult: WebFetchResult | undefined;
    const allowed = new Set(settings.fallbackFailureClasses ?? []);
    for (const name of names) {
      if (!canAttempt(attempts, maxAttempts)) break;
      let result: WebFetchResult;
      try {
        result = await this.runner.attempt(name, 'fetch', request, signal);
      } catch (error) {
        if (error instanceof ProviderSkipError) {
          attempts = attemptsAfterSkip(attempts, error.failure?.attempted === true);
          const isSafetyBlock =
            error.failure !== undefined &&
            (error.failure.code === 'WEB_PRIVATE_URL' ||
              error.failure.code === 'WEB_BLOCKED_URL' ||
              error.failure.code === 'WEB_INVALID_URL');
          if (isSafetyBlock && stopAfterCloudSkip(true, error.failure?.attempted === true)) {
            safetySkip = error;
            break;
          }
          if (error.failure?.attempted === true) {
            maxAttempts = cloudLimitAfterRejection(mode, maxAttempts, error.failure.status ?? 0);
            tried.push(name);
            failures.push({
              provider: name,
              ...(error.failure.status === undefined ? {} : { status: error.failure.status }),
              upstreamNetworkRestriction: false,
            });
          }
          continue;
        }
        attempts += 1;
        tried.push(name);
        if (stopsCloudFetchFallback(error)) {
          this.runner.recordTrail('fetch', tried, []);
          throw accessGateError(name, error);
        }
        if (!canFallbackFailure(error, allowed)) {
          this.runner.recordTrail('fetch', tried, []);
          throw error;
        }
        const status = failureStatus(error);
        failures.push({
          provider: name,
          ...(status === undefined ? {} : { status }),
          upstreamNetworkRestriction: internalErrorMark(error)?.source === 'upstream-network-restriction',
        });
        if (signal.aborted) {
          this.runner.recordTrail('fetch', tried, []);
          if (weakResult !== undefined) return weakResult;
          if (directWeak !== undefined) return directWeak;
          throw error;
        }
        continue;
      }
      attempts += 1;
      tried.push(name);
      const text = result.statusCode === 401 || result.statusCode === 403 ? undefined : fetchResultText(result);
      if (isChallengeOrLoginResult(result, text)) {
        this.runner.recordTrail('fetch', tried, [name]);
        throw accessGateError(name, result);
      }
      const weak = isWeakFetch(result, text);
      if (!weak) {
        this.runner.recordTrail('fetch', tried, [name]);
        return result;
      }
      weakResult = result;
    }
    this.runner.recordTrail('fetch', tried, weakResult === undefined ? [] : [tried.at(-1) ?? 'cloud']);
    if (weakResult !== undefined) return weakResult;
    if (directWeak !== undefined) return directWeak;
    if (failures.length > 0) {
      throw webError(`All cloud fetch providers failed (${failures.map(cloudFailureSummary).join('; ')})`, 'WEB_PROVIDER_ERROR');
    }
    if (safetySkip !== undefined) throw safetySkip;
    if (names.length > 0) {
      throw webError('No ready cloud fetch providers; no page was sent for cloud extraction', 'WEB_PROVIDER_UNAVAILABLE');
    }
    throw webError('All cloud fetch providers failed (no providers configured)', 'WEB_PROVIDER_UNAVAILABLE');
  }

  private async fetchXSpecialist(
    request: RoutedFetchRequest,
    signal: AbortSignal,
    settings: RouterSettings,
    requestedOrder?: readonly string[],
  ): Promise<WebFetchResult> {
    validateXFetchInput(request);
    const baseOrder = requestedOrder === undefined ? this.defaultOrder(settings) : this.effectiveOrder(requestedOrder, settings);
    const fallbackOrder = baseOrder.filter((name) => name !== 'x');
    const requestSignal = combineDeadlineSignal(signal, AbortSignal.timeout(fetchDeadlineMs(settings)));
    let sessionError: unknown;
    try {
      const result = await this.runner.attempt('x', 'fetch', request, requestSignal);
      this.runner.recordTrail('fetch', ['x'], ['x']);
      return result;
    } catch (error) {
      sessionError = error;
      if (!requestSignal.aborted) this.runner.recordTrail('fetch', ['x'], []);
    }
    if (signal.aborted) throw sessionError;
    if (requestSignal.aborted) throw webError('Web fetch timed out.', 'WEB_FETCH_TIMEOUT');
    if (
      sessionError instanceof ProviderSkipError ||
      hasErrorCode(sessionError, 'WEB_BLOCKED_URL') ||
      hasErrorCode(sessionError, 'WEB_INVALID_URL') ||
      hasErrorCode(sessionError, 'WEB_INVALID_RESPONSE') ||
      !canFallbackFailure(sessionError, new Set(settings.fallbackFailureClasses ?? []))
    ) {
      throw sessionError;
    }
    if (fallbackOrder.length === 0) throw sessionError;
    try {
      return await this.runner.run({
        capability: 'fetch',
        order: fallbackOrder,
        request: { ...request, fetchDeadlineAt: request.fetchDeadlineAt ?? Date.now() + fetchDeadlineMs(settings) },
        signal: requestSignal,
        maxAttempts: settings.fastMaxFallbacks ?? 2,
        weak: { isWeak: isWeakFetch, maxFallbacks: 1 },
      });
    } catch (fallbackError) {
      if (requestSignal.aborted) throw webError('Web fetch timed out.', 'WEB_FETCH_TIMEOUT');
      if (hasErrorCode(fallbackError, 'WEB_PROVIDER_UNAVAILABLE')) throw sessionError;
      throw fallbackError;
    }
  }

  async fetch(request: RoutedFetchRequest, signal?: AbortSignal, { order }: { order?: string[] } = {}): Promise<WebFetchResult> {
    if (signal?.aborted === true) throw webError('Web fetch aborted', 'WEB_ABORTED', { cause: signal.reason });
    const settings = this.settings();
    const cleanPreset = ['keenable', 'anysearch', 'exa', ...DEFAULT_SEARCH_ORDERS.cleanFetchOrder];
    const configuredFetchOrder =
      normalizeRouteMode(settings.fetchMode) === 'quality'
        ? [...(settings.cleanExtractProviders ?? []), ...(settings.cleanFetchOrder ?? [])]
        : (settings.fetchOrder ?? []);
    const customFetchOrder =
      configuredFetchOrder.length > 0 &&
      (normalizeRouteMode(settings.fetchMode) === 'quality'
        ? configuredFetchOrder.length !== cleanPreset.length || configuredFetchOrder.some((name, i) => name !== cleanPreset[i])
        : !usesPresetOrder('fetchOrder', configuredFetchOrder));
    const xCandidate =
      isXUrl(request.url) &&
      xSpecialistEnabled(settings) &&
      providerCapabilityEnabled(settings, 'x', 'fetch') &&
      (order === undefined ? !customFetchOrder || configuredFetchOrder.includes('x') : order.includes('x'));
    const mode = normalizeRouteMode(settings.fetchMode);
    const allowed = new Set(settings.fallbackFailureClasses ?? []);
    const effectiveOrder = this.effectiveOrder(order, settings);
    const policy = fetchCachePolicy(settings);
    const cacheAllowed = policy === 'enabled' && !(xCandidate && settings.xSessionEnabled === true);
    if (cacheAllowed && this.fetchCacheEnabled === false) {
      this.cache = new ResultCache('fetch', Date.now);
    }
    if (policy !== 'bypass') this.fetchCacheEnabled = cacheAllowed;
    const cache = cacheAllowed ? this.cache : undefined;
    let cacheKey = '';
    let poolSegment = '';
    if (cache) {
      const accounts = await credentialSegments(this.providers, this.resolveKey, settings, 'fetch');
      poolSegment = [...accounts.values()].join('|');
      cacheKey = fetchCacheKey(settings, request, effectiveOrder, poolSegment);
    }
    const startedAt = Date.now();
    const deadlineMs = fetchDeadlineMs(settings);
    const deadlineAt = startedAt + deadlineMs;
    const deadlineController = new AbortController();
    const timer = setTimeout(
      () => {
        deadlineController.abort(new DOMException(`web fetch exceeded ${deadlineMs} ms`, 'TimeoutError'));
      },
      remainingMs(deadlineAt, Date.now()),
    );
    const requestSignal = combineDeadlineSignal(signal, deadlineController.signal);
    const loadFetch = async (): Promise<WebFetchResult> => {
      if (xCandidate) return this.fetchXSpecialist(request, requestSignal, settings, order);
      let weakResult: WebFetchResult | undefined;
      let directError: unknown;
      if (effectiveOrder.includes('http')) {
        const turn = cache && settings.fetchCacheMaxEntries > 0 ? currentTurn() : undefined;
        const key = turn ? fingerprint(cacheKey) : '';
        const prior = turn?.missing.get(key);
        if (turn && prior && reuseMissing(prior.status, Date.now() - prior.at, settings.fetchCacheTtlMs, requestSignal.aborted)) {
          turn.stats.missingHits++;
          throw missingPageError(prior.status);
        }
        let outcome: { readonly ok: true; readonly result: WebFetchResult } | { readonly ok: false; readonly error: unknown };
        try {
          outcome = {
            ok: true,
            result: await this.runner.attempt('http', 'fetch', { ...request, fetchDeadlineAt: deadlineAt }, requestSignal),
          };
        } catch (error) {
          outcome = { ok: false, error };
        }
        this.runner.recordTrail('fetch', ['http'], outcome.ok ? ['http'] : []);
        if (outcome.ok) {
          const result = outcome.result;
          const text = result.statusCode === 401 || result.statusCode === 403 ? undefined : fetchResultText(result);
          if (isChallengeOrLoginResult(result, text)) throw accessGateError('HTTP', result);
          const weak = isWeakFetch(result, text);
          if (!weak) return result;
          weakResult = result;
        } else {
          const { error } = outcome;
          const status = failureStatus(error);
          if (error instanceof ProviderSkipError) {
            directError = error;
          } else if (status === 404 || status === 410) {
            if (turn?.active && !requestSignal.aborted && turn.missing.size < settings.fetchCacheMaxEntries) {
              turn.missing.set(key, { status, at: Date.now() });
            }
            throw error;
          } else if (internalErrorMark(error)?.source === 'fetch-target-access' || isChallengeOrLoginError(error)) {
            throw accessGateError('HTTP', error);
          } else if (!canFallbackFailure(error, allowed)) {
            throw error;
          } else {
            directError = error;
          }
        }
      }
      const cloudOrder = effectiveOrder.filter((name) => name !== 'http');
      const directMark = internalErrorMark(directError);
      const dynamicPage = directMark?.source === 'fetch-target-dynamic' ? directMark : undefined;
      if (order === undefined && mode !== 'quality' && dynamicPage && usesPresetOrder('fetchOrder', settings.fetchOrder)) {
        const index = cloudOrder.indexOf('firecrawl');
        if (index > 0) cloudOrder.unshift(...cloudOrder.splice(index, 1));
      }
      if (cloudOrder.length === 0) {
        if (weakResult !== undefined) return weakResult;
        if (directError !== undefined && !(directError instanceof ProviderSkipError)) throw directError;
        throw webError('No fetch provider is enabled; enable HTTP or a fetch service', 'WEB_PROVIDER_UNAVAILABLE');
      }
      try {
        const result = await this.cloudFetch(
          cloudOrder,
          { ...request, fetchDeadlineAt: deadlineAt, dynamicPage },
          requestSignal,
          settings,
          mode,
          weakResult,
        );
        const weak = isWeakFetch(result, fetchResultText(result));
        if (weak && weakResult !== undefined) return weakResult;
        return result;
      } catch (error) {
        if (error instanceof ProviderSkipError && error.failure !== undefined) {
          const { code, message } = error.failure;
          if (directError === undefined || directError instanceof ProviderSkipError) throw webError(message, code);
          throw webError(`${directFailureSummary(directError)}. Cloud fallback was blocked by the URL safety policy.`, code);
        }
        if (stopsCloudFetchFallback(error)) throw error;
        if (weakResult !== undefined) return weakResult;
        if (hasErrorCode(error, 'WEB_PROVIDER_UNAVAILABLE') && directError !== undefined && !(directError instanceof ProviderSkipError)) {
          throw directError;
        }
        throw error;
      }
    };
    try {
      if (!cache) return await loadFetch();
      const current = await currentPreferredCredentials(this.providers, settings, effectiveOrder, 'fetch');
      const { readCandidates, runFallbackSegment } = cacheCandidateSegments(
        poolSegment,
        current,
        this.writtenCredentials.get(cacheKey) ?? [],
      );
      let runKey = fetchCacheKey(settings, request, effectiveOrder, runFallbackSegment);
      for (const candidate of readCandidates) {
        const probeKey = fetchCacheKey(settings, request, effectiveOrder, candidate);
        if (cache.read(probeKey, settings) !== undefined) {
          runKey = probeKey;
          break;
        }
      }
      let loaded = false;
      const runFresh = () =>
        withCredentialTracker(async (tracker) => {
          loaded = true;
          const value = await loadFetch();
          const text = fetchResultText(value);
          const answered = trackerCredentials(tracker);
          const usable =
            !requestSignal.aborted &&
            value.statusCode >= 200 &&
            value.statusCode < 300 &&
            !isWeakFetch(value, text) &&
            !isChallengeOrLoginResult(value, text);
          if (usable && answered !== undefined) {
            const segment = segmentOfCredentials(answered, poolSegment);
            cache.write(fetchCacheKey(settings, request, effectiveOrder, segment), value, settings, httpExpiry(value));
            rememberWrittenSegment(this.writtenCredentials, cacheKey, answered, settings.fetchCacheMaxEntries * 4);
          }
          return value;
        });
      const result = await cache.run(runKey, settings, requestSignal, runFresh, httpExpiry);
      if (!loaded && !requestSignal.aborted) reusePublicDocument(result, request.url, settings.fetchCacheMaxEntries);
      return result;
    } catch (caught) {
      const error = caught instanceof CacheWaitInterrupted ? caught.cause : caught;
      if (caught instanceof CacheWaitInterrupted && !isInternalDeadline(requestSignal)) {
        throw webError('Web fetch aborted', 'WEB_ABORTED', { cause: error });
      }
      if (isInternalDeadline(requestSignal) && !hasErrorCode(error, 'WEB_FETCH_TIMEOUT')) {
        throw webError(
          `Web fetch timed out after ${Date.now() - startedAt} ms (internal deadline ${deadlineMs} ms): ${errorMessage(error)}`,
          'WEB_FETCH_TIMEOUT',
          { cause: error },
        );
      }
      throw caught;
    } finally {
      clearTimeout(timer);
    }
  }
}
