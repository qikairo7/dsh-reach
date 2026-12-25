import { isAbortLike } from './errors.ts';
import { ProviderSkipError } from './providerRunner.ts';

export interface ProviderConfig {
  readonly enabled?: boolean;
  readonly apiKeyEnv?: string;
  readonly baseURL: string;
}

export interface HealthSettings {
  readonly requestTimeoutMs: number;
}

interface ProviderSearchRequest {
  readonly query: string;
  readonly maxResults?: number;
}

interface ProviderFetchRequest {
  readonly url: string;
  readonly maxFetchChars?: number;
}

interface ProviderSearchOutcome {
  readonly sources?: readonly unknown[];
  readonly usage?: unknown;
}

interface ProviderFetchOutcome {
  readonly statusCode?: number;
}

export interface ProviderHandle {
  available?(): boolean;
  ready?(): Promise<boolean>;
  probeUrl?: string;
  lastKeySlot?(): number | undefined;
  search?(request: ProviderSearchRequest, signal?: AbortSignal): Promise<ProviderSearchOutcome>;
  fetch?(request: ProviderFetchRequest, signal?: AbortSignal): Promise<ProviderFetchOutcome>;
}

export interface HealthProviders {
  readonly keenable?: ProviderHandle & {
    search(request: ProviderSearchRequest, signal?: AbortSignal): Promise<ProviderSearchOutcome>;
  };
  readonly [providerId: string]: ProviderHandle | undefined;
}

export interface SearchHealthOptions {
  readonly providers: HealthProviders;
  readonly settings: () => HealthSettings;
}

type ProbeProviderHandle = Omit<ProviderHandle, 'fetch'> & {
  fetch?(request: ProviderFetchRequest, signal?: AbortSignal): Promise<ProviderFetchOutcome | undefined>;
};

interface ProbeHealthProviders {
  readonly keenable?: ProbeProviderHandle & {
    search(request: ProviderSearchRequest, signal?: AbortSignal): Promise<ProviderSearchOutcome>;
  };
  readonly [providerId: string]: ProbeProviderHandle | undefined;
}

interface ProbeSearchHealthOptions {
  readonly providers: ProbeHealthProviders;
  readonly settings: () => HealthSettings;
}

export const MAX_TEST_TIMEOUT_MS = 15_000;

export function requestError(message: string, code = 'WEB_PROVIDER_ERROR') {
  return Object.assign(new Error(message), { code });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

export function probeTimeoutMs(settings: () => HealthSettings): number {
  return Math.min(Math.max(Number(settings().requestTimeoutMs) || MAX_TEST_TIMEOUT_MS, 1_000), MAX_TEST_TIMEOUT_MS);
}

function keySlotOf(provider: ProbeProviderHandle) {
  const slot = typeof provider?.lastKeySlot === 'function' ? provider.lastKeySlot() : undefined;
  return typeof slot === 'number' && Number.isSafeInteger(slot) && slot > 0 ? { keySlot: slot } : {};
}

function providerSkipFailure(error: ProviderSkipError) {
  const failure = error.failure;
  if (failure === undefined) return requestError(error.reason, 'WEB_PROVIDER_UNAVAILABLE');
  return Object.assign(requestError(failure.message, failure.code), {
    ...(failure.status === undefined ? {} : { status: failure.status }),
    ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
  });
}

function normalizeProbeFailure(providerId: string, capability: 'search' | 'fetch', timeoutMs: number, signal: AbortSignal, error: unknown) {
  if (signal.aborted && signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError' && isAbortLike(error)) {
    return requestError(
      `${providerId} ${capability} timed out after ${timeoutMs} ms`,
      capability === 'fetch' ? 'WEB_FETCH_TIMEOUT' : 'WEB_PROVIDER_ERROR',
    );
  }
  return error;
}

async function runTest(providerId: string, provider: ProbeProviderHandle | undefined, capability: unknown, settings: () => HealthSettings) {
  if (provider === undefined) {
    throw requestError('unknown provider', 'WEB_PROVIDER_UNAVAILABLE');
  }
  if (typeof provider.available === 'function' && !provider.available()) {
    throw requestError('provider is disabled', 'WEB_PROVIDER_UNAVAILABLE');
  }
  if (typeof provider.ready === 'function' && !(await provider.ready())) {
    throw requestError('provider credential is not configured', 'WEB_PROVIDER_UNAVAILABLE');
  }
  const timeoutMs = probeTimeoutMs(settings);
  const signal = AbortSignal.timeout(timeoutMs);
  const startedAt = Date.now();
  if (capability === 'search') {
    if (typeof provider.search !== 'function') {
      throw requestError('provider does not support search', 'WEB_PROVIDER_UNAVAILABLE');
    }
    let result: ProviderSearchOutcome;
    try {
      result = await provider.search({ query: 'DeepSeek Harness', maxResults: 1 }, signal);
    } catch (error) {
      if (error instanceof ProviderSkipError) throw providerSkipFailure(error);
      throw normalizeProbeFailure(providerId, 'search', timeoutMs, signal, error);
    }
    return {
      ok: true,
      capability,
      latencyMs: Date.now() - startedAt,
      count: Array.isArray(result?.sources) ? result.sources.length : 0,
      ...keySlotOf(provider),
    };
  }
  if (capability === 'fetch') {
    if (typeof provider.fetch !== 'function') {
      throw requestError('provider does not support fetch', 'WEB_PROVIDER_UNAVAILABLE');
    }
    const probeUrl = typeof provider.probeUrl === 'string' ? provider.probeUrl : 'https://example.com/';
    let result: ProviderFetchOutcome | undefined;
    try {
      result = await provider.fetch({ url: probeUrl, maxFetchChars: 2_000 }, signal);
    } catch (error) {
      if (error instanceof ProviderSkipError) throw providerSkipFailure(error);
      throw normalizeProbeFailure(providerId, 'fetch', timeoutMs, signal, error);
    }
    return {
      ok: true,
      capability,
      latencyMs: Date.now() - startedAt,
      statusCode: result?.statusCode ?? 0,
      ...keySlotOf(provider),
    };
  }
  throw requestError('capability must be search or fetch', 'bad-request');
}

export type ProviderProbe = (providerId: string, capability: unknown) => Promise<Record<string, unknown>>;

export function createProbe({ providers, settings }: ProbeSearchHealthOptions): ProviderProbe {
  const inFlight = new Map<string, Promise<Record<string, unknown>>>();
  return async (providerId, capability) => {
    const key = `${providerId.length}:${providerId}:${typeof capability}:${typeof capability === 'string' ? capability : ''}`;
    const existing = inFlight.get(key);
    if (existing !== undefined) return existing;
    const pending = Promise.resolve().then(() => runTest(providerId, providers[providerId], capability, settings));
    inFlight.set(key, pending);
    try {
      return await pending;
    } finally {
      if (inFlight.get(key) === pending) inFlight.delete(key);
    }
  };
}
