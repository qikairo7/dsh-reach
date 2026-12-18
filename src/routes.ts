import type { Context } from '@deepseek-ai/cordis';
import type { KeyResolver } from './credentials.ts';
import { fetchProviderQuota, isValidQuotaSlot, quotaReadingCacheKey, quotaSlotRef, SLOT_QUOTA_PROVIDERS } from './quota.ts';
import { fingerprintCredential } from './quotaIdentity.ts';
import { quotaCacheVersion, slotQuotaCacheKey } from './quotaStore.ts';
import { isRecord, type HealthProviders, type HealthSettings, type ProviderProbe } from './probe.ts';
import { providerSettings } from './settings.ts';
import { issueTavilyConfirmation, parseTavilyConfirmationSlot, TAVILY_CONFIRMATION_PATH } from './tavilyConfirmation.ts';
import { sendJSON, trustCheck, untrusted, type RouteRequest, type RouteResponse, type TrustCheck } from './trust.ts';

const MAX_REQUEST_BODY_BYTES = 8_192;
const RATE_LIMIT_PER_SECOND = 1;
const RATE_LIMIT_BURST = 3;
const QUOTA_CACHE_WINDOW_MS = 3_000;
const CREDENTIAL_QUOTA_PROVIDERS: ReadonlySet<string> = new Set(['tavily', 'firecrawl', 'tinyfish']);
const HEALTH_PATH = '/dsh-reach/health';
const QUOTAS_PATH = '/dsh-reach/quotas';

type TokenBucket = () => boolean;

