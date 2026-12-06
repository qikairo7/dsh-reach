import type { Context } from '@deepseek-ai/cordis';
import type { KeyResolver } from './credentials.ts';
import { joinURL, requestJSON } from './http.ts';
import { readProviderUsage, recordProviderUsage } from './quotaStore.ts';

interface RouteRequest extends AsyncIterable<Buffer> {
  readonly method?: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

interface RouteResponse {
  writeHead(status: number, headers: Record<string, string>): unknown;
  end(payload?: string): unknown;
}

interface RouteRegistration {
  readonly kind: 'exact';
  readonly path: string;
  handler(req: RouteRequest, res: RouteResponse): Promise<void>;
}

interface WebServerService {
  register(route: RouteRegistration): () => void;
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    readonly webServer: WebServerService;
  }
}

interface ProviderConfig {
  readonly enabled?: boolean;
  readonly apiKeyEnv?: string;
  readonly baseURL: string;
  readonly searchMode?: string;
}

type HealthSettings = Readonly<Record<QuotaProviderId, ProviderConfig>> & {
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

interface ProviderHandle {
  available?(): boolean;
  ready?(): Promise<boolean>;
  probeUrl?: string;
  lastKeySlot?(): number | undefined;
  search?(request: ProviderSearchRequest, signal?: AbortSignal): Promise<ProviderSearchOutcome>;
  fetch?(request: ProviderFetchRequest, signal?: AbortSignal): Promise<ProviderFetchOutcome>;
}

interface SearchableProviderHandle extends ProviderHandle {
  search(request: ProviderSearchRequest, signal?: AbortSignal): Promise<ProviderSearchOutcome>;
}

interface HealthProviders {
  readonly keenable?: SearchableProviderHandle;
  readonly [providerId: string]: ProviderHandle | undefined;
}

interface SearchHealthOptions {
  readonly providers: HealthProviders;
  readonly settings: () => HealthSettings;
  readonly verifyX?: () => Promise<Record<string, unknown>>;
}

interface ManagementRoutesOptions {
  readonly settings: () => HealthSettings;
  readonly resolveKey: KeyResolver;
  readonly providers?: HealthProviders;
}

interface TrustRefusal {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

type TrustCheck = (req: RouteRequest) => TrustRefusal | undefined;

interface AdmissionDecision {
  readonly peer?: unknown;
  readonly rejection?: number;
}

type AdmitRequest = (req: RouteRequest) => AdmissionDecision | undefined;

type ErrorLike = { readonly code?: unknown; readonly message?: unknown };

interface SiliconFlowModel {
  readonly id?: unknown;
}

interface SiliconFlowModelList {
  readonly data?: readonly SiliconFlowModel[];
}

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

const MAX_REQUEST_BODY_BYTES = 8_192;
const MAX_TEST_TIMEOUT_MS = 15_000;
const HEALTH_PATH = '/dsh-reach/health';
const MODELS_PATH = '/dsh-reach/models';

const QUOTAS_PATH = '/dsh-reach/quotas';

const QUOTA_PROVIDER_IDS = ['keenable', 'github', 'tavily', 'zhihu', 'firecrawl', 'siliconflow', 'crawl4ai'] as const;

type QuotaProviderId = (typeof QUOTA_PROVIDER_IDS)[number];

const QUOTA_PROVIDERS: ReadonlySet<string> = new Set(QUOTA_PROVIDER_IDS);

const ZHIHU_MODE_GATED = Object.freeze({
  zhihu: {
    blockedIn: 'site',
    message: 'zhihu 只在全网模式（zhihuSearchMode 为 global）可用，当前是站内模式',
  },
  'zhihu-site': {
    blockedIn: 'global',
    message: 'zhihu-site 只在站内模式（zhihuSearchMode 为 site）可用，当前是全网模式',
  },
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function isErrorLike(value: unknown): value is ErrorLike {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function isQuotaProviderId(value: string): value is QuotaProviderId {
  return QUOTA_PROVIDERS.has(value);
}

function sendJSON(res: RouteResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(value));
}

function sameOrigin(req: RouteRequest): boolean {
  const host = req.headers.host;
  if (typeof host !== 'string' || host.length === 0) return false;
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  const site = req.headers['sec-fetch-site'];
  return site === 'same-origin' || site === 'none';
}

const REFUSALS = {
  401: { code: 'unauthorized', message: 'unauthorized' },
  403: { code: 'forbidden', message: 'same-origin request required' },
  503: { code: 'unavailable', message: 'authentication unavailable' },
};

function trustCheck(webCtx: Context): TrustCheck {
  let admit: AdmitRequest | undefined;
  webCtx.plugin({
    inject: ['connection', 'connection.authentication'],
    apply(authCtx: Context) {
      const host = authCtx.get('connection');
      if (typeof host?.admit !== 'function') return;
      admit = (req) => host.admit(req);
      return () => {
        admit = () => ({ rejection: 503 });
      };
    },
  });
  return (req) => {
    if (admit !== undefined) {
      let admission: AdmissionDecision | undefined;
      try {
        admission = admit(req);
      } catch {
        return refused(503);
      }
      if (admission?.peer) return undefined;
      return refused(admission?.rejection);
    }
    return sameOrigin(req) ? undefined : refused(403);
  };
}

function refused(status: number | undefined): TrustRefusal {
  return status === 401 || status === 403 || status === 503 ? { status, ...REFUSALS[status] } : { status: 503, ...REFUSALS[503] };
}

function untrusted(res: RouteResponse, trust: TrustCheck, req: RouteRequest): boolean {
  const refusal = trust(req);
  if (refusal === undefined) return false;
  sendJSON(res, refusal.status, { ok: false, code: refusal.code, message: refusal.message });
  return true;
}

async function readJSON(req: RouteRequest): Promise<unknown> {
  let body = '';
  for await (const chunk of req) {
    body += chunk.toString();
    if (Buffer.byteLength(body) > MAX_REQUEST_BODY_BYTES) {
      throw Object.assign(new Error('request body is too large'), { code: 'bad-request' });
    }
  }
  if (body.length === 0) throw Object.assign(new Error('request body is empty'), { code: 'bad-request' });
  try {
    return JSON.parse(body);
  } catch {
    throw Object.assign(new Error('request body is not valid JSON'), { code: 'bad-request' });
  }
}

function requestError(message: string, code = 'WEB_PROVIDER_ERROR') {
  return Object.assign(new Error(message), { code });
}

async function fetchSiliconFlowModels(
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

async function fetchProviderQuota(
  providerId: string,
  { settings, resolveKey, providers }: { settings: () => HealthSettings; resolveKey: KeyResolver; providers: HealthProviders | undefined },
) {
  if (!isQuotaProviderId(providerId)) {
    throw requestError('This provider does not expose a quota endpoint', 'WEB_PROVIDER_UNAVAILABLE');
  }
  if (providerId === 'keenable') {
    const provider = providers?.keenable;
    if (provider !== undefined && (typeof provider.available !== 'function' || provider.available())) {
      const timeoutMs = Math.min(Math.max(Number(settings().requestTimeoutMs) || MAX_TEST_TIMEOUT_MS, 1_000), MAX_TEST_TIMEOUT_MS);
      const result = await provider.search({ query: 'DeepSeek Harness', maxResults: 1 }, AbortSignal.timeout(timeoutMs));
      const reading = result?.usage;
      const usage = isRecord(reading) ? reading : undefined;
      if (usage !== undefined) recordProviderUsage(providerId, usage);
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
    }
    const cached = readProviderUsage(providerId);
    if (cached !== undefined) {
      return { ok: true, providerId, remaining: cached.remaining, at: cached.at, cached: true };
    }
    throw requestError('Keenable has no quota reading yet; run a search first', 'WEB_PROVIDER_UNAVAILABLE');
  }
  const config = settings()[providerId];
  if (config?.enabled === false) throw requestError('Provider is disabled', 'WEB_PROVIDER_UNAVAILABLE');
  if (providerId === 'crawl4ai') {
    const cached = readProviderUsage(providerId);
    if (cached !== undefined) {
      return { ok: true, providerId, remaining: cached.remaining, at: cached.at, cached: true };
    }
    throw requestError('Crawl4AI has no credit reading yet; fetch one page first', 'WEB_PROVIDER_UNAVAILABLE');
  }
  if (providerId === 'github') {
    const token = await resolveKey(config?.apiKeyEnv);
    const { data } = await requestJSON<GithubQuotaResponse>(joinURL(config.baseURL, '/rate_limit'), {
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
      timeoutMs: MAX_TEST_TIMEOUT_MS,
      provider: 'GitHub',
      operation: 'rate_limit',
    });
    return parseGithubQuota(data, providerId);
  }
  const apiKey = await resolveKey(config?.apiKeyEnv);
  if (apiKey === undefined) throw requestError('Provider API key is not configured', 'WEB_PROVIDER_UNAVAILABLE');
  if (providerId === 'tavily') {
    const { data } = await requestJSON<TavilyQuotaResponse>(joinURL(config.baseURL, '/usage'), {
      headers: { authorization: `Bearer ${apiKey}` },
      timeoutMs: MAX_TEST_TIMEOUT_MS,
      provider: 'Tavily',
      operation: 'usage',
    });
    return parseTavilyQuota(data, providerId);
  }
  if (providerId === 'zhihu') {
    const now = Math.floor(Date.now() / 1_000);
    const url = `${joinURL(config.baseURL, '/api/v1/quota')}?APIIDs=${encodeURIComponent('global_search,zhihu_search')}`;
    const { data } = await requestJSON<ZhihuQuotaResponse>(url, {
      headers: {
        authorization: `Bearer ${apiKey}`,
        'x-request-timestamp': String(now),
      },
      timeoutMs: MAX_TEST_TIMEOUT_MS,
      provider: 'Zhihu',
      operation: 'quota',
    });
    return parseZhihuQuota(data, providerId);
  }
  if (providerId === 'firecrawl') {
    const { data } = await requestJSON<FirecrawlQuotaResponse>(joinURL(config.baseURL, '/v2/team/credit-usage'), {
      headers: { authorization: `Bearer ${apiKey}` },
      timeoutMs: MAX_TEST_TIMEOUT_MS,
      provider: 'Firecrawl',
      operation: 'usage',
    });
    return parseFirecrawlQuota(data, providerId);
  }
  if (providerId === 'siliconflow') {
    throw requestError('SiliconFlow balance is available in the provider console', 'WEB_PROVIDER_UNAVAILABLE');
  }
  throw requestError('This provider does not expose a quota endpoint', 'WEB_PROVIDER_UNAVAILABLE');
}

function parseProviderPayload(req: RouteRequest): Promise<unknown> {
  return readJSON(req);
}

function allowPost(req: RouteRequest, res: RouteResponse, trust: TrustCheck): boolean {
  if (req.method !== 'POST') {
    sendJSON(res, 405, { ok: false, code: 'bad-request', message: 'method must be POST' });
    return false;
  }
  return !untrusted(res, trust, req);
}

function failurePayload(error: unknown, extra: Record<string, unknown> = {}) {
  const problem: ErrorLike = isErrorLike(error) ? error : { message: error };
  return {
    ok: false,
    ...extra,
    code: typeof problem.code === 'string' ? problem.code : 'WEB_PROVIDER_ERROR',
    message: String(problem.message ?? problem),
  };
}

export function registerProviderManagementRoutes(ctx: Context, { settings, resolveKey, providers }: ManagementRoutesOptions): void {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['webServer'], (webCtx) => {
    const trust = trustCheck(webCtx);
    const disposers = [
      webCtx.webServer.register({
        kind: 'exact',
        path: MODELS_PATH,
        async handler(req, res) {
          if (!allowPost(req, res, trust)) return;
          try {
            const payload = await parseProviderPayload(req);
            const kind = isRecord(payload) && typeof payload.kind === 'string' ? payload.kind : undefined;
            const result = await fetchSiliconFlowModels(kind, { settings, resolveKey });
            sendJSON(res, 200, result);
          } catch (error) {
            sendJSON(res, 200, failurePayload(error));
          }
        },
      }),
      webCtx.webServer.register({
        kind: 'exact',
        path: QUOTAS_PATH,
        async handler(req, res) {
          if (!allowPost(req, res, trust)) return;
          try {
            const payload = await parseProviderPayload(req);
            const providerIds = isRecord(payload) && Array.isArray(payload.providerIds) ? payload.providerIds : [];
            const values: Record<string, unknown> = {};
            for (const providerId of providerIds) {
              if (typeof providerId !== 'string') continue;
              try {
                values[providerId] = await fetchProviderQuota(providerId, { settings, resolveKey, providers });
              } catch (error) {
                values[providerId] = failurePayload(error, { providerId });
              }
            }
            sendJSON(res, 200, { ok: true, providers: values });
          } catch (error) {
            sendJSON(res, 200, failurePayload(error));
          }
        },
      }),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  });
}

function keySlotOf(provider: ProviderHandle) {
  const slot = typeof provider?.lastKeySlot === 'function' ? provider.lastKeySlot() : undefined;
  return typeof slot === 'number' && Number.isSafeInteger(slot) && slot > 0 ? { keySlot: slot } : {};
}

async function runTest(providerId: string, provider: ProviderHandle | undefined, capability: unknown, settings: () => HealthSettings) {
  if (provider === undefined) {
    throw Object.assign(new Error('unknown provider'), { code: 'WEB_PROVIDER_UNAVAILABLE' });
  }
  if (typeof provider.available === 'function' && !provider.available()) {
    const gated =
      providerId === 'zhihu' ? ZHIHU_MODE_GATED.zhihu : providerId === 'zhihu-site' ? ZHIHU_MODE_GATED['zhihu-site'] : undefined;
    if (gated !== undefined && settings().zhihu?.searchMode === gated.blockedIn) {
      throw Object.assign(new Error(gated.message), { code: 'WEB_PROVIDER_UNAVAILABLE' });
    }
    throw Object.assign(new Error('provider is disabled'), { code: 'WEB_PROVIDER_UNAVAILABLE' });
  }
  if (typeof provider.ready === 'function' && !(await provider.ready())) {
    throw Object.assign(new Error('provider credential is not configured'), { code: 'WEB_PROVIDER_UNAVAILABLE' });
  }
  const timeoutMs = Math.min(Math.max(Number(settings().requestTimeoutMs) || MAX_TEST_TIMEOUT_MS, 1_000), MAX_TEST_TIMEOUT_MS);
  const signal = AbortSignal.timeout(timeoutMs);
  const startedAt = Date.now();
  if (capability === 'search') {
    if (typeof provider.search !== 'function') {
      throw Object.assign(new Error('provider does not support search'), { code: 'WEB_PROVIDER_UNAVAILABLE' });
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
      throw Object.assign(new Error('provider does not support fetch'), { code: 'WEB_PROVIDER_UNAVAILABLE' });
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
  throw Object.assign(new Error('capability must be search or fetch'), { code: 'bad-request' });
}

export function registerSearchHealthRoute(ctx: Context, { providers, settings, verifyX }: SearchHealthOptions): void {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['webServer'], (webCtx) => {
    const trust = trustCheck(webCtx);
    const dispose = webCtx.webServer.register({
      kind: 'exact',
      path: HEALTH_PATH,
      async handler(req, res) {
        if (!allowPost(req, res, trust)) return;
        let payload: unknown;
        try {
          payload = await readJSON(req);
        } catch (error) {
          sendJSON(res, 400, { ok: false, code: 'bad-request', message: String(error instanceof Error ? error.message : error) });
          return;
        }
        const providerId = isRecord(payload) && typeof payload.providerId === 'string' ? payload.providerId : '';
        if (providerId.length === 0) {
          sendJSON(res, 400, { ok: false, code: 'bad-request', message: 'providerId is required' });
          return;
        }
        try {
          let result: Record<string, unknown>;
          if (providerId === 'x') {
            if (typeof verifyX !== 'function') {
              throw Object.assign(new Error('X verification is not available'), { code: 'WEB_PROVIDER_UNAVAILABLE' });
            }
            result = await verifyX();
          } else {
            const capability = isRecord(payload) ? payload.capability : undefined;
            result = await runTest(providerId, providers[providerId], capability, settings);
          }
          sendJSON(res, 200, { ...result, providerId });
        } catch (error) {
          sendJSON(res, 200, failurePayload(error, { providerId }));
        }
      },
    });
    return dispose;
  });
}
