import type { KeyResolver } from './credentials.ts';
import { joinURL, requestJSON } from './http.ts';

export interface ProviderConfig {
  readonly enabled?: boolean;
  readonly apiKeyEnv?: string;
  readonly baseURL: string;
  readonly searchMode?: string;
}

export type HealthSettings = Readonly<Record<string, ProviderConfig>> & {
  readonly requestTimeoutMs: number;
};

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
  readonly verifyX?: () => Promise<Record<string, unknown>>;
}

interface SiliconFlowModel {
  readonly id?: unknown;
}

interface SiliconFlowModelList {
  readonly data?: readonly SiliconFlowModel[];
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

export async function fetchSiliconFlowModels(
  kind: string | undefined,
  { settings, resolveKey }: { settings: () => HealthSettings; resolveKey: KeyResolver },
) {
  const config = settings().siliconflow;
  if (config?.enabled === false) throw requestError('SiliconFlow is disabled', 'WEB_PROVIDER_UNAVAILABLE');
  if (kind !== 'embedding') throw requestError('kind must be embedding', 'bad-request');
  const apiKey = await resolveKey(config?.apiKeyEnv);
  if (apiKey === undefined) throw requestError('SiliconFlow API key is not configured', 'WEB_PROVIDER_UNAVAILABLE');
  const url = `${joinURL(config.baseURL, '/models')}?sub_type=${encodeURIComponent(kind)}`;
  const { data } = await requestJSON<SiliconFlowModelList>(url, {
    headers: { authorization: `Bearer ${apiKey}` },
    timeoutMs: MAX_TEST_TIMEOUT_MS,
    provider: 'SiliconFlow',
    operation: 'models',
  });
  const models = Array.isArray(data?.data)
    ? data.data.map((item) => (typeof item?.id === 'string' ? item.id.trim() : '')).filter((id) => id.length > 0)
    : [];
  return { ok: true, kind, models: [...new Set(models)].sort() };
}

function keySlotOf(provider: ProviderHandle) {
  const slot = typeof provider?.lastKeySlot === 'function' ? provider.lastKeySlot() : undefined;
  return typeof slot === 'number' && Number.isSafeInteger(slot) && slot > 0 ? { keySlot: slot } : {};
}

async function runTest(providerId: string, provider: ProviderHandle | undefined, capability: unknown, settings: () => HealthSettings) {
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
    const result = await provider.search({ query: 'DeepSeek Harness', maxResults: 1 }, signal);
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
    const result = await provider.fetch({ url: probeUrl, maxFetchChars: 2_000 }, signal);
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

export function createProbe({ providers, settings, verifyX }: SearchHealthOptions): ProviderProbe {
  const registered: Record<string, () => Promise<Record<string, unknown>>> = {
    x: async () => {
      if (typeof verifyX !== 'function') throw requestError('X verification is not available', 'WEB_PROVIDER_UNAVAILABLE');
      return verifyX();
    },
  };
  return async (providerId, capability) => {
    const probe = registered[providerId];
    return probe === undefined ? runTest(providerId, providers[providerId], capability, settings) : probe();
  };
}