function tokenBucket(now: () => number, perSecond = RATE_LIMIT_PER_SECOND, burst = RATE_LIMIT_BURST): TokenBucket {
  let tokens = burst;
  let updatedAt = now();
  return () => {
    const at = now();
    const elapsed = at - updatedAt;
    if (elapsed > 0) {
      tokens = Math.min(burst, tokens + (elapsed / 1_000) * perSecond);
      updatedAt = at;
    }
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

function rateLimited(allow: TokenBucket, res: RouteResponse): boolean {
  if (allow()) return false;
  sendJSON(res, 429, { ok: false, code: 'WEB_RATE_LIMITED' });
  return true;
}

interface QuotaReading {
  readonly reading: unknown;
  readonly at: number;
  readonly version: number;
}

function shortLivedQuota(store: Map<string, QuotaReading>, cacheId: string, at: number): unknown | undefined {
  const entry = store.get(cacheId);
  if (entry === undefined) return undefined;
  if (at - entry.at >= QUOTA_CACHE_WINDOW_MS || entry.version !== quotaCacheVersion(cacheId, at)) {
    store.delete(cacheId);
    return undefined;
  }
  return entry.reading;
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

type ErrorLike = { readonly code?: unknown; readonly message?: unknown };

export interface ManagementRoutesOptions {
  readonly settings: () => HealthSettings;
  readonly resolveKey: KeyResolver;
  readonly providers?: HealthProviders;
  readonly now?: () => number;
}

function isErrorLike(value: unknown): value is ErrorLike {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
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

export function registerManagementRoutes(ctx: Context, { settings, resolveKey, providers, now = Date.now }: ManagementRoutesOptions): void {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['webServer'], (webCtx) => {
    const trust = trustCheck(webCtx);
    const quotaReadings = new Map<string, QuotaReading>();
    const quotasLimit = tokenBucket(now);
    const confirmationLimit = tokenBucket(now);
    const disposers = [
      webCtx.webServer.register({
        kind: 'exact',
        path: QUOTAS_PATH,
        async handler(req, res) {
          if (rateLimited(quotasLimit, res)) return;
          if (!allowPost(req, res, trust)) return;
          try {
            const payload = await readJSON(req);
            const providerIds = isRecord(payload) && Array.isArray(payload.providerIds) ? payload.providerIds : [];
            const slotValue = isRecord(payload) ? payload.slot : undefined;
            if (slotValue !== undefined) {
              const slotValues: Record<string, unknown> = {};
              const ids = providerIds.filter((id): id is string => typeof id === 'string');
              if (!isValidQuotaSlot(slotValue) || ids.length !== 1) {
                for (const id of ids) {
                  slotValues[id] = {
                    ok: false,
                    providerId: id,
                    slot: Number.isInteger(slotValue) ? slotValue : null,
                    status: 'rejected',
                    reason: 'slot quota requires one supported provider and an integer slot from 1 to 8',
                  };
                }
                sendJSON(res, 200, { ok: true, providers: slotValues });
                return;
              }
              const providerId = ids[0];
              if (!SLOT_QUOTA_PROVIDERS.has(providerId)) {
                slotValues[providerId] = {
                  ok: false,
                  providerId,
                  slot: slotValue,
                  status: 'rejected',
                  reason: 'slot quota is not supported for this provider',
                };
                sendJSON(res, 200, { ok: true, providers: slotValues });
                return;
              }
              try {
                const config = providerSettings(settings(), providerId);
                const baseReference = typeof config?.apiKeyEnv === 'string' ? config.apiKeyEnv.trim() : '';
                const credential = baseReference === '' ? undefined : await resolveKey(quotaSlotRef(baseReference, slotValue));
                const networkMode = typeof config?.networkMode === 'string' ? config.networkMode : undefined;
                const cacheId =
                  credential === undefined
                    ? `${providerId}:slot${slotValue}:unconfigured:${networkMode ?? 'auto'}`
                    : slotQuotaCacheKey(providerId, slotValue, fingerprintCredential(credential), networkMode);
                const cacheVersion = quotaCacheVersion(cacheId, now());
                const cached = shortLivedQuota(quotaReadings, cacheId, now());
                if (cached !== undefined) {
                  slotValues[providerId] = cached;
                } else {
                  const reading = await fetchProviderQuota(providerId, { settings, resolveKey, providers, slot: slotValue, now });
                  slotValues[providerId] = reading;
                  const writeAt = now();
                  if (!(isRecord(reading) && reading.cached === true) && cacheVersion === quotaCacheVersion(cacheId, writeAt)) {
                    quotaReadings.set(cacheId, { reading, at: writeAt, version: cacheVersion });
                  }
                }
                sendJSON(res, 200, { ok: true, providers: slotValues });
              } catch (error) {
                sendJSON(res, 200, failurePayload(error));
              }
              return;
            }
            const values: Record<string, unknown> = {};
            for (const providerId of providerIds) {
              if (typeof providerId !== 'string') continue;
              try {
                const zhihuQuota = providerId === 'zhihu' || providerId === 'zhihu-site';
                const config = providerSettings(settings(), providerId);
                const credential = CREDENTIAL_QUOTA_PROVIDERS.has(providerId)
                  ? await resolveKey(config?.apiKeyEnv as string | undefined)
                  : undefined;
                const networkMode = typeof config?.networkMode === 'string' ? config.networkMode : undefined;
                const cacheId = quotaReadingCacheKey(
                  providerId,
                  typeof config?.baseURL === 'string' ? config.baseURL : '',
                  credential,
                  networkMode,
                );
                const cacheVersion = quotaCacheVersion(cacheId, now());
                const cached = zhihuQuota ? undefined : shortLivedQuota(quotaReadings, cacheId, now());
                if (cached !== undefined) {
                  values[providerId] = cached;
                  continue;
                }
                const reading = await fetchProviderQuota(providerId, { settings, resolveKey, providers, now });
                const writeAt = now();
                if (
                  !zhihuQuota &&
                  !(isRecord(reading) && reading.cached === true) &&
                  cacheVersion === quotaCacheVersion(cacheId, writeAt)
                ) {
                  quotaReadings.set(cacheId, { reading, at: writeAt, version: cacheVersion });
                }
                values[providerId] = reading;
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
      webCtx.webServer.register({
        kind: 'exact',
        path: TAVILY_CONFIRMATION_PATH,
        async handler(req, res) {
          if (rateLimited(confirmationLimit, res)) return;
          if (!allowPost(req, res, trust)) return;
          let payload: unknown;
          try {
            payload = await readJSON(req);
          } catch (error) {
            sendJSON(res, 400, { ok: false, code: 'bad-request', message: String(error instanceof Error ? error.message : error) });
            return;
          }
          const record = isRecord(payload) ? payload : undefined;
          const validPayload = record !== undefined && Object.keys(record).length === 1 && Object.hasOwn(record, 'slot');
          const slot = parseTavilyConfirmationSlot(validPayload ? record.slot : undefined);
          if (!validPayload || slot === null) {
            sendJSON(res, 200, { ok: true, confirmed: false, token: '' });
            return;
          }
          try {
            const result = await issueTavilyConfirmation({ resolveDetailed: resolveKey.resolveDetailed, settings, slot });
            sendJSON(res, 200, { ok: true, confirmed: result.confirmed, token: result.token });
          } catch {
            sendJSON(res, 200, { ok: true, confirmed: false, token: '' });
          }
        },
      }),
    ];
    return () => {
      for (const dispose of disposers) dispose();
    };
  });
}

export function registerHealthRoute(
  ctx: Context,
  { probe, now = Date.now }: { readonly probe: ProviderProbe; readonly now?: () => number },
): void {
  if (typeof ctx?.inject !== 'function') return;
  ctx.inject(['webServer'], (webCtx) => {
    const trust = trustCheck(webCtx);
    const healthLimit = tokenBucket(now);
    const dispose = webCtx.webServer.register({
      kind: 'exact',
      path: HEALTH_PATH,
      async handler(req, res) {
        if (rateLimited(healthLimit, res)) return;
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
          const capability = isRecord(payload) ? payload.capability : undefined;
          const result = await probe(providerId, capability);
          sendJSON(res, 200, { ...result, providerId });
        } catch (error) {
          sendJSON(res, 200, failurePayload(error, { providerId }));
        }
      },
    });
    return dispose;
  });
}
